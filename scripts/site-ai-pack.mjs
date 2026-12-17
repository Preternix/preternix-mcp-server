// Builds the static preternix.com AI-discovery pack in site-ai-pack/ from public Apify Store data.
//   node scripts/site-ai-pack.mjs           verify the saved snapshot against live prices and claims
//   node scripts/site-ai-pack.mjs --write   refresh the snapshot from the Store API and re-render
// Rendering is offline and deterministic: tests compare site-ai-pack/ with render(snapshot).
import assert from 'node:assert/strict';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { tools } from '../dist/catalog.js';

const root = new URL('../', import.meta.url);
const snapshotFile = new URL('scripts/site-ai-pack-snapshot.json', root);
const outDir = new URL('site-ai-pack/', root);
const site = 'https://preternix.com';
const tiers = [['FREE', 'Free'], ['BRONZE', 'Starter'], ['SILVER', 'Scale'], ['GOLD', 'Business']];
const base = 'apify-default-dataset-item';

// Preternix Actors quoted in llms.txt, in display order. unit is what one result is.
export const ours = [
  ['google-maps-scraper', 'Google Maps Scraper', 'places', 'Full place details, website emails, phones and social profiles included.'],
  ['google-maps-reviews-scraper', 'Google Maps Reviews Scraper', 'reviews', 'Reviews by Maps link, place ID or search, with photos and owner replies.'],
  ['tiktok-scraper', 'TikTok Scraper', 'videos', 'Profiles, hashtags, search, sounds and links. Date and popularity filters, subtitles, comments and country targeting included.'],
  ['tiktok-search-api', 'TikTok Search API', 'videos', 'Videos by keyword or hashtag, sorted by views, likes or date.'],
  ['youtube-scraper', 'YouTube Scraper', 'videos', 'Videos, Shorts and live streams from channels, playlists and search. Subtitles and date filters included. No YouTube API key.'],
  ['linkedin-jobs-search', 'LinkedIn Jobs Search', 'jobs', 'Full job details and company profiles included. No LinkedIn account, login or cookies.'],
  ['instagram-scraper', 'Instagram Scraper', 'results', 'Posts, reels, comments and profile details from profiles, post or reel links, hashtags or search words.'],
  ['instagram-reels-search', 'Instagram Reels Search', 'reels', 'Reels for any keyword, hashtag or topic, with free captions.'],
  ['instagram-hashtag-scraper', 'Instagram Hashtag Scraper', 'results', 'Posts and reels for any hashtag with captions, likes, comments and plays.'],
  ['meta-ad-library', 'Meta Ad Library Scraper', 'ads', 'Ads from the public Meta Ad Library by keyword, advertiser, Ad Library URL or ad ID.'],
  ['reddit-scraper', 'Reddit Scraper', 'results', 'Posts, comment threads, users and subreddits from any URL, search or name. No Reddit OAuth app needed.'],
  ['threads-scraper', 'Threads Scraper', 'results', 'Posts, replies and profiles by keyword, hashtag, username or post URL.'],
  ['amazon-scraper', 'Amazon Scraper', 'products', 'Products by URL, ASIN or keyword, search results and Best Seller lists on any marketplace.'],
];

// Inputs that llms.txt tells agents about. The verify step checks they exist in each latest build.
const agentInputs = {
  'google-maps-scraper': ['includeRagMarkdown', 'scrapeContacts'],
  'tiktok-scraper': ['includeRagMarkdown', 'fields', 'proxyCountryCode'],
  'tiktok-search-api': ['includeRagMarkdown'],
  'youtube-scraper': ['outputFormat', 'fastMode'],
  'reddit-scraper': ['outputFormat'],
  'linkedin-jobs-search': ['minSalary', 'maxTotalResults'],
};

const rivals = ['compass/crawler-google-places', 'clockworks/tiktok-scraper', 'streamers/youtube-scraper', 'curious_coder/linkedin-jobs-scraper'];

// ---------- data ----------

function activePricing(actor) {
  const price = actor.pricingInfos.filter((entry) => Date.parse(entry.startedAt) <= Date.now())
    .sort((a, b) => Date.parse(b.startedAt) - Date.parse(a.startedAt))[0];
  assert.equal(price?.pricingModel, 'PAY_PER_EVENT', `${actor.username}/${actor.name}: unsupported pricing model`);
  return {
    effectiveAt: price.startedAt,
    events: Object.fromEntries(Object.entries(price.pricingPerEvent.actorChargeEvents).map(([key, event]) => {
      const usd = event.eventPriceUsd ?? Object.fromEntries(Object.entries(event.eventTieredPricingUsd)
        .map(([tier, entry]) => [tier, entry.tieredEventPriceUsd]));
      return [key, { title: event.eventTitle, usd }];
    })),
  };
}

