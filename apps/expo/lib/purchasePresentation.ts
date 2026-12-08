import type { AgentTask } from './agentWorkspace';
import { ownedProductDate, type OwnedProduct } from './ownedProducts';
import { consumerTaskTitle } from './taskTitles';

const dateFormat = new Intl.DateTimeFormat('en-US', { dateStyle: 'medium' });
const careKinds = new Set<AgentTask['kind']>(['reminder', 'return_reminder', 'warranty_reminder', 'replenishment']);

export function displayPurchaseDate(value: string) {
  const date = ownedProductDate(value);
  return date ? dateFormat.format(date) : value;
}

export function purchaseIdentity(asset: Pick<OwnedProduct, 'name' | 'model' | 'catalog_product_id'>) {
  const name = asset.name.trim();
  if (/^Bose SoundLink Revolve\s+(?:\(Series II\)|II)(?=\s|$)/i.test(name) &&
      (asset.catalog_product_id === 'B0B16HQ7NW' || /(?:,|\s[-–—])\s*Silver\s*$/i.test(name))) {
    return { title: 'Bose SoundLink Revolve II', subtitle: 'Silver · Bluetooth Speaker' };
  }
  const title = asset.catalog_product_id ? name.split(/\s+[—–]\s+/, 1)[0] : name;
  const model = asset.model?.trim();
  return { title, subtitle: model && !title.toLowerCase().includes(model.toLowerCase()) ? model : null };
}

type CareSummary = {
  icon: 'arrow-undo-outline' | 'shield-checkmark-outline' | 'notifications-outline';
  label: string;
  tone: 'warning' | 'neutral';
};

export function purchaseCare(
  asset: Pick<OwnedProduct, 'id' | 'return_by' | 'warranty_until'>,
  tasks: readonly AgentTask[],
  now = new Date(),
): CareSummary | null {
  const dayStart = new Date(now);
  dayStart.setHours(0, 0, 0, 0);
  const deadlines = [
    { value: asset.return_by, name: 'Return by', expired: 'Return window ended', icon: 'arrow-undo-outline' },
    { value: asset.warranty_until, name: 'Warranty until', expired: 'Warranty ended', icon: 'shield-checkmark-outline' },
  ] as const;
  const dates = deadlines.flatMap(({ value, name, expired, icon }) => {
    const date = value && ownedProductDate(value, 0);
    return date ? [{ stamp: +date, label: `${date < dayStart ? expired : name} ${dateFormat.format(date)}`, icon, deadline: true }] : [];
  });
  const reminders = tasks.flatMap((task) => {
    if (task.asset_id !== asset.id || task.status !== 'active' || !careKinds.has(task.kind)) return [];
    const stamp = Date.parse(task.next_run_at ?? task.due_at ?? '');
    return Number.isFinite(stamp)
      ? [{ stamp, label: `${consumerTaskTitle(task)} · ${dateFormat.format(stamp)}`, icon: 'notifications-outline' as const, deadline: false }]
      : [];
  });
  const next = [...dates, ...reminders].filter(({ stamp, deadline }) => stamp >= +(deadline ? dayStart : now)).sort((a, b) => a.stamp - b.stamp)[0];
  const care = next ?? dates.sort((a, b) => b.stamp - a.stamp)[0];
  if (!care) return null;
  const { stamp, label, icon } = care;
  const soon = new Date(dayStart);
  soon.setDate(soon.getDate() + 7);
  return { icon, label, tone: next && stamp < +soon && icon === 'arrow-undo-outline' ? 'warning' : 'neutral' };
}
