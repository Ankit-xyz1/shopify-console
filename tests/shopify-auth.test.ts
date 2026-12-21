import { test, before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import type { AddressInfo } from "node:net";

// Fake Shopify: token endpoint + GraphQL endpoint that only accepts the newest token.
let server: http.Server;
let tokenRequests: URLSearchParams[] = [];
let issued = 0;
let validToken = "";
let tokenError: object | null = null;

before(async () => {
  server = http.createServer((req, res) => {
    let raw = "";
    req.on("data", c => (raw += c));
    req.on("end", () => {
      if (req.url === "/admin/oauth/access_token") {
        tokenRequests.push(new URLSearchParams(raw));
        if (tokenError) { res.writeHead(400, { "Content-Type": "application/json" }); return res.end(JSON.stringify(tokenError)); }
        validToken = `tok_${++issued}`;
        res.writeHead(200, { "Content-Type": "application/json" });
        return res.end(JSON.stringify({ access_token: validToken, scope: "write_orders,write_products", expires_in: 86399 }));
      }
      if (req.url?.endsWith("/graphql.json")) {
        if (req.headers["x-shopify-access-token"] !== validToken) { res.writeHead(401); return res.end("{}"); }
        res.writeHead(200, { "Content-Type": "application/json" });
        return res.end(JSON.stringify({ data: { shop: { name: "Dev" } } }));
      }
      res.writeHead(404); res.end();
    });
  });
  await new Promise<void>(r => server.listen(0, "127.0.0.1", r));
  process.env.SHOPIFY_BASE_URL = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  process.env.SHOPIFY_STORE_DOMAIN = "dev-store.myshopify.com";
  process.env.SHOPIFY_CLIENT_ID = "cid";
  process.env.SHOPIFY_CLIENT_SECRET = "csecret";
  delete process.env.SHOPIFY_ADMIN_TOKEN;
});
after(() => server.close());
beforeEach(() => {
  tokenRequests = []; tokenError = null;
  const t = (globalThis as any).__shopifyToken;
  if (t) { t.token = ""; t.expiresAt = 0; t.scope = ""; }
});

test("exchanges client credentials (no scope param) and reuses the cached token", async () => {
  const { gql, shopifyAuthInfo } = await import("../src/lib/shopify");
  await gql(`{ shop { name } }`);
  await gql(`{ shop { name } }`);
  assert.equal(tokenRequests.length, 1);
  const p = tokenRequests[0];
  assert.equal(p.get("grant_type"), "client_credentials");
  assert.equal(p.get("client_id"), "cid");
  assert.equal(p.get("client_secret"), "csecret");
  assert.equal(p.has("scope"), false);
  const info = shopifyAuthInfo() as any;
  assert.equal(info.method, "client credentials");
  assert.equal(info.scope, "write_orders,write_products");
  assert.ok(!JSON.stringify(info).includes("tok_"), "health info must never include the token");
});

test("concurrent requests share one token exchange", async () => {
  const { gql } = await import("../src/lib/shopify");
  await Promise.all(Array.from({ length: 5 }, () => gql(`{ shop { name } }`)));
  assert.equal(tokenRequests.length, 1);
});

test("refreshes the token when Shopify answers 401, then succeeds", async () => {
  const { gql } = await import("../src/lib/shopify");
  await gql(`{ shop { name } }`);
  validToken = "revoked-elsewhere"; // our cached token is no longer accepted
  const before = issued;
  // the fake issues tok_N and accepts it again after the refresh
  const d = await gql(`{ shop { name } }`);
  assert.equal(d.shop.name, "Dev");
  assert.equal(issued, before + 1);
});

test("refreshes ahead of expiry", async () => {
  const { gql } = await import("../src/lib/shopify");
  await gql(`{ shop { name } }`);
  (globalThis as any).__shopifyToken.expiresAt = Date.now() + 5 * 60_000; // inside the 10-minute refresh window
  await gql(`{ shop { name } }`);
  assert.equal(tokenRequests.length, 2);
});

test("shop_not_permitted explains the same-organization requirement", async () => {
  const { accessToken } = await import("../src/lib/shopify");
  tokenError = { error: "shop_not_permitted", error_description: "Client credentials cannot be performed on this shop." };
  await assert.rejects(accessToken(true), /same Dev Dashboard organization/);
});
