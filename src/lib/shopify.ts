/**
 * Minimal Shopify Admin GraphQL client. Server-side only.
 *
 * Authentication (either):
 *  - SHOPIFY_CLIENT_ID + SHOPIFY_CLIENT_SECRET (Dev Dashboard apps, the default since 2026): the client
 *    credentials grant is exchanged for an access token that lasts 24 hours. The token is cached in memory,
 *    refreshed 10 minutes before it expires, and refreshed once more if Shopify answers 401.
 *  - SHOPIFY_ADMIN_TOKEN: a static Admin API token (older custom apps).
 *
 * Retries:
 *  - THROTTLED / 429 responses were not executed, so they are always retried after the bucket refills.
 *  - Network errors and 5xx are retried only for queries and for mutations that carry an idempotency key.
 */
export class ShopifyError extends Error {
  constructor(message: string, public details?: unknown) { super(message); }
}

const domain = () => (process.env.SHOPIFY_STORE_DOMAIN || "").replace(/^https?:\/\//, "").replace(/\/$/, "");
/** Base URL of the store; SHOPIFY_BASE_URL overrides it (tests only). */
const baseUrl = () => (process.env.SHOPIFY_BASE_URL || `https://${domain()}`).replace(/\/$/, "");
const usesClientCredentials = () => !process.env.SHOPIFY_ADMIN_TOKEN && !!(process.env.SHOPIFY_CLIENT_ID && process.env.SHOPIFY_CLIENT_SECRET);

export const shopifyConfigured = () =>
  !!domain() && !!(process.env.SHOPIFY_ADMIN_TOKEN || (process.env.SHOPIFY_CLIENT_ID && process.env.SHOPIFY_CLIENT_SECRET));

const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));

// ------------------------------------------------------------------ access token

interface TokenState { token: string; expiresAt: number; scope: string; inflight: Promise<string> | null }
const g = globalThis as unknown as { __shopifyToken?: TokenState };
const tok: TokenState = (g.__shopifyToken ||= { token: "", expiresAt: 0, scope: "", inflight: null });
const REFRESH_EARLY_MS = 10 * 60_000;

/** The current Admin API token, exchanging client credentials for a new one when needed. */
export async function accessToken(forceRefresh = false): Promise<string> {
  if (process.env.SHOPIFY_ADMIN_TOKEN) return process.env.SHOPIFY_ADMIN_TOKEN;
  if (!usesClientCredentials()) throw new ShopifyError("Shopify is not configured: set SHOPIFY_CLIENT_ID and SHOPIFY_CLIENT_SECRET (or SHOPIFY_ADMIN_TOKEN)");
  if (!forceRefresh && tok.token && Date.now() < tok.expiresAt - REFRESH_EARLY_MS) return tok.token;
  // one exchange at a time: concurrent requests wait for the same new token
  tok.inflight ||= exchange().finally(() => { tok.inflight = null; });
  return tok.inflight;
}

async function exchange(): Promise<string> {
  // Note: no `scope` parameter. Shopify ignores it; the token carries the scopes granted on install.
  const body = new URLSearchParams({
    grant_type: "client_credentials",
    client_id: process.env.SHOPIFY_CLIENT_ID || "",
    client_secret: process.env.SHOPIFY_CLIENT_SECRET || "",
  });
  for (let attempt = 1; attempt <= 4; attempt++) {
    let res: Response;
    try {
      res = await fetch(`${baseUrl()}/admin/oauth/access_token`, {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded", Accept: "application/json" },
        body,
        signal: AbortSignal.timeout(15_000),
        cache: "no-store",
      });
    } catch (e: any) {
      if (attempt < 4) { await sleep(500 * 2 ** attempt); continue; }
      throw new ShopifyError(`Shopify token endpoint unreachable: ${e?.message || e}`);
    }
    if ((res.status === 429 || res.status >= 500) && attempt < 4) { await sleep(500 * 2 ** attempt); continue; }
    const j: any = await res.json().catch(() => ({}));
    if (!res.ok || !j.access_token) {
      const why = j.error_description || j.error || j.errors || `HTTP ${res.status}`;
      const hint = /shop_not_permitted/.test(JSON.stringify(j))
        ? " (the store must be in the same Dev Dashboard organization as the app: create the dev store from Dev Dashboard > Dev stores)"
        : /application_cannot_be_found|invalid_client/.test(JSON.stringify(j)) ? " (check SHOPIFY_CLIENT_ID / SHOPIFY_CLIENT_SECRET)" : "";
      throw new ShopifyError(`Shopify token exchange failed: ${typeof why === "string" ? why : JSON.stringify(why)}${hint}`);
    }
    tok.token = j.access_token;
    tok.scope = j.scope || "";
    tok.expiresAt = Date.now() + Number(j.expires_in || 86399) * 1000;
    return tok.token;
  }
  throw new ShopifyError("Shopify token exchange kept failing");
}

