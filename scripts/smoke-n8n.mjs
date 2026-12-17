import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { mkdir, mkdtemp, readFile, readdir, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';
import { Ajv } from 'ajv';
import actors from '../src/actors.json' with { type: 'json' };

const usage = `Usage: node scripts/smoke-n8n.mjs /path/to/n8n
       node scripts/smoke-n8n.mjs --dry-run
Runs every n8n template in a fresh local n8n workspace against fixture data. --dry-run checks that each
template's Apify steps name an Actor in src/actors.json and have fixture data, without starting n8n.`;
const cli = process.argv[2];
if (cli === '--help' || cli === '-h') {
  console.log(usage);
  process.exit(0);
}
if (!cli) {
  console.error(usage);
  process.exit(2);
}
const dryRun = cli === '--dry-run';
const run = promisify(execFile);
const workflows = new URL('../n8n-workflows/', import.meta.url);
const n8n = (...args) => run(process.execPath, [resolve(cli), ...args], {
  timeout: 60_000, maxBuffer: 4 * 1024 * 1024,
  env: {
    PATH: process.env.PATH, HOME: homedir(), N8N_USER_FOLDER: scratch,
    N8N_DIAGNOSTICS_ENABLED: 'false', N8N_VERSION_NOTIFICATIONS_ENABLED: 'false', N8N_SSRF_PROTECTION_ENABLED: 'false',
  },
});

const fixture = {
  'google-maps-scraper': [{ title: 'Test Cafe', website: 'https://example.com', placeId: 'test-place' }],
  'shopify-store-leads': [{ name: 'Test Shop', url: 'https://example.com', domain: 'example.com' }],
  'website-contact-scraper': [{ input: 'https://example.com', emails: ['contact@example.com'] }],
  'email-verifier': [{ normalizedEmail: 'contact@example.com', status: 'valid', score: 100 }],
  'linkedin-jobs-search': [{ title: 'Test Job', jobUrl: 'https://www.linkedin.com/jobs/view/42' }],
  'tiktok-scraper': [{ videoId: '42', caption: 'Test TikTok', url: 'https://www.tiktok.com/@test/video/42', plays: 12 }],
  'youtube-scraper': [{ id: '42', title: 'Test YouTube', url: 'https://www.youtube.com/watch?v=42', viewCount: 24 }],
  'reddit-posts-scraper': [{ dataType: 'post', title: 'Test Reddit', url: 'https://www.reddit.com/r/n8n/comments/42/test/' }],
};
const expected = {
  'google-maps-to-verified-emails.json': /contact@example\.com/,
  'shopify-store-lead-enrichment.json': /Test Shop/,
  'linkedin-jobs-market-monitor.json': /Test Job/,
  'tiktok-youtube-trend-tracker.json': /Test TikTok[\s\S]*Test YouTube/,
  'reddit-brand-mention-monitor.json': /Test Reddit/,
};
const ajv = new Ajv({ strict: true, allowUnionTypes: true });
const validators = new Map(Object.entries(actors).map(([id, actor]) => [id, ajv.compile(actor.inputSchema)]));
const files = (await readdir(workflows)).filter((name) => name.endsWith('.json'));
// Templates call Actors by ID; fixtures and validators are keyed by Store slug.
const slugById = new Map(Object.entries(actors).map(([name, actor]) => [actor.id, name.split('/')[1]]));
const actorSlug = (url) => slugById.get(new URL(url).pathname.split('/')[3]);
for (const file of files) {
  assert.ok(expected[file], `${file}: no expected output pattern`);
  const workflow = JSON.parse(await readFile(new URL(file, workflows), 'utf8'));
  for (const node of workflow.nodes.filter((entry) => entry.type === 'n8n-nodes-base.httpRequest')) {
    const slug = actorSlug(node.parameters.url);
    assert.ok(validators.has(`deepmine/${slug}`), `${file}: deepmine/${slug} is not in src/actors.json`);
    assert.ok(fixture[slug], `${file}: no fixture rows for deepmine/${slug}`);
  }
}
if (dryRun) {
  console.log(`${files.length} n8n workflows reference ${validators.size} Actors in src/actors.json with fixtures for every Apify step.`);
  process.exit(0);
}
const cache = join(homedir(), '.cache');
await mkdir(cache, { recursive: true });
const scratch = await mkdtemp(join(cache, 'preternix-n8n-smoke-'));
const mock = createServer(async (req, res) => {
  try {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const [slug] = req.url.slice(1).split('?');
    assert.equal(req.method, 'POST');
    assert.ok(validators.get(`deepmine/${slug}`)(JSON.parse(Buffer.concat(chunks).toString())));
    res.writeHead(200, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify(fixture[slug]));
  } catch {
    res.writeHead(400);
    res.end();
  }
});
mock.listen(0, '127.0.0.1');
await once(mock, 'listening');

try {
  const ids = {};
  for (const file of files) {
    const workflow = JSON.parse(await readFile(new URL(file, workflows), 'utf8'));
    workflow.id = ids[file] = createHash('sha256').update(`preternix-fixture:${file}`).digest('hex').slice(0, 16);
    for (const node of workflow.nodes) {
      if (node.type === 'n8n-nodes-base.httpRequest') {
        const slug = actorSlug(node.parameters.url);
        node.parameters.url = `http://127.0.0.1:${mock.address().port}/${slug}`;
        node.parameters.authentication = 'none';
      } else if (['n8n-nodes-base.slack', 'n8n-nodes-base.googleSheets'].includes(node.type)) {
        Object.assign(node, { type: 'n8n-nodes-base.noOp', typeVersion: 1, parameters: {} });
      }
    }
    const path = join(scratch, file);
    await writeFile(path, JSON.stringify(workflow));
  }
  await n8n('import:workflow', '--separate', `--input=${scratch}`);
  for (const [file, id] of Object.entries(ids)) {
    const { stdout, stderr } = await n8n('execute', '--rawOutput', `--id=${id}`);
    const output = stdout.match(/^\{[\s\S]*?^\}\s*$/m)?.[0] ?? stdout.match(/^\{.*\}\s*$/m)?.[0];
    assert.ok(output, `${file}: no output from n8n\n${(stdout + stderr).trim().slice(-800)}`);
    const result = JSON.parse(output).data.resultData;
    assert.equal(result.error, undefined, `${file}: n8n returned a workflow error`);
    const items = result.runData[result.lastNodeExecuted].at(-1).data.main[0];
    assert.ok(items.length, `${file}: no items reached the final node`);
    assert.match(JSON.stringify(items), expected[file], file);
    console.log(`${file}: executed against local fixtures`);
  }
} finally {
  mock.close();
}
