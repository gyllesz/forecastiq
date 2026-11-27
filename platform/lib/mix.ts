// A brand's forecast split across its products by recent order mix, and priced per product.
// The mix comes from public/sku-mix.json (scripts/sku-mix.py): each product's share of the
// brand's gross orders over the 12 months to each month. It is an assumption, not a forecast.

export interface MixRow {
  sku: string;
  name: string;
  share: number;
}

export interface MixFile {
  basis: string;
  brands: Record<string, Record<string, MixRow[]>>;
}

/** The mix for the as-of month, else the latest month before it; a brand with none is one product. */
export function mixFor(file: MixFile | null, brand: string, asOf: string): MixRow[] {
  const months = file?.brands[brand];
  const key = months ? Object.keys(months).filter((m) => m <= asOf).sort().at(-1) : undefined;
  return key ? months![key] : [{ sku: brand, name: brand, share: 1 }];
}

/** Share-weighted price per unit (shares rescaled to add up to 1); null until every product has a price. */
export function brandPrice(mix: MixRow[], prices: Record<string, number>): number | null {
  if (mix.some((r) => !(prices[r.sku] > 0))) return null;
  const sum = mix.reduce((n, r) => n + r.share, 0) || 1;
  return mix.reduce((n, r) => n + r.share * prices[r.sku], 0) / sum;
}

export interface ProductRow extends MixRow {
  units: number;
  price: number | null;
  revenue: number | null;
}

/** Shares are rescaled to add up to exactly 1, so the products always sum to the plan's total. */
export function productSplit(mix: MixRow[], units: number, prices: Record<string, number>): ProductRow[] {
  const sum = mix.reduce((n, r) => n + r.share, 0) || 1;
  return mix.map((r) => {
    const price = prices[r.sku] > 0 ? prices[r.sku] : null;
    const u = (units * r.share) / sum;
    return { ...r, units: u, price, revenue: price === null ? null : u * price };
  });
}
