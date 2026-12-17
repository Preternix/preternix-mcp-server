#!/usr/bin/env bash
# Publishes the GitHub repo, the npm package, and the MCP Registry entry.
# Runs only with RELEASE_APPROVED=yes so it never fires by accident.
set -euo pipefail
cd "$(dirname "$0")/.."

if [ "${RELEASE_APPROVED:-}" != "yes" ]; then
  echo "Refusing to publish. Run: RELEASE_APPROVED=yes npm run release" >&2
  exit 2
fi
for tool in gh npm mcp-publisher openssl; do
  command -v "$tool" >/dev/null || { echo "Missing $tool" >&2; exit 2; }
done
# The registry name com.preternix/apify-mcp is verified through a DNS TXT record on preternix.com.
# MCP_DNS_KEY_FILE points at the Ed25519 private key (PEM) whose public key is in that record.
[ -r "${MCP_DNS_KEY_FILE:-}" ] || { echo "Set MCP_DNS_KEY_FILE to the preternix.com registry signing key" >&2; exit 2; }
[ -z "$(git status --porcelain)" ] || { echo "Working tree is not clean" >&2; exit 2; }
[ "$(git rev-parse --abbrev-ref HEAD)" = "main" ] || { echo "Check out main first" >&2; exit 2; }

npm ci
npm run build
npm test
npm run verify:live
npm pack --dry-run

gh repo create DeepMine-Research/preternix-mcp-server --public --source=. --push \
  --description "Run twelve Preternix Apify Actors from any MCP client."
npm publish --access public
mcp-publisher login dns --domain preternix.com \
  --private-key "$(openssl pkey -in "$MCP_DNS_KEY_FILE" -noout -text | grep -A3 "priv:" | tail -n +2 | tr -d ' :\n')"
mcp-publisher publish
echo "Published. Submit the GitHub URL to Glama, mcp.so, and awesome-mcp-servers next (see RELEASING.md)."
