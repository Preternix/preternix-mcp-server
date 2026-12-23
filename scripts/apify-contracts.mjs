// Live contract check for the curated tools. Needs a build first (it reads dist/catalog.js).
//   node scripts/apify-contracts.mjs           verify the saved snapshot and every curated mapping against live Actors
//   node scripts/apify-contracts.mjs --write   refresh src/actors.json and PRICING.md from the public Apify API
// Only public, read-only Apify API GETs. No token, no Actor runs.
import assert from 'node:assert/strict';
import { readFile, readdir, writeFile } from 'node:fs/promises';
import { Ajv } from 'ajv';
import { tools } from '../dist/catalog.js';
import { perThousand, RESULT_EVENT } from '../dist/pricing.js';

export { perThousand };

const root = new URL('../', import.meta.url);
const snapshotFile = new URL('src/actors.json', root);
const pricingDoc = new URL('PRICING.md', root);

// Input schema keywords that matter for validation. Titles, descriptions and editor hints stay out.
const supported = new Set([
  'type', 'properties', 'required', 'additionalProperties', 'items', 'enum', 'pattern',
  'minimum', 'maximum', 'minItems', 'maxItems', 'uniqueItems', 'minLength', 'maxLength', 'nullable',
]);

function project(field) {
  const result = {};
  for (const [key, value] of Object.entries(field)) {
    if (!supported.has(key)) continue;
    if (key === 'properties') result[key] = Object.fromEntries(Object.entries(value).map(([name, child]) => [name, project(child)]));
    else if (key === 'items') result[key] = project(value);
    else result[key] = value;
  }
  if (field.type === 'array' && !result.items) {
    if (field.editor === 'stringList') result.items = { type: 'string' };
    if (field.editor === 'requestListSources') result.items = { type: 'object', properties: { url: { type: 'string' } }, required: ['url'] };
  }
  return result;
}

async function getData(url) {
  let response;
  for (let attempt = 0; attempt < 6; attempt += 1) {
    response = await fetch(url, { redirect: 'error', signal: AbortSignal.timeout(20_000) });
    if (response.status !== 429 && response.status < 500) break;
    await new Promise((resolve) => setTimeout(resolve, 500 * 2 ** attempt + Math.random() * 500));  // the public API limits bursts
  }
  if (!response.ok) throw new Error(`Apify returned HTTP ${response.status} for ${url}`);
  return (await response.json()).data;
}

function currentPricing(actor) {
  const price = actor.pricingInfos.filter((entry) => Date.parse(entry.startedAt) <= Date.now())
    .sort((a, b) => Date.parse(b.startedAt) - Date.parse(a.startedAt))[0];
  assert.equal(price?.pricingModel, 'PAY_PER_EVENT', `${actor.name}: unsupported pricing model`);
  const events = Object.fromEntries(Object.entries(price.pricingPerEvent.actorChargeEvents).map(([name, event]) => {
    const usd = event.eventPriceUsd ?? Object.fromEntries(Object.entries(event.eventTieredPricingUsd)
      .map(([tier, entry]) => [tier, entry.tieredEventPriceUsd]));
    return [name, { title: event.eventTitle, usd }];
  }));
  assert.ok(events[RESULT_EVENT], `${actor.name}: no per-result event`);
  return { model: price.pricingModel, effectiveAt: price.startedAt, events };
}

