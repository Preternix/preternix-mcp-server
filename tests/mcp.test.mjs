import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { request } from 'node:http';
import { createServer as createNetServer } from 'node:net';
import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { test } from 'node:test';
import { Ajv } from 'ajv';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { tools as catalog } from '../dist/catalog.js';
import { TEXT_CAP } from '../dist/compact.js';
import { createHttpApp } from '../dist/http.js';
import { createServer } from '../dist/server.js';
import { checkTool, coverage, fetchActor, perThousand, priceTable, readmePrice } from '../scripts/apify-contracts.mjs';
import { fitRows, LONG_TEXT_BUDGET, RESULT_BYTE_CAP, wireBytes } from '../dist/compact.js';
import { datasetLink } from '../dist/apify.js';
import actors from '../src/actors.json' with { type: 'json' };
import packageInfo from '../package.json' with { type: 'json' };
import registry from '../server.json' with { type: 'json' };

const ROSTER = [
  'google_maps_search', 'google_search', 'instagram_reels_search', 'instagram_scrape', 'instagram_profiles', 'instagram_related_profiles',
  'tiktok_search', 'tiktok_scrape', 'tiktok_comments', 'youtube_scrape', 'youtube_transcripts', 'reddit_search', 'reddit_comments',
  'subreddit_posts', 'linkedin_jobs_search', 'google_jobs_search', 'job_boards_search', 'meta_ads_search', 'facebook_comments', 'amazon_products',
];
const COMMON = ['limit', 'fields', 'includeRaw', 'extraInput'];
const client = () => new Client({ name: 'local-check', version: '0.0.0' });
const cli = new URL('../dist/cli.js', import.meta.url).pathname;
const auth = { token: 'fixture-apify-credential', timeoutSecs: 17, maxTotalChargeUsd: 0.5 };
const byName = Object.fromEntries(catalog.map((tool) => [tool.name, tool]));

async function connect(t, mockFetch, options = {}) {
  const [a, b] = InMemoryTransport.createLinkedPair();
  const server = createServer({ ...auth, fetch: mockFetch, ...options });
  const mcp = client();
  t.after(async () => { await mcp.close(); await server.close(); });
  await server.connect(b);
  await mcp.connect(a);
  return mcp;
}

/** A server whose Apify replies come from `reply` and whose requests land in `sent`. */
async function recorder(t, reply = () => Response.json([]), options = {}) {
  const sent = [];
  const mcp = await connect(t, async (url, init) => {
    sent.push({ url, init, body: JSON.parse(init.body) });
    return reply(url, init);
  }, options);
  return { mcp, sent };
}

const errorText = (result) => {
  assert.equal(result.isError, true, JSON.stringify(result));
  return result.content[0].text;
};

test('tools/list matches the README and stays within 22,500 bytes', async (t) => {
  const { mcp } = await recorder(t);
  const listed = await mcp.listTools();
  const bytes = Buffer.byteLength(JSON.stringify(listed));
  assert.ok(bytes <= 22_500, `tools/list is ${bytes} bytes`);
  const readme = readFileSync(new URL('../README.md', import.meta.url), 'utf8');
  assert.ok(readme.includes(`${bytes.toLocaleString('en-US')} bytes`));
  assert.deepEqual(listed.tools.map((tool) => tool.name), ROSTER);
  assert.ok(!JSON.stringify(listed).includes('instagram-reels-keyword-search'));
  assert.equal(mcp.getServerVersion().version, packageInfo.version);
  assert.match(mcp.getInstructions(), /actor, priceNote, count, truncated, fields, items/);
});

test('every tool has a small hand-written schema with no internal knobs', async (t) => {
  const { mcp } = await recorder(t);
  const ajv = new Ajv({ strict: true });
  for (const tool of (await mcp.listTools()).tools) {
    const { properties, additionalProperties, required = [] } = tool.inputSchema;
    const own = Object.keys(properties).filter((name) => !COMMON.includes(name));
    assert.deepEqual(Object.keys(properties).slice(-4), COMMON, tool.name);
    assert.ok(own.length >= 2 && own.length <= 5, `${tool.name}: ${own.length} parameters`);
    assert.equal(additionalProperties, false);
    assert.ok(required.every((name) => own.includes(name)));
    assert.ok(tool.description.length <= 200, `${tool.name}: description too long`);
    assert.match(tool.description, /\$[\d.]+ per 1,000 \w+\.$/);
    assert.deepEqual(tool.annotations, { destructiveHint: false });
    ajv.compile(tool.inputSchema);
    for (const [name, spec] of Object.entries(properties)) {
      assert.ok(spec.type, `${tool.name}.${name}: untyped`);
      assert.ok(spec.description && spec.description.length <= 70, `${tool.name}.${name}: description`);
      assert.doesNotMatch(name, /proxy|resume|monitor|concurren|memory|webhook|cookie|session|debug/i, `${tool.name}.${name}`);
    }
    assert.doesNotMatch(JSON.stringify(tool), /\p{Extended_Pictographic}/u, `${tool.name}: emoji`);
    assert.equal(properties.fields.maxItems, 40);
    assert.equal(properties.fields.items.maxLength, 128);
    const field = new RegExp(properties.fields.items.pattern);
    assert.ok(byName[tool.name].fields({}).every((name) => field.test(name)));
    const limit = properties.limit;
    assert.ok(limit.default >= 5 && limit.default <= 10 && limit.maximum <= 100, `${tool.name}: agent-sized limit`);
  }
});

test('tool descriptions quote the saved live price for each Actor', async (t) => {
  const { mcp } = await recorder(t);
  for (const tool of (await mcp.listTools()).tools) {
    const spec = byName[tool.name];
    const price = perThousand(actors[spec.actor].pricing.events['apify-default-dataset-item'].usd, 'FREE');
    assert.ok(tool.description.endsWith(`${price} per 1,000 ${spec.unit}.`), tool.name);
  }
});

test('each example runs the Actor by its Actor ID at 512 MB with the spend cap, row limit and compact fields pushed to Apify', async (t) => {
  const { mcp, sent } = await recorder(t, (url) => Response.json([
    Object.fromEntries(url.searchParams.get('fields').split(',').map((field) => [field, 'value'])),
  ]));
  for (const spec of catalog) {
    const result = await mcp.callTool({ name: spec.name, arguments: spec.example });
    assert.equal(result.isError, undefined, JSON.stringify(result.content));
    const { url, init, body } = sent.pop();
    assert.equal(url.origin, 'https://api.apify.com');
    assert.equal(url.pathname, `/v2/acts/${spec.actorId}/run-sync-get-dataset-items`);
    assert.equal(spec.actorId, actors[spec.actor].id, spec.name);
    assert.doesNotMatch(url.href, /deepmine/);
    const limit = spec.example.limit ?? spec.limit.default;
    assert.deepEqual(Object.fromEntries(url.searchParams), {
      build: 'latest', memory: '512', timeout: '17', maxTotalChargeUsd: '0.5',
      limit: String(limit), fields: spec.fields(spec.example).join(','),
    }, spec.name);
    assert.equal(init.method, 'POST');
    assert.equal(init.headers.Authorization, `Bearer ${auth.token}`);
    assert.equal(init.redirect, 'error');
    assert.ok(init.signal instanceof AbortSignal);
    assert.deepEqual(body, spec.build(spec.example, limit));
    const validate = new Ajv({ strict: true, allowUnionTypes: true }).compile(actors[spec.actor].inputSchema);
    assert.ok(validate(body), `${spec.name}: ${JSON.stringify(validate.errors)}`);
    const out = result.structuredContent;
    assert.deepEqual(Object.keys(out), ['actor', 'priceNote', 'count', 'truncated', 'fields', 'items']);
    assert.equal(out.actor, spec.actor);
    assert.equal(out.count, 1);
    assert.deepEqual(Object.keys(out.items[0]), spec.fields(spec.example));
    assert.deepEqual(JSON.parse(result.content[0].text), out);
  }
});

