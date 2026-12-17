import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import { test } from 'node:test';
import { tools } from '../dist/catalog.js';
import { pages, renderAll, sitemapUrls } from '../scripts/site-ai-pack.mjs';
import snapshot from '../scripts/site-ai-pack-snapshot.json' with { type: 'json' };

const pack = new URL('../site-ai-pack/', import.meta.url);
const read = (path) => readFileSync(new URL(path, pack), 'utf8');
const files = (dir = pack, prefix = '') => readdirSync(dir).flatMap((name) => {
  const url = new URL(name, dir);
  return statSync(url).isDirectory() ? files(new URL(`${name}/`, dir), `${prefix}${name}/`) : [`${prefix}${name}`];
});
const visible = (html) => html.replace(/<style>[\s\S]*?<\/style>/g, '').replace(/<[^>]+>/g, ' ');
const verifiedOn = new Date(`${snapshot.verifiedAt}T00:00:00Z`).toLocaleDateString('en-US', { timeZone: 'UTC', month: 'long', day: 'numeric', year: 'numeric' });
const jsonLd = (html) => [...html.matchAll(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/g)].map((m) => JSON.parse(m[1]));

test('site-ai-pack is exactly the offline render of the saved Store snapshot plus the deploy checklist', () => {
  const rendered = renderAll(snapshot);
  assert.deepEqual(files().sort(), [...Object.keys(rendered), 'DEPLOY_CHECKLIST.md'].sort());
  for (const [path, text] of Object.entries(rendered)) assert.equal(read(path), text, `${path}: run npm run site:build`);
});

test('customer-facing copy has no dashes, no bare DeepMine brand and no internal jargon', () => {
  const docs = [
    ...files().map((path) => [`site-ai-pack/${path}`, path.endsWith('.html') ? visible(read(path)) : read(path)]),
    ...['README.md', 'PRICING.md', 'RELEASING.md'].map((path) => [path, readFileSync(new URL(`../${path}`, import.meta.url), 'utf8')]),
  ];
  for (const [path, text] of docs) {
    assert.doesNotMatch(text, /[\u2013\u2014]/, `${path}: en or em dash`);
    assert.doesNotMatch(text, /DeepMine(?!-Research)/, `${path}: bare DeepMine`);
    assert.doesNotMatch(text, /\b(?:myceli(?:um|a)|rust|found(?:er|ers)|margins?|co(?:gs|st of goods sold)|crown jewel|nuclear)\b|\bT-\d{4}\b/i, `${path}: internal wording`);
  }
});

test('comparison pages are crawlable static HTML with matching JSON-LD and honest claims', () => {
  for (const page of pages) {
    const html = read(`compare/${page.slug}/index.html`);
    const text = visible(html);
    assert.match(html, /^<!doctype html>\n<html lang="en">/);
    assert.doesNotMatch(html, /<script(?! type="application\/ld\+json")/, `${page.slug}: executable script`);
    assert.equal(html.match(/<h1>/g).length, 1);
    assert.match(html, new RegExp(`<link rel="canonical" href="https://preternix\\.com/compare/${page.slug}/">`));
    assert.match(html, new RegExp(`href="https://apify\\.com/deepmine/${page.ours}"`));
    assert.match(html, new RegExp(`href="https://apify\\.com/${page.rival}"`));
    assert.ok(text.includes(`Verified ${verifiedOn} from the public Apify Store API`), `${page.slug}: verified date`);
    const [app, faq] = jsonLd(html);
    assert.equal(app['@type'], 'SoftwareApplication');
    assert.equal(app.url, `https://apify.com/deepmine/${page.ours}`);
    assert.equal(app.offers.length, 2);
    assert.equal(faq['@type'], 'FAQPage');
    for (const question of faq.mainEntity) {
      assert.ok(html.includes(`<h3>${question.name}</h3>\n<p>${question.acceptedAnswer.text}</p>`), question.name);
    }
    const oursId = `deepmine/${page.ours}`;
    const pct = (id) => snapshot.actors[id].runs30.succeeded / snapshot.actors[id].runs30.total;
    if (page.srClaim) {
      assert.ok(pct(oursId) > pct(page.rival), `${page.slug}: reliability claim without a lead`);
      assert.match(text, /30-day run success rate/);
    } else {
      assert.doesNotMatch(text, /success rate|reliab|\d+\.\d%/i, `${page.slug}: must not make a reliability claim`);
    }
  }
  assert.deepEqual(pages.filter((page) => page.srClaim).map((page) => page.slug), ['google-maps-scraper', 'tiktok-scraper', 'youtube-scraper']);
});

test('robots, sitemap, llms.txt, 404 and headers point crawlers at the pack', () => {
  const robots = read('robots.txt');
  for (const bot of ['GPTBot', 'OAI-SearchBot', 'ChatGPT-User', 'ClaudeBot', 'PerplexityBot', 'Googlebot', 'Bingbot']) {
    assert.match(robots, new RegExp(`^User-agent: ${bot}\\nAllow: /$`, 'm'));
  }
  assert.doesNotMatch(robots, /Disallow/);
  assert.match(robots, /^Sitemap: https:\/\/preternix\.com\/sitemap\.xml$/m);

  const sitemap = read('sitemap.xml');
  const locs = [...sitemap.matchAll(/<loc>([^<]+)<\/loc>/g)].map((m) => m[1]);
  assert.deepEqual(locs, sitemapUrls());
  assert.equal(locs.length, 6);
  for (const url of locs.slice(1)) {
    const path = new URL(url).pathname.slice(1);
    assert.ok(existsSync(new URL(path.endsWith('/') ? `${path}index.html` : path, pack)), url);
  }

  const llms = read('llms.txt');
  assert.match(llms, /^# Preternix\n\n> /);
  assert.match(llms, /npx -y @preternix\/apify-mcp/);
  const mcp = llms.split('\n').find((line) => line.includes('@preternix/apify-mcp'));
  assert.ok(mcp.includes(`It offers ${tools.length} tools`), 'llms.txt MCP tool count');
  for (const tool of tools) assert.ok(mcp.includes(tool.title), `llms.txt misses ${tool.title}`);
  assert.match(llms, /https:\/\/mcp\.apify\.com\?tools=deepmine\/google-maps-scraper/);
  for (const page of pages) assert.ok(llms.includes(`https://preternix.com/compare/${page.slug}/`), page.slug);
  assert.doesNotMatch(llms, /instagram-reels-keyword-search/);
  for (const line of llms.split('\n').filter((entry) => entry.startsWith('- [') && entry.includes('apify.com/deepmine/'))) {
    assert.match(line, /: \$[\d.]+ \/ \$[\d.]+ \/ \$[\d.]+ \/ \$[\d.]+ per 1,000 /, line);
  }

  assert.match(read('404.html'), /<meta name="robots" content="noindex">/);
  assert.match(read('_headers'), /^\/llms\.txt\n {2}Content-Type: text\/plain; charset=utf-8$/m);
});