async function getData(url) {
  const response = await fetch(url, { redirect: 'error', signal: AbortSignal.timeout(15_000) });
  if (!response.ok) throw new Error(`Apify Store returned HTTP ${response.status} for ${url}`);
  return (await response.json()).data;
}

async function liveActor(id) {
  const actor = await getData(`https://api.apify.com/v2/acts/${id.replace('/', '~')}`);
  assert.equal(actor.isPublic, true, `${id}: not public`);
  assert.equal(actor.isDeprecated, false, `${id}: deprecated`);
  const runs = actor.stats.publicActorRunStats30Days ?? {};
  if (id.startsWith('deepmine/')) assert.equal(actor.defaultRunOptions?.memoryMbytes, 512, `${id}: default memory is not 512 MB`);
  return { id, title: actor.title, pricing: activePricing(actor), runs30: { total: runs.TOTAL ?? 0, succeeded: runs.SUCCEEDED ?? 0 } };
}

export async function fetchSnapshot() {
  const ids = [...ours.map(([slug]) => `deepmine/${slug}`), ...rivals];
  const actors = Object.fromEntries((await Promise.all(ids.map(liveActor))).map((actor) => [actor.id, actor]));
  const inputs = {};
  for (const [slug, fields] of Object.entries(agentInputs)) {
    const build = await getData(`https://api.apify.com/v2/acts/deepmine~${slug}/builds/default`);
    const schema = typeof build.inputSchema === 'string' ? JSON.parse(build.inputSchema) : build.inputSchema;
    for (const field of fields) assert.ok(Object.hasOwn(schema.properties, field), `${slug}: live build has no ${field} input`);
    inputs[slug] = fields;
  }
  return { verifiedAt: new Date().toISOString().slice(0, 10), actors, inputs };
}

// ---------- formatting ----------

const esc = (text) => String(text).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const tierUsd = (usd, tier) => (typeof usd === 'number' ? usd : usd[tier]);
// USD per 1,000 events: $0.07, $0.035, $4.125, $9.00.
const per1k = (usd) => `$${(usd * 1000).toFixed(3).replace(/(\.\d\d)0$/, '$1')}`;
// USD per single event: $0.00005.
const perEvent = (usd) => `$${usd.toFixed(6).replace(/0+$/, '').replace(/\.$/, '')}`;
const longDate = (iso) => new Date(`${iso}T00:00:00Z`).toLocaleDateString('en-US', { year: 'numeric', month: 'long', day: 'numeric', timeZone: 'UTC' });
const count = (value) => value.toLocaleString('en-US');

function api(snapshot) {
  const actor = (id) => {
    const found = snapshot.actors[id.includes('/') ? id : `deepmine/${id}`];
    assert.ok(found, `${id}: missing from snapshot`);
    return found;
  };
  const event = (id, key) => {
    const found = actor(id).pricing.events[key];
    assert.ok(found, `${id}: no ${key} pricing event`);
    return found;
  };
  const price = (id, key, tier) => tierUsd(event(id, key).usd, tier);
  const sum = (id, keys, tier) => keys.reduce((total, key) => total + price(id, key, tier), 0);
  const sr = (id) => {
    const { total, succeeded } = actor(id).runs30;
    assert.ok(total > 0, `${id}: no public runs`);
    return { pct: (succeeded / total) * 100, total };
  };
  return { actor, event, price, sum, sr };
}

// ---------- comparison pages ----------

