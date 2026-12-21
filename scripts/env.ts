// Load .env before any other module reads process.env (imported first by every script).
import fs from "node:fs";
if (fs.existsSync(".env")) process.loadEnvFile(".env");
