import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';

// Usage: node scripts/generate-workflows.mjs [--check]
// Writes n8n-workflows/*.json. With --check it writes nothing and exits 1 if any file on disk differs.
const folder = new URL('../n8n-workflows/', import.meta.url);
const actors = JSON.parse(await readFile(new URL('../src/actors.json', import.meta.url), 'utf8'));
const check = process.argv.includes('--check');
const output = new Map();
const id = (value) => createHash('sha256').update(value).digest('hex')
  .replace(/^(.{8})(.{4}).(.{3}).(.{3})(.{12}).*$/, '$1-$2-4$3-8$4-$5');

function workflow(file, title) {
  const nodes = [];
  const connections = {};
  return {
    node(name, type, typeVersion, position, parameters, notes = '') {
      nodes.push({ parameters, id: id(`${file}/${name}`), name, type: `n8n-nodes-base.${type}`, typeVersion, position,
        ...(notes ? { notes, notesInFlow: true } : {}) });
      return name;
    },
    link(source, target, targetInput = 0) {
      (connections[source] ??= { main: [[]] }).main[0].push({ node: target, type: 'main', index: targetInput });
    },
    async save() {
      const data = { name: title, nodes, connections, active: false, settings: { executionOrder: 'v1' }, pinData: {}, tags: [] };
      output.set(`${file}.json`, `${JSON.stringify(data, null, 2)}\n`);
    },
  };
}

function begin(flow, settings) {
  const manual = flow.node('Manual Trigger', 'manualTrigger', 1, [0, 0], {});
  const config = flow.node('Run Settings', 'set', 3.4, [240, 0], {
    mode: 'raw', jsonOutput: JSON.stringify(settings, null, 2), options: {},
  }, 'Edit the values here before running. Each Apify step uses your Apify account.');
  flow.link(manual, config);
  return config;
}

// Calls go to the Apify Actor ID, so a Store username or slug change never breaks an imported workflow.
function actor(flow, name, storeName, input, position) {
  const actorId = actors[storeName]?.id;
  if (!actorId) throw new Error(`${storeName} has no Actor ID in src/actors.json`);
  return flow.node(name, 'httpRequest', 4.2, position, {
    method: 'POST',
    url: `https://api.apify.com/v2/acts/${actorId}/run-sync-get-dataset-items?build=latest&memory=512&timeout=120&maxTotalChargeUsd=1`,
    authentication: 'genericCredentialType', genericAuthType: 'httpHeaderAuth',
    sendBody: true, specifyBody: 'json', jsonBody: `={{ JSON.stringify(${input}) }}`,
    options: { timeout: 130000, redirect: { redirect: { followRedirects: false } }, response: { response: { fullResponse: true, responseFormat: 'json' } } },
  }, `Runs ${storeName} on Apify. Select an HTTP Header Auth credential with Authorization set to Bearer followed by your Apify token.`);
}

function code(flow, name, jsCode, position) {
  return flow.node(name, 'code', 2, position, { mode: 'runOnceForAllItems', jsCode });
}

function sheet(flow, position, headers) {
  return flow.node('Append to Google Sheets', 'googleSheets', 4.7, position, {
    operation: 'append',
    documentId: { __rl: true, value: '', mode: 'list' }, sheetName: { __rl: true, value: '', mode: 'list' },
    columns: { mappingMode: 'autoMapInputData', value: {}, matchingColumns: [], schema: [] },
    options: { cellFormat: 'RAW' },
  }, `Select a Sheets credential, a spreadsheet, and a tab. Put these headers in row 1: ${headers.join(', ')}.`);
}

function slack(flow, position) {
  return flow.node('Send to Slack', 'slack', 2.4, position, {
    resource: 'message', operation: 'post', authentication: 'accessToken', select: 'channel',
    channelId: { __rl: true, value: '', mode: 'list' }, messageType: 'text', text: '={{ $json.text }}',
    otherOptions: { unfurl_links: false, unfurl_media: false },
  }, 'Select a Slack credential and a channel that your bot can post to.');
}

const dataset = `function rows(value) {
  if (!Array.isArray(value)) throw new Error('Apify did not return a dataset array');
  return value.filter(row => row && typeof row === 'object' && !Array.isArray(row));
}`;
const hosts = `function host(value) {
  const text = typeof value === 'string' ? value.trim() : '';
  const match = text.match(/^(?:https?:\\/\\/)?([a-z0-9.-]+)(?::\\d+)?(?:[/?#]|$)/i);
  return match && match[1].includes('.') ? match[1].toLowerCase().replace(/^www\\./, '') : '';
}`;
const businessSites = (website, name, extraFields) => `${dataset}
${hosts}
const sites = {};
for (const row of rows($input.first().json.body)) {
  const website = ${website};
  const domain = host(website);
  if (domain && Object.keys(sites).length < 25 && !Object.hasOwn(sites, domain)) {
    sites[domain] = { name: ${name}, website, domain${extraFields} };
  }
}
const startUrls = Object.values(sites).map(site => site.website);
return startUrls.length ? [{ json: { startUrls, sites } }] : [];`;