test('curated arguments map to the native Actor input', async (t) => {
  const { mcp, sent } = await recorder(t);
  const cases = [
    ['google_maps_search', { query: ' dentist ', location: 'Boise, ID', minRating: 4.5, onlyWithEmail: true, limit: 3 },
      { searchStringsArray: ['dentist'], locationQuery: 'Boise, ID', maxCrawledPlacesPerSearch: 3, placeMinimumStars: 'fourAndHalf', onlyWithEmail: true }],
    ['google_maps_search', { query: 'cafe', location: '  ' }, { searchStringsArray: ['cafe'], maxCrawledPlacesPerSearch: 10 }],
    ['google_search', { query: 'crm', country: 'DE', language: 'de', site: 'hubspot.com', period: 'week', limit: 20 },
      { queries: ['crm'], maxResults: 20, maxPagesPerQuery: 3, countryCode: 'de', languageCode: 'de', site: 'hubspot.com', dateRange: 'week' }],
    ['instagram_reels_search', { query: 'home workout', sort: 'likes', period: 'week', minPlays: 1000, includeTranscript: true },
      { keywords: ['home workout'], maxResultsPerKeyword: 10, maxResults: 10, sortBy: 'most_liked', maxAgeDays: 7, minPlays: 1000, includeTranscript: true }],
    ['instagram_reels_search', { query: 'x', period: '6months' }, { keywords: ['x'], maxResultsPerKeyword: 10, maxResults: 10, maxAgeDays: 180 }],
    ['instagram_scrape', { targets: ['@nasa', '#travel', 'https://www.instagram.com/p/abc/'], type: 'profile', postedAfter: '7 days', limit: 4 },
      { usernames: ['nasa'], hashtags: ['travel'], directUrls: ['https://www.instagram.com/p/abc/'], resultsType: 'details', resultsLimit: 4, maxResults: 4, onlyPostsNewerThan: '7 days' }],
    ['tiktok_search', { query: '#booktok', sort: 'newest', period: 'week', minPlays: 5, includeTranscript: true },
      { hashtags: ['booktok'], maxVideosPerKeyword: 10, maxVideosTotal: 10, sortOrder: 'mostRecent', datePosted: 'thisWeek', minPlays: 5, includeTranscripts: true }],
    ['tiktok_scrape', { targets: ['@duolingo', '#booktok', 'https://www.tiktok.com/@zachking'], postedAfter: '7 days' },
      { profiles: ['duolingo'], hashtags: ['booktok'], startUrls: ['https://www.tiktok.com/@zachking'], resultsPerInput: 3, postedAfter: '7 days' }],
    ['tiktok_search', { query: 'x', period: 'day' }, { keywords: ['x'], maxVideosPerKeyword: 10, maxVideosTotal: 10, datePosted: 'today' }],
    ['youtube_scrape', { urls: ['https://www.youtube.com/@TED'], type: 'shorts', sort: 'views', postedAfter: '30 days', limit: 6 },
      { startUrls: [{ url: 'https://www.youtube.com/@TED' }], maxResults: 0, maxResultsShorts: 6, maxResultStreams: 0, sortVideosBy: 'POPULAR', oldestPostDate: '30 days' }],
    ['youtube_scrape', { query: 'espresso', sort: 'newest' },
      { searchQueries: ['espresso'], maxResults: 10, maxResultsShorts: 0, maxResultStreams: 0, sortingOrder: 'date' }],
    ['youtube_transcripts', { urls: ['9bZkp7q19f0', 'https://youtu.be/x'], query: 'python', language: 'en' },
      { urls: ['9bZkp7q19f0', 'https://youtu.be/x'], searchQueries: ['python'], maxVideos: 1, languages: ['en'], outputFormat: 'text' }],
    ['youtube_scrape', { query: 'espresso', sort: 'views' },
      { searchQueries: ['espresso'], maxResults: 10, maxResultsShorts: 0, maxResultStreams: 0, sortingOrder: 'views' }],
    ['reddit_search', { subreddit: '/r/startups', sort: 'relevance', period: 'week' },
      { subreddits: ['startups'], sort: 'hot', time: 'week', maxResults: 10, maxItemsPerSource: 10 }],
    ['reddit_search', { subreddit: 'python', sort: 'newest' }, { subreddits: ['python'], sort: 'new', maxResults: 10, maxItemsPerSource: 10 }],
    ['reddit_search', { query: 'crm', subreddit: 'r/SaaS', sort: 'top', period: 'year', limit: 5 },
      { searches: ['crm'], withinSubreddit: 'SaaS', searchSort: 'top', searchTime: 'year', maxResults: 5, maxItemsPerSource: 5 }],
    ['linkedin_jobs_search', { query: 'nurse', workplace: 'onsite' },
      { keywords: 'nurse', postedWithin: 'pastWeek', maxResults: 10, maxTotalResults: 10, workplaceTypes: ['On-site'] }],
    ['linkedin_jobs_search', { location: 'Texas', period: 'all' },
      { location: 'Texas', postedWithin: 'anyTime', maxResults: 10, maxTotalResults: 10 }],
    ['meta_ads_search', { query: 'protein', advertiser: '@nike', country: 'us', status: 'all' },
      { searchQueries: ['protein'], advertisers: ['@nike'], country: 'US', activeStatus: 'all', maxAdsPerQuery: 5 }],
    ['amazon_products', { query: 'usb c cable', asins: ['B0DCH8VDXF', 'B0000000AA'], marketplace: 'amazon.de' },
      { keywords: ['usb c cable'], asins: ['B0DCH8VDXF', 'B0000000AA'], domain: 'www.amazon.de', maxItemsPerStartUrl: 8 }],
    ['instagram_profiles', { usernames: ['@nasa', ' natgeo '], includeAbout: true, limit: 2 },
      { usernames: ['nasa', 'natgeo'], maxResults: 2, includeAboutSection: true }],
    ['instagram_related_profiles', { usernames: ['@lilylifts', 'gymshark'], minFollowers: 1000, maxFollowers: 50000, limit: 9 },
      { usernames: ['lilylifts', 'gymshark'], maxResultsPerProfile: 4, maxResults: 9, minFollowers: 1000, maxFollowers: 50000 }],
    ['tiktok_comments', { urls: ['7655004069190192398', 'https://www.tiktok.com/@a/video/1'], includeReplies: true, limit: 6 },
      { videos: ['7655004069190192398', 'https://www.tiktok.com/@a/video/1'], maxCommentsPerVideo: 3, includeReplies: true, maxItems: 6 }],
    ['reddit_comments', { urls: ['https://www.reddit.com/r/a/comments/1/'], sort: 'newest' },
      { startUrls: [{ url: 'https://www.reddit.com/r/a/comments/1/' }], maxCommentsPerPost: 10, maxResults: 10, commentSort: 'new' }],
    ['reddit_comments', { urls: ['https://www.reddit.com/r/a/comments/1/'], sort: 'relevance', limit: 5 },
      { startUrls: [{ url: 'https://www.reddit.com/r/a/comments/1/' }], maxCommentsPerPost: 5, maxResults: 5, commentSort: 'confidence' }],
    ['subreddit_posts', { subreddits: ['r/startups', 'SaaS'], sort: 'newest', period: 'day', limit: 8 },
      { subreddits: ['r/startups', 'SaaS'], sort: 'new', time: 'day', maxItemsPerSource: 4, maxResults: 8 }],
    ['google_jobs_search', { query: 'nurse', location: 'Austin, TX', period: 'day', remoteOnly: true },
      { queries: ['nurse'], location: 'Austin, TX', datePosted: 'today', remoteOnly: true, maxResultsPerQuery: 10, maxResults: 10 }],
    ['job_boards_search', { location: 'Berlin', period: 'week' },
      { location: 'Berlin', boards: ['all'], datePosted: '7d', maxResults: 10 }],
    ['job_boards_search', { query: 'designer', boards: 'major', period: 'all', remoteOnly: true, limit: 20 },
      { keywords: ['designer'], boards: ['major'], datePosted: 'any', remoteOnly: true, maxResults: 20 }],
    ['facebook_comments', { urls: ['https://www.facebook.com/a/posts/1', 'https://www.facebook.com/reel/2'], postedAfter: '7 days', includeReplies: false, limit: 7 },
      { startUrls: [{ url: 'https://www.facebook.com/a/posts/1' }, { url: 'https://www.facebook.com/reel/2' }], resultsLimit: 3, onlyCommentsNewerThan: '7 days', includeNestedComments: false }],
  ];
  for (const [name, args, expected] of cases) {
    const result = await mcp.callTool({ name, arguments: args });
    assert.equal(result.isError, undefined, `${name}: ${JSON.stringify(result.content)}`);
    assert.deepEqual(sent.pop().body, expected, name);
  }
});

