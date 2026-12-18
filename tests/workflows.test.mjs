import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFile, readdir } from 'node:fs/promises';
import { test } from 'node:test';
import { runInNewContext } from 'node:vm';
import { Ajv } from 'ajv';
import actors from '../src/actors.json' with { type: 'json' };

const dir = new URL('../n8n-workflows/', import.meta.url);
const names = ['google-maps-to-verified-emails', 'shopify-store-lead-enrichment', 'linkedin-jobs-market-monitor', 'tiktok-youtube-trend-tracker', 'reddit-brand-mention-monitor'];
const workflows = Object.fromEntries(await Promise.all(names.map(async (file) => [file, JSON.parse(await readFile(new URL(`${file}.json`, dir), 'utf8'))])));
const settings = (flow) => JSON.parse(node(flow, 'Run Settings').parameters.jsonOutput);
function node(flow, name) {
  const result = flow.nodes.find((entry) => entry.name === name);
  assert.ok(result, name);
  return result;
}
function runCode(flow, name, input, references = {}) {
  const js = node(flow, name).parameters.jsCode;
  const first = (json) => ({ first: () => ({ json }) });
  const output = runInNewContext(`(function() { ${js}\n})()`, { $input: first(input), $: (name) => first(references[name]) });
  return JSON.parse(JSON.stringify(output)).map((entry) => entry.json);
}

test('five inactive n8n workflows have complete graphs and valid Apify requests', async () => {
  assert.deepEqual((await readdir(dir)).filter((x) => x.endsWith('.json')).sort(), names.map((n) => `${n}.json`).sort());
  const ajv = new Ajv({ strict: true, allowUnionTypes: true });
  const slugs = new Map(Object.values(actors).map((actor) => [actor.id, ajv.compile(actor.inputSchema)]));
  const all = [];
  for (const flow of Object.values(workflows)) {
    assert.equal(flow.active, false);
    assert.equal(flow.settings.executionOrder, 'v1');
    assert.equal(new Set(flow.nodes.map((n) => n.id)).size, flow.nodes.length);
    assert.ok(flow.nodes.every((n) => n.credentials === undefined));
    const seen = new Set();
    const walk = (name) => {
      if (seen.has(name)) return;
      seen.add(name);
      for (const link of flow.connections[name]?.main.flat() ?? []) walk(node(flow, link.node).name);
    };
    walk('Manual Trigger');
    assert.equal(seen.size, flow.nodes.length);
    for (const entry of flow.nodes.filter((n) => n.type === 'n8n-nodes-base.httpRequest')) {
      const params = entry.parameters;
      const url = new URL(params.url);
      assert.equal(url.origin, 'https://api.apify.com');
      const slug = url.pathname.match(/^\/v2\/acts\/([^/]+)\/run-sync-get-dataset-items$/)?.[1];
      all.push(slug);
      assert.ok(slugs.has(slug));
      assert.equal(url.searchParams.get('memory'), '512');
      assert.equal(url.searchParams.get('maxTotalChargeUsd'), '1');
      assert.equal(url.searchParams.get('token'), null);
      assert.equal(params.method, 'POST');
      assert.equal(params.authentication, 'genericCredentialType');
      assert.equal(params.genericAuthType, 'httpHeaderAuth');
      assert.equal(params.options.response.response.fullResponse, true);
      assert.equal(params.options.redirect.redirect.followRedirects, false);
      const $json = { ...settings(flow), startUrls: ['https://example.com'], emails: ['hello@example.com'] };
      const body = JSON.parse(runInNewContext(params.jsonBody.slice(3, -2).trim(), { $json }));
      assert.ok(slugs.get(slug)(body), entry.name);
    }
  }
  assert.equal(all.length, 10);
  assert.equal(new Set(all).size, 8);
});