export const pages = [
  {
    slug: 'google-maps-scraper', ours: 'google-maps-scraper', rival: 'compass/crawler-google-places',
    oursName: 'Preternix Google Maps Scraper', rivalName: 'Compass Google Maps Scraper', rivalShort: 'Compass',
    unit: 'places', unitOne: 'place', rivalBase: 'place-scraped', srClaim: true,
    rivalAddOns: ['filter-applied', 'place-details-scraped', 'contact-details-scraped'],
    addOnText: 'with one filter, additional place details and contact enrichment',
    title: 'Compass Google Maps Scraper Alternative: Preternix vs Compass Prices',
    h1: 'Google Maps Scraper on Apify: Preternix vs Compass',
    features: [
      ['Place with address, phone, website, rating and hours', 'base', 'place-scraped'],
      ['Additional place details', 'Included', 'place-details-scraped'],
      ['Website emails, phones and social profiles', 'Included', 'contact-details-scraped'],
      ['Search filters (category, rating, website)', 'Included', 'filter-applied', 'places for each filter'],
      ['Reviews', 'Up to 15 per place included', 'review-scraped', 'reviews'],
      ['Photos', 'Up to 100 per place included', 'image-scraped', 'images'],
    ],
    oursOnly: [
      'Accepts the familiar input names searchStringsArray, locationQuery and maxCrawledPlacesPerSearch.',
      'Set includeRagMarkdown to true for a short cited Markdown summary of each place.',
      'No start fee. Runs at 512 MB by default.',
    ],
    faqExtra: [
      ['Are emails and social profiles extra with Preternix?', 'No. The Preternix place price includes reading the business website for emails, phones and social links. Compass charges a separate contact enrichment add-on.'],
    ],
  },
  {
    slug: 'tiktok-scraper', ours: 'tiktok-scraper', rival: 'clockworks/tiktok-scraper',
    oursName: 'Preternix TikTok Scraper', rivalName: 'Clockworks TikTok Scraper', rivalShort: 'Clockworks',
    unit: 'videos', unitOne: 'video', rivalBase: 'result', srClaim: true,
    rivalAddOns: ['filter-applied', 'popularity-filter-applied'],
    addOnText: 'with date and popularity filters',
    title: 'Clockworks TikTok Scraper Alternative: Preternix vs Clockworks Prices',
    h1: 'TikTok Scraper on Apify: Preternix vs Clockworks',
    features: [
      ['Video with plays, likes, comments, shares and creator stats', 'base', 'result'],
      ['Date filter', 'Included', 'filter-applied'],
      ['Popularity filter', 'Included', 'popularity-filter-applied'],
      ['Search video sorting', 'Included', 'mobile-filter-sorting-applied'],
      ['Country targeting', 'Included (proxyCountryCode)', 'scrape-as-in-country'],
      ['Comments on each video', 'Included in the video price', 'comment-dataset-item', 'comments'],
    ],
    oursOnly: [
      'Profiles, hashtags, keyword search, sounds and video links in one Actor, with no TikTok account.',
      'Subtitles are included in the video price.',
      'Use fields to return only the columns you need, or includeRagMarkdown for a cited Markdown summary.',
      'No start fee. Runs at 512 MB by default.',
    ],
    faqExtra: [
      ['Do filters or country targeting cost extra with Preternix?', 'No. Date filters, popularity filters, sorting, comments, subtitles and country targeting are part of the Preternix per-video price. Clockworks lists each of these as a paid add-on.'],
    ],
  },
  {
    slug: 'youtube-scraper', ours: 'youtube-scraper', rival: 'streamers/youtube-scraper',
    oursName: 'Preternix YouTube Scraper', rivalName: 'Streamers YouTube Scraper', rivalShort: 'Streamers',
    unit: 'videos', unitOne: 'video', rivalBase: 'result', srClaim: true,
    rivalAddOns: [],
    addOnText: '',
    title: 'Streamers YouTube Scraper Alternative: Preternix vs Streamers Prices',
    h1: 'YouTube Scraper on Apify: Preternix vs Streamers',
    features: [
      ['Video, Short or live stream with views, likes and channel stats', 'base', 'result'],
      ['Date range for channels', 'Included', 'date-filter'],
    ],
    oursOnly: [
      'Subtitles are included at no extra cost when you turn them on.',
      'No YouTube Data API key, no daily quota and no login.',
      'fastMode for quick listing-only searches, plus country and language targeting.',
      'Set outputFormat to rag_markdown for a cited Markdown summary of each video.',
      'No start fee. Runs at 512 MB by default.',
    ],
    faqExtra: [
      ['Do I need a YouTube API key?', 'No. Preternix YouTube Scraper needs no YouTube Data API key, has no daily quota and needs no login.'],
    ],
  },
  {
    slug: 'linkedin-jobs-scraper', ours: 'linkedin-jobs-search', rival: 'curious_coder/linkedin-jobs-scraper',
    oursName: 'Preternix LinkedIn Jobs Search', rivalName: 'Curious Coder LinkedIn Jobs Scraper', rivalShort: 'Curious Coder',
    unit: 'jobs', unitOne: 'job', rivalBase: 'apify-default-dataset-item', srClaim: false,
    rivalAddOns: [],
    addOnText: '',
    title: 'Curious Coder LinkedIn Jobs Scraper Alternative: Preternix vs Curious Coder Prices',
    h1: 'LinkedIn Jobs Scraper on Apify: Preternix vs Curious Coder',
    features: [
      ['Job listing', 'base', 'apify-default-dataset-item'],
    ],
    oursOnly: [
      'Full job details are included in the job price: description, seniority, job type, pay range, applicants and the job poster when LinkedIn shows them.',
      'Company profiles are included at no extra cost when you turn on includeCompanyDetails: website, industry, size, followers and headquarters.',
      'No LinkedIn account, login or cookies.',
      'Large searches keep going past the 1,000-result cap: the Actor splits a search by posting time and, for big country searches, by region. No extra input needed.',
      'Filter by minimum salary (minSalary), cap the whole run (maxTotalResults), leave out staffing agencies, and skip jobs you already have.',
      'No start fee. Runs at 512 MB by default.',
    ],
    faqExtra: [
      ['Do I need a LinkedIn account or cookies?', 'No. Preternix LinkedIn Jobs Search reads public job listings with no LinkedIn account, login or cookies.'],
      ['Can I get more than 1,000 jobs from one search?', 'Yes. When a search reaches LinkedIn\'s 1,000-result cap, Preternix splits it by posting time and, for big country searches, by region, then removes duplicates. You do not need to set anything.'],
    ],
  },
];

