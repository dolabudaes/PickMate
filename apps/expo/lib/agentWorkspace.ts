import type { Product } from '../types';
import type { ShoppingPlanDraft } from './shoppingPlanner';

export type AgentTaskKind =
  | 'price_tracking'
  | 'price_comparison'
  | 'cart_deals'
  | 'stock_tracking'
  | 'alternative_search'
  | 'alternative_monitoring'
  | 'price_adjustment'
  | 'replenishment'
  | 'product_research'
  | 'return_reminder'
  | 'warranty_reminder'
  | 'reminder'
  | 'need_watch'
  | 'shopping_digest';

export type AgentTaskStatus = 'active' | 'paused' | 'completed' | 'failed' | 'blocked';

export type AgentTaskInput = {
  kind: AgentTaskKind;
  title?: string;
  product_id?: string;
  product_ids?: string[];
  product_name?: string;
  product_url?: string;
  idempotency_key?: string;
  asset_id?: string;
  target_price_minor?: number;
  target_exclusive?: boolean;
  threshold_percent?: number;
  currency?: string;
  merchant?: string;
  variant?: string;
  condition?: string;
  due_at?: string;
  cadence_days?: number;
  cadence_months?: number;
  timezone?: string;
  category?: string;
  query?: string;
  min_price_minor?: number;
  min_rating?: number;
  rating_exclusive?: boolean;
  brands?: string[];
  required_specs?: string[];
  use_case?: string;
  notify_on?: 'new_match' | 'first_match';
};

export type AgentTaskPatch = {
  target_price_minor?: number | null;
  target_exclusive?: boolean | null;
  threshold_percent?: number | null;
  merchant?: string | null;
  variant?: string | null;
  condition?: string | null;
  due_at?: string | null;
  cadence_days?: number | null;
  cadence_months?: number | null;
  title?: string;
  timezone?: string;
  snoozed_until?: string | null;
  category?: string | null;
  query?: string | null;
  min_price_minor?: number | null;
  min_rating?: number | null;
  rating_exclusive?: boolean | null;
  brands?: string[];
  required_specs?: string[];
  use_case?: string | null;
  notify_on?: 'new_match' | 'first_match';
  status?: AgentTaskStatus;
  confirmed_savings_minor?: number | null;
};

export type AgentTask = {
  id: string;
  kind: AgentTaskKind;
  title: string;
  status: AgentTaskStatus;
  execution_state?: 'running';
  quote_mode?: 'live' | 'simulated' | null;
  asset_id?: string | null;
  product_id?: string | null;
  product_ids?: string[];
  related_task_ids?: string[];
  conversation_id?: string | null;
  product_name?: string | null;
  product_url?: string | null;
  target_price_minor?: number | null;
  target_exclusive?: boolean | null;
  threshold_percent?: number | null;
  currency: string;
  current_price_minor?: number | null;
  paid_price_minor?: number | null;
  starting_price_minor?: number | null;
  lowest_price_minor?: number | null;
  merchant?: string | null;
  variant?: string | null;
  condition?: string | null;
  savings_confirmed_at?: string | null;
  confirmed_savings_minor?: number | null;
  created_at: string;
  updated_at: string;
  last_run_at?: string | null;
  next_run_at?: string | null;
  due_at?: string | null;
  cadence_days?: number | null;
  cadence_months?: number | null;
  timezone?: string | null;
  snoozed_until?: string | null;
  category?: string | null;
  query?: string | null;
  min_price_minor?: number | null;
  min_rating?: number | null;
  rating_exclusive?: boolean | null;
  brands?: string[];
  required_specs?: string[];
  use_case?: string | null;
  notify_on?: 'new_match' | 'first_match';
};

export type AgentObservation = {
  id: string;
  product_id?: string | null;
  price_minor: number;
  currency: string;
  observed_at: string;
  merchant: string;
  source: string;
  source_url?: string | null;
  in_stock?: boolean | null;
  shipping_minor?: number | null;
  total_minor?: number | null;
  variant?: string | null;
  condition?: string | null;
  offer_terms?: string | null;
};

export type AgentRun = {
  id: string;
  status: string;
  started_at: string;
  finished_at?: string | null;
  message?: string | null;
  source?: string | null;
  result?: Record<string, unknown> | null;
};