test('per-input splits never bill more rows than the dataset read returns', () => {
  const split = {
    tiktok_scrape: (input) => input.resultsPerInput * ((input.profiles ?? []).length + (input.hashtags ?? []).length + (input.startUrls ?? []).length),
    youtube_scrape: (input) => (input.maxResults + input.maxResultsShorts + input.maxResultStreams) * ((input.searchQueries ?? []).length + (input.startUrls ?? []).length),
    youtube_transcripts: (input) => input.maxVideos * ((input.searchQueries ?? []).length + (input.urls ?? []).length),
    meta_ads_search: (input) => input.maxAdsPerQuery * ((input.searchQueries ?? []).length + (input.advertisers ?? []).length),
    amazon_products: (input) => input.maxItemsPerStartUrl * ((input.keywords ?? []).length + (input.categoryOrProductUrls ?? []).length) + (input.asins ?? []).length,
    instagram_related_profiles: (input) => Math.min(input.maxResults, input.maxResultsPerProfile * input.usernames.length),
    tiktok_comments: (input) => Math.min(input.maxItems, input.maxCommentsPerVideo * input.videos.length),
    reddit_comments: (input) => Math.min(input.maxResults, input.maxCommentsPerPost * input.startUrls.length),
    subreddit_posts: (input) => Math.min(input.maxResults, input.maxItemsPerSource * input.subreddits.length),
    facebook_comments: (input) => input.resultsLimit * input.startUrls.length,
  };
  for (const spec of catalog.filter((tool) => split[tool.name])) {
    const extra = [{ ...spec.example, limit: 1 }, ...coverage(spec)];
    for (const args of extra) {
      for (const limit of [1, 3, 7, spec.limit.max]) {
        const sources = [...(args.targets ?? []), ...(args.urls ?? []), ...(args.asins ?? []), ...(args.usernames ?? []), ...(args.subreddits ?? []), args.query, args.advertiser].filter(Boolean);
        if (limit < sources.length) {
          assert.throws(() => spec.build(args, limit), /one result/);
          continue;
        }
        const billed = split[spec.name](spec.build(args, limit));
        assert.ok(billed >= 1 && billed <= limit, `${spec.name} ${JSON.stringify(args)} at ${limit}: ${billed} rows`);
      }
    }
  }
});

test('a limit below the number of separately billed sources fails before starting a run', async (t) => {
  const { mcp, sent } = await recorder(t);
  for (const [name, args, minimum] of [
    ['tiktok_scrape', { targets: ['@nasa', '#space'] }, 2],
    ['youtube_scrape', { urls: ['@TED'], query: 'art' }, 2],
    ['youtube_transcripts', { urls: ['9bZkp7q19f0', 'abc'], query: 'coffee' }, 3],
    ['amazon_products', { asins: ['B0DCH8VDXF'], query: 'coffee', urls: ['https://www.amazon.com/s?k=mug'] }, 3],
    ['meta_ads_search', { advertiser: 'Example', query: 'coffee' }, 2],
  ]) {
    const result = await mcp.callTool({ name, arguments: { ...args, limit: 1 } });
    assert.match(errorText(result), new RegExp(`set limit to ${minimum} or more`));
    assert.equal(sent.length, 0, name);
    const ok = await mcp.callTool({ name, arguments: { ...args, limit: minimum } });
    assert.equal(ok.isError, undefined);
    assert.equal(sent.pop().url.searchParams.get('limit'), String(minimum));
  }
});

test('filters and globally capped sources keep a one-row limit', async (t) => {
  const { mcp, sent } = await recorder(t);
  for (const [name, args] of [
    ['reddit_search', { subreddit: 'r/coffee', query: 'espresso' }],
    ['instagram_scrape', { targets: ['nasa', 'natgeo'] }],
    ['linkedin_jobs_search', { query: 'engineer', location: 'London' }],
  ]) {
    const result = await mcp.callTool({ name, arguments: { ...args, limit: 1 } });
    assert.equal(result.isError, undefined);
    assert.equal(sent.pop().url.searchParams.get('limit'), '1');
  }
});

test('native fields a tool writes from its arguments are all owned, so extraInput cannot change them', () => {
  for (const spec of catalog) {
    const cases = coverage(spec).map((args) => spec.build(args, args.limit ?? spec.limit.default));
    const keys = new Set(cases.flatMap(Object.keys));
    for (const key of keys) {
      if (spec.owns.includes(key)) continue;
      const values = new Set(cases.map((input) => JSON.stringify(input[key])));
      assert.equal(values.size, 1, `${spec.name}: ${key} varies with arguments but is not owned`);
    }
  }
});

test('saved snapshot: every curated mapping, choice and default field is valid for its Actor', () => {
  for (const spec of catalog) assert.ok(checkTool(spec, actors[spec.actor]) > 0, spec.name);
});

test('default output is the compact field set, with empties dropped and long text and lists shortened', async (t) => {
  const long = 'word '.repeat(400).trim();
  const row = {
    title: 'Red Stella Salon', categoryName: 'Hair salon', address: '1100 S Lamar Blvd, Austin, TX 78704', city: 'Austin',
    phone: null, website: '', emails: Array.from({ length: 14 }, (_, i) => `team${i}@example.com`), totalScore: 4.7, reviewsCount: 1513,
    url: 'https://www.google.com/maps/place/x', description: long, reviews: [{ text: long }], popularTimesHistogram: { Mo: [1, 2] },
  };
  const { mcp, sent } = await recorder(t, () => Response.json([row]));
  const { structuredContent: out } = await mcp.callTool({ name: 'google_maps_search', arguments: { query: 'hair salons', location: 'Austin, TX', limit: 1 } });
  assert.deepEqual(out.fields, byName.google_maps_search.fields({}));
  assert.equal(sent.pop().url.searchParams.get('fields'), out.fields.join(','));
  const [item] = out.items;
  assert.deepEqual(Object.keys(item), ['title', 'categoryName', 'address', 'city', 'emails', 'totalScore', 'reviewsCount', 'url']);
  assert.equal(item.emails.length, 10);
  assert.equal(out.truncated, true);
  assert.match(out.hint, /includeRaw to true/);
  assert.equal(out.priceNote, 'Estimated $0.00007 on Free. Per 1,000 places, Free costs $0.07 and Business costs $0.05. $0.5 charge cap per call.');

  const { structuredContent: text } = await mcp.callTool({ name: 'google_maps_search', arguments: { query: 'x', fields: ['description', 'reviews'] } });
  const [picked] = text.items;
  assert.ok(picked.description.length <= TEXT_CAP + 1 && picked.description.endsWith('…'));
  assert.ok(picked.reviews[0].text.endsWith('…'));
});

test('long-form fields keep their larger caps', async (t) => {
  const transcript = 'said '.repeat(2500).trim();
  const { mcp } = await recorder(t, () => Response.json([{ title: 'Talk', transcriptText: transcript, wordCount: 2500 }]));
  const { structuredContent: out } = await mcp.callTool({ name: 'youtube_transcripts', arguments: { urls: ['9bZkp7q19f0'] } });
  assert.equal(out.items[0].transcriptText, transcript);
  assert.equal(out.truncated, false);
  assert.equal(out.hint, undefined);
});

