import type { AgentTask, AgentTaskStatus } from './agentWorkspace';

export type ShoppingPlanItemInput = {
  name: string;
  budget_minor: number | null;
  candidate_ids: string[];
};

export type ShoppingPlanFields = {
  name: string;
  currency: string;
  budget_minor: number | null;
  deadline: string | null;
};

export type ShoppingPlanDraft = ShoppingPlanFields & { items: ShoppingPlanItemInput[] };

export type ShoppingPlanCandidate = {
  id: string;
  name: string | null;
  currency?: string;
  reference_price_minor?: number | null;
};

export type ShoppingPlanLink = {
  id: string;
  title: string;
  kind: 'price_tracking' | 'need_watch' | 'reminder';
  status: AgentTaskStatus;
  product_id: string | null;
};

export type ShoppingPlanItem = ShoppingPlanItemInput & {
  id: string;
  purchased: boolean;
  purchased_at: string | null;
  candidates: ShoppingPlanCandidate[];
  tasks: ShoppingPlanLink[];
};

export type ShoppingPlanSummary = ShoppingPlanFields & {
  id: string;
  created_at: string;
  updated_at: string;
  item_count: number;
  completed_count: number;
  allocated_minor: number;
};

export type ShoppingPlan = ShoppingPlanSummary & { items: ShoppingPlanItem[] };

export type ShoppingPlanDelegation =
  | { kind: 'price_tracking'; product_id: string; target_price_minor: number }
  | { kind: 'need_watch'; timezone: string };

export type ShoppingPlanDelegated = { task: AgentTask; plan: ShoppingPlan };

export type ShoppingPlanEvent = {
  id: string;
  plan_id: string;
  plan_name: string;
  item_name: string | null;
  kind: 'plan_created' | 'plan_updated' | 'plan_deleted' | 'item_added' | 'item_updated' | 'item_deleted'
    | 'item_purchased' | 'item_reopened' | 'items_reordered' | 'task_linked';
  created_at: string;
  can_open: boolean;
};
