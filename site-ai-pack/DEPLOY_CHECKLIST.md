# Deploy checklist: preternix.com AI discovery pack

This folder holds static files for preternix.com: `llms.txt`, `robots.txt`, `sitemap.xml`, a real `404.html`, a `_headers` file and four comparison pages under `compare/`. Every page is plain HTML with no JavaScript, so search and AI crawlers read it directly. Deploying takes about five minutes. Do not upload this checklist.

## Before you start (1 minute)

1. From the repository root, run `npm run site:verify`. It checks every price on the pages against the live Apify Store API and confirms each success-rate claim still holds. If it fails, run `npm run site:build`, review the diff, commit, and verify again.
2. The pages tell readers to run `npx -y @preternix/apify-mcp`. Deploy after the npm package is public: `npm view @preternix/apify-mcp version` must print a version.
3. Price sync: whenever a Preternix price changes on Apify, run `npm run update:contracts` and `npm run site:build`, commit, and redeploy. `npm run site:verify` fails until the pages match the live prices.

## 1. Find how preternix.com is served (1 minute)

In the Cloudflare dashboard, open **Workers & Pages** and find the project that has the `preternix.com` custom domain. Note whether it is a **Pages** project or a **Worker** with static assets, and where its output folder (the one with `index.html`) lives.

## 2. Add the files (1 minute)

Copy everything here except this checklist into the site's output folder, next to the existing `index.html`. Keep the current homepage.

```sh
rsync -a --exclude DEPLOY_CHECKLIST.md site-ai-pack/ /path/to/site-output/
```

If the site already has a `_headers` file, merge the rules instead of replacing it.

## 3. Make unknown paths return 404 (1 minute)

Today every path, including `/llms.txt`, returns the homepage with HTTP 200. Fix the catch-all:

- **Pages project:** a top-level `404.html` (included here) turns off the single-page fallback. Also delete any `_redirects` rule such as `/* /index.html 200`.
- **Worker with static assets:** set `"not_found_handling": "404-page"` (not `"single-page-application"`) under `assets` in the wrangler config. If the Worker code returns the homepage for every path, change it to return `env.ASSETS.fetch(request)`.

Deploy: `npx wrangler pages deploy /path/to/site-output --project-name <project>` for Pages, or `npx wrangler deploy` for a Worker.

## 4. Check it live (1 minute)

```sh
curl -sI https://preternix.com/llms.txt | head -n 5                      # 200, text/plain
curl -sI https://preternix.com/robots.txt | head -n 5                    # 200, text/plain
curl -sI https://preternix.com/sitemap.xml | head -n 5                   # 200, application/xml
curl -sI https://preternix.com/compare/google-maps-scraper/ | head -n 5   # 200, text/html
curl -s -o /dev/null -w '%{http_code}\n' https://preternix.com/          # 200
curl -s -o /dev/null -w '%{http_code}\n' https://preternix.com/no-such-page   # 404
curl -s -o /dev/null -w '%{http_code}\n' -A GPTBot https://preternix.com/llms.txt  # 200
```

Open one comparison page in a browser in light and dark mode and check that the tables fit on a phone.

## 5. Submit the sitemap (1 minute)

- **Bing Webmaster Tools** (ChatGPT search draws on the Bing index): add `preternix.com` (import from Google Search Console, or verify with a DNS record in Cloudflare), open **Sitemaps** and submit `https://preternix.com/sitemap.xml`. Then use **URL Submission** for the four comparison pages.
- **Google Search Console:** add a Domain property for `preternix.com` (DNS TXT verification), open **Sitemaps** and submit `https://preternix.com/sitemap.xml`. Use **URL Inspection** and **Request indexing** for each comparison page.
- **IndexNow:** turn on **Crawler Hints** in Cloudflare (Caching > Configuration). Cloudflare then pings IndexNow search engines when pages change.
- **Cloudflare AI crawler settings:** open **AI Crawl Control** and confirm GPTBot, OAI-SearchBot, ChatGPT-User, ClaudeBot and PerplexityBot are allowed. If Cloudflare's managed robots.txt option is on, turn it off so the `robots.txt` from this folder is served as is.

## Roll back

Pages: open **Deployments**, pick the previous deployment and select **Rollback**. Worker: redeploy the previous version from **Deployments**. Nothing else changes, because these files only add new paths.