test('fields picks columns, includeRaw returns whole untrimmed rows, and bad field names are refused', async (t) => {
  const row = { title: 'A', caption: 'c'.repeat(900), plays: 5, nested: { deep: { deeper: { deepest: { x: 1 } } } }, empty: null };
  const { mcp, sent } = await recorder(t, () => Response.json([row]));
  const raw = (await mcp.callTool({ name: 'tiktok_search', arguments: { query: 'x', includeRaw: true } })).structuredContent;
  assert.equal(sent.pop().url.searchParams.has('fields'), false);
  assert.deepEqual(raw.items, [row]);
  assert.equal(raw.fields, 'all');
  assert.equal(raw.truncated, false);

  const picked = (await mcp.callTool({ name: 'tiktok_search', arguments: { query: 'x', fields: ['plays', 'caption', 'plays'], includeRaw: true } })).structuredContent;
  assert.equal(sent.pop().url.searchParams.get('fields'), 'plays,caption');
  assert.deepEqual(picked.items, [{ plays: 5, caption: row.caption }]);

  const custom = (await mcp.callTool({ name: 'tiktok_search', arguments: { query: 'x', fields: ['nested'] } })).structuredContent;
  assert.deepEqual(custom.items, [{ nested: { deep: { deeper: { deepest: '{"x":1}' } } } }]);
  assert.equal(custom.truncated, true);

  const none = (await mcp.callTool({ name: 'tiktok_search', arguments: { query: 'x', fields: ['missing', 'playz'] } })).structuredContent;
  assert.match(none.hint, /^Unknown fields: missing, playz \(did you mean plays\?\)\. Default fields: url, desc, author/);

  sent.length = 0;
  for (const fields of [['a,b'], ['a.b'], ['a'.repeat(129)], Array(41).fill('a')]) {
    assert.match(errorText(await mcp.callTool({ name: 'tiktok_search', arguments: { query: 'x', fields } })), /fields/);
  }
  assert.equal(sent.length, 0);
});

test('extraInput passes native options through, and refuses unknown, owned or invalid fields before any run', async (t) => {
  const { mcp, sent } = await recorder(t);
  await mcp.callTool({ name: 'google_maps_search', arguments: { query: 'cafe', extraInput: { maxReviews: 5, language: 'de' } } });
  assert.deepEqual(sent.pop().body, { searchStringsArray: ['cafe'], maxCrawledPlacesPerSearch: 10, maxReviews: 5, language: 'de' });
  await mcp.callTool({ name: 'youtube_transcripts', arguments: { query: 'x', extraInput: { outputFormat: 'srt' } } });
  assert.equal(sent.pop().body.outputFormat, 'srt');

  for (const [args, message] of [
    [{ query: 'cafe', extraInput: { nope: 1 } }, /google_maps_search extraInput fields: nope\. Accepted fields: .*\bmaxReviews\b/],
    [{ query: 'cafe', extraInput: { maxReview: 1 } }, /extraInput fields: maxReview \(did you mean maxReviews\?\)/],
    [{ query: 'cafe', extraInput: { ScrapeContacts: true } }, /\(did you mean scrapeContacts\?\)/],
    [{ query: 'cafe', extraInput: { maxCrawledPlacesPerSearch: 5000 } }, /cannot set maxCrawledPlacesPerSearch/],
    [{ query: 'cafe', extraInput: { searchStringsArray: ['a'], locationQuery: 'b' } }, /cannot set searchStringsArray, locationQuery\. Use the tool arguments/],
    [{ query: 'cafe', extraInput: { maxReviews: -1 } }, /extraInput\.maxReviews must be >= 0/],
    [{ query: 'cafe', extraInput: { maxReviews: 'ten' } }, /extraInput\.maxReviews must be an integer/],
    [{ query: 'cafe', extraInput: [] }, /extraInput must be an object/],
  ]) assert.match(errorText(await mcp.callTool({ name: 'google_maps_search', arguments: args })), message);
  assert.equal(sent.length, 0);
});

test('invalid, blank or missing arguments and unknown tools never reach Apify', async (t) => {
  const { mcp, sent } = await recorder(t);
  for (const [name, args, message] of [
    ['google_maps_search', {}, /^Invalid arguments for google_maps_search: missing query\.$/],
    ['google_maps_search', { query: '   ' }, /needs query/],
    ['google_maps_search', { query: 'x', limit: 101 }, /limit must be <= 100/],
    ['google_maps_search', { query: 'x', limit: 0 }, /limit must be >= 1/],
    ['google_maps_search', { query: 'x', minRating: 5 }, /minRating must be one of: 2, 2\.5, 3, 3\.5, 4, 4\.5\./],
    ['google_maps_search', { query: 'x', maxCrawledPlacesPerSearch: 5 }, /unknown argument maxCrawledPlacesPerSearch\. Arguments are query, location, minRating, onlyWithEmail, limit, fields, includeRaw and extraInput/],
    ['google_maps_search', { query: 'x', Limit: 5 }, /unknown argument Limit \(did you mean limit\?\)/],
    ['google_maps_search', { query: 'x', fields: 'full' }, /fields must be a list of column names, e\.g\. \["title","url"\]/],
    ['instagram_scrape', { targets: 'nasa' }, /targets must be a list, e\.g\. \["nasa"\]/],
    ['linkedin_jobs_search', { keywords: 'nurse' }, /unknown argument keywords/],
    ['tiktok_search', { query: 'x', period: 'year' }, /period must be one of: day, week, month, 3months, 6months\./],
    ['youtube_scrape', {}, /needs at least one of query, urls/],
    ['youtube_scrape', { urls: [' '] }, /needs at least one of query, urls/],
    ['youtube_transcripts', { urls: ['a'], limit: 26 }, /limit must be <= 25/],
    ['instagram_scrape', { targets: [] }, /provide at least one entry in targets/],
    ['instagram_scrape', { targets: Array(11).fill('nasa') }, /use at most 10 entries in targets/],
    ['tiktok_scrape', { targets: ['nasa'], postedAfter: 'recent' }, /postedAfter needs a date or age/],
    ['linkedin_jobs_search', { period: 'yesterday', query: 'x' }, /period must be one of: hour, day, week, month, all\./],
    ['meta_ads_search', { query: 'x', country: 'USA' }, /invalid country\. Two-letter country code, or ALL/],
    ['amazon_products', { query: 'x', marketplace: 'ebay.com' }, /invalid marketplace\. Amazon site, e\.g\. amazon\.de/],
    ['google_search', { query: 'x', country: 'usa' }, /invalid country\. Two-letter country code/],
    ['arbitrary_actor', {}, /^Unknown Preternix tool arbitrary_actor\. Tools: google_maps_search, .*amazon_products\.$/],
    ['googlemaps_search', {}, /^Unknown Preternix tool googlemaps_search \(did you mean google_maps_search\?\)/],
  ]) assert.match(errorText(await mcp.callTool({ name, arguments: args })), message, `${name} ${JSON.stringify(args)}`);
  assert.equal(sent.length, 0);
});

test('a call that could pass the per-call spend cap is refused up front with the limit that fits', async (t) => {
  const { mcp, sent } = await recorder(t, () => Response.json([]), { maxTotalChargeUsd: 0.01 });
  const text = errorText(await mcp.callTool({ name: 'instagram_reels_search', arguments: { query: 'x', limit: 50 } }));
  assert.equal(text, '50 reels could cost $0.0325 on Free, above the per-call cap of $0.01. Use limit 15 or less, or raise APIFY_MAX_CHARGE_USD.');
  assert.equal(sent.length, 0);
  const ok = await mcp.callTool({ name: 'instagram_reels_search', arguments: { query: 'x', limit: 15 } });
  assert.equal(ok.isError, undefined);
  assert.equal(sent.length, 1);
});

test('results near the spend cap, cut by Apify, or empty explain themselves', async (t) => {
  const rows = Array.from({ length: 15 }, (_, i) => ({ reelUrl: `https://www.instagram.com/reel/${i}/` }));
  const replies = [() => Response.json(rows), () => new Response(JSON.stringify(rows.slice(0, 2)), { headers: { 'x-apify-pagination-total': '40' } }), () => Response.json([])];
  const { mcp } = await recorder(t, () => replies.shift()(), { maxTotalChargeUsd: 0.01 });
  const capped = (await mcp.callTool({ name: 'instagram_reels_search', arguments: { query: 'x', limit: 15 } })).structuredContent;
  assert.match(capped.hint, /near the spend cap/);
  const cut = (await mcp.callTool({ name: 'instagram_reels_search', arguments: { query: 'x', limit: 2 } })).structuredContent;
  assert.equal(cut.truncated, true);
  assert.match(cut.hint, /Showing 2 of 40 saved rows/);
  const empty = (await mcp.callTool({ name: 'instagram_reels_search', arguments: { query: 'x' } })).structuredContent;
  assert.equal(empty.count, 0);
  assert.match(empty.hint, /^No results\./);
});

