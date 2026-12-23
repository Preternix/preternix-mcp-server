# Installing Preternix Apify MCP

Instructions for an AI agent (such as Cline) installing this MCP server for a user.

## What the user needs

1. Node.js 22 or newer. Check with `node --version`.
2. An Apify API token. The user copies it from Apify Console, under Settings, then API and Integrations (https://console.apify.com/account/integrations). Ask the user to paste it into the settings file themselves. Do not ask them to paste it into the chat, and never print it back.

Tool calls bill the user's Apify account per result ($0.055 to $0.65 per 1,000 on the Free plan). Tell the user this before finishing setup.

## Add the server

Add this entry to the `mcpServers` object of the MCP settings file. Keep any servers that are already there.

```json
{
  "mcpServers": {
    "preternix": {
      "command": "npx",
      "args": ["-y", "@preternix/apify-mcp@1.0.2"],
      "env": {
        "APIFY_TOKEN": "<YOUR_APIFY_TOKEN>",
        "APIFY_MAX_CHARGE_USD": "0.25"
      },
      "disabled": false,
      "autoApprove": []
    }
  }
}
```

Leave `autoApprove` empty unless the user asks otherwise, so each paid call needs approval.

## Optional settings

| Variable | Default | Meaning |
|---|---|---|
| `APIFY_MAX_CHARGE_USD` | `1` | Per-call spend cap, 0.01 to 100. Calls that could cost more are refused before they start. |
| `APIFY_TIMEOUT_SECONDS` | `50` | Actor run timeout, 1 to 240. |

## Check that it works

1. Reload MCP servers. The server should list 20 tools, starting with `google_maps_search` and `google_search`.
2. Without a token, the tools still list; a call returns a message that explains where to add the token. That is expected.
3. With the token in place, run a cheap call: `google_maps_search` with `{"query": "coffee shops", "location": "Austin, TX", "limit": 3}`. It costs about $0.0002 and returns three places with address, phone and website.

## Troubleshooting

- `npx` not found: install Node.js 22 or newer, then reload.
- "Apify rejected APIFY_TOKEN": the token was copied with extra characters, or it was revoked. Create a new one in Apify Console.
- "This Apify token cannot run the Actor": the token has limited permissions or the plan blocks the run. Use a token that can run Actors.
- A call timed out: the Apify run may still be finishing. Check the run in Apify Console before calling again, or raise `APIFY_TIMEOUT_SECONDS`.