/** Every Actor this package calls, as Store name and pinned Actor ID: the MCP tools, then the n8n templates. */
export async function actorIds() {
  const saved = JSON.parse(await readFile(snapshotFile, 'utf8'));
  const byId = new Map(Object.entries(saved).map(([name, contract]) => [contract.id, name]));
  const ids = new Map(tools.map((tool) => [tool.actor, tool.actorId]));
  const dir = new URL('n8n-workflows/', root);
  for (const file of (await readdir(dir)).filter((name) => name.endsWith('.json')).sort()) {
    const text = await readFile(new URL(file, dir), 'utf8');
    for (const [, id] of text.matchAll(/api\.apify\.com\/v2\/acts\/([^/?"]+)\//g)) {
      assert.ok(byId.has(id), `n8n-workflows/${file}: Actor ${id} is not an Actor ID in src/actors.json`);
      ids.set(byId.get(id), id);
    }
  }
  return [...ids];
}

/** Reads one Actor by its pinned ID. A Store username or slug change fails loudly here, while calls keep working. */
export async function fetchActor([name, id]) {
  const api = `https://api.apify.com/v2/acts/${id}`;
  const [actor, build] = await Promise.all([getData(api), getData(`${api}/builds/default`)]);
  assert.equal(actor.id, id);
  assert.equal(`${actor.username}/${actor.name}`, name,
    `${id} is now ${actor.username}/${actor.name} on Apify, not ${name}. Calls go by Actor ID and still work; update the Store name in src/catalog.ts, then run npm run update:contracts.`);
  assert.equal(actor.isPublic, true, `${name}: not public`);
  assert.equal(actor.isDeprecated, false, `${name}: deprecated`);
  assert.equal(build.id, actor.taggedBuilds.latest.buildId, `${name}: default build is not latest`);
  assert.ok(build.actorDefinition.minMemoryMbytes <= 512, `${name}: requires over 512 MB`);
  const source = typeof build.inputSchema === 'string' ? JSON.parse(build.inputSchema) : build.inputSchema;
  assert.equal(source.type, 'object');
  const suggested = Object.fromEntries(Object.entries(source.properties)
    .map(([field, spec]) => [field, spec.enumSuggestedValues ?? spec.items?.enumSuggestedValues])
    .filter(([, values]) => Array.isArray(values)));
  const storage = build.actorDefinition.storages?.datasets?.default ?? build.actorDefinition.storages?.dataset ?? {};
  const outputFields = new Set(Object.keys(storage.fields?.properties ?? {}));
  for (const view of Object.values(storage.views ?? {})) {
    for (const field of view.transformation?.fields ?? []) outputFields.add(field.split('.')[0]);
  }
  assert.ok(outputFields.size, `${name}: no dataset fields or views`);
  return [name, {
    id,
    title: actor.title,
    inputSchema: {
      type: 'object',
      properties: Object.fromEntries(Object.entries(source.properties).map(([field, spec]) => [field, project(spec)])),
      ...(source.required?.length ? { required: source.required } : {}),
      additionalProperties: false,
    },
    suggested,
    pricing: currentPricing(actor),
    outputFields: [...outputFields].sort(),
  }];
}

export async function fetchContracts() {
  return Object.fromEntries(await Promise.all((await actorIds()).map(fetchActor)));
}

// Free and Business prices per 1,000 results.
export function readmePrice(contract) {
  const { usd } = contract.pricing.events[RESULT_EVENT];
  return `${perThousand(usd, 'FREE')} / ${perThousand(usd, 'GOLD')}`;
}

export function priceTable(snapshot) {
  const money = (value) => `$${value.toFixed(6).replace(/0+$/, '').replace(/\.$/, '')}`;
  const lines = [
    '# Preternix Apify MCP pricing', '',
    'Apify bills each saved result. The MCP server adds no fee. Rates below are in USD per result. Check the linked Store pages for current prices.', '',
    '| MCP tool | Actor and event | Free | Starter | Scale | Business and higher | Effective date (UTC) |',
    '| --- | --- | ---: | ---: | ---: | ---: | ---: |',
  ];
  for (const tool of tools) {
    const actor = snapshot[tool.actor];
    for (const event of Object.values(actor.pricing.events)) {
      if (typeof event.usd !== 'number') {
        for (const tier of ['PLATINUM', 'DIAMOND']) {
          if (tier in event.usd) assert.equal(event.usd.GOLD, event.usd[tier], `${tool.actor}: ${tier} differs from GOLD`);
        }
      }
      const prices = typeof event.usd === 'number' ? Array(4).fill(event.usd)
        : [event.usd.FREE, event.usd.BRONZE, event.usd.SILVER, event.usd.GOLD];
      lines.push(`| \`${tool.name}\` | [${tool.actor.split('/')[1]}](https://apify.com/${tool.actor}): ${event.title} | ${prices.map(money).join(' | ')} | ${actor.pricing.effectiveAt.slice(0, 10)} |`);
    }
  }
  return `${lines.join('\n')}\n`;
}

/** The example and samples, plus one copy per enum choice, so every parameter and choice is exercised. */
export function coverage(tool) {
  const bases = [tool.example, ...(tool.samples ?? [])];
  const cases = [...bases];
  for (const base of bases) {
    for (const [name, spec] of Object.entries(tool.params)) {
      for (const value of spec.enum ?? []) cases.push({ ...base, [name]: value });
    }
  }
  for (const name of Object.keys(tool.params)) {
    assert.ok(bases.some((args) => args[name] !== undefined), `${tool.name}: no example or sample uses ${name}`);
  }
  return cases;
}

/** Every value a curated mapping writes must be valid for the Actor and inside its suggested choices. */
export function checkTool(tool, contract) {
  const validate = new Ajv({ strict: true, allowUnionTypes: true }).compile(contract.inputSchema);
  for (const field of tool.owns) assert.ok(Object.hasOwn(contract.inputSchema.properties, field), `${tool.name}: Actor has no ${field} input`);
  const cases = coverage(tool);
  for (const args of cases) {
    const limit = args.limit ?? tool.limit.default;
    const input = tool.build(args, limit);
    assert.ok(validate(input), `${tool.name} ${JSON.stringify(args)}: ${JSON.stringify(validate.errors?.[0])}`);
    for (const [field, value] of Object.entries(input)) {
      const allowed = contract.suggested[field];
      if (!allowed) continue;
      for (const entry of [value].flat()) assert.ok(allowed.includes(entry), `${tool.name}: ${field}=${entry} is not an Actor choice`);
    }
    for (const field of tool.fields(args)) assert.ok(contract.outputFields.includes(field), `${tool.name}: Actor output has no ${field}`);
  }
  return cases.length;
}

if (process.argv[1] && import.meta.url === new URL(process.argv[1], 'file:').href) {
  const live = await fetchContracts();
  if (process.argv[2] === '--write') {
    await writeFile(snapshotFile, `${JSON.stringify(live, null, 2)}\n`);
    await writeFile(pricingDoc, priceTable(live));
  } else {
    const saved = JSON.parse(await readFile(snapshotFile, 'utf8'));
    for (const [id, contract] of Object.entries(live)) {
      assert.deepEqual(saved[id], contract, `${id}: live contract drift (review, then run npm run update:contracts)`);
    }
    assert.deepEqual(Object.keys(saved).sort(), Object.keys(live).sort());
    assert.equal(await readFile(pricingDoc, 'utf8'), priceTable(live), 'PRICING.md has drifted (run npm run update:contracts)');
  }
  let cases = 0;
  for (const tool of tools) cases += checkTool(tool, live[tool.actor]);
  const params = tools.reduce((count, tool) => count + Object.keys(tool.params).length, 0);
  console.log(`Verified ${tools.length} tools (${params} curated parameters, ${cases} mapped inputs, default fields and prices) against ${Object.keys(live).length} live public Actors.`);
}