test('an empty page with a saved total still reports charges and keeps fractional caps exact', async (t) => {
  const { mcp } = await recorder(t, () => Response.json([], {
    headers: { 'x-apify-pagination-total': '3' },
  }), { maxTotalChargeUsd: 0.015 });
  const out = (await mcp.callTool({ name: 'google_search', arguments: { query: 'coffee' } })).structuredContent;
  assert.equal(out.count, 0);
  assert.equal(out.truncated, true);
  assert.match(out.priceNote, /Estimated \$0\.00054 on Free.*\$0\.015 charge cap/);
  assert.match(out.hint, /Showing 0 of 3 saved rows/);
  assert.doesNotMatch(out.hint, /nothing was billed|No results/);
});

test('a missing token gives setup steps instead of an Apify call', async (t) => {
  let calls = 0;
  const mcp = await connect(t, async () => { calls++; return Response.json([]); }, { token: undefined });
  assert.equal((await mcp.listTools()).tools.length, 20);
  const text = errorText(await mcp.callTool({ name: 'google_search', arguments: { query: 'x' } }));
  assert.match(text, /APIFY_TOKEN is not set\. Add your Apify API token \(https:\/\/console\.apify\.com\/account\/integrations\)/);
  assert.equal(calls, 0);
});

test('Apify failures become actionable messages that never echo the token', async (t) => {
  const json = (status, error, headers) => Response.json({ error }, { status, headers });
  const reply = [
    () => new Response('{', { status: 200 }),
    () => Response.json({ data: [] }),
    () => Response.json([42]),
    () => json(401, { type: 'user-or-token-not-found', message: auth.token }),
    () => json(402, { type: 'not-enough-usage-to-run-paid-actor', message: auth.token }),
    () => json(402, { type: 'actor-memory-limit-exceeded', message: auth.token }),
    () => json(429, { message: auth.token }),
    () => json(404, { type: 'record-not-found', message: auth.token }),
    () => new Response(auth.token, { status: 504 }),
    () => json(408, { type: 'run-timeout-exceeded', message: auth.token }),
    () => json(400, { type: 'run-failed', message: 'Actor run did not succeed (run ID: AbC123xyz, status: TIMED-OUT)' }),
    () => json(400, { type: 'run-failed', message: 'Actor run did not succeed (run ID: AbC123xyz, status: FAILED)' }),
    () => json(400, { type: 'invalid-input', message: `Input is not valid: field query ${auth.token}` }),
    () => { throw new Error(auth.token); },
  ];
  // A failed run's saved rows are looked up first; here there are none, so the error stands.
  const mcp = await connect(t, async (url) => (url.pathname.startsWith('/v2/actor-runs/') ? Response.json([]) : reply.shift()()));
  for (const message of [
    /unreadable/, /unexpected dataset shape/, /unexpected dataset shape/, /rejected APIFY_TOKEN/, /cannot cover this run/,
    /no free memory for a 512 MB run/, /rate limited/, /could not find this Actor\. Update @preternix\/apify-mcp/, /did not finish the run in time/, /stopped waiting for the run/,
    /did not succeed with status TIMED-OUT\. Open https:\/\/console\.apify\.com\/view\/runs\/AbC123xyz for its log\. .*raise APIFY_TIMEOUT_SECONDS/,
    /did not succeed with status FAILED\. .* Check the input/,
    /^Apify rejected the Actor input: Input is not valid: field query \*\*\*$/,
    /Could not reach Apify/,
  ]) {
    const result = await mcp.callTool({ name: 'google_search', arguments: { query: 'x' } });
    assert.match(errorText(result), message);
    assert.ok(!JSON.stringify(result).includes(auth.token));
  }
});

test('a run that outlasts the timeout returns a retry hint', async (t) => {
  const mcp = await connect(t, (url, init) => new Promise((resolve, reject) => {
    init.signal.addEventListener('abort', () => reject(init.signal.reason));
  }), { timeoutSecs: 0 });
  assert.match(errorText(await mcp.callTool({ name: 'google_search', arguments: { query: 'x' } })), /No result after 5 seconds\. .*raise APIFY_TIMEOUT_SECONDS \(max 240\)/);
});

test('stdio starts as a CLI without a token and lists all twenty tools', async (t) => {
  const mcp = client();
  t.after(() => mcp.close());
  await mcp.connect(new StdioClientTransport({ command: process.execPath, args: [cli], env: {} }));
  assert.equal((await mcp.listTools()).tools.length, 20);
  assert.match(errorText(await mcp.callTool({ name: 'google_search', arguments: { query: 'x' } })), /APIFY_TOKEN is not set/);
});

test('bad settings and public HTTP without separate auth fail startup', () => {
  for (const [env, args, message] of [
    [{ APIFY_TOKEN: 'two words' }, [], /single Apify API token/],
    [{ APIFY_MAX_CHARGE_USD: '0' }, [], /APIFY_MAX_CHARGE_USD must be a number from 0\.01 to 100/],
    [{}, ['--max-charge-usd', '500'], /--max-charge-usd must be a number from 0\.01 to 100/],
    [{}, ['--timeout-seconds', '1.5'], /--timeout-seconds must be a whole number from 1 to 240/],
    [{ APIFY_TOKEN: auth.token, MCP_HTTP_HOST: '0.0.0.0' }, ['--http'], /Set MCP_HTTP_TOKEN/],
    [{ APIFY_TOKEN: 'A'.repeat(32), MCP_HTTP_TOKEN: 'A'.repeat(32) }, ['--http'], /must be different/],
    [{}, ['--nope'], /^Usage: preternix-apify-mcp/],
  ]) {
    const run = spawnSync(process.execPath, [cli, ...args], { env, encoding: 'utf8' });
    assert.equal(run.status, 1, run.stderr);
    assert.equal(run.stdout, '');
    assert.match(run.stderr, message);
  }
  const help = spawnSync(process.execPath, [cli, '--help'], { env: {}, encoding: 'utf8' });
  assert.equal(help.status, 0);
  assert.match(help.stdout, /--max-charge-usd <usd>/);
  assert.match(help.stdout, /http:\/\/127\.0\.0\.1:3000\/mcp/);
  assert.match(help.stdout, /APIFY_MAX_CHARGE_USD and APIFY_TIMEOUT_SECONDS/);
  assert.match(help.stdout, /MCP_HTTP_ALLOWED_HOSTS/);
  assert.doesNotMatch(help.stdout, /[\u2013\u2014]/);
  assert.equal(spawnSync(process.execPath, [cli, '-h'], { env: {}, encoding: 'utf8' }).stdout, help.stdout);
});

test('--http starts on localhost with neither MCP_HTTP_TOKEN nor APIFY_TOKEN and lists the tools', async (t) => {
  const probe = createNetServer();
  await new Promise((done) => probe.listen(0, '127.0.0.1', done));
  const port = probe.address().port;
  await new Promise((done) => probe.close(done));
  const child = spawn(process.execPath, [cli, '--http'], { env: { MCP_HTTP_PORT: String(port) }, stdio: ['ignore', 'pipe', 'pipe'] });
  t.after(() => child.kill());
  let stderr = '';
  child.stderr.setEncoding('utf8');
  await new Promise((done, fail) => {
    child.stderr.on('data', (chunk) => { stderr += chunk; if (/is listening on port/.test(stderr)) done(); });
    child.on('exit', (code) => fail(new Error(`--http exited with ${code}: ${stderr}`)));
  });
  assert.doesNotMatch(stderr, /must be different/);
  const mcp = client();
  t.after(() => mcp.close());
  await mcp.connect(new StreamableHTTPClientTransport(new URL(`http://127.0.0.1:${port}/mcp`)));
  assert.equal((await mcp.listTools()).tools.length, 20);
});

test('every json code block in README.md parses with JSON.parse', () => {
  const readme = readFileSync(new URL('../README.md', import.meta.url), 'utf8');
  const blocks = [...readme.matchAll(/^```json\n([\s\S]*?)^```$/gm)].map((match) => match[1]);
  assert.ok(blocks.length >= 2, 'expected the install config and the result example');
  for (const block of blocks) assert.doesNotThrow(() => JSON.parse(block), block.slice(0, 120));
  assert.deepEqual(Object.keys(JSON.parse(blocks[0]).mcpServers.preternix), ['command', 'args', 'env']);
});