const startFees = { 'compass/crawler-google-places': ['apify-actor-start', 'per GB of memory per run'], 'clockworks/tiktok-scraper': ['actor-start', 'per run'], 'curious_coder/linkedin-jobs-scraper': ['apify-actor-start', 'per GB of memory per run'] };

function pageFacts(snapshot, page) {
  const a = api(snapshot);
  const oursFree = a.price(page.ours, base, 'FREE');
  const oursGold = a.price(page.ours, base, 'GOLD');
  const rivalAll = (tier) => a.sum(page.rival, [page.rivalBase, ...page.rivalAddOns], tier);
  const facts = {
    oursFree, oursGold, rivalAllFree: rivalAll('FREE'), rivalAllGold: rivalAll('GOLD'),
    ratioFree: Math.floor(rivalAll('FREE') / oursFree), ratioGold: Math.floor(rivalAll('GOLD') / oursGold),
    oursSr: a.sr(page.ours), rivalSr: a.sr(page.rival),
  };
  if (page.srClaim) {
    assert.ok(facts.oursSr.pct > facts.rivalSr.pct, `${page.slug}: Preternix no longer has the higher 30-day success rate; drop the reliability claim`);
  }
  return facts;
}

function leadText(snapshot, page, f) {
  const what = page.addOnText ? ` ${page.addOnText}` : '';
  let text = `${page.oursName} costs ${per1k(f.oursFree)} per 1,000 ${page.unit} on the Apify Free plan and ${per1k(f.oursGold)} on Business, with no start fee. `
    + `${page.rivalName} costs ${per1k(f.rivalAllFree)} per 1,000 ${page.unit}${what} on the Free plan and ${per1k(f.rivalAllGold)} on Business, so Preternix is about ${f.ratioFree} times cheaper on Free and ${f.ratioGold} times cheaper on Business.`;
  if (page.srClaim) text += ` Over the last 30 days Preternix also had the higher public run success rate: ${f.oursSr.pct.toFixed(1)}% vs ${f.rivalSr.pct.toFixed(1)}%.`;
  return text;
}

function faqFor(snapshot, page, f) {
  const verified = longDate(snapshot.verifiedAt);
  const what = page.addOnText ? ` ${page.addOnText}` : '';
  const faq = [[
    `How much does ${page.oursName} cost compared with ${page.rivalShort}?`,
    `${page.oursName} costs ${per1k(f.oursFree)} per 1,000 ${page.unit} on the Apify Free plan and ${per1k(f.oursGold)} on Business. ${page.rivalName} costs ${per1k(f.rivalAllFree)}${what} on Free and ${per1k(f.rivalAllGold)} on Business. Prices verified ${verified} from the Apify Store API.`,
  ], ...page.faqExtra];
  if (page.srClaim) {
    faq.push([`Which one is more reliable?`, `In Apify's public 30-day run statistics, ${f.oursSr.pct.toFixed(1)}% of ${count(f.oursSr.total)} Preternix runs succeeded, against ${f.rivalSr.pct.toFixed(1)}% of ${count(f.rivalSr.total)} ${page.rivalShort} runs. ${page.rivalShort} has far more users and runs.`]);
  }
  faq.push([`Can I use ${page.oursName} from ChatGPT, Claude or Cursor?`, `Yes. Add https://mcp.apify.com?tools=deepmine/${page.ours} as a custom connector or remote MCP server and sign in with your Apify account. You can also run npx -y @preternix/apify-mcp with an Apify token.`]);
  return faq;
}

