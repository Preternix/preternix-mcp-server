#!/usr/bin/env node
import { parseArgs } from 'node:util';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { createHttpApp } from './http.js';
import { createServer } from './server.js';

class ConfigError extends Error {}

const usage = 'Usage: preternix-apify-mcp [options]';
const help = `${usage}

Starts an MCP server over stdio. Set APIFY_TOKEN to run tools.
Listing tools needs no token. Each run bills your Apify account.

  --http                       Serve Streamable HTTP at http://127.0.0.1:3000/mcp
  --max-charge-usd <usd>       Spend cap per call, $0.01 to $100 (default $1)
  --timeout-seconds <seconds>  Actor timeout, 1 to 240 seconds (default 50)
  -h, --help                   Show this help

Flags override APIFY_MAX_CHARGE_USD and APIFY_TIMEOUT_SECONDS.
MCP_HTTP_HOST and MCP_HTTP_PORT set the listening address.
For remote access, use HTTPS and a separate MCP_HTTP_TOKEN (32+ characters).
List proxy hosts in MCP_HTTP_ALLOWED_HOSTS, separated by commas.`;

function numberSetting(name: string, fallback: number, min: number, max: number, integer = true, flag?: [string, string | undefined]): number {
  const [flagName, flagValue] = flag ?? [];
  const source = flagValue === undefined ? name : flagName;
  const text = flagValue ?? process.env[name];
  if (text === undefined) return fallback;
  const number = /^(?:\d+)(?:\.\d+)?$/.test(text) ? Number(text) : NaN;
  if (!Number.isFinite(number) || number < min || number > max || (integer && !Number.isInteger(number))) {
    throw new ConfigError(`${source} must be ${integer ? 'a whole number' : 'a number'} from ${min} to ${max}.`);
  }
  return number;
}

async function main() {
  let args;
  try {
    args = parseArgs({ options: {
      http: { type: 'boolean' }, help: { type: 'boolean', short: 'h' },
      'max-charge-usd': { type: 'string' }, 'timeout-seconds': { type: 'string' },
    } });
  } catch {
    throw new ConfigError(`${usage}\nInvalid arguments. Run preternix-apify-mcp --help for options.`);
  }
  if (args.values.help) {
    console.log(help);
    return;
  }
  // Without a token the server still lists its tools; each call then explains how to add one.
  const token = process.env.APIFY_TOKEN?.trim() || undefined;
  if (token && /\s/.test(token)) throw new ConfigError('APIFY_TOKEN must be a single Apify API token with no spaces.');
  const apify = {
    token,
    timeoutSecs: numberSetting('APIFY_TIMEOUT_SECONDS', 50, 1, 240, true, ['--timeout-seconds', args.values['timeout-seconds']]),
    maxTotalChargeUsd: numberSetting('APIFY_MAX_CHARGE_USD', 1, 0.01, 100, false, ['--max-charge-usd', args.values['max-charge-usd']]),
  };
  if (!args.values.http) {
    await createServer(apify).connect(new StdioServerTransport());
    return;
  }
  const host = process.env.MCP_HTTP_HOST ?? '127.0.0.1';
  const port = numberSetting('MCP_HTTP_PORT', 3000, 1, 65535);
  const httpToken = process.env.MCP_HTTP_TOKEN?.trim();
  const extra = process.env.MCP_HTTP_ALLOWED_HOSTS?.split(',').map((value) => value.trim()).filter(Boolean) ?? [];
  if (httpToken && (httpToken.length < 32 || !/^[!-~]+$/.test(httpToken))) throw new ConfigError('MCP_HTTP_TOKEN must contain at least 32 printable characters with no spaces.');
  if (httpToken && httpToken === token) throw new ConfigError('MCP_HTTP_TOKEN must be different from APIFY_TOKEN.');
  if ((!['127.0.0.1', '::1'].includes(host) || extra.length > 0) && !httpToken) {
    throw new ConfigError('Set MCP_HTTP_TOKEN before allowing non-local HTTP access.');
  }
  const http = createHttpApp(apify, { allowedHosts: extra, ...(httpToken ? { token: httpToken } : {}) });
  http.on('error', () => {
    console.error('Preternix MCP could not bind the HTTP server. Check MCP_HTTP_HOST and MCP_HTTP_PORT.');
    process.exitCode = 1;
  });
  http.listen(port, host, () => console.error(`Preternix MCP is listening on port ${port} at /mcp.`));
}

main().catch((error: unknown) => {
  console.error(error instanceof ConfigError ? error.message : 'Preternix MCP could not start.');
  process.exitCode = 1;
});