test('the README first call reproduces the documented result with a fixture', async (t) => {
  const readme = readFileSync(new URL('../README.md', import.meta.url), 'utf8');
  const [, name, args] = readme.match(/Ask your client to run `(\w+)` with `(\{.*?\})`/);
  const expected = JSON.parse([...readme.matchAll(/^```json\n([\s\S]*?)^```$/gm)].at(-1)[1]);
  const { mcp } = await recorder(t, () => Response.json([{ ...expected.items[0], phone: 'omitted' }]), { maxTotalChargeUsd: 1 });
  const response = await mcp.callTool({ name, arguments: JSON.parse(args) });
  assert.deepEqual(response.structuredContent, expected);
  assert.deepEqual(JSON.parse(response.content[0].text), expected);
});

test('the --max-charge-usd flag sets the per-call spend cap', async (t) => {
  const mcp = client();
  t.after(() => mcp.close());
  await mcp.connect(new StdioClientTransport({ command: process.execPath, args: [cli, '--max-charge-usd', '0.01'], env: {} }));
  const text = errorText(await mcp.callTool({ name: 'instagram_reels_search', arguments: { query: 'x', limit: 100 } }));
  assert.match(text, /per-call cap of \$0\.01/);
});

test('Streamable HTTP works independently across calls and rejects an invalid Host, Origin or bearer', async (t) => {
  const token = 'fixture-mcp-credential-separate-from-apify';
  const app = createHttpApp({ ...auth, fetch: async () => Response.json([{ title: 'Result', url: 'https://example.com', junk: 'x' }]) }, { allowedHosts: ['mcp.example.test'], token });
  app.listen(0, '127.0.0.1');
  await once(app, 'listening');
  const base = new URL(`http://127.0.0.1:${app.address().port}/mcp`);
  t.after(() => new Promise((resolve) => app.close(resolve)));
  const headers = { Authorization: `Bearer ${token}` };
  const post = (h) => fetch(base, { method: 'POST', headers: h });
  const postWithHost = (host) => new Promise((resolve, reject) => {
    const req = request(base, { method: 'POST', headers: { ...headers, Host: host } }, (res) => {
      res.resume();
      resolve(res.statusCode);
    });
    req.on('error', reject);
    req.end();
  });
  assert.equal(await postWithHost('bad.example'), 403);
  assert.equal(await postWithHost('mcp.example.test'), 406);
  assert.equal((await post({ ...headers, Origin: 'https://bad.example' })).status, 403);
  assert.equal((await post({ ...headers, Authorization: '' })).status, 401);
  assert.equal((await fetch(base, { headers })).status, 405);
  const mcp = client();
  t.after(() => mcp.close());
  await mcp.connect(new StreamableHTTPClientTransport(base, { requestInit: { headers } }));
  assert.equal((await mcp.listTools()).tools.length, 20);
  const result = await mcp.callTool({ name: 'google_search', arguments: { query: 'x' } });
  assert.deepEqual(result.structuredContent.items, [{ title: 'Result', url: 'https://example.com' }]);
});

test('registry points at the npm release and declares a secret runtime input', () => {
  assert.equal(registry.name, packageInfo.mcpName);
  assert.equal(registry.name, 'com.preternix/apify-mcp');
  assert.equal(registry.version, packageInfo.version);
  assert.ok(registry.description.length <= 100);
  assert.match(registry.description, /^Twenty /);
  assert.match(packageInfo.description, /^Twenty /);
  const release = registry.packages[0];
  assert.equal(release.version, packageInfo.version);
  assert.equal(release.identifier, packageInfo.name);
  assert.deepEqual(release.transport, { type: 'stdio' });
  assert.equal(release.environmentVariables[0].name, 'APIFY_TOKEN');
  assert.equal(release.environmentVariables[0].isSecret, true);
  assert.equal(release.environmentVariables[0].value, undefined);
});

test('the pricing document is the table of the saved active rate schedules', () => {
  const doc = readFileSync(new URL('../PRICING.md', import.meta.url), 'utf8');
  assert.equal(doc, priceTable(actors));
  for (const spec of catalog) {
    const { pricing } = actors[spec.actor];
    assert.ok(Date.parse(pricing.effectiveAt) <= Date.now(), `${spec.actor}: schedule not active yet`);
    for (const event of Object.values(pricing.events)) {
      if (typeof event.usd === 'number') continue;
      assert.ok(event.usd.FREE >= event.usd.BRONZE && event.usd.BRONZE >= event.usd.SILVER && event.usd.SILVER >= event.usd.GOLD, spec.actor);
    }
  }
});

test('customer-facing copy says Preternix, keeps deepmine Actor IDs, and has no dashes, emoji or private details', async (t) => {
  const { mcp } = await recorder(t);
  assert.equal(mcp.getServerVersion().title, 'Preternix Apify MCP');
  assert.equal(registry.title, 'Preternix Apify MCP');
  const listed = JSON.stringify(await mcp.listTools());
  // This machine's home directory and git email must never reach published copy.
  const email = spawnSync('git', ['config', 'user.email'], { encoding: 'utf8' }).stdout?.trim() ?? '';
  const local = [homedir(), email].filter((value) => value.length > 3).map((value) => value.toLowerCase());
  const copy = [
    ['README.md', readFileSync(new URL('../README.md', import.meta.url), 'utf8')],
    ['PRICING.md', readFileSync(new URL('../PRICING.md', import.meta.url), 'utf8')],
    ['server.json', JSON.stringify(registry)], ['package.json', JSON.stringify(packageInfo)],
    ['tools/list', listed], ['instructions', mcp.getInstructions()],
  ];
  for (const [path, text] of copy) {
    assert.doesNotMatch(text, /[\u2013\u2014]/, `${path}: en or em dash`);
    assert.doesNotMatch(text, /DeepMine(?!-Research)/, `${path}: bare DeepMine`);
    assert.doesNotMatch(text, /\/home\/|\/Users\/|@gmail\.com/i, `${path}: private detail`);
    for (const value of local) assert.ok(!text.toLowerCase().includes(value), `${path}: local machine detail`);
    assert.doesNotMatch(text, /\b(?:myceli(?:um|a)|rust|found(?:er|ers)|margins?|co(?:gs|st of goods sold)|crown jewel)\b|\bT-\d{4}\b/i, `${path}: internal wording`);
  }
  assert.doesNotMatch(listed, /\p{Extended_Pictographic}/u);
  for (const spec of catalog) assert.match(spec.actor, /^deepmine\/[a-z0-9-]+$/);
  assert.equal(packageInfo.name, '@preternix/apify-mcp');
  assert.equal(packageInfo.author, 'Preternix');
  assert.deepEqual(Object.keys(packageInfo.bin), ['preternix-apify-mcp']);
  assert.match(readFileSync(new URL('../LICENSE', import.meta.url), 'utf8'), /^Copyright \(c\) 2026 Preternix$/m);
});

test('README rows quote the saved live price and a valid example for every tool', async (t) => {
  const readme = readFileSync(new URL('../README.md', import.meta.url), 'utf8');
  const { mcp, sent } = await recorder(t);
  for (const spec of catalog) {
    const row = readme.split('\n').find((line) => line.startsWith(`| \`${spec.name}\` |`));
    assert.ok(row, `${spec.name}: README row missing`);
    const cells = row.split(' | ');
    assert.match(cells[1], new RegExp(`\\(https://apify\\.com/${spec.actor}\\)`), spec.name);
    assert.equal(cells[2], readmePrice(actors[spec.actor]), `${spec.name}: README price is stale`);
    const example = JSON.parse(cells[3].replace(/^`|` \|$/g, ''));
    assert.deepEqual(example, spec.example, `${spec.name}: README example differs from the catalog`);
    const result = await mcp.callTool({ name: spec.name, arguments: example });
    assert.equal(result.isError, undefined, `${spec.name}: ${JSON.stringify(result.content)}`);
    sent.pop();
  }
});