const css = `:root{--bg:#ffffff;--fg:#16181d;--muted:#5b6170;--line:#e3e5ea;--soft:#f5f6f8;--accent:#3346d3;--good:#13795b}
@media (prefers-color-scheme:dark){:root:not([data-theme="light"]){--bg:#0f1115;--fg:#e8eaee;--muted:#a3a9b6;--line:#2a2e37;--soft:#171a21;--accent:#8c9bff;--good:#4cc79a}}
:root[data-theme="dark"]{--bg:#0f1115;--fg:#e8eaee;--muted:#a3a9b6;--line:#2a2e37;--soft:#171a21;--accent:#8c9bff;--good:#4cc79a}
*{box-sizing:border-box}html{-webkit-text-size-adjust:100%}
body{margin:0;background:var(--bg);color:var(--fg);font:16px/1.6 system-ui,-apple-system,"Segoe UI",Roboto,sans-serif}
header,main,footer{max-width:780px;margin:0 auto;padding:0 16px}
header{display:flex;gap:16px;align-items:center;padding-top:20px;padding-bottom:8px;font-weight:600}
header a{color:var(--fg);text-decoration:none}header nav{margin-left:auto;display:flex;gap:16px;font-weight:400}
a{color:var(--accent)}h1{font-size:1.9rem;line-height:1.25;margin:24px 0 12px}h2{font-size:1.25rem;margin:36px 0 10px}h3{font-size:1.05rem;margin:22px 0 6px}
.lead{font-size:1.08rem}.verified{color:var(--muted);font-size:.92rem}
.table{overflow-x:auto;border:1px solid var(--line);border-radius:8px}
table{border-collapse:collapse;width:100%;min-width:520px;font-size:.95rem}
th,td{padding:9px 12px;border-bottom:1px solid var(--line);text-align:left;vertical-align:top}
thead th{background:var(--soft)}tbody tr:last-child td{border-bottom:0}td.num,th.num{text-align:right;white-space:nowrap}
.win{color:var(--good);font-weight:600}
code,pre{font:.88rem/1.5 ui-monospace,SFMono-Regular,Menlo,Consolas,monospace}
pre{background:var(--soft);border:1px solid var(--line);border-radius:8px;padding:12px;overflow-x:auto;white-space:pre-wrap;word-break:break-all}
footer{color:var(--muted);font-size:.9rem;border-top:1px solid var(--line);margin-top:48px;padding-top:16px;padding-bottom:32px}`;

