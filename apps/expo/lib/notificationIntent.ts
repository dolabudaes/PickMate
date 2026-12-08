import type { AgentTask } from './agentWorkspace';

const listeners = new Set<() => void>();
const notificationKinds = new Set([
  'price_tracking', 'price_comparison', 'need_watch', 'stock_tracking', 'alternative_search', 'alternative_monitoring',
  'price_adjustment', 'reminder', 'return_reminder', 'warranty_reminder', 'replenishment', 'shopping_digest', 'product_research',
]);

export function notificationTaskCreated(task: AgentTask) {
  if (notificationKinds.has(task.kind)) listeners.forEach((listener) => listener());
}

export function onNotificationTaskCreated(listener: () => void) {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

export function taskNotificationTarget(data: Record<string, unknown>) {
  const key = /^[a-f0-9]{32}$/i;
  if (typeof data.taskId !== 'string' || !key.test(data.taskId) || typeof data.noticeId !== 'string' || !key.test(data.noticeId)) return null;
  return { taskId: data.taskId, noticeId: data.noticeId };
}
