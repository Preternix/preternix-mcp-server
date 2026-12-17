export type Usd = number | Record<string, number>;

export interface Pricing {
  model: string;
  effectiveAt: string;
  events: Record<string, { title: string; usd: Usd }>;
}

export const RESULT_EVENT = 'apify-default-dataset-item';

/** USD for one event on a plan tier (FREE, BRONZE, SILVER, GOLD). */
export const tierUsd = (usd: Usd, tier: string): number => (typeof usd === 'number' ? usd : usd[tier] ?? NaN);

/** USD per 1,000 events: $0.07, $0.035, $0.65. */
export const perThousand = (usd: Usd, tier: string) => `$${(tierUsd(usd, tier) * 1000).toFixed(3).replace(/(\.\d\d)0$/, '$1')}`;

/** Keep the six decimal places used by per-result rates without floating-point noise. */
export const dollars = (value: number) => `$${Number(value.toFixed(6))}`;