test('a run that stops early returns the rows it saved, since Apify bills them', async (t) => {
  const failed = { error: { type: 'run-failed', message: 'Actor run did not succeed (run ID: Run123abc, status: TIMED-OUT)' } };
  const rows = [{ title: 'A', url: 'https://a.example' }, { title: 'B', url: 'https://b.example' }];
  const mcp = await connect(t, async (url) => (url.pathname === '/v2/actor-runs/Run123abc/dataset/items'
    ? new Response(JSON.stringify(rows), { headers: { 'x-apify-pagination-total': '2' } })
    : Response.json(failed, { status: 400 })));
  const result = await mcp.callTool({ name: 'google_search', arguments: { query: 'x', limit: 5 } });
  assert.equal(result.isError, undefined, JSON.stringify(result.content));
  const out = result.structuredContent;
  assert.equal(out.count, 2);
  assert.equal(out.truncated, true);
  assert.match(out.hint, /Run status TIMED-OUT\. Saved rows are billable\..*https:\/\/console\.apify\.com\/view\/runs\/Run123abc/);
  assert.match(out.hint, /raise APIFY_TIMEOUT_SECONDS/);
  const failedRead = await connect(t, async (url) => (url.pathname.includes('/actor-runs/') ? new Response('nope', { status: 500 }) : Response.json(failed, { status: 400 })));
  assert.match(errorText(await failedRead.callTool({ name: 'google_search', arguments: { query: 'x' } })), /did not succeed with status TIMED-OUT/);
});

test('the saved-rows read uses the token, the row limit and the compact fields', async (t) => {
  const calls = [];
  const mcp = await connect(t, async (url, init) => {
    calls.push({ url, init });
    return url.pathname.startsWith('/v2/actor-runs/')
      ? Response.json([{ position: 1 }])
      : Response.json({ error: { type: 'run-failed', message: 'Actor run did not succeed (run ID: R1, status: ABORTED)' } }, { status: 400 });
  });
  const response = await mcp.callTool({ name: 'google_search', arguments: { query: 'x', limit: 3 } });
  assert.match(response.structuredContent.hint, /ABORTED/);
  assert.doesNotMatch(response.structuredContent.hint, /APIFY_TIMEOUT_SECONDS/);
  const [, read] = calls;
  assert.equal(read.url.origin, 'https://api.apify.com');
  assert.equal(read.url.pathname, '/v2/actor-runs/R1/dataset/items');
  assert.equal(read.url.searchParams.get('limit'), '3');
  assert.equal(read.url.searchParams.get('fields'), byName.google_search.fields({}).join(','));
  assert.equal(read.init.method, 'GET');
  assert.equal(read.init.headers.Authorization, `Bearer ${auth.token}`);
  assert.equal(read.init.redirect, 'error');
});

test('the cost note counts every row the run saved, not just the rows shown', async (t) => {
  const { mcp } = await recorder(t, () => new Response(JSON.stringify([{ reelUrl: 'a' }, { reelUrl: 'b' }]), { headers: { 'x-apify-pagination-total': '40' } }));
  const out = (await mcp.callTool({ name: 'instagram_reels_search', arguments: { query: 'x', limit: 2 } })).structuredContent;
  assert.match(out.priceNote, /Estimated \$0\.026 on Free/);
});

test('long-form text shares one budget across rows so many transcripts cannot flood the context', async (t) => {
  const transcript = 'said '.repeat(4000).trim();
  const many = Array.from({ length: 25 }, (_, i) => ({ title: `Talk ${i}`, transcriptText: transcript }));
  const { mcp } = await recorder(t, () => Response.json(many));
  const out = (await mcp.callTool({ name: 'youtube_transcripts', arguments: { query: 'x', limit: 25 } })).structuredContent;
  const used = out.items.reduce((sum, item) => sum + item.transcriptText.length, 0);
  assert.ok(used <= LONG_TEXT_BUDGET + 25, `${used} characters`);
  assert.ok(out.items.every((item) => item.transcriptText.length >= 2000));
  assert.equal(out.truncated, true);
  assert.ok(Buffer.byteLength(result(out)) < 100_000);

  const one = await recorder(t, () => Response.json([{ title: 'Talk', transcriptText: transcript.slice(0, 14_000) }]));
  const single = (await one.mcp.callTool({ name: 'youtube_transcripts', arguments: { urls: ['9bZkp7q19f0'] } })).structuredContent;
  assert.equal(single.items[0].transcriptText.length, 14_000);
  assert.equal(single.truncated, false);
});

function result(out) {
  return JSON.stringify(out);
}

test('every default row is small: 8 to 12 fields and under 6 KB with long text capped', async (t) => {
  const { mcp } = await recorder(t, (url) => Response.json([
    Object.fromEntries(url.searchParams.get('fields').split(',').map((field) => [field, 'x '.repeat(20_000)])),
  ]));
  for (const spec of catalog) {
    for (const args of coverage(spec)) {
      const fields = spec.fields(args);
      assert.ok(fields.length >= 7 && fields.length <= 12, `${spec.name}: ${fields.length} default fields`);
      assert.equal(new Set(fields).size, fields.length, spec.name);
    }
    const out = (await mcp.callTool({ name: spec.name, arguments: spec.example })).structuredContent;
    const cap = Math.max(...Object.values(spec.longText ?? {}), 0);
    assert.ok(Buffer.byteLength(JSON.stringify(out.items[0])) < 6_000 + cap, `${spec.name}: row too large`);
  }
});

test('schema drift in a live Actor fails the contract check with the field that changed', () => {
  const spec = byName.instagram_reels_search;
  const live = structuredClone(actors[spec.actor]);
  assert.ok(checkTool(spec, live) > 0);
  const dropped = structuredClone(live);
  delete dropped.inputSchema.properties.maxAgeDays;
  assert.throws(() => checkTool(spec, dropped), /Actor has no maxAgeDays input/);
  const renamed = structuredClone(live);
  renamed.suggested.sortBy = ['relevance', 'newest', 'views', 'likes'];
  assert.throws(() => checkTool(spec, renamed), /sortBy=most_viewed is not an Actor choice/);
  const output = structuredClone(live);
  output.outputFields = output.outputFields.filter((field) => field !== 'plays');
  assert.throws(() => checkTool(spec, output), /Actor output has no plays/);
});

test('a Store rename is caught by the live check while calls keep using the Actor ID', async (t) => {
  const spec = byName.google_maps_search;
  const original = globalThis.fetch;
  t.after(() => { globalThis.fetch = original; });
  const asked = [];
  globalThis.fetch = async (url) => {
    asked.push(String(url));
    return Response.json({ data: { id: spec.actorId, username: 'preternix', name: 'google-maps-scraper' } });
  };
  await assert.rejects(fetchActor([spec.actor, spec.actorId]),
    new RegExp(`${spec.actorId} is now preternix/google-maps-scraper on Apify, not deepmine/google-maps-scraper\\. Calls go by Actor ID and still work`));
  assert.ok(asked.every((url) => url.startsWith(`https://api.apify.com/v2/acts/${spec.actorId}`)), asked.join(' '));
});

test('one shared vocabulary: the same concept has the same argument name and values in every tool', async (t) => {
  const { mcp } = await recorder(t);
  const listed = (await mcp.listTools()).tools;
  const names = new Set(listed.flatMap((tool) => Object.keys(tool.inputSchema.properties)));
  for (const old of ['timeRange', 'maxAgeDays', 'newerThan', 'publishedAfter', 'postedWithin', 'time', 'keywords']) {
    assert.ok(!names.has(old), `${old} is still a tool argument`);
  }
  const period = ['hour', 'day', 'week', 'month', '3months', '6months', 'year', 'all'];
  const sort = ['relevance', 'hot', 'newest', 'top', 'views', 'likes', 'comments'];
  for (const tool of listed) {
    const { properties } = tool.inputSchema;
    if (properties.period) assert.ok(properties.period.enum.every((value) => period.includes(value)), tool.name);
    if (properties.sort) assert.ok(properties.sort.enum.every((value) => sort.includes(value)), tool.name);
    if (properties.postedAfter) assert.equal(properties.postedAfter.type, 'string', tool.name);
  }
  const route = (name) => listed.find((tool) => tool.name === name).description;
  assert.match(route('instagram_reels_search'), /use instagram_scrape/);
  assert.match(route('instagram_scrape'), /use instagram_reels_search/);
  assert.match(route('tiktok_search'), /use tiktok_scrape/);
  assert.match(route('tiktok_scrape'), /use tiktok_search/);
  assert.match(route('youtube_scrape'), /use youtube_transcripts/);
  assert.match(route('youtube_transcripts'), /use youtube_scrape/);
});

