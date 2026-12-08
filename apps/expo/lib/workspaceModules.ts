import type { IconName } from '../components/design/Icon';
import type { AgentTaskKind } from './agentWorkspace';

export type WorkspaceModule = {
  id: string;
  label: string;
  description: string;
  icon: IconName;
  color: 'orange' | 'blue' | 'green' | 'purple';
  kinds?: readonly AgentTaskKind[];
  createLabel?: string;
};

export const workspaceModules: readonly WorkspaceModule[] = [
  { id: 'price', label: 'Price Watch', description: 'Watch prices and set a target.', icon: 'trending-down-outline', color: 'orange', kinds: ['price_tracking'], createLabel: 'New price watch' },
  { id: 'deals', label: 'Find Deals', description: 'Compare prices and find alternatives.', icon: 'pricetags-outline', color: 'green', kinds: ['price_comparison', 'cart_deals', 'alternative_search', 'alternative_monitoring'], createLabel: 'Compare prices' },
  { id: 'smart', label: 'Smart Watch', description: 'Follow a need, spec or stock change.', icon: 'radio-outline', color: 'blue', kinds: ['need_watch', 'stock_tracking', 'alternative_monitoring'], createLabel: 'New smart watch' },
  { id: 'compare', label: 'Compare', description: 'Revisit your saved product comparisons.', icon: 'git-compare-outline', color: 'blue' },
  { id: 'planner', label: 'Shopping Planner', description: 'Organize a budget and a shopping list.', icon: 'list-outline', color: 'purple' },
  { id: 'reminders', label: 'Reminders', description: 'Schedule purchases and follow-ups.', icon: 'alarm-outline', color: 'orange', kinds: ['reminder', 'replenishment', 'return_reminder', 'warranty_reminder'], createLabel: 'Set a reminder' },
  { id: 'care', label: 'Product Care', description: 'Keep track of returns and warranties.', icon: 'shield-checkmark-outline', color: 'green', kinds: ['price_adjustment', 'return_reminder', 'warranty_reminder', 'replenishment'], createLabel: 'Set a follow-up' },
  { id: 'research', label: 'Shopping Research', description: 'Review specs, comparisons and feedback.', icon: 'search-outline', color: 'blue', kinds: ['product_research'], createLabel: 'Start research' },
  { id: 'memory', label: 'Personal Memory', description: 'Choose what Picki remembers.', icon: 'bookmark-outline', color: 'purple' },
];

export function workspaceModule(id?: string) {
  return workspaceModules.find((module) => module.id === id);
}
