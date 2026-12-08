import type { OrderImportProvenance, OwnedProduct } from './ownedProducts';

export const MAX_ORDER_EMAIL_BYTES = 1024 * 1024;

export type OrderImportFields = {
  name: string | null;
  model: string | null;
  merchant: string | null;
  purchased_on: string | null;
  return_by: string | null;
  warranty_until: string | null;
  amount_minor: number | null;
  currency: string | null;
};

export type OrderImportProduct = Partial<Omit<OrderImportFields, 'name'>> & { name: string };

export type OrderImportPreview = {
  import_id: string;
  fields: OrderImportFields;
  imported_product: OwnedProduct | null;
};

export type OrderImportConfirmInput = { import_id: string; product: OrderImportProduct };

export type OrderImportResult = {
  product: OwnedProduct;
  already_imported: boolean;
  provenance: OrderImportProvenance;
};
