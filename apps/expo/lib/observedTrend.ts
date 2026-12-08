import { marketSourceIsSimulated, purchaseSourceLink, type AgentObservation, type AgentRun, type AgentTask } from './agentWorkspace';

type PricePoint = { amount: number; time: number };
export type PriceSeries = { id: string; label: string; shortLabel?: string; source: string; simulated?: boolean; productId?: string; points: PricePoint[] };

function normalized(value: unknown) {
  return typeof value === 'string' ? value.trim().toLowerCase() : '';
}

/** Keep each listing on its own time axis, scoped to the watch's data source. */
export function observedPriceSeries(
  task: AgentTask,
  runs: AgentRun[],
  observations: AgentObservation[],
): PriceSeries[] {
  const listings = new Map<string, Omit<PriceSeries, 'id' | 'points'> & { values: Map<number, number> }>();
  const candidates = runs.flatMap((run) => {
    const result = run.result;
    if (!result) return [];
    const history = run.status === 'observed' && marketSourceIsSimulated(run.source) && Array.isArray(result.history) ? result.history : [];
    const current = Array.isArray(result.products) ? result.products : [result];
    return [...current, ...history]
      .filter((item): item is Record<string, unknown> => Boolean(item && typeof item === 'object'))
      .map((item) => ({ result: item, run }));
  });
  for (const { result, run } of candidates) {
    if (!result || typeof result.total_minor !== 'number' || result.currency !== task.currency || typeof result.best_merchant !== 'string') continue;
    const simulated = marketSourceIsSimulated(result.source_type) || marketSourceIsSimulated(result.source) || marketSourceIsSimulated(run.source);
    if (simulated !== (task.quote_mode === 'simulated')) continue;
    const source = purchaseSourceLink(result.source_url, simulated ? 'simulated_market' : run.source);
    if (!simulated && !source) continue;
    const merchant = normalized(result.best_merchant);
    const variant = normalized(result.variant);
    const condition = normalized(result.condition);
    if (
      (task.merchant && normalized(task.merchant) !== merchant) ||
      (task.variant && normalized(task.variant) !== variant) ||
      (task.condition && normalized(task.condition) !== condition)
    ) continue;

    // Old executions only reported the winning listing. Use their linked quote or leave a gap.
    const stamp = typeof result.observed_at === 'string'
      ? result.observed_at
      : observations.find((quote) =>
        'run_id' in quote && quote.run_id === run.id && quote.source_url === result.source_url &&
        normalized(quote.merchant) === merchant && normalized(quote.variant) === variant &&
        normalized(quote.condition) === condition && quote.total_minor === result.total_minor &&
        quote.in_stock === true && !quote.offer_terms && quote.currency === task.currency
      )?.observed_at;
    const time = stamp ? Date.parse(stamp) : NaN;
    if (!Number.isFinite(time)) continue;
    const productId = typeof result.product_id === 'string' ? result.product_id : undefined;
    const id = JSON.stringify([productId, merchant, source, variant, condition, task.currency]);
    let listing = listings.get(id);
    if (!listing) {
      listing = {
        label: [result.best_merchant, result.variant, result.condition].filter(Boolean).join(' · '),
        source: source ?? '',
        simulated,
        productId,
        values: new Map(),
      };
      listings.set(id, listing);
    }
    if (!listing.values.has(time)) listing.values.set(time, result.total_minor);
  }
  return [...listings].map(([id, listing]) => ({
    id,
    label: listing.label,
    source: listing.source,
    simulated: listing.simulated,
    productId: listing.productId,
    points: [...listing.values].map(([time, amount]) => ({ time, amount })).sort((a, b) => a.time - b.time),
  })).sort((a, b) => b.points[b.points.length - 1].time - a.points[a.points.length - 1].time);
}

export function chartPriceWindow(points: PriceSeries['points'], days: number, target?: number | null, now = Date.now()) {
  const rangeStart = days ? now - days * 86_400_000 : points[0]?.time ?? now;
  const rangeEnd = days ? now : points.at(-1)?.time ?? now;
  const visible = points.filter((point) => point.time >= rangeStart && point.time <= rangeEnd);
  const amounts = visible.map((point) => point.amount);
  if (target != null && visible.length) amounts.push(target);
  return { rangeStart, rangeEnd, visible, min: Math.min(...amounts), max: Math.max(...amounts) };
}

export function watchProductSeries(series: readonly PriceSeries[]) {
  const products = new Map<string, PriceSeries>();
  for (const item of series) {
    const last = item.points.at(-1);
    if (!item.productId || !last) continue;
    const previous = products.get(item.productId)?.points.at(-1);
    if (!previous || last.time > previous.time || (last.time === previous.time && last.amount < previous.amount)) {
      products.set(item.productId, item);
    }
  }
  return [...products.values()];
}
