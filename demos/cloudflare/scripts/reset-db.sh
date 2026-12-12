#!/bin/bash
# Reset remote D1 database by deleting and recreating it.
# With Access auth + autoProvision, users are recreated on first login.
#
# Usage: pnpm db:reset:remote

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "$0")" && pwd)"
cd "$SCRIPT_DIR/.."

DB_NAME=$(node -e '
const fs = require("node:fs");
const src = fs.readFileSync("cloudflare.config.ts", "utf8");
const m = src.match(/DB:\s*bindings\.d1\(\{[\s\S]*?name:\s*"([^"]+)"/);
if (!m) {
  console.error("Could not read DB binding name from cloudflare.config.ts");
  process.exit(1);
}
console.log(m[1]);
')

echo "Resolving database '$DB_NAME' in the active Cloudflare account..."
DB_UUID=$(pnpm exec cf d1 list --name "$DB_NAME" | node -e '
const fs = require("node:fs");
const raw = fs.readFileSync(0, "utf8");
const data = JSON.parse(raw);
const list = Array.isArray(data) ? data : (data.result ?? []);
const exact = list.filter((d) => d && d.name === process.argv[1]);
if (exact.length !== 1 || !exact[0].uuid) {
  console.error(`Expected exactly 1 D1 database named "${process.argv[1]}", found ${exact.length}.`);
  process.exit(1);
}
console.log(exact[0].uuid);
' "$DB_NAME")

echo "Deleting database '$DB_NAME' ($DB_UUID)..."
pnpm exec cf d1 delete "$DB_UUID" --force

echo "Creating new database '$DB_NAME'..."
pnpm exec cf d1 create --name "$DB_NAME"

echo ""
echo "Database recreated. Next steps:"
echo "  1. pnpm deploy        (redeploy with the new D1 database)"
echo "  2. Visit /_emdash/admin to run setup wizard (applies seed content)"
echo "  3. Access will auto-provision your admin user on first login"