for (const [file, input, expected, sink] of [
  ['google-maps-to-verified-emails', { title: 'Cafe', placeId: 'place1', website: 'https://www.example.com/' }, 'business', 'Cafe'],
  ['shopify-store-lead-enrichment', { name: 'Coffee Shop', url: 'https://www.example.com/', domain: 'example.com' }, 'store', 'Coffee Shop'],
]) {
  test(`${file} preserves business context and handles empty and duplicate contacts`, () => {
    const flow = workflows[file];
    assert.deepEqual(runCode(flow, 'Collect Websites', { body: [] }), []);
    const [sites] = runCode(flow, 'Collect Websites', { body: [input, input] });
    assert.deepEqual(sites.startUrls, ['https://www.example.com/']);
    assert.deepEqual(runCode(flow, 'Collect Emails', { body: [{ domain: 'elsewhere.example', emails: ['hi@example.com'] }] }, { 'Collect Websites': sites }), []);
    const [emails] = runCode(flow, 'Collect Emails', { body: [
      { domain: 'example.com', emails: ['Hi@example.com', 'hi@example.com', 'unknown@example.com'] },
    ] }, { 'Collect Websites': sites });
    assert.deepEqual(emails.emails, ['hi@example.com', 'unknown@example.com']);
    const joined = runCode(flow, 'Join Verification Results', { body: [
      { normalizedEmail: 'hi@example.com', status: 'valid', score: 100 },
      { email: 'unknown@example.com', status: 'unknown', score: 0 },
    ] }, { 'Collect Emails': emails });
    assert.equal(joined[0][expected], sink);
    assert.equal(joined[0].email, 'hi@example.com');
    if (expected === 'business') {
      assert.equal(joined.length, 1);
      assert.equal(joined[0].placeId, 'place1');
      assert.equal(node(flow, 'Append to Google Sheets').parameters.options.cellFormat, 'RAW');
    } else {
      assert.equal(joined.length, 2);
      assert.equal(joined[1].status, 'unknown');
      assert.equal(joined[1].score, 0);
    }
  });
}

test('trends merge both Actor datasets and retain rows if one side is empty', () => {
  const flow = workflows['tiktok-youtube-trend-tracker'];
  const tiktok = { videoId: '1', url: 'https://www.tiktok.com/@coffee/video/1', caption: 'TikTok clip', plays: 3 };
  const youtube = { id: '1', url: 'https://www.youtube.com/watch?v=1', title: 'YouTube clip', viewCount: 0 };
  const result = runCode(flow, 'Normalize Trends', {}, { 'Search TikTok': { body: [tiktok, tiktok] }, 'Search YouTube': { body: [youtube] } });
  assert.deepEqual(result.map((row) => [row.platform, row.title, row.views]), [['TikTok', 'TikTok clip', 3], ['YouTube', 'YouTube clip', 0]]);
  assert.deepEqual(runCode(flow, 'Normalize Trends', {}, { 'Search TikTok': { body: [] }, 'Search YouTube': { body: [youtube] } }), [result[1]]);
  assert.equal(node(flow, 'Append to Google Sheets').parameters.options.cellFormat, 'RAW');
});

test('Slack digests deduplicate results, escape mentions, and skip unrelated rows', () => {
  const linkedin = workflows['linkedin-jobs-market-monitor'];
  const job = { title: 'Data engineer <!channel>', company: 'Example', jobUrl: 'https://www.linkedin.com/jobs/view/123' };
  const [digest] = runCode(linkedin, 'Format Slack Digest', { body: [job, job, { ...job, jobUrl: 'https://linkedin.com.example/jobs/view/123' }] });
  assert.match(digest.text, /Data engineer &lt;!channel&gt; · Example/);
  assert.equal(digest.text.split('\n').length, 2);
  assert.equal(node(linkedin, 'Send to Slack').parameters.text, '={{ $json.text }}');
  const reddit = workflows['reddit-brand-mention-monitor'];
  const post = { dataType: 'post', title: 'n8n post', communityName: 'n8n', url: 'https://www.reddit.com/r/n8n/comments/1/post/' };
  assert.deepEqual(runCode(reddit, 'Format Slack Digest', { body: [{ ...post, dataType: 'comment' }] }), []);
  assert.match(runCode(reddit, 'Format Slack Digest', { body: [post] })[0].text, /n8n post · n8n/);
});

test('repo workflow scripts load src/actors.json and the committed templates match the generator', () => {
  const script = (name, ...args) => spawnSync(process.execPath, [new URL(`../scripts/${name}`, import.meta.url).pathname, ...args], { encoding: 'utf8', env: {} });
  const generated = script('generate-workflows.mjs', '--check');
  assert.equal(generated.status, 0, generated.stderr);
  assert.match(generated.stdout, /5 n8n workflows match src\/actors\.json/);
  const help = script('smoke-n8n.mjs', '--help');
  assert.equal(help.status, 0, help.stderr);
  assert.match(help.stdout, /^Usage: node scripts\/smoke-n8n\.mjs/);
  const dry = script('smoke-n8n.mjs', '--dry-run');
  assert.equal(dry.status, 0, dry.stderr);
  assert.match(dry.stdout, /5 n8n workflows reference 24 Actors/);
});
