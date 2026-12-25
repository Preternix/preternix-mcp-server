<a href="https://preternix.com"><img src="https://preternix.com/apple-touch-icon.png" alt="Preternix" width="56" height="56"></a>

# Preternix Apify MCP

## Switch from Compass, Clockworks, Streamers or Apify in 10 seconds

**5x to 30x cheaper on the nine jobs below. $0 start fee. No login or cookies for the sites.** Add one server to Claude, Cursor or any MCP client:

```sh
claude mcp add --transport stdio preternix -- npx -y @preternix/apify-mcp@1.0.2
```

| Job | You use today | Tool | Starter | Business | Cheaper |
|---|---|---|---:|---:|---:|
| Google Maps places | `compass/crawler-google-places` | `google_maps_search` | $3.00 to **$0.07** | $1.50 to **$0.05** | **30x** |
| Instagram posts | `apify/instagram-scraper` | `instagram_scrape` | $2.30 to **$0.08** | $1.50 to **$0.08** | **18x** |
| TikTok videos | `clockworks/tiktok-scraper` | `tiktok_scrape` | $3.00 to **$0.17** | $1.70 to **$0.15** | **11x** |
| YouTube videos | `streamers/youtube-scraper` | `youtube_scrape` | $3.00 to **$0.25** | $2.40 to **$0.19** | **11x** |
| LinkedIn jobs | `curious_coder/linkedin-jobs-scraper` | `linkedin_jobs_search` | $1.00 to **$0.055** | $1.00 to **$0.049** | **18x** |
| Facebook comments | `apify/facebook-comments-scraper` | `facebook_comments` | $2.00 to **$0.15** | $1.40 to **$0.12** | **11x** |
| Meta Ad Library ads | `curious_coder/facebook-ads-library-scraper` | `meta_ads_search` | $0.75 to **$0.13** | $0.75 to **$0.10** | **5x** |
| Reddit posts | `automation-lab/reddit-scraper` | `reddit_search` | $1.00 to **$0.07** | $0.60 to **$0.05** | **12x** |
| Amazon products | `junglee/Amazon-crawler` | `amazon_products` | $4.00 to **$0.25** | $3.00 to **$0.19** | **15x** |

USD per 1,000 results, Apify Store list prices checked December 24, 2026. "Cheaper" is the smallest gap over the Free, Starter, Scale and Business plans, rounded down, before start fees and add-ons.

Search public web data with 20 MCP tools. Each call runs one Apify Actor and bills your Apify account per saved result. The server sets a $1 charge cap per call by default.

Ask your client to run `google_maps_search` with `{"query":"coffee shops","location":"Austin, TX","limit":1,"fields":["title","website"]}`. Check `items` for the place and `priceNote` for the estimated charge.

## Local setup

