import type { Product } from '../types';

export function contentLineLimit(isMobile: boolean, desktopLines: number): number | undefined {
  return isMobile ? undefined : desktopLines;
}

export function productTitle(product: Pick<Product, 'brand' | 'name'>) {
  const name = (product.name || '').trim();
  const brand = (product.brand || '').trim();
  if (!brand) return name || 'Untitled product';
  if (!name) return brand;
  return name.toLowerCase().includes(brand.toLowerCase()) ? name : `${brand} ${name}`;
}

export function displayTitle(product: Pick<Product, 'id' | 'brand' | 'name'>) {
  const full = productTitle(product);
  const cut = full.split(/[–—,(]| with | for /i)[0].trim();
  return cut.length > 8 ? cut : full;
}

export function displayListingTitle(product: Pick<Product, 'brand' | 'name'>) {
  const title = productTitle(product);
  const lead = title.split(/\s[-–—]\s|[,:(|]|\s(?:with|for)\s/i)[0].trim();
  const edition = title.slice(lead.length).match(/^\s*(\((?:series|gen(?:eration)?\.?)\s+[^()]{1,20}\))/i)?.[1];
  const minimumLength = Math.max(7, product.brand.trim().length + 3);
  if (lead.length < minimumLength) return title;
  if (edition) {
    const seriesNumber = edition.match(/^\(series\s+([ivxl]+|\d+)\)$/i)?.[1];
    return `${lead} ${seriesNumber?.toUpperCase() ?? edition}`;
  }

  const description = /\s+(?:\d+(?:\.\d+)?w\s+)?(?:(?:portable|wireless|waterproof|desktop|outdoor|mini|active|powered|multimedia|bookshelf|bluetooth(?:\s\d+(?:\.\d+)?)?|usb-c)\s+)+(?:speakers?|earbuds|headphones|soundbars?)\b/i;
  const model = lead.split(description)[0].trim();
  return model.length >= minimumLength ? model : lead;
}

export function displaySpec(product: Pick<Product, 'id' | 'name'> & { sourceFields?: { features?: string[] } }) {
  const feature = (product.sourceFields?.features || [])[0];
  if (!feature) return '';
  return feature.length > 72 ? `${feature.slice(0, 69)}…` : feature;
}

export function formatPrice(product: Pick<Product, 'currency' | 'currentPrice'>) {
  const amount = Number(product.currentPrice);
  if (product.currency === 'USD') return `$${amount.toFixed(2)}`;
  if (product.currency === 'CNY') return `¥${amount}`;
  return `${product.currency} ${amount}`;
}

export function productCatalogPrice(product: Product) {
  if ((product.sourceFields && product.sourceFields.price == null) || !Number.isFinite(product.currentPrice) || product.currentPrice <= 0) {
    return null;
  }
  return product.currentPrice;
}

export function displayPrice(product: Product) {
  return productCatalogPrice(product) == null ? 'Price unavailable' : formatPrice(product);
}

export function formatPriceDelta(product: Pick<Product, 'currency'>, amount: number) {
  if (product.currency === 'USD') return `$${amount.toFixed(2)}`;
  if (product.currency === 'CNY') return `¥${amount}`;
  return `${product.currency} ${amount}`;
}
