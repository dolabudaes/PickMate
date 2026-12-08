import type { AgentTask, AgentTaskKind } from './agentWorkspace';
import { displayListingTitle } from './format';
import type { PriceSeries } from './observedTrend';
import type { Product } from '../types';

const watching = new Set<AgentTaskKind>(['price_tracking', 'stock_tracking', 'need_watch', 'alternative_monitoring', 'price_adjustment']);
const reminding = new Set<AgentTaskKind>(['reminder', 'return_reminder', 'warranty_reminder', 'replenishment', 'shopping_digest']);

export function showsInTaskAttention(task: AgentTask) {
  if (task.status === 'failed' || task.status === 'blocked') return true;
  return watching.has(task.kind) || (reminding.has(task.kind) && task.kind !== 'shopping_digest');
}

export function watchConditionReached(task: AgentTask, amount = task.current_price_minor) {
  const target = task.target_price_minor;
  const percent = task.threshold_percent;
  const start = task.starting_price_minor;
  if (amount == null || (target == null && percent == null) || !withinWatchTarget(task, amount)) return false;
  return percent == null || (start != null && start > 0 && (start - amount) * 100 >= start * percent);
}

export function withinWatchTarget(task: AgentTask, amount: number) {
  const target = task.target_price_minor;
  return target == null || (task.target_exclusive ? amount < target : amount <= target);
}

export function watchProductTitle(product: Pick<Product, 'id' | 'name' | 'brand'>) {
  return displayListingTitle(product);
}

function recentFirst(left: AgentTask, right: AgentTask) {
  return Date.parse(right.last_run_at ?? right.updated_at) - Date.parse(left.last_run_at ?? left.updated_at);
}

function nextRun(task: AgentTask) {
  const timestamp = Date.parse(task.next_run_at ?? task.due_at ?? '');
  return Number.isFinite(timestamp) ? timestamp : Number.MAX_VALUE;
}

export function groupMyTasks(tasks: readonly AgentTask[]) {
  const active = tasks.filter((task) => task.status === 'active');
  return {
    attention: tasks.filter((task) => task.status === 'failed' || task.status === 'blocked').sort(recentFirst),
    watching: active.filter((task) => watching.has(task.kind)).sort(recentFirst),
    reminders: active.filter((task) => reminding.has(task.kind)).sort((left, right) => nextRun(left) - nextRun(right)),
    progress: active.filter((task) => !watching.has(task.kind) && !reminding.has(task.kind)).sort(recentFirst),
    completed: tasks.filter((task) => task.status === 'completed').sort(recentFirst),
    paused: tasks.filter((task) => task.status === 'paused').sort(recentFirst),
  };
}

export function sparklinePoints(points: PriceSeries['points'], width: number, height: number) {
  if (points.length < 2) return [];
  const first = points[0].time;
  const last = points[points.length - 1].time;
  if (last <= first) return [];
  const amounts = points.map((point) => point.amount);
  const min = Math.min(...amounts);
  const max = Math.max(...amounts);
  return points.map((point) => ({
    x: (point.time - first) / (last - first) * width,
    y: max === min ? height / 2 : (max - point.amount) / (max - min) * height,
  }));
}