/**
 * Whether the current token carries a scope (write_x implies read_x). With a static token the scopes are
 * unknown, so this answers true and Shopify itself will refuse what isn't allowed.
 */
export async function hasScope(scope: string): Promise<boolean> {
  if (process.env.SHOPIFY_ADMIN_TOKEN) return true;
  await accessToken();
  const granted = new Set(tok.scope.split(",").map(s => s.trim()));
  return granted.has(scope) || (scope.startsWith("read_") && granted.has(scope.replace(/^read_/, "write_")));
}

/** For the health endpoint: how we authenticate and what the token can do. Never includes the token. */
export function shopifyAuthInfo() {
  if (process.env.SHOPIFY_ADMIN_TOKEN) return { method: "static admin token" };
  if (usesClientCredentials()) return { method: "client credentials", scope: tok.scope || null, expiresAt: tok.expiresAt ? new Date(tok.expiresAt).toISOString() : null };
  return { method: "not configured" };
}

// ------------------------------------------------------------------ GraphQL

export async function gql<T = any>(query: string, variables: Record<string, unknown> = {}, opts: { safeToRetry?: boolean } = {}): Promise<T> {
  const version = process.env.SHOPIFY_API_VERSION || "2026-10";
  if (!shopifyConfigured()) throw new ShopifyError("Shopify is not configured (SHOPIFY_STORE_DOMAIN + SHOPIFY_CLIENT_ID/SHOPIFY_CLIENT_SECRET)");
  const isQuery = /^\s*(query\b|\{)/.test(query);
  const retryUnknown = isQuery || !!opts.safeToRetry;
  let refreshedAfter401 = false;

  for (let attempt = 1; attempt <= 6; attempt++) {
    const token = await accessToken();
    let res: Response;
    try {
      res = await fetch(`${baseUrl()}/admin/api/${version}/graphql.json`, {
        method: "POST",
        headers: { "Content-Type": "application/json", "X-Shopify-Access-Token": token },
        body: JSON.stringify({ query, variables }),
        signal: AbortSignal.timeout(30_000),
        cache: "no-store",
      });
    } catch (e: any) {
      if (retryUnknown && attempt < 6) { await sleep(500 * 2 ** attempt); continue; }
      throw new ShopifyError(`Shopify unreachable: ${e?.message || e}`);
    }
    // 401: the token expired or was revoked. A rejected request did nothing, so retrying is safe.
    if (res.status === 401 && usesClientCredentials() && !refreshedAfter401) {
      refreshedAfter401 = true;
      await accessToken(true);
      continue;
    }
    if (res.status === 429) { await sleep(Number(res.headers.get("retry-after") || 2) * 1000); continue; }
    if (res.status >= 500) {
      if (retryUnknown && attempt < 6) { await sleep(500 * 2 ** attempt); continue; }
      throw new ShopifyError(`Shopify ${res.status}`);
    }
    const body: any = await res.json().catch(() => ({}));
    if (res.status === 401 || res.status === 403) throw new ShopifyError(`Shopify auth failed (${res.status}): check credentials and that the app is installed with the needed scopes`, body);
    const errs: any[] = body.errors || [];
    if (errs.some(e => e?.extensions?.code === "THROTTLED")) {
      const t = body.extensions?.cost?.throttleStatus;
      const need = body.extensions?.cost?.requestedQueryCost ?? 100;
      const wait = t ? Math.max(1, (need - t.currentlyAvailable) / (t.restoreRate || 50)) * 1000 : 2000;
      await sleep(wait + 200);
      continue;
    }
    // Scopes may have been granted since this token was issued: get a fresh token once before giving up.
    if (errs.some(e => e?.extensions?.code === "ACCESS_DENIED") && usesClientCredentials() && !refreshedAfter401) {
      refreshedAfter401 = true;
      await accessToken(true);
      continue;
    }
    if (errs.some(e => e?.extensions?.code === "ACCESS_DENIED")) {
      throw new ShopifyError(`Shopify access denied: ${errs.map(e => e.message).join("; ")}. Add the missing scope to the app, release a new version and approve it on the store.`, errs);
    }
    if (errs.length) throw new ShopifyError(errs.map(e => e.message).join("; "), errs);
    return body.data as T;
  }
  throw new ShopifyError("Shopify request kept failing after retries");
}

/** Throw if a mutation payload has userErrors. */
export function assertNoUserErrors(payload: any, name: string) {
  const errs = payload?.userErrors || payload?.orderCancelUserErrors || [];
  if (errs.length) throw new ShopifyError(`${name}: ${errs.map((e: any) => `${(e.field || []).join(".")} ${e.message}`.trim()).join("; ")}`, errs);
}
