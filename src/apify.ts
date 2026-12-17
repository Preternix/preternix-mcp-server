export interface ApifyOptions {
  /** Missing when the server starts without APIFY_TOKEN; tool calls then explain how to set it. */
  token?: string | undefined;
  timeoutSecs: number;
  maxTotalChargeUsd: number;
  fetch?: typeof fetch;
}

export interface DatasetQuery {
  /** Top-level fields Apify should return for each row. */
  fields?: string[] | undefined;
  /** Most rows to return. */
  limit: number;
}

export interface Dataset {
  items: Record<string, unknown>[];
  /** Rows in the run's dataset, when Apify reports more than it returned. */
  total?: number;
  /** Set when the run did not succeed and these are the rows it saved before it stopped. */
  stopped?: { runId: string; status: string };
}

export class ApifyError extends Error {}

const API = 'https://api.apify.com/v2';
export const runLink = (runId: string) => `https://console.apify.com/view/runs/${runId}`;
/** API link to every row of a run's dataset: the named run, or else this Actor's latest run on the token's account. */
export const datasetLink = (actorId: string, runId?: string) => (runId
  ? `${API}/actor-runs/${encodeURIComponent(runId)}/dataset/items?format=json&clean=true`
  : `${API}/acts/${encodeURIComponent(actorId)}/runs/last/dataset/items?format=json&clean=true`);

export const MEMORY_MB = 512;

const byStatus: Record<number, string> = {
  400: 'Apify rejected the Actor input or run options. Check the tool arguments and try again.',
  401: 'Apify rejected APIFY_TOKEN. Check that the token in your MCP client config is valid.',
  402: 'Your Apify account cannot cover this run. Check your balance and plan limits in Apify Console.',
  403: 'This Apify token cannot run the Actor. Check the token permissions and your plan.',
  404: 'Apify could not find this Actor. Update @preternix/apify-mcp to the newest version, then try again.',
  408: 'Apify stopped waiting for the run. Check Apify Console before retrying with a smaller limit.',
  429: 'Apify rate limited the request. Wait before retrying.',
  504: 'Apify did not finish the run in time. Check Apify Console before retrying.',
};

const byType: Record<string, string> = {
  'not-enough-usage-to-run-paid-actor': byStatus[402]!,
  'actor-memory-limit-exceeded': `Your Apify account has no free memory for a ${MEMORY_MB} MB run. Wait for other runs to finish or raise the plan memory limit.`,
  'run-timeout-exceeded': byStatus[408]!,
};

interface Failure {
  message: string;
  /** The run Apify started, when the error names it. */
  run?: { id: string; status: string };
}

async function readError(response: Response, token: string): Promise<Failure> {
  let error: { type?: unknown; message?: unknown } | undefined;
  try {
    error = ((await response.json()) as { error?: typeof error })?.error;
  } catch {
    // Not JSON: fall back to the status message.
  }
  const type = typeof error?.type === 'string' ? error.type : '';
  const message = typeof error?.message === 'string'
    ? error.message.split(token).join('***').replace(/[\u2013\u2014]/g, '-').replace(/\s+/g, ' ').trim() : '';
  if (type === 'run-failed') {
    const match = message.match(/run ID: ([A-Za-z0-9]+), status: ([A-Z-]+)/);
    const run = match ? { id: match[1]!, status: match[2]! } : undefined;
    const where = run ? ` with status ${run.status}. Open ${runLink(run.id)} for its log` : '';
    const hint = run?.status === 'TIMED-OUT'
      ? ' Use a smaller limit, or raise APIFY_TIMEOUT_SECONDS.'
      : ' Check the input, then try again.';
    return { message: `The Actor run did not succeed${where}.${hint}`, ...(run ? { run } : {}) };
  }
  if (type === 'invalid-input' && message) return { message: `Apify rejected the Actor input: ${message.slice(0, 300)}` };
  const known = Object.hasOwn(byType, type) ? byType[type] : undefined;
  return { message: known ?? byStatus[response.status] ?? `Apify returned HTTP ${response.status}. Check Apify Console before retrying.` };
}