test('an empty fields list, or one of blank names, means the default fields instead of empty rows', async (t) => {
  const { mcp, sent } = await recorder(t, (url) => Response.json([
    Object.fromEntries(url.searchParams.get('fields').split(',').map((field) => [field, 'value'])),
  ]));
  const defaults = byName.google_maps_search.fields({});
  for (const fields of [[], [''], ['  ', '\t']]) {
    const out = (await mcp.callTool({ name: 'google_maps_search', arguments: { query: 'x', fields } })).structuredContent;
    assert.equal(sent.pop().url.searchParams.get('fields'), defaults.join(','), JSON.stringify(fields));
    assert.deepEqual(out.fields, defaults);
    assert.deepEqual(Object.keys(out.items[0]), defaults);
  }
  const trimmed = (await mcp.callTool({ name: 'google_maps_search', arguments: { query: 'x', fields: [' title ', '', 'phone'] } })).structuredContent;
  assert.equal(sent.pop().url.searchParams.get('fields'), 'title,phone');
  assert.deepEqual(trimmed.items, [{ title: 'value', phone: 'value' }]);
});

test('includeRaw stays under the response byte cap, cuts rows past it and links the full dataset', async (t) => {
  const giant = 'word '.repeat(100_000);
  const rows = Array.from({ length: 25 }, (_, i) => ({ title: `Talk ${i}`, videoUrl: `https://youtu.be/${i}`, transcriptText: giant }));
  const { mcp } = await recorder(t, () => Response.json(rows));
  const call = await mcp.callTool({ name: 'youtube_transcripts', arguments: { query: 'x', limit: 25, includeRaw: true } });
  const out = call.structuredContent;
  const frame = Buffer.byteLength(JSON.stringify({ jsonrpc: '2.0', id: 1, result: call }));
  assert.ok(frame <= RESULT_BYTE_CAP, `${frame} bytes`);
  assert.ok(out.count >= 1 && out.count < 25, `${out.count} rows`);
  assert.ok(out.items.every((item) => item.transcriptText === giant), 'kept rows stay whole');
  assert.deepEqual(out.items.map((item) => item.title), rows.slice(0, out.count).map((row) => row.title));
  assert.equal(out.truncated, true);
  assert.equal(out.datasetUrl, `https://api.apify.com/v2/acts/${byName.youtube_transcripts.actorId}/runs/last/dataset/items?format=json&clean=true`);
  assert.match(out.hint, new RegExp(`4 MiB response limit omitted ${rows.length - out.count} rows\\. datasetUrl points to the latest run`));
  assert.match(out.priceNote, /Estimated \$0\.\d+ on Free/);
  assert.equal(JSON.parse(call.content[0].text).count, out.count);

  // One row bigger than the cap on its own comes back with its largest values shortened.
  const huge = { title: 'Huge', transcriptText: 'x'.repeat(12 * 1024 * 1024), segments: Array(50_000).fill({ t: 1, text: 'abc' }) };
  const big = await recorder(t, () => Response.json([huge]));
  const single = await big.mcp.callTool({ name: 'youtube_transcripts', arguments: { urls: ['a'], includeRaw: true } });
  assert.ok(Buffer.byteLength(JSON.stringify(single)) <= RESULT_BYTE_CAP);
  assert.equal(single.structuredContent.count, 1);
  assert.equal(single.structuredContent.items[0].title, 'Huge');
  assert.match(single.structuredContent.hint, /shortened the first row/);

  // Small raw results are untouched: no datasetUrl, no extra hint.
  const small = await recorder(t, () => Response.json(rows.slice(0, 1).map((row) => ({ ...row, transcriptText: 'short' }))));
  const plain = (await small.mcp.callTool({ name: 'youtube_transcripts', arguments: { query: 'x', includeRaw: true } })).structuredContent;
  assert.equal(plain.datasetUrl, undefined);
  assert.equal(plain.hint, undefined);
});

test('fitRows always fits the budget, and a stopped run links its own dataset', () => {
  const rows = [{ a: 'x'.repeat(5000), b: { deep: 'y'.repeat(5000) }, c: Array(2000).fill(7) }, { a: 'z' }];
  for (const budget of [200, 2_000, 20_000, 200_000]) {
    const fit = fitRows(rows, budget);
    assert.ok(wireBytes(fit.items[0]) <= budget, `${budget}`);
    assert.equal(fit.items.length + fit.dropped, rows.length);
  }
  assert.deepEqual(fitRows(rows, 1e9), { items: rows, dropped: 0, shortened: false });
  assert.equal(datasetLink('abc', 'Run1'), 'https://api.apify.com/v2/actor-runs/Run1/dataset/items?format=json&clean=true');
});

test('a misspelt required argument gets "did you mean", and long unknown names are cut in every error', async (t) => {
  const { mcp, sent } = await recorder(t);
  assert.equal(errorText(await mcp.callTool({ name: 'google_maps_search', arguments: { qeury: 'dentist', location: 'Boise, ID' } })),
    'Invalid arguments for google_maps_search: missing query (did you mean query? You sent qeury).');
  assert.match(errorText(await mcp.callTool({ name: 'instagram_scrape', arguments: { target: ['nasa'] } })), /missing targets \(did you mean targets\? You sent target\)\.$/);
  assert.equal(errorText(await mcp.callTool({ name: 'google_maps_search', arguments: { location: 'Boise' } })), 'Invalid arguments for google_maps_search: missing query.');

  const long = 'q'.repeat(5000);
  const unknown = errorText(await mcp.callTool({ name: 'google_maps_search', arguments: { query: 'x', [long]: 1 } }));
  assert.ok(unknown.includes(`unknown argument ${'q'.repeat(60)}.`) && unknown.length < 400, `${unknown.length} characters`);
  const missing = errorText(await mcp.callTool({ name: 'google_maps_search', arguments: { [`quer${'y'.repeat(5000)}`]: 1 } }));
  assert.ok(missing.length < 400, `${missing.length} characters`);
  const extra = errorText(await mcp.callTool({ name: 'google_maps_search', arguments: { query: 'x', extraInput: { ['e'.repeat(5000)]: 1 } } }));
  assert.ok(extra.includes(`fields: ${'e'.repeat(60)}. Accepted`) && extra.length < 2000, `${extra.length} characters`);
  const many = errorText(await mcp.callTool({ name: 'google_maps_search', arguments: { query: 'x', extraInput: Object.fromEntries(Array.from({ length: 50 }, (_, i) => [`junk${i}`, 1])) } }));
  assert.match(many, /fields: junk0, junk1, junk2, junk3, junk4, and 45 more\. Accepted/);
  assert.equal(sent.length, 0);
});

test('an explicit null on an optional argument is the argument left out, never sent to Apify', async (t) => {
  const { mcp, sent } = await recorder(t, () => Response.json([{ title: 'A' }]));
  const result = await mcp.callTool({ name: 'google_maps_search', arguments: {
    query: 'cafe', location: null, minRating: null, onlyWithEmail: null, limit: null, fields: null, includeRaw: null, extraInput: null,
  } });
  assert.equal(result.isError, undefined, JSON.stringify(result.content));
  const { url, body } = sent.pop();
  assert.deepEqual(body, { searchStringsArray: ['cafe'], maxCrawledPlacesPerSearch: 10 });
  assert.equal(url.searchParams.get('fields'), byName.google_maps_search.fields({}).join(','));

  for (const [args, message] of [
    [{ query: null }, /query must be a string/],
    [{ query: 'x', nope: null }, /unknown argument nope/],
  ]) assert.match(errorText(await mcp.callTool({ name: 'google_maps_search', arguments: args })), message);
  assert.equal(sent.length, 0);
});