const contactEmails = `${dataset}
${hosts}
const sites = $('Collect Websites').first().json.sites;
const matches = [];
const seen = new Set();
for (const row of rows($input.first().json.body)) {
  const site = [row.input, row.domain, row.url].map(value => sites[host(value)]).find(Boolean);
  if (!site || !Array.isArray(row.emails)) continue;
  for (const value of row.emails) {
    const email = typeof value === 'string' ? value.trim().toLowerCase() : '';
    const key = site.domain + ':' + email;
    if (!/^[^@\\s]+@[^@\\s]+\\.[^@\\s]+$/.test(email) || seen.has(key)) continue;
    seen.add(key);
    matches.push({ ...site, email });
  }
}
const emails = [...new Set(matches.map(match => match.email))].slice(0, 50);
return emails.length ? [{ json: { emails, matches: matches.filter(match => emails.includes(match.email)) } }] : [];`;

const verified = (maps) => `${dataset}
const matches = $('Collect Emails').first().json.matches;
const verified = new Map(rows($input.first().json.body).flatMap(row =>
  [row.email, row.normalizedEmail].filter(value => typeof value === 'string').map(value => [value.trim().toLowerCase(), row])));
return matches.flatMap(match => {
  const result = verified.get(match.email);
  if (!result${maps ? " || result.status !== 'valid'" : ''}) return [];
  return [{ json: { ${maps ? 'business: match.name, placeId: match.placeId, ' : 'store: match.name, '}website: match.website, domain: match.domain,
    email: result.normalizedEmail || match.email, status: result.status ?? '', score: result.score ?? '', reason: result.reason ?? '' } }];
});`;

async function enrichment(maps) {
  const flow = maps
    ? workflow('google-maps-to-verified-emails', 'Google Maps to Verified Emails')
    : workflow('shopify-store-lead-enrichment', 'Shopify Store Lead Enrichment');
  const start = begin(flow, maps ? { search: 'coffee shops', location: 'Austin, TX, USA', maxPlaces: 10 }
    : { keywords: ['specialty coffee'], country: 'US', maxStores: 10 });
  const search = maps
    ? actor(flow, 'Search Google Maps', 'deepmine/google-maps-scraper', '{ searchStringsArray: [$json.search], locationQuery: $json.location, maxCrawledPlacesPerSearch: $json.maxPlaces, website: "withWebsite", scrapeContacts: false }', [480, 0])
    : actor(flow, 'Discover Shopify Stores', 'deepmine/shopify-store-leads', '{ mode: "discovery", keywords: $json.keywords, country: $json.country, maxStores: $json.maxStores, onlyShopify: true }', [480, 0]);
  const sites = code(flow, 'Collect Websites', maps
    ? businessSites('row.website', "row.title ?? ''", ", placeId: row.placeId ?? ''")
    : businessSites('row.url || row.domain', "row.name ?? ''", ''), [720, 0]);
  const contacts = actor(flow, 'Extract Website Contacts', 'deepmine/website-contact-scraper', '{ startUrls: $json.startUrls, maxPagesPerSite: 3, includeSocials: false }', [960, 0]);
  const emails = code(flow, 'Collect Emails', contactEmails, [1200, 0]);
  const verify = actor(flow, 'Verify Email Addresses', 'deepmine/email-verifier', '{ emails: $json.emails, checkSmtp: true }', [1440, 0]);
  const report = code(flow, 'Join Verification Results', verified(maps), [1680, 0]);
  const chain = [start, search, sites, contacts, emails, verify, report];
  if (maps) chain.push(sheet(flow, [1920, 0], ['business', 'placeId', 'website', 'domain', 'email', 'status', 'score', 'reason']));
  for (let index = 1; index < chain.length; index++) flow.link(chain[index - 1], chain[index]);
  await flow.save();
}

const alert = (header, fields, rowFilter, domain) => `${dataset}
const safe = value => String(value ?? '').replace(/\\s+/g, ' ').slice(0, 180).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
const lines = [];
const seen = new Set();
for (const row of rows($input.first().json.body)) {
  if (!(${rowFilter})) continue;
  const url = ${fields.url};
  if (typeof url !== 'string' || !/^https:\\/\\/(?:[a-z0-9-]+\\.)*${domain}\\//i.test(url) || seen.has(url)) continue;
  seen.add(url);
  lines.push('• ' + [${fields.details.join(', ')}].map(safe).filter(Boolean).join(' · ') + ' ' + safe(url));
  if (lines.length >= 10) break;
}
return lines.length ? [{ json: { text: ${JSON.stringify(header)} + '\\n' + lines.join('\\n') } }] : [];`;

