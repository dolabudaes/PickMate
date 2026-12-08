type OwnedProductDetails = {
  model: string | null;
  image_url: string | null;
  currency: string | null;
  amount_minor: number | null;
  purchased_on: string | null;
  merchant: string | null;
  order_url: string | null;
  product_url: string | null;
  return_by: string | null;
  warranty_until: string | null;
  catalog_product_id: string | null;
  related_gear: string[];
  notes: string | null;
};

export type OwnedProductInput = Partial<OwnedProductDetails> & { name: string };

export type OrderImportProvenance = {
  source: 'order_email';
  status: 'user_reviewed';
  reviewed_at: string;
};

export type OwnedProduct = OwnedProductDetails & {
  id: string;
  name: string;
  created_at: string;
  updated_at: string;
  order_import?: OrderImportProvenance | null;
};

export type OwnedProductSettings = { use_owned_products: boolean };

export function ownedProductDate(value: string, hour = 12): Date | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value.trim());
  if (!match) return null;
  const [, yearText, monthText, dayText] = match;
  const year = Number(yearText);
  const month = Number(monthText);
  const day = Number(dayText);
  const date = new Date(0);
  date.setHours(hour, 0, 0, 0);
  date.setFullYear(year, month - 1, day);
  if (!year || date.getFullYear() !== year || date.getMonth() !== month - 1 || date.getDate() !== day) return null;
  return date;
}

function currencyFormat(currency: string) {
  return new Intl.NumberFormat('en-US', { style: 'currency', currency });
}

function currencyPlaces(currency: string) {
  return currencyFormat(currency).resolvedOptions().maximumFractionDigits ?? 2;
}

export function ownedProductAmount(minor: number, currency: string) {
  return (minor / 10 ** currencyPlaces(currency)).toFixed(currencyPlaces(currency));
}

export function ownedProductMoney(minor: number, currency: string) {
  return currencyFormat(currency).format(Number(ownedProductAmount(minor, currency)));
}

export function ownedProductMinorAmount(amount: string, currency: string): number | null {
  const match = /^(\d+)(?:\.(\d+))?$/.exec(amount.trim());
  if (!match || !/^[A-Z]{3}$/.test(currency)) return null;
  const places = currencyPlaces(currency);
  const fraction = match[2] ?? '';
  if (fraction.length > places) return null;
  const minor = Number(match[1] + fraction.padEnd(places, '0'));
  return minor <= 1_000_000_000_000 ? minor : null;
}

export function ownedProductLink(value: string): URL | null {
  if (/[\s\u0000-\u001f\u007f\\]/.test(value)) return null;
  try {
    const url = new URL(value);
    return url.protocol === 'https:' && !url.username && !url.password && !url.port ? url : null;
  } catch {
    return null;
  }
}

export function amazonCatalogId(value: string): string | null {
  const url = ownedProductLink(value.trim());
  if (!url || !['amazon.com', 'www.amazon.com'].includes(url.hostname)) return null;
  return /(?:^|\/)(?:dp|gp\/product)\/([A-Za-z0-9]{10})(?:\/|$)/.exec(url.pathname)?.[1].toUpperCase() ?? null;
}
