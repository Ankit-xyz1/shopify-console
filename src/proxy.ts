import { NextResponse, type NextRequest } from "next/server";

/**
 * Optional HTTP Basic auth for the console (enabled when AGENT_PASSWORD or LEAD_PASSWORD is set).
 * Users: "agent" / AGENT_PASSWORD and "lead" / LEAD_PASSWORD. The role is passed to API routes in
 * x-console-role, overwriting anything the client sent. The courier webhook uses its HMAC signature instead.
 */
export function proxy(req: NextRequest) {
  const headers = new Headers(req.headers);
  headers.delete("x-console-role");
  const agent = process.env.AGENT_PASSWORD, lead = process.env.LEAD_PASSWORD;
  if (!agent && !lead) return NextResponse.next({ request: { headers } });
  // the courier webhook is checked by its HMAC signature, the cron route by CRON_SECRET
  if (req.nextUrl.pathname.startsWith("/api/webhooks/") || req.nextUrl.pathname.startsWith("/api/cron/")) return NextResponse.next({ request: { headers } });

  const [scheme, encoded] = (req.headers.get("authorization") || "").split(" ");
  if (scheme === "Basic" && encoded) {
    const [user, ...rest] = atob(encoded).split(":");
    const pass = rest.join(":");
    const role = user === "lead" && lead && pass === lead ? "lead" : user === "agent" && agent && pass === agent ? "agent" : null;
    if (role) {
      headers.set("x-console-role", role);
      return NextResponse.next({ request: { headers } });
    }
  }
  return new NextResponse("Authentication required", { status: 401, headers: { "WWW-Authenticate": 'Basic realm="Support console"' } });
}

export const config = { matcher: ["/((?!_next/static|_next/image|favicon.ico).*)"] };