function shell({ title, description, canonical, jsonLd = [], body }) {
  const ld = jsonLd.map((item) => `<script type="application/ld+json">${JSON.stringify(item).replace(/</g, '\\u003c')}</script>`).join('\n');
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${esc(title)}</title>
<meta name="description" content="${esc(description)}">
${canonical ? `<link rel="canonical" href="${canonical}">\n<meta property="og:url" content="${canonical}">\n` : ''}<meta property="og:type" content="article">
<meta property="og:site_name" content="Preternix">
<meta property="og:title" content="${esc(title)}">
<meta property="og:description" content="${esc(description)}">
<meta name="color-scheme" content="light dark">
<style>${css}</style>
${ld}
</head>
<body>
<header><a href="/">Preternix</a><nav><a href="/compare/google-maps-scraper/">Compare</a><a href="/llms.txt">llms.txt</a></nav></header>
<main>
${body}
</main>
<footer>
<p>Preternix publishes pay-per-result data Actors on the Apify Store under the username <code>deepmine</code>. Prices are USD and come from the public Apify Store API. Rival names belong to their owners and are used only to compare public prices and statistics.</p>
</footer>
</body>
</html>
`;
}

export function renderPage(snapshot, page) {
  const a = api(snapshot);
  const f = pageFacts(snapshot, page);
  const verified = longDate(snapshot.verifiedAt);
  const oursUrl = `https://apify.com/deepmine/${page.ours}`;
  const rivalUrl = `https://apify.com/${page.rival}`;
  const canonical = `${site}/compare/${page.slug}/`;
  const lead = leadText(snapshot, page, f);
  const faq = faqFor(snapshot, page, f);

  const priceRows = tiers.map(([tier, label]) => {
    const oursP = a.price(page.ours, base, tier);
    const rivalBaseP = a.price(page.rival, page.rivalBase, tier);
    const rivalAllP = a.sum(page.rival, [page.rivalBase, ...page.rivalAddOns], tier);
    return `<tr><th scope="row">${label}</th><td class="num win">${per1k(oursP)}</td><td class="num">${per1k(rivalBaseP)}</td>${page.rivalAddOns.length ? `<td class="num">${per1k(rivalAllP)}</td>` : ''}</tr>`;
  }).join('\n');
  const priceTable = `<div class="table"><table>
<caption class="verified">USD per 1,000 ${page.unit}. Verified ${verified} from the Apify Store API.</caption>
<thead><tr><th scope="col">Apify plan</th><th scope="col" class="num">Preternix</th><th scope="col" class="num">${esc(page.rivalShort)} base</th>${page.rivalAddOns.length ? `<th scope="col" class="num">${esc(page.rivalShort)} ${esc(page.addOnText)}</th>` : ''}</tr></thead>
<tbody>
${priceRows}
</tbody>
</table></div>`;

  const startFee = startFees[page.rival];
  const featureRows = [...page.features.map(([label, oursText, rivalKey, unitNote]) => {
    const rivalP = a.price(page.rival, rivalKey, 'FREE');
    const oursCell = oursText === 'base' ? `${per1k(f.oursFree)} per 1,000` : esc(oursText);
    const rivalCell = oursText === 'base' ? `${per1k(rivalP)} per 1,000` : `+${per1k(rivalP)} per 1,000 ${esc(unitNote ?? page.unit)}`;
    return `<tr><th scope="row">${esc(label)}</th><td>${oursCell}</td><td>${rivalCell}</td></tr>`;
  }), `<tr><th scope="row">Start fee</th><td>None</td><td>${startFee ? `${perEvent(a.price(page.rival, startFee[0], 'FREE'))} ${startFee[1]}` : 'None'}</td></tr>`].join('\n');
  const featureTable = `<div class="table"><table>
<caption class="verified">Free plan prices, USD. Business plan prices are lower for both.</caption>
<thead><tr><th scope="col">What you get</th><th scope="col">Preternix</th><th scope="col">${esc(page.rivalShort)}</th></tr></thead>
<tbody>
${featureRows}
</tbody>
</table></div>`;

  const srSection = page.srClaim ? `
<h2>30-day run success rate</h2>
<p>From Apify's public run statistics for the last 30 days. A run counts as successful when it finished with status Succeeded.</p>
<div class="table"><table>
<thead><tr><th scope="col">Actor</th><th scope="col" class="num">Public runs</th><th scope="col" class="num">Succeeded</th></tr></thead>
<tbody>
<tr><th scope="row">${esc(page.oursName)}</th><td class="num">${count(f.oursSr.total)}</td><td class="num win">${f.oursSr.pct.toFixed(1)}%</td></tr>
<tr><th scope="row">${esc(page.rivalName)}</th><td class="num">${count(f.rivalSr.total)}</td><td class="num">${f.rivalSr.pct.toFixed(1)}%</td></tr>
</tbody>
</table></div>` : '';

  const mcpUrl = `https://mcp.apify.com?tools=deepmine/${page.ours}`;
  const oursExtras = Object.entries(a.actor(page.ours).pricing.events).filter(([key]) => key !== base)
    .map(([, event]) => `Optional ${event.title.toLowerCase()}: ${per1k(tierUsd(event.usd, 'FREE'))} per 1,000 ${page.unit}, only when you turn ${event.title.toLowerCase()} on.`);
  const body = `<article>
<h1>${esc(page.h1)}</h1>
<p class="lead">${esc(lead)}</p>
<p class="verified">Verified ${verified} from the public Apify Store API. See <a href="${oursUrl}">${esc(page.oursName)} pricing</a> and <a href="${rivalUrl}">${esc(page.rivalName)} pricing</a>.</p>

<h2>Price per 1,000 ${page.unit}</h2>
${priceTable}

<h2>What is included</h2>
${featureTable}
<h3>Also included with Preternix</h3>
<ul>
${[...page.oursOnly, ...oursExtras].map((item) => `<li>${esc(item)}</li>`).join('\n')}
</ul>
${srSection}

<h2>Use it from an AI agent</h2>
<p>Add this URL as a custom connector in Claude or ChatGPT, or as a remote MCP server in Cursor, VS Code or Windsurf. Sign in with your Apify account; no token goes in your config.</p>
<pre><code>${mcpUrl}</code></pre>
<p>Claude Code:</p>
<pre><code>claude mcp add --transport http preternix "${mcpUrl}"</code></pre>
<p>Or run the Preternix MCP server locally with an Apify token: <code>npx -y @preternix/apify-mcp</code>.</p>

<h2>Frequently asked questions</h2>
${faq.map(([q, ans]) => `<h3>${esc(q)}</h3>\n<p>${esc(ans)}</p>`).join('\n')}

<h2>More comparisons</h2>
<ul>
${pages.filter((other) => other.slug !== page.slug).map((other) => `<li><a href="/compare/${other.slug}/">${esc(other.h1)}</a></li>`).join('\n')}
</ul>
</article>`;

  const offers = [['FREE', 'Apify Free plan'], ['GOLD', 'Apify Business plan']].map(([tier, name]) => ({
    '@type': 'Offer', name, priceCurrency: 'USD', price: (a.price(page.ours, base, tier) * 1000).toFixed(3),
    priceSpecification: {
      '@type': 'UnitPriceSpecification', priceCurrency: 'USD', price: Number((a.price(page.ours, base, tier) * 1000).toFixed(3)),
      referenceQuantity: { '@type': 'QuantitativeValue', value: 1000, unitText: page.unit },
    },
    url: oursUrl,
  }));
  const jsonLd = [
    {
      '@context': 'https://schema.org', '@type': 'SoftwareApplication', name: page.oursName,
      applicationCategory: 'BusinessApplication', operatingSystem: 'Web (Apify platform)', url: oursUrl,
      description: `${page.oursName} on the Apify Store: ${per1k(f.oursFree)} per 1,000 ${page.unit} on the Free plan, no start fee.`,
      publisher: { '@type': 'Organization', name: 'Preternix', url: site },
      offers,
    },
    {
      '@context': 'https://schema.org', '@type': 'FAQPage', url: canonical,
      mainEntity: faq.map(([q, ans]) => ({ '@type': 'Question', name: q, acceptedAnswer: { '@type': 'Answer', text: ans } })),
    },
  ];
  const description = `${page.oursName}: ${per1k(f.oursFree)} per 1,000 ${page.unit} on the Apify Free plan vs ${per1k(f.rivalAllFree)} for ${page.rivalShort}${page.addOnText ? ` ${page.addOnText}` : ''}. Verified ${verified}.`;
  return shell({ title: page.title, description, canonical, jsonLd, body });
}

