# Release checklist

Run these steps only after release approval. You need a GitHub account that can create repositories in the `DeepMine-Research` organization, an npm account that can publish to the `@preternix` scope, `mcp-publisher` and `openssl` installed, and the Ed25519 signing key for the `preternix.com` registry record.

## One command

```sh
MCP_DNS_KEY_FILE=~/.config/preternix/mcp-registry-key.pem RELEASE_APPROVED=yes npm run release
```

`scripts/release.sh` refuses to run without `RELEASE_APPROVED=yes`, `MCP_DNS_KEY_FILE`, a clean `main`, and the four CLIs. It runs `npm ci`, `npm run build`, `npm test`, `npm run verify:live`, and `npm pack --dry-run`, then:

1. **GitHub:** `gh repo create DeepMine-Research/preternix-mcp-server --public --source=. --push`
2. **npm:** `npm publish --access public`
3. **MCP Registry:** `mcp-publisher login dns --domain preternix.com`, then `mcp-publisher publish`. The registry name `com.preternix/apify-mcp` is verified by a DNS TXT record on `preternix.com`.

## One-time DNS setup for the registry name

Do this once, before the first release. Keep the key file private and outside the repository.

```sh
openssl genpkey -algorithm Ed25519 -out ~/.config/preternix/mcp-registry-key.pem
chmod 600 ~/.config/preternix/mcp-registry-key.pem
echo "v=MCPv1; k=ed25519; p=$(openssl pkey -in ~/.config/preternix/mcp-registry-key.pem -pubout -outform DER | tail -c 32 | base64)"
```

Add the printed value as a TXT record on the apex `preternix.com`, wait for DNS to update, then run the one command above.

## Directory listings (manual, after the repo is public)

4. **Glama:** On [Glama MCP Servers](https://glama.ai/mcp/servers), select **Add Server** and submit the public GitHub repository URL. To let individual GitHub users manage the listing, add their confirmed usernames to `glama.json` before submission.
5. **mcp.so:** Submit the GitHub repository URL with the site's **Submit** form.
6. **awesome-mcp-servers:** The list now requires a Glama listing backlink in the README. After the Glama listing is live, add a short Glama section with the listing link to `README.md`, release a patch version, then open a pull request that adds one line for the repository to the relevant category of the list.
7. **Smithery:** The [Smithery transition notice](https://smithery.ai/future) says it now operates a curated directory, with its CLI, API, and managed endpoints discontinued. There is no verified self-service submission. Once a direct HTTPS `/mcp` endpoint is available, request listing through the contact in that notice. `smithery.yaml` documents the legacy stdio launch configuration.

## Prices

Run `npm run update:contracts` after any Actor price or input change, then review the diff and test. It rewrites `src/actors.json` (each Actor's input schema, output fields and prices) and `PRICING.md`, and checks every curated tool mapping against the live Actors. Tool descriptions and result price notes read their prices from that snapshot; the README price column is checked against it. The preternix.com files in `site-ai-pack/` follow the same pattern: `npm run site:verify` checks them against live prices, and `npm run site:build` regenerates them (see `site-ai-pack/DEPLOY_CHECKLIST.md`). Run both syncs right before announcing a release.

For later releases, update the version in `package.json`, `server.json`, `src/server.ts`, and the install examples before rebuilding. Use `npm install --package-lock-only` to sync the lockfile.
