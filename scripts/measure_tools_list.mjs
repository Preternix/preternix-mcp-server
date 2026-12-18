#!/usr/bin/env node
// Measure what an MCP server's tools/list costs your context window, per tool and in total.
//
//   npm install @modelcontextprotocol/sdk
//   node measure_tools_list.mjs                                   # the published Preternix server via npx
//   node measure_tools_list.mjs node /path/to/dist/cli.js         # a local checkout
//   node measure_tools_list.mjs npx -y <any-other-mcp-server>     # compare any stdio server
//   node measure_tools_list.mjs --json node dist/cli.js           # the same numbers as JSON
//
// Bytes are Buffer.byteLength(JSON.stringify({ tools })) of the tools/list result as the MCP SDK client
// receives it over stdio, all pages joined. Token figures are bytes / 4, a rough estimate. Count with your
// model provider's token counter for exact numbers.
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

const DEFAULT_SERVER = ['npx', '-y', '@preternix/apify-mcp@1.0.1'];
const TIMEOUT_MS = 120_000;

const argv = process.argv.slice(2);
const json = argv[0] === '--json';
if (json) argv.shift();
if (argv[0] === '--help' || argv[0] === '-h') {
  console.log('Usage: node measure_tools_list.mjs [--json] [<command> [args...]]');
  console.log(`Without a command it measures: ${DEFAULT_SERVER.join(' ')}`);
  process.exit(0);
}
const [command, ...args] = argv.length > 0 ? argv : DEFAULT_SERVER;

// Listing tools needs no secrets. Pass PATH only, so no tokens reach the child process.
const transport = new StdioClientTransport({ command, args, env: { PATH: process.env.PATH ?? '' }, stderr: 'ignore' });
const client = new Client({ name: 'tools-list-size', version: '1.0.0' });
const timer = setTimeout(() => {
  console.error(`No tools/list answer within ${TIMEOUT_MS / 1000} s from: ${[command, ...args].join(' ')}`);
  process.exit(1);
}, TIMEOUT_MS);

const tools = [];
try {
  await client.connect(transport);
  let cursor;
  do {
    const page = await client.listTools(cursor ? { cursor } : {});
    tools.push(...page.tools);
    cursor = page.nextCursor;
  } while (cursor);
} catch (error) {
  console.error(`Could not list tools from: ${[command, ...args].join(' ')}\n${error instanceof Error ? error.message : error}`);
  process.exitCode = 1;
} finally {
  clearTimeout(timer);
  await client.close().catch(() => {});
}
if (process.exitCode) process.exit();

const bytes = (value) => Buffer.byteLength(JSON.stringify(value));
const params = (tool) => Object.keys(tool.inputSchema?.properties ?? {}).length;
const total = bytes({ tools });
const parameters = tools.reduce((sum, tool) => sum + params(tool), 0);
const perTool = tools
  .map((tool) => ({ name: tool.name, bytes: bytes(tool), params: params(tool) }))
  .sort((a, b) => b.bytes - a.bytes || a.name.localeCompare(b.name));

if (json) {
  console.log(JSON.stringify({ server: [command, ...args], tools: tools.length, parameters, bytes: total, approxTokens: Math.round(total / 4), perTool }, null, 2));
} else {
  console.log(`${tools.length} tools, ${parameters} parameters, ${total.toLocaleString('en-US')} bytes, about ${Math.round(total / 4).toLocaleString('en-US')} tokens\n`);
  for (const tool of perTool) {
    console.log(`${tool.name.padEnd(28)} ${String(tool.bytes).padStart(7)} bytes  ${String(tool.params).padStart(3)} params`);
  }
}
