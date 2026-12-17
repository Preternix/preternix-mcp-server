import { createHash, timingSafeEqual } from 'node:crypto';
import { createServer as createHttpServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { StreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/streamableHttp.js';
import { type ApifyOptions } from './apify.js';
import { createServer } from './server.js';

interface HttpOptions {
  allowedHosts: string[];
  token?: string;
}

function respond(res: ServerResponse, status: number, message: string) {
  res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify({ jsonrpc: '2.0', error: { code: -32000, message }, id: null }));
}

function digest(value: string) {
  return createHash('sha256').update(value).digest();
}

function requestIsAllowed(req: IncomingMessage, allowedHosts: Set<string>) {
  const port = req.socket.localPort;
  const localHosts = [`localhost:${port}`, `127.0.0.1:${port}`, `[::1]:${port}`];
  const isAllowed = (host: string) => allowedHosts.has(host.toLowerCase()) || localHosts.includes(host.toLowerCase());
  if (!req.headers.host || !isAllowed(req.headers.host)) return false;
  const origin = req.headers.origin;
  if (origin === undefined) return true;
  try {
    const url = new URL(origin);
    return url.origin === origin && (url.protocol === 'https:' || url.protocol === 'http:') && isAllowed(url.host);
  } catch {
    return false;
  }
}

export function createHttpApp(apify: ApifyOptions, options: HttpOptions) {
  const allowed = new Set(options.allowedHosts.map((host) => host.toLowerCase()));
  const auth = options.token ? digest(`Bearer ${options.token}`) : undefined;

  const http = createHttpServer(async (req, res) => {
    if (!requestIsAllowed(req, allowed)) return respond(res, 403, 'Host or Origin is not allowed. Check MCP_HTTP_ALLOWED_HOSTS.');
    if (req.url !== '/mcp') return respond(res, 404, 'The MCP endpoint is /mcp.');
    if (auth && !timingSafeEqual(auth, digest(req.headers.authorization ?? ''))) {
      res.setHeader('WWW-Authenticate', 'Bearer');
      return respond(res, 401, 'Send MCP_HTTP_TOKEN as a Bearer token in the Authorization header.');
    }
    if (req.method !== 'POST') {
      res.setHeader('Allow', 'POST');
      return respond(res, 405, 'This stateless MCP endpoint accepts POST requests.');
    }

    const transport = new StreamableHTTPServerTransport({ enableJsonResponse: true });
    const server = createServer(apify);
    res.once('close', () => { void server.close().catch(() => {}); });
    try {
      await server.connect(transport);
      await transport.handleRequest(req, res);
    } catch {
      if (!res.headersSent) respond(res, 500, 'Could not handle the MCP request.');
      else if (!res.writableEnded) res.end();
    }
  });
  return http;
}