// ---------- text files ----------

// One sentence on the MCP server's tools, from the tool catalog.
export function mcpLine() {
  const names = tools.map((tool) => tool.title);
  return `It offers ${tools.length} tools including ${names.slice(0, -1).join(', ')} and ${names.at(-1)}.`;
}

export function renderLlms(snapshot) {
  const a = api(snapshot);
  const verified = longDate(snapshot.verifiedAt);
  const tierLine = (slug, key) => tiers.map(([tier]) => per1k(a.price(slug, key, tier))).join(' / ');
  const line = ([slug, name, unit, note]) => {
    const extras = Object.entries(a.actor(slug).pricing.events).filter(([key]) => key !== base)
      .map(([, event]) => `${event.title}: ${per1k(tierUsd(event.usd, 'FREE'))} per 1,000 extra.`);
    return `- [${name}](https://apify.com/deepmine/${slug}): ${tierLine(slug, base)} per 1,000 ${unit}. ${note}${extras.length ? ` ${extras.join(' ')}` : ''} Hosted MCP: https://mcp.apify.com?tools=deepmine/${slug}`;
  };
  const flagship = ours.slice(0, 6);
  const more = ours.slice(6);
  const bundle = ['google-maps-scraper', 'google-maps-reviews-scraper', 'tiktok-search-api', 'instagram-reels-search', 'youtube-scraper', 'linkedin-jobs-search', 'meta-ad-library']
    .map((slug) => `deepmine/${slug}`).join(',');
  return `# Preternix

> Preternix publishes low-cost, pay-per-result data scrapers (Apify Actors) for Google Maps, TikTok, YouTube, LinkedIn Jobs, Instagram, Meta Ads, Reddit, Threads and Amazon. The Actors run on the Apify platform under the username \`deepmine\`. There are no start fees and no logins or cookies, and runs use 512 MB by default. Prices are USD per 1,000 results for the Apify Free / Starter / Scale / Business plans, verified ${verified} from the Apify Store API.

Each Store page at apify.com/deepmine/<actor-slug> shows current prices, the input schema and example output. Results can be read as JSON, CSV or Excel from the run's dataset.

## Flagship Actors

${flagship.map(line).join('\n')}

## Comparisons

${pages.map((page) => `- [${page.h1}](${site}/compare/${page.slug}/): ${page.oursName} vs ${page.rivalName}, prices${page.srClaim ? ' and 30-day success rates' : ''}.`).join('\n')}

## Use from AI agents

- Apify hosted MCP server (sign in with your Apify account, no token in config): https://mcp.apify.com?tools=deepmine/<actor-slug>
- Several Actors in one connector: https://mcp.apify.com?tools=${bundle}
- Preternix MCP server for any MCP client: \`npx -y @preternix/apify-mcp\` with \`APIFY_TOKEN\` set. ${mcpLine()} Package: https://www.npmjs.com/package/@preternix/apify-mcp
- No Apify account: agents can buy a prepaid, spend-capped token at https://agi.apify.com
- REST: POST https://api.apify.com/v2/acts/deepmine~<actor-slug>/run-sync-get-dataset-items?maxTotalChargeUsd=0.5 with the Actor input as the JSON body.

## AI-ready output

- Google Maps Scraper, TikTok Scraper and TikTok Search API: set \`"includeRagMarkdown": true\` for a short cited Markdown summary per row.
- YouTube Scraper and Reddit Scraper: set \`"outputFormat": "rag_markdown"\`.
- TikTok Scraper: \`"fields"\` returns only the columns you list. \`"proxyCountryCode"\` targets a country.
- YouTube Scraper: \`"fastMode": true\` for quick listing-only searches.
- LinkedIn Jobs Search: \`"minSalary"\` and \`"maxTotalResults"\`.

## Optional

${more.map(line).join('\n')}
`;
}