function datasetQuery(query: DatasetQuery) {
  return new URLSearchParams({
    limit: String(query.limit), ...(query.fields?.length ? { fields: query.fields.join(',') } : {}),
  });
}

function rowsOf(items: unknown): Record<string, unknown>[] {
  if (!Array.isArray(items) || items.some((row) => !row || typeof row !== 'object' || Array.isArray(row))) {
    throw new ApifyError('Apify returned an unexpected dataset shape. Check the run in Apify Console.');
  }
  return items as Record<string, unknown>[];
}

function totalOf(response: Response, returned: number) {
  const total = Number(response.headers.get('x-apify-pagination-total'));
  return Number.isSafeInteger(total) && total > returned ? { total } : {};
}

/** Rows a run saved before it stopped. Every one of them is billed, so the agent should see them. */
async function savedRows(run: { id: string; status: string }, token: string, options: ApifyOptions, signal: AbortSignal, query: DatasetQuery) {
  try {
    const response = await (options.fetch ?? fetch)(new URL(`${API}/actor-runs/${run.id}/dataset/items?${datasetQuery(query)}`), {
      method: 'GET', headers: { Authorization: `Bearer ${token}`, Accept: 'application/json' }, signal, redirect: 'error',
    });
    if (!response.ok) return undefined;
    const items = rowsOf(await response.json());
    return items.length ? { items, ...totalOf(response, items.length), stopped: { runId: run.id, status: run.status } } : undefined;
  } catch {
    return undefined;
  }
}

/** Runs an Actor by its Apify Actor ID (never by Store name, which can change) and returns its rows. */
export async function runActor(
  actorId: string, input: Record<string, unknown>, options: ApifyOptions, callerSignal: AbortSignal, query: DatasetQuery,
): Promise<Dataset> {
  const token = options.token;
  if (!token) {
    throw new ApifyError('APIFY_TOKEN is not set. Add your Apify API token (https://console.apify.com/account/integrations) to the server environment and restart the server.');
  }
  const url = new URL(`${API}/acts/${encodeURIComponent(actorId)}/run-sync-get-dataset-items`);
  url.search = new URLSearchParams({
    build: 'latest', memory: String(MEMORY_MB), timeout: String(options.timeoutSecs),
    maxTotalChargeUsd: String(options.maxTotalChargeUsd), ...Object.fromEntries(datasetQuery(query)),
  }).toString();
  const deadline = AbortSignal.timeout((options.timeoutSecs + 5) * 1000);
  const signal = AbortSignal.any([deadline, callerSignal]);
  try {
    const response = await (options.fetch ?? fetch)(url, {
      method: 'POST',
      headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify(input), signal, redirect: 'error',
    });
    if (!response.ok) {
      const failure = await readError(response, token);
      const saved = failure.run ? await savedRows(failure.run, token, options, signal, query) : undefined;
      if (saved) return saved;
      throw new ApifyError(failure.message);
    }
    let items: unknown;
    try {
      items = await response.json();
    } catch (cause) {
      if (signal.aborted) throw cause;
      throw new ApifyError('Apify returned an unreadable dataset. Check the run in Apify Console.');
    }
    const rows = rowsOf(items);
    return { items: rows, ...totalOf(response, rows.length) };
  } catch (error) {
    if (error instanceof ApifyError) throw error;
    if (callerSignal.aborted) throw new ApifyError('The client stopped waiting. The run may still finish. Check Apify Console before starting another.');
    if (deadline.aborted) {
      throw new ApifyError(`No result after ${options.timeoutSecs + 5} seconds. Check Apify Console before retrying. Use a smaller limit or raise APIFY_TIMEOUT_SECONDS (max 240).`);
    }
    throw new ApifyError('Could not reach Apify. Check your connection and Apify Console before retrying.');
  }
}
