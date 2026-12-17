// Turns raw Actor rows into compact rows an agent can read: picked fields only, no empty
// values, long text cut at a word boundary, long lists cut to their first entries.

export const TEXT_CAP = 400;
export const LIST_CAP = 10;
/** Characters one long-form field (such as transcripts) may use across all rows of a result. */
export const LONG_TEXT_BUDGET = 75_000;
const DEPTH_CAP = 4;

type Row = Record<string, unknown>;

export interface CompactOptions {
  /** Fields to keep, in order. Undefined keeps every field. */
  fields?: string[] | undefined;
  /** Skip all shortening. */
  raw?: boolean;
  /** Character caps for named long-form top-level fields. Rows share LONG_TEXT_BUDGET per field. */
  longText?: Record<string, number>;
}

function isEmpty(value: unknown) {
  return value === null || value === undefined || value === ''
    || (Array.isArray(value) && value.length === 0)
    || (typeof value === 'object' && !Array.isArray(value) && Object.keys(value as object).length === 0);
}

export function shorten(text: string, cap: number): string {
  if (text.length <= cap) return text;
  const cut = text.slice(0, cap);
  const space = cut.lastIndexOf(' ');
  return `${(space > cap * 0.8 ? cut.slice(0, space) : cut).trimEnd()}…`;
}

export function compactRows(rows: Row[], options: CompactOptions): { items: Row[]; truncated: boolean } {
  let truncated = false;
  const squeeze = (value: unknown, cap: number, depth: number): unknown => {
    if (typeof value === 'string') {
      const short = shorten(value, cap);
      if (short !== value) truncated = true;
      return short;
    }
    if (Array.isArray(value)) {
      if (value.length > LIST_CAP) truncated = true;
      return value.slice(0, LIST_CAP).map((entry) => squeeze(entry, cap, depth + 1)).filter((entry) => !isEmpty(entry));
    }
    if (value && typeof value === 'object') {
      if (depth >= DEPTH_CAP) {
        // Too deep to keep as structure: keep a short JSON summary instead.
        truncated = true;
        return shorten(JSON.stringify(value), Math.min(cap, 200));
      }
      const out: Row = {};
      for (const [key, entry] of Object.entries(value)) {
        const small = squeeze(entry, cap, depth + 1);
        if (!isEmpty(small)) out[key] = small;
      }
      return out;
    }
    return value;
  };

  // Long-form fields keep their own cap, shrunk so many rows together stay inside the budget.
  const caps: Record<string, number> = {};
  for (const [key, cap] of Object.entries(options.longText ?? {})) {
    const present = rows.filter((row) => Object.hasOwn(row, key) && !isEmpty(row[key])).length;
    caps[key] = Math.max(TEXT_CAP, Math.min(cap, Math.floor(LONG_TEXT_BUDGET / Math.max(1, present))));
  }
  const items = rows.map((row) => {
    const keys = options.fields ?? Object.keys(row);
    const out: Row = {};
    for (const key of keys) {
      if (!Object.hasOwn(row, key)) continue;
      const value = options.raw ? row[key] : squeeze(row[key], caps[key] ?? TEXT_CAP, 1);
      if (options.raw ? value !== undefined : !isEmpty(value)) out[key] = value;
    }
    return out;
  });
  return { items, truncated };
}

/**
 * Most bytes one tool result may take on the wire. Rows travel twice (structuredContent plus its
 * JSON text copy), and stock MCP SDK stdio clients close the session on a line over 10 MiB, so the
 * cap stays well below that even for includeRaw.
 */
export const RESULT_BYTE_CAP = 4 * 1024 * 1024;

/** Bytes a value adds to a tool result: its JSON plus the escaped copy inside the text content. */
export function wireBytes(value: unknown): number {
  const json = JSON.stringify(value) ?? 'null';
  return Buffer.byteLength(json) + Buffer.byteLength(JSON.stringify(json));
}

/** Shortens a row's largest values until it fits `budget` wire bytes. Always makes progress. */
function shrinkRow(row: Row, budget: number): Row {
  const out: Row = { ...row };
  for (let round = 0; round < 200; round++) {
    const size = wireBytes(out);
    if (size <= budget) break;
    const sizes = Object.keys(out).map((key) => [key, wireBytes(out[key])] as const);
    if (!sizes.length) break;
    const [key, valueSize] = sizes.reduce((big, entry) => (entry[1] > big[1] ? entry : big));
    const keep = Math.max(0, (valueSize - (size - budget)) / valueSize) * 0.9;
    const value = out[key];
    const before = valueSize;
    if (typeof value === 'string') out[key] = shorten(value, Math.floor(value.length * keep));
    else if (Array.isArray(value)) out[key] = value.slice(0, Math.floor(value.length * keep));
    else if (value && typeof value === 'object') {
      const text = JSON.stringify(value);
      out[key] = shorten(text, Math.floor(text.length * keep));
    }
    const after = wireBytes(out[key]);
    if (after >= before || (typeof out[key] === 'string' && (out[key] as string).length < 2)) delete out[key];
  }
  return out;
}

/**
 * Keeps the longest prefix of rows that fits `budget` wire bytes. When even the first row is too big,
 * it is kept with its largest values shortened, so the agent always sees at least one row.
 */
export function fitRows(rows: Row[], budget: number): { items: Row[]; dropped: number; shortened: boolean } {
  const items: Row[] = [];
  let used = 0;
  let shortened = false;
  for (const row of rows) {
    const size = wireBytes(row) + 4; // separators in both copies
    if (used + size <= budget) {
      items.push(row);
      used += size;
      continue;
    }
    if (!items.length) {
      items.push(shrinkRow(row, budget));
      shortened = true;
    }
    break;
  }
  return { items, dropped: rows.length - items.length, shortened };
}
