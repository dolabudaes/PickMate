import { agentMoney, type AgentNotification, type AgentTask } from './agentWorkspace';
import { watchProductTitle } from './myTasksOverview';
import { consumerTaskTitle } from './taskTitles';

type UpdateIcon = 'trend' | 'deal' | 'smart-watch' | 'reminder' | 'research' | 'updates';

type Presentation = { title: string; body: string; icon: UpdateIcon; simulated: boolean; productId?: string };
type Update = {
  notice: AgentNotification;
  unread: AgentNotification[];
  presentation: Presentation;
};
type Group = { title: 'Today' | 'Yesterday' | 'Earlier'; items: Update[] };

const sourcePrefix = /^Simulated (?:market|prices)\s*·\s*/i;
const reminder = new Set(['reminder', 'return_reminder', 'warranty_reminder', 'replenishment']);
const shoppingPrice = /(?:\bUSD\s+|\$)([\d,]+\.\d{2})(?:\b|$)/i;

export function updatePresentation(notice: AgentNotification, task?: AgentTask): Presentation {
  const simulated = task?.quote_mode === 'simulated' || sourcePrefix.test(notice.message);
  const productId = task?.product_id ?? task?.product_ids?.[0] ?? undefined;
  const product = task?.product_name ? watchProductTitle({ name: task.product_name, brand: '', id: productId ?? '' }) : '';
  const message = notice.message.replace(sourcePrefix, '').trim();
  const result = (title: string, body: string, icon: UpdateIcon) => ({ title, body, icon, simulated, productId });
  const price = message.match(shoppingPrice)?.[1];
  const money = price ? agentMoney(Math.round(Number(price.replaceAll(',', '')) * 100), 'USD') : undefined;
  if (task && reminder.has(task.kind)) return result('Reminder due', consumerTaskTitle(task), 'reminder');
  if (task?.kind === 'product_research') return result('Research ready', product || consumerTaskTitle(task), 'research');
  if (task?.kind === 'need_watch') return result('New matches', message, 'smart-watch');
  if (task?.kind === 'stock_tracking') return result('Back in stock', product || message, 'smart-watch');
  if (task?.kind === 'cart_deals') return money
    ? result('Better prices found', `Save up to ${money} on your cart`, 'deal')
    : result('Cart prices ready', 'See your cart price comparison', 'deal');
  if (task?.kind === 'price_comparison') return result('Prices compared', product || 'See price details', 'deal');
  if (task?.kind === 'alternative_search' || task?.kind === 'alternative_monitoring') {
    return result('Alternatives found', product || 'See alternative products', 'deal');
  }
  if (task?.kind === 'price_adjustment') return result('Lower price found', product || 'See the latest price', 'trend');
  if (task?.kind === 'price_tracking') {
    const reached = notice.title !== 'Price dropped' && /target (?:price )?reached|price conditions|at or below/i.test(`${notice.title} ${message}`);
    return result(reached ? 'Target reached' : 'Price dropped', product && money ? `${product} · ${money}` : product || message, 'trend');
  }
  const title = task && task.title === notice.title ? consumerTaskTitle(task) : notice.title;
  return result(title, message === title ? '' : message, 'updates');
}

function localDay(value: Date) {
  return `${value.getFullYear()}-${value.getMonth()}-${value.getDate()}`;
}

export function groupUpdates(notices: readonly AgentNotification[], tasks: readonly AgentTask[], now = new Date()): Group[] {
  const byTask = new Map(tasks.map((task) => [task.id, task]));
  const sorted = [...new Map(notices.map((notice) => [notice.id, notice])).values()]
    .sort((a, b) => Date.parse(b.created_at) - Date.parse(a.created_at));
  const yesterday = new Date(now);
  yesterday.setDate(now.getDate() - 1);
  const todayKey = localDay(now);
  const yesterdayKey = localDay(yesterday);
  const groups: [Group, Group, Group] = [
    { title: 'Today', items: [] }, { title: 'Yesterday', items: [] }, { title: 'Earlier', items: [] },
  ];
  const byResult = new Map<string, Update>();
  for (const notice of sorted) {
    const task = byTask.get(notice.task_id);
    const day = localDay(new Date(notice.created_at));
    const key = task?.kind === 'cart_deals'
      ? JSON.stringify([day, task.quote_mode, [...(task.product_ids ?? [])].sort(), notice.title, notice.message])
      : notice.id;
    const duplicate = byResult.get(key);
    if (duplicate) {
      if (!notice.read_at) duplicate.unread.push(notice);
      continue;
    }
    const index = day === todayKey ? 0 : day === yesterdayKey ? 1 : 2;
    const item = {
      notice, unread: notice.read_at ? [] : [notice], presentation: updatePresentation(notice, task),
    };
    groups[index].items.push(item);
    byResult.set(key, item);
  }
  return groups.filter((group) => group.items.length);
}
