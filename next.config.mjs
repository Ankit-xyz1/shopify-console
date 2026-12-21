/** @type {import('next').NextConfig} */
const nextConfig = {
  // Shopify, courier and database credentials are read only in server code (src/lib, API routes).
  // No NEXT_PUBLIC_ variables are used, so nothing secret reaches the browser.
  poweredByHeader: false,
  // Database drivers run as plain Node modules on the server.
  serverExternalPackages: ["pg", "@electric-sql/pglite"],
  // Files read at runtime: policy data (local store simulation, claims history) and the schema for the embedded DB.
  outputFileTracingIncludes: { "/**": ["./data/**/*", "./db/**/*"] },
};
export default nextConfig;
