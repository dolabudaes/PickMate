import type { AgentTask, AgentTaskKind } from './agentWorkspace';
import { amazonCatalogId, ownedProductLink, type OwnedProduct } from './ownedProducts';
import type { SavedPick } from './shoppingTurn';

export type WishlistProduct = Pick<SavedPick, 'productId' | 'title' | 'price' | 'product' | 'createdAt'>;

export function wishlistProducts(saved: SavedPick[]): WishlistProduct[] {
  return [...saved].sort((left, right) => right.createdAt.localeCompare(left.createdAt));
}

const monitoringKinds = new Set<AgentTaskKind>(['price_tracking', 'stock_tracking', 'alternative_monitoring', 'price_adjustment']);

export function taskCatalogId(task: AgentTask) {
  return task.product_id || (task.product_url && amazonCatalogId(task.product_url)) || null;
}

export type WatchingProduct = { id: string; productId: string | null; tasks: AgentTask[] };

export function watchingProducts(tasks: AgentTask[]): WatchingProduct[] {
  const products = new Map<string, WatchingProduct>();
  for (const task of tasks) {
    if (task.status === 'completed' || !monitoringKinds.has(task.kind)) continue;
    const productId = taskCatalogId(task);
    const productUrl = task.product_url ? ownedProductLink(task.product_url) : null;
    if (productUrl) productUrl.hash = '';
    const id = productId ? `catalog:${productId}` : productUrl ? `url:${productUrl.href}` : `task:${task.id}`;
    const item = products.get(id);
    if (item) item.tasks.push(task);
    else products.set(id, { id, productId, tasks: [task] });
  }
  return Array.from(products.values());
}

export function tasksForAsset(tasks: AgentTask[], asset: Pick<OwnedProduct, 'id' | 'catalog_product_id'>) {
  return tasks.filter((task) => task.asset_id
    ? task.asset_id === asset.id
    : asset.catalog_product_id != null && taskCatalogId(task) === asset.catalog_product_id);
}
