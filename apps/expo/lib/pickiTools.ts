import type { IconName } from '../components/design/Icon';

export type PickiComposerTool = 'price' | 'deals' | 'smart' | 'compare' | 'research' | 'planner' | 'reminders' | 'care' | 'memory';
export type PickiComposerDraft = { text: string; tool?: PickiComposerTool; owned?: { id: string; title: string; url?: string; productId?: string } };
type ToolIcon = IconName;

export type PickiTool = {
  id: PickiComposerTool;
  label: string;
  short?: string;
  icon: ToolIcon;
  description: string;
  placeholder: string;
};

export const pickiTools: readonly PickiTool[] = [
  { id: 'price', label: 'Track Price', icon: 'trending-down-outline', description: 'Watch prices and set a target.', placeholder: 'Which products should I watch?' },
  { id: 'deals', label: 'Find Deals', icon: 'pricetag-outline', description: 'Find lower prices and compare offers.', placeholder: 'What are you hoping to save on?' },
  { id: 'compare', label: 'Compare', icon: 'git-compare-outline', description: 'Weigh up products side by side.', placeholder: 'What would you like to compare?' },
  { id: 'planner', label: 'Shopping Plan', short: 'Plan', icon: 'list-outline', description: 'Organize a shopping list and budget.', placeholder: 'What are you shopping for?' },
  { id: 'reminders', label: 'Reminders', short: 'Remind', icon: 'alarm-outline', description: 'Schedule a reminder or repeat purchase.', placeholder: 'What should I remind you about, and when?' },
  { id: 'smart', label: 'Smart Watch', icon: 'radio-outline', description: 'Keep looking for products that fit.', placeholder: 'What should I look for, and what’s your budget?' },
  { id: 'care', label: 'Product Care', icon: 'shield-checkmark-outline', description: 'Follow up on purchases and warranties.', placeholder: 'What purchase can I help with?' },
  { id: 'research', label: 'Shopping Research', short: 'Research', icon: 'search-outline', description: 'Look into specifications and reviews.', placeholder: 'What would you like me to research?' },
  { id: 'memory', label: 'Personal Memory', short: 'Memory', icon: 'bookmark-outline', description: 'Review or update your preferences.', placeholder: 'What would you like me to remember?' },
];

const defaultShortcuts = pickiTools.slice(0, 5).map(({ id }) => id);
export const composerShortcuts = pickiTools.slice(0, 5);
export const visiblePickiTools = pickiTools.filter(({ id }) => id !== 'memory');

export function isPickiSkill(value: unknown): value is PickiComposerTool {
  return pickiTools.some(({ id }) => id === value);
}

export type ToolPreferences = { pinned: PickiComposerTool[]; count: Partial<Record<PickiComposerTool, number>> };
export const emptyToolPreferences: ToolPreferences = { pinned: [], count: {} };

export function readToolPreferences(raw: string | null): ToolPreferences {
  if (!raw) return emptyToolPreferences;
  try {
    const value = JSON.parse(raw) as { pinned?: unknown; count?: Partial<Record<PickiComposerTool, unknown>> } | null;
    const pinned = Array.isArray(value?.pinned) ? [...new Set(value.pinned.filter(isPickiSkill))] : [];
    const count: ToolPreferences['count'] = {};
    for (const { id } of pickiTools) {
      const uses = value?.count?.[id];
      if (typeof uses === 'number' && Number.isSafeInteger(uses) && uses > 0) count[id] = uses;
    }
    return { pinned, count };
  } catch {
    return emptyToolPreferences;
  }
}

export function movePinnedSkill(pinned: PickiComposerTool[], id: PickiComposerTool, offset: number) {
  if (id === 'memory' || !Number.isFinite(offset)) return pinned;
  const visible = pinned.filter((skill) => skill !== 'memory');
  const index = visible.indexOf(id);
  const destination = Math.max(0, Math.min(visible.length - 1, index + Math.round(offset)));
  if (index < 0 || index === destination) return pinned;
  visible.splice(index, 1);
  visible.splice(destination, 0, id);
  let next = 0;
  return pinned.map((skill) => skill === 'memory' ? skill : visible[next++]);
}

export function toolShortcuts(preferences: ToolPreferences) {
  const pinOrder = new Map(preferences.pinned.map((id, index) => [id, index]));
  return visiblePickiTools
    .filter(({ id }) => defaultShortcuts.includes(id) || pinOrder.has(id) || (preferences.count[id] ?? 0) > 0)
    .sort((left, right) => (pinOrder.get(left.id) ?? Infinity) - (pinOrder.get(right.id) ?? Infinity) ||
      (preferences.count[right.id] ?? 0) - (preferences.count[left.id] ?? 0));
}

type Starter = { prompt: string; label?: string };
type SuggestionContext = {
  references: number;
  cart: number;
  favorite?: { title: string; id: string };
  hasMemory: boolean;
};

export function pickiSuggestions({ references, cart, favorite, hasMemory }: SuggestionContext): Starter[] {
  const comparison = references >= 2 && references <= 4
    ? 'Compare the products I attached.'
    : references === 0 && cart >= 2 && cart <= 4 ? 'Compare the products in my cart.' : '';
  const watch = references
    ? { prompt: 'Watch the price of the products I attached.' }
    : favorite ? { prompt: `Watch the price of ${favorite.title} (${favorite.id}).`, label: 'Watch a saved product' }
      : { prompt: 'Help me set up a price watch.' };
  return [
    { prompt: comparison || (hasMemory ? 'Recommend something based on my preferences.' : 'Help me find a better deal.') },
    watch,
  ];
}

export function togglePickiSkill(current: PickiComposerTool | undefined, next: PickiComposerTool): PickiComposerTool | undefined {
  return current === next ? undefined : next;
}
