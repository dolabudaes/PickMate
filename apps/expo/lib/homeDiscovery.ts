import { displayTitle } from './format';
import type { Product } from '../types';

export function diversifyDiscovery(items: Product[], preferredBrands: ReadonlySet<string>) {
  const remaining = items.slice(0, 24).map((product) => ({
    product,
    brand: product.brand.trim().toLowerCase(),
    category: product.sourceFields?.categories?.at(-1) ?? product.category,
    model: displayTitle(product).toLowerCase().replace(/[^a-z0-9]+/g, ''),
  }));
  const models = new Set<string>();
  const ordered: Product[] = [];
  let previous: (typeof remaining)[number] | undefined;
  while (remaining.length) {
    const priority = (item: (typeof remaining)[number]) => Number(item.product.imageUrls.length > 0) * 8
      + Number(preferredBrands.has(item.brand)) * 2
      - Number(models.has(item.model)) * 14
      - Number(item.category === previous?.category) * 4
      - Number(Boolean(item.brand) && item.brand === previous?.brand) * 3;
    const nextIndex = remaining.reduce((best, item, index) => priority(item) > priority(remaining[best]) ? index : best, 0);
    const [next] = remaining.splice(nextIndex, 1);
    ordered.push(next.product);
    models.add(next.model);
    previous = next;
  }
  return [...ordered, ...items.slice(24)];
}