Use Node.js 22 or newer. You can list tools without credentials. To run them, set [APIFY_TOKEN](https://console.apify.com/account/integrations) on the server. Keep tokens out of prompts and shared config files.

The examples use the npm package. For a [source checkout](#development), replace `npx` with `node` and pass the absolute path to `dist/cli.js` as the only argument.

### Claude Desktop, Cursor and Windsurf

Open the client's private MCP configuration. Merge the `preternix` entry into `mcpServers`, replace the placeholder and restart the client.

| Client | Configuration |
| --- | --- |
| Claude Desktop | Settings > Developer > Edit Config |
| Cursor | `~/.cursor/mcp.json` |
| Windsurf | MCP settings > View raw config (`~/.codeium/windsurf/mcp_config.json`) |

```json
{
  "mcpServers": {
    "preternix": {
      "command": "npx",
      "args": ["-y", "@preternix/apify-mcp@1.0.2"],
      "env": { "APIFY_TOKEN": "<YOUR_APIFY_TOKEN>" }
    }
  }
}
```

### OpenAI CLI and IDE

Export `APIFY_TOKEN` before starting the client. Add this entry to your [MCP configuration](https://learn.chatgpt.com/docs/extend/mcp?surface=cli) in `config.toml`. Restart the client and check the connection with `/mcp`.

```toml
[mcp_servers.preternix]
command = "npx"
args = ["-y", "@preternix/apify-mcp@1.0.2"]
env_vars = ["APIFY_TOKEN"]
```

### Claude Code

Start Claude Code from a shell with `APIFY_TOKEN` exported. Register the server once.

```sh
claude mcp add --transport stdio preternix -- npx -y @preternix/apify-mcp@1.0.2
```

## Streamable HTTP

With `APIFY_TOKEN` set, run `npx -y @preternix/apify-mcp@1.0.2 --http`. The endpoint accepts stateless JSON requests at `http://127.0.0.1:3000/mcp`. Set `MCP_HTTP_PORT` to change the port.

For remote clients, use an HTTPS reverse proxy. Set `MCP_HTTP_ALLOWED_HOSTS` to the proxy hostname, including any nonstandard port. Separate multiple hosts with commas. Change `MCP_HTTP_HOST` only if the proxy needs another bind address.

Set a separate random `MCP_HTTP_TOKEN` of at least 32 printable characters without spaces. Clients send `Authorization: Bearer <MCP_HTTP_TOKEN>`. Anyone with that token can spend on the server's Apify account. Keep `APIFY_TOKEN` on the server.

### OpenAI Responses API

Add this [`tools` array](https://developers.openai.com/api/docs/guides/tools-connectors-mcp/) to your request. Replace the example URL with your HTTPS endpoint and supply the MCP token on each request.

```js
const tools = [{
  type: "mcp",
  server_label: "preternix",
  server_url: "https://mcp.example.com/mcp",
  authorization: process.env.MCP_HTTP_TOKEN,
  allowed_tools: ["google_maps_search"],
  require_approval: "always"
}];
```

### n8n agents

Attach an [MCP Client Tool](https://docs.n8n.io/integrations/builtin/cluster-nodes/sub-nodes/n8n-nodes-langchain.toolmcp/) to your AI Agent. Choose Streamable HTTP and enter a URL reachable from the n8n worker. For remote access, use Bearer Auth with `MCP_HTTP_TOKEN`. Enable only the tools the workflow needs.

If the node only offers an SSE endpoint, use the [standalone workflows](#n8n-workflows). In Docker, `127.0.0.1` points to the worker's own container.

## Tools

Use `instagram_reels_search` or `tiktok_search` for topics. Use `instagram_scrape` for posts, profiles and comments, or `tiktok_scrape` for videos from known accounts and links. For YouTube, use `youtube_scrape` for video metadata and `youtube_transcripts` for spoken text. Use `instagram_profiles` for profile details and `instagram_related_profiles` for similar accounts. For comment threads, use `facebook_comments`, `tiktok_comments` or `reddit_comments`. For jobs beyond LinkedIn, use `google_jobs_search` or `job_boards_search`.

Store links use the Preternix account name `deepmine`. Calls use permanent Actor IDs. Prices below are USD per 1,000 results as of December 24, 2026. See [pricing by plan](PRICING.md).

| MCP tool | Apify Store | Price per 1,000 (Free / Business) | Example arguments |
| --- | --- | --- | --- |
| `google_maps_search` | [Google Maps Scraper](https://apify.com/deepmine/google-maps-scraper) | $0.07 / $0.05 | `{"query":"coffee shops","location":"Austin, TX, USA","limit":5}` |
| `google_search` | [Google Search Scraper](https://apify.com/deepmine/google-search-scraper) | $0.18 / $0.12 | `{"query":"best crm for startups","limit":10}` |
| `instagram_reels_search` | [Instagram Reels Search](https://apify.com/deepmine/instagram-reels-search) | $0.65 / $0.49 | `{"query":"home workout","sort":"views","period":"month","limit":10}` |
| `instagram_scrape` | [Instagram Scraper](https://apify.com/deepmine/instagram-scraper) | $0.08 / $0.08 | `{"targets":["nasa"],"type":"posts","limit":5}` |
| `instagram_profiles` | [Instagram Profile Scraper](https://apify.com/deepmine/instagram-profile-scraper) | $0.49 / $0.45 | `{"usernames":["natgeo"],"limit":1}` |
| `instagram_related_profiles` | [Instagram Related Profiles](https://apify.com/deepmine/instagram-related-profiles) | $0.29 / $0.25 | `{"usernames":["lilylifts"],"limit":10}` |
| `tiktok_search` | [TikTok Search API](https://apify.com/deepmine/tiktok-search-api) | $0.15 / $0.12 | `{"query":"specialty coffee","sort":"views","period":"month","limit":10}` |
| `tiktok_scrape` | [TikTok Scraper](https://apify.com/deepmine/tiktok-scraper) | $0.17 / $0.15 | `{"targets":["@duolingo"],"postedAfter":"30 days","limit":5}` |
| `tiktok_comments` | [TikTok Comments Scraper](https://apify.com/deepmine/tiktok-comments-scraper) | $0.15 / $0.10 | `{"urls":["https://www.tiktok.com/@zachking/video/7655004069190192398"],"limit":10}` |
| `youtube_scrape` | [YouTube Scraper](https://apify.com/deepmine/youtube-scraper) | $0.25 / $0.19 | `{"query":"home espresso","sort":"views","limit":5}` |
| `youtube_transcripts` | [YouTube Captions API](https://apify.com/deepmine/youtube-captions-api) | $0.39 / $0.29 | `{"urls":["https://www.youtube.com/watch?v=9bZkp7q19f0"],"language":"en"}` |
| `reddit_search` | [Reddit Scraper](https://apify.com/deepmine/reddit-scraper) | $0.07 / $0.05 | `{"query":"best crm for startups","sort":"top","period":"year","limit":10}` |
| `reddit_comments` | [Reddit Comments Scraper](https://apify.com/deepmine/reddit-comments-scraper) | $0.15 / $0.12 | `{"urls":["https://www.reddit.com/r/technology/comments/1y9zj1m/that_era_is_behind_us_a_top_microsoft_exec_admits/"],"sort":"top","limit":10}` |
| `subreddit_posts` | [Subreddit Scraper](https://apify.com/deepmine/subreddit-scraper) | $0.07 / $0.05 | `{"subreddits":["r/startups"],"sort":"top","period":"week","limit":10}` |
| `linkedin_jobs_search` | [LinkedIn Jobs Search](https://apify.com/deepmine/linkedin-jobs-search) | $0.055 / $0.049 | `{"query":"data engineer","location":"United States","workplace":"remote","limit":10}` |
| `google_jobs_search` | [Google Jobs Scraper](https://apify.com/deepmine/google-jobs-scraper) | $0.25 / $0.19 | `{"query":"data analyst","location":"Austin, TX","limit":10}` |
| `job_boards_search` | [All-in-One Job Board Scraper](https://apify.com/deepmine/all-in-one-job-board-scraper) | $0.19 / $0.15 | `{"query":"product manager","boards":"major","remoteOnly":true,"limit":10}` |
| `meta_ads_search` | [Meta Ad Library Scraper](https://apify.com/deepmine/meta-ad-library) | $0.13 / $0.10 | `{"advertiser":"Glossier","country":"US","limit":5}` |
| `facebook_comments` | [Facebook Comments Scraper](https://apify.com/deepmine/facebook-comments-scraper) | $0.15 / $0.12 | `{"urls":["https://www.facebook.com/humansofnewyork/posts/pfbid0318QNw3ZPiGiR8HrMaYaGontt6eGV9NrWVLZR4UiPpWnabgQa9BYYrz2KNGfx2fabl"],"limit":10}` |
| `amazon_products` | [Amazon Scraper](https://apify.com/deepmine/amazon-scraper) | $0.25 / $0.19 | `{"query":"wireless earbuds","limit":5}` |

## Inputs

| Tool | Supply at least one |
| --- | --- |
| YouTube videos and transcripts | `query` or `urls` |
| Reddit | `query` or `subreddit`. Combine them to search within a community. |
| LinkedIn jobs | `query` or `location` |
| Jobs on 12 boards | `query` or `location` |
| Meta ads | `query` or `advertiser` |
| Amazon | `query`, `urls` or `asins` |

For Instagram and TikTok, searches require `query` and account lookups require `targets`. Instagram comments need post or Reel URLs. Both Google tools and `google_jobs_search` require `query`. The Instagram profile tools require `usernames`, `subreddit_posts` requires `subreddits`, and the comment tools require `urls`.

| Shared option | Effect |
| --- | --- |
| `limit` | Up to 100 results, default 10. YouTube transcripts allow 25, default 5. For TikTok lookups, YouTube, Meta ads, Amazon, comment tools, related profiles and subreddit lists, allow at least one result per source. |
| `fields` | Select up to 40 top-level Actor columns, each up to 128 characters. An empty list uses the defaults. |
| `includeRaw` | Keep untrimmed values, including empty ones. Returns all columns unless you set `fields`. The response size limit still applies. |
| `extraInput` | Pass native Actor options such as `{"maxReviews":5}` for Google Maps. The server checks the Actor schema and rejects overrides of tool arguments. |

Use `period` for a preset window or `postedAfter` for a date or age such as `2026-01-31` or `7 days`. Each tool lists its supported filters and sort orders.

## Results

A successful call returns the same object in `structuredContent` and as JSON in `content[0].text`. A sample response to the first call follows.

```json
{
  "actor": "deepmine/google-maps-scraper",
  "priceNote": "Estimated $0.00007 on Free. Per 1,000 places, Free costs $0.07 and Business costs $0.05. $1 charge cap per call.",
  "count": 1,
  "truncated": false,
  "fields": ["title", "website"],
  "items": [{ "title": "Example Coffee", "website": "https://example.com" }]
}
```

- Read `count` as the number of rows shown. A successful search can return zero. Errors set `isError` to `true` and explain the problem in `content[0].text`.
- Check `truncated` and `hint` before retrying. A stopped run can return partial, billable results. The estimate uses all saved rows when Apify reports the total.
- Compact rows omit empty values and keep up to 10 list entries and 400 characters for most text. YouTube transcripts keep up to 15,000 characters each, sharing 75,000 per call.
- The 4 MiB response limit covers both copies. If it cuts a response, `datasetUrl` links to the stopped run or the Actor's latest run on your account. Check the run before downloading. Use your Apify credentials privately.

## Cost and timeout

Each call uses the Actor's `latest` build with 512 MB of memory. CLI flags override environment variables.

| Setting | Flag | Range |
| --- | --- | --- |
| `APIFY_MAX_CHARGE_USD` | `--max-charge-usd` | Default $1, from $0.01 to $100 |
| `APIFY_TIMEOUT_SECONDS` | `--timeout-seconds` | Default 50 seconds, from 1 to 240 |

The server checks the requested limit at the saved Free rate before starting. Apify enforces the charge cap. Extra Actor options can affect how many rows are saved. Set the client timeout at least five seconds above the Actor timeout. If a request times out, check Apify Console before starting another run.

## Apify hosted MCP

For other Actors, add a separate remote MCP server and sign in with Apify. The hosted server uses native Actor inputs and its own limits. The local tool names, field selection and spend cap apply only to this package.

| Public data | Hosted MCP server URL |
| --- | --- |
| Google Maps reviews and YouTube comments | `https://mcp.apify.com?tools=deepmine/google-maps-reviews-scraper,deepmine/youtube-comments-scraper` |
| OnlyFans creator search and public profile details | `https://mcp.apify.com?tools=deepmine/onlyfans-search,deepmine/onlyfans-profile-scraper-pro` |

To load a single Actor, keep just its `deepmine/...` name after `?tools=`. The OnlyFans Actors cover public information only. They do not access subscriber content.

## n8n workflows

These workflows call Apify directly. Import a JSON file in n8n, edit **Run Settings** and attach an **HTTP Header Auth** credential to each Apify node. Use `Authorization` as the header name and `Bearer <YOUR_APIFY_TOKEN>` as the value. Connect the destination and run the Manual Trigger.

| Template | Result |
| --- | --- |
| [Google Maps to Verified Emails](n8n-workflows/google-maps-to-verified-emails.json) | Find places with websites, extract public emails, and append results marked `valid` to Google Sheets. |
| [Shopify Store Lead Enrichment](n8n-workflows/shopify-store-lead-enrichment.json) | Discover storefronts, extract public emails, and return verification results in the final node. |
| [LinkedIn Jobs Market Monitor](n8n-workflows/linkedin-jobs-market-monitor.json) | Send a digest of recent job listings to Slack. |
| [TikTok and YouTube Trend Tracker](n8n-workflows/tiktok-youtube-trend-tracker.json) | Append recent videos and view counts from both platforms to Google Sheets. |
| [Reddit Brand Mention Monitor](n8n-workflows/reddit-brand-mention-monitor.json) | Send a digest of recent matching posts to Slack. |

Each workflow deduplicates within a run. For scheduled runs, store previously seen IDs across executions. Email checks can return `unknown` and never send mail.

## Development

Run `npm ci`, `npm run build` and `npm test`. Measure the local catalog over stdio without credentials.

```sh
node scripts/measure_tools_list.mjs node dist/cli.js
```

The serialized `tools/list` result is 21,773 bytes. The catalog in `src/catalog.ts` maps inputs and default fields to the Actor contracts in `src/actors.json`. Run `npm run verify:live` to compare the snapshot with the public Apify API. After reviewing changes, refresh with `npm run update:contracts`, check the diff and rerun the tests.

To exercise the n8n workflows with fixtures, run `node scripts/smoke-n8n.mjs /path/to/n8n` with n8n 2.49 or newer.

For help, high-volume or enterprise use, email enterprise@preternix.com or visit [preternix.com](https://preternix.com).

[Preternix](https://preternix.com). Web data infrastructure and applied compute systems.

[Report a bug](https://github.com/Preternix/preternix-mcp-server/issues) · [MIT license](LICENSE)