async function monitor(jobs) {
  const flow = jobs ? workflow('linkedin-jobs-market-monitor', 'LinkedIn Jobs Market Monitor')
    : workflow('reddit-brand-mention-monitor', 'Reddit Brand Mention Monitor');
  const start = begin(flow, jobs ? { keywords: 'data engineer', location: 'United States', maxResults: 20 }
    : { brand: 'n8n', maxResults: 25 });
  const search = jobs
    ? actor(flow, 'Search LinkedIn Jobs', 'deepmine/linkedin-jobs-search', '{ keywords: $json.keywords, location: $json.location, postedWithin: "past24Hours", sortBy: "newest", maxResults: $json.maxResults, includeDetails: false }', [480, 0])
    : actor(flow, 'Search Reddit Posts', 'deepmine/reddit-posts-scraper', '{ searches: [$json.brand], searchSort: "new", searchTime: "day", maxItemsPerSource: $json.maxResults, includeNSFW: false, includeComments: false }', [480, 0]);
  const format = code(flow, 'Format Slack Digest', jobs
    ? alert('LinkedIn: recent jobs', { url: 'row.jobUrl', details: ['row.title', 'row.company', 'row.location'] }, 'row.title', 'linkedin\\.com')
    : alert('Reddit: recent brand mentions', { url: 'row.url', details: ['row.title', 'row.communityName'] }, "row.dataType === 'post' && row.title", 'reddit\\.com'), [720, 0]);
  const send = slack(flow, [960, 0]);
  flow.link(start, search);
  flow.link(search, format);
  flow.link(format, send);
  await flow.save();
}

async function trends() {
  const flow = workflow('tiktok-youtube-trend-tracker', 'TikTok and YouTube Trend Tracker');
  const start = begin(flow, { query: 'specialty coffee', maxPerPlatform: 10 });
  const tiktok = actor(flow, 'Search TikTok', 'deepmine/tiktok-scraper', '{ searchQueries: [$json.query], resultsPerInput: $json.maxPerPlatform, sortOrder: "mostRecent", datePosted: "thisWeek" }', [480, -120]);
  const youtube = actor(flow, 'Search YouTube', 'deepmine/youtube-scraper', '{ searchQueries: [$json.query], maxResults: $json.maxPerPlatform, maxResultsShorts: 0, maxResultStreams: 0, sortingOrder: "date", dateFilter: "week" }', [480, 120]);
  const merge = flow.node('Wait for Both Platforms', 'merge', 3.2, [720, 0], { mode: 'append' });
  const format = code(flow, 'Normalize Trends', `${dataset}
const tiktok = rows($('Search TikTok').first().json.body).map(row => ({ platform: 'TikTok', id: row.videoId, url: row.url,
  title: row.caption, creator: row.creatorName, views: row.plays, postedAt: row.postedAt }));
const youtube = rows($('Search YouTube').first().json.body).map(row => ({ platform: 'YouTube', id: row.id, url: row.url,
  title: row.title, creator: row.channelName, views: row.viewCount, postedAt: row.date }));
const seen = new Set();
return [...tiktok, ...youtube].flatMap(row => {
  const { platform, id, url, title, creator, views, postedAt } = row;
  const key = platform + ':' + (id ?? url);
  if (!url || seen.has(key)) return [];
  seen.add(key);
  return [{ json: { platform, id: String(id ?? ''), url, title: title ?? '', creator: creator ?? '', views: views ?? '', postedAt: postedAt ?? '' } }];
});`, [960, 0]);
  const write = sheet(flow, [1200, 0], ['platform', 'id', 'url', 'title', 'creator', 'views', 'postedAt']);
  flow.link(start, tiktok);
  flow.link(start, youtube);
  flow.link(tiktok, merge);
  flow.link(youtube, merge, 1);
  flow.link(merge, format);
  flow.link(format, write);
  await flow.save();
}

await Promise.all([enrichment(true), enrichment(false), monitor(true), monitor(false), trends()]);
if (check) {
  const stale = [];
  for (const [file, text] of output) {
    const current = await readFile(new URL(file, folder), 'utf8').catch(() => null);
    if (current !== text) stale.push(file);
  }
  if (stale.length) {
    console.error(`Out of date: ${stale.join(', ')}. Run npm run update:workflows.`);
    process.exitCode = 1;
  } else {
    console.log(`${output.size} n8n workflows match src/actors.json.`);
  }
} else {
  await mkdir(folder, { recursive: true });
  for (const [file, text] of output) await writeFile(new URL(file, folder), text);
  console.log(`Wrote ${output.size} n8n workflows.`);
}