export function renderRobots() {
  const bots = ['GPTBot', 'OAI-SearchBot', 'ChatGPT-User', 'ClaudeBot', 'Claude-SearchBot', 'Claude-User', 'PerplexityBot', 'Perplexity-User', 'Googlebot', 'Bingbot'];
  return `${bots.map((bot) => `User-agent: ${bot}\nAllow: /\n`).join('\n')}
User-agent: *
Allow: /

Sitemap: ${site}/sitemap.xml
`;
}

export function sitemapUrls() {
  return [`${site}/`, `${site}/llms.txt`, ...pages.map((page) => `${site}/compare/${page.slug}/`)];
}

export function renderSitemap(snapshot) {
  return `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
${sitemapUrls().map((url) => `  <url><loc>${url}</loc><lastmod>${snapshot.verifiedAt}</lastmod></url>`).join('\n')}
</urlset>
`;
}

export function render404() {
  const body = `<article>
<h1>Page not found</h1>
<p>This page does not exist. Try one of these instead:</p>
<ul>
<li><a href="/">Preternix home</a></li>
<li><a href="/llms.txt">Preternix Actors and prices (llms.txt)</a></li>
${pages.map((page) => `<li><a href="/compare/${page.slug}/">${esc(page.h1)}</a></li>`).join('\n')}
</ul>
</article>`;
  return shell({ title: 'Page not found | Preternix', description: 'This page does not exist on preternix.com.', body })
    .replace('<meta name="color-scheme"', '<meta name="robots" content="noindex">\n<meta name="color-scheme"');
}

export function renderHeaders() {
  return `/llms.txt
  Content-Type: text/plain; charset=utf-8
  Cache-Control: public, max-age=3600
/robots.txt
  Content-Type: text/plain; charset=utf-8
/sitemap.xml
  Content-Type: application/xml; charset=utf-8
/compare/*
  Cache-Control: public, max-age=3600
`;
}

// Every generated file, keyed by its path inside site-ai-pack/.
export function renderAll(snapshot) {
  return {
    'llms.txt': renderLlms(snapshot),
    'robots.txt': renderRobots(),
    'sitemap.xml': renderSitemap(snapshot),
    '404.html': render404(),
    '_headers': renderHeaders(),
    ...Object.fromEntries(pages.map((page) => [`compare/${page.slug}/index.html`, renderPage(snapshot, page)])),
  };
}

async function writeAll(files) {
  for (const [path, text] of Object.entries(files)) {
    const target = new URL(path, outDir);
    await mkdir(new URL('./', target), { recursive: true });
    await writeFile(target, text);
  }
}

if (process.argv[1] && import.meta.url === new URL(process.argv[1], 'file:').href) {
  const live = await fetchSnapshot();
  if (process.argv[2] === '--write') {
    const files = renderAll(live);
    await writeFile(snapshotFile, `${JSON.stringify(live, null, 2)}\n`);
    await writeAll(files);
    console.log(`Wrote ${Object.keys(files).length} files to site-ai-pack/ with prices verified ${live.verifiedAt}.`);
  } else {
    const saved = JSON.parse(await readFile(snapshotFile, 'utf8'));
    for (const [id, actor] of Object.entries(live.actors)) {
      assert.deepEqual(saved.actors[id]?.pricing, actor.pricing, `${id}: live price changed; run npm run site:build`);
    }
    assert.deepEqual(Object.keys(saved.actors).sort(), Object.keys(live.actors).sort());
    // Reliability claims must still hold on today's numbers.
    for (const page of pages.filter((entry) => entry.srClaim)) pageFacts(live, page);
    const drift = pages.filter((page) => page.srClaim).map((page) => {
      const [was, now] = [saved, live].map((snap) => api(snap).sr(page.ours).pct.toFixed(1));
      return `${page.slug} ${was}% -> ${now}%`;
    });
    const files = renderAll(saved);
    for (const [path, text] of Object.entries(files)) {
      assert.equal(await readFile(new URL(path, outDir), 'utf8'), text, `site-ai-pack/${path} differs from the snapshot render`);
    }
    console.log(`Verified ${Object.keys(live.actors).length} Actor prices, ${pages.filter((p) => p.srClaim).length} reliability claims and ${Object.keys(files).length} files. Preternix 30-day success rate (snapshot -> live): ${drift.join(', ')}.`);
  }
}