export type AgentNotification = {
  id: string;
  task_id: string;
  title: string;
  message: string;
  created_at: string;
  read_at?: string | null;
};

export type AgentTaskDetail = { task: AgentTask; runs: AgentRun[]; observations: AgentObservation[] };

export function marketSourceIsSimulated(source: unknown): boolean {
  return typeof source === 'string' && /^simulated(?:[_:-]|$)/i.test(source);
}

export function purchaseSourceLink(url: unknown, source?: unknown): string | undefined {
  if (typeof url !== 'string' || marketSourceIsSimulated(source)) return;
  try {
    const parsed = new URL(url);
    if (/^https?:$/.test(parsed.protocol) && !/\.invalid\.?$/i.test(parsed.hostname)) return url;
  } catch { /* An invalid provenance URL cannot be opened. */ }
}

export function priceAdjustmentObservation({ task, runs, observations }: AgentTaskDetail): AgentObservation | undefined {
  if (task.kind !== 'price_adjustment' || task.paid_price_minor == null || task.quote_mode === 'simulated') return;
  const paidPrice = task.paid_price_minor;
  for (const run of runs) {
    const result = run.result;
    if (run.status !== 'succeeded' || typeof result?.difference_minor !== 'number' || result.difference_minor <= 0) {
      continue;
    }
    const quote = observations.find((observation) =>
      !marketSourceIsSimulated(observation.source)
      && observation.in_stock === true
      && !observation.offer_terms
      && observation.shipping_minor != null
      && (observation.total_minor ?? paidPrice) < paidPrice
      && (!task.merchant || task.merchant.toLowerCase() === observation.merchant.toLowerCase())
      && (!task.variant || task.variant.toLowerCase() === observation.variant?.toLowerCase())
      && (!task.condition || task.condition.toLowerCase() === observation.condition?.toLowerCase())
      && observation.source_url === result.source_url
      && observation.merchant === result.best_merchant
      && observation.currency === result.currency
      && observation.observed_at === result.observed_at
      && observation.total_minor === result.total_minor
      && observation.variant === result.variant
      && observation.condition === result.condition
    );
    if (quote) return quote;
  }
}

export type AgentHome = {
  tasks: AgentTask[];
  notifications: AgentNotification[];
  counts: { active: number; completed: number; failed: number };
  confirmed_savings_minor: number;
  currency: string;
};

export type AgentDelegation = {
  status: 'unmatched' | 'clarification' | 'created' | 'updated' | 'saved' | 'recorded' | 'unsupported' | 'plan_draft' | 'plan_created';
  message?: string;
  task?: AgentTask;
  tasks?: AgentTask[];
  activity?: AgentActivityEntry[];
  product?: Product;
  asset_id?: string;
  plan_draft?: ShoppingPlanDraft;
  plan_id?: string;
  plan_name?: string;
  plan_budget_minor?: number | null;
  plan_currency?: string;
  memory_updated?: boolean;
};

export type AgentActivityEntry = { task_id: string; title: string; status: string; started_at: string; finished_at?: string; message?: string; source?: string };

export function reminderRepeat(task: Pick<AgentTask, 'cadence_days' | 'cadence_months'>) {
  if (task.cadence_months) return task.cadence_months === 1 ? 'Monthly' : `Every ${task.cadence_months} months`;
  if (task.cadence_days === 1) return 'Daily';
  if (task.cadence_days === 7) return 'Weekly';
  return task.cadence_days ? `Every ${task.cadence_days} days` : '';
}

export function isWaitingForPrice(task: Pick<AgentTask, 'kind' | 'status' | 'current_price_minor'>) {
  return task.status === 'active' && task.current_price_minor == null &&
    ['price_tracking', 'price_comparison', 'price_adjustment', 'stock_tracking'].includes(task.kind);
}

export function agentMoney(value: number | null | undefined, currency = 'USD'): string {
  if (value == null) return '—';
  const format = new Intl.NumberFormat('en-US', { style: 'currency', currency });
  return format.format(value / 10 ** (format.resolvedOptions().maximumFractionDigits ?? 2));
}
