import type { OwnedProduct } from './ownedProducts';

export type MerchantCaseKind = 'return_refund' | 'warranty' | 'price_adjustment' | 'shopping_quote';
export type MerchantCaseStatus = 'draft' | 'contacted' | 'resolved' | 'closed';
type CaseDelivery = 'manual' | 'operator';
type CaseDispatchStatus = 'sending' | 'accepted' | 'rejected' | 'unknown';

export const merchantCaseKinds: Record<MerchantCaseKind, string> = {
  return_refund: 'Return or refund',
  warranty: 'Warranty',
  price_adjustment: 'Price adjustment',
  shopping_quote: 'Shopping quote',
};

export const merchantCaseStatuses: Record<MerchantCaseStatus, string> = {
  draft: 'Draft',
  contacted: 'Contacted',
  resolved: 'Resolved',
  closed: 'Closed',
};

export const merchantCaseCurrencies = ['AUD', 'CAD', 'CHF', 'CNY', 'EUR', 'GBP', 'HKD', 'INR', 'JPY', 'KRW', 'MXN', 'NZD', 'SGD', 'TWD', 'USD'] as const;

export type MerchantCaseInput = {
  kind: MerchantCaseKind;
  merchant: string;
  product_name: string;
  product_identifier?: string | null;
  order_reference?: string | null;
  details?: string | null;
  budget_minor?: number | null;
  currency?: string | null;
  handoff_url?: string | null;
  asset_id?: string | null;
};

export type MerchantCase = MerchantCaseInput & {
  id: string;
  revision: number;
  status: MerchantCaseStatus;
  authorization: { delivery: CaseDelivery; recipient: string | null; authorized_at: string } | null;
  dispatch: {
    status: CaseDispatchStatus;
    request_id: string;
    reference: string | null;
    started_at: string;
    finished_at: string | null;
  } | null;
  created_at: string;
  updated_at: string;
};

export type MerchantCaseEvent = {
  action: 'created' | 'edited' | 'authorized' | 'revoked' | 'recorded' | 'dispatch_started' | 'dispatch_finished';
  source: 'user' | 'pickmate' | 'operator';
  at: string;
  status: MerchantCaseStatus | CaseDispatchStatus | null;
  reference: string | null;
  note: string | null;
};

export type MerchantCaseDetail = MerchantCase & { history: MerchantCaseEvent[] };

export type MerchantCasePreview = {
  case_id: string;
  revision: number;
  delivery: CaseDelivery;
  recipient: string | null;
  message: string;
  preview_token: string;
  manual_preview_token: string | null;
};

export type MerchantCaseUpdate = { revision: number; scope: MerchantCaseInput };
export type MerchantCaseAuthorizationInput = Pick<MerchantCasePreview, 'revision' | 'preview_token'>;
export type MerchantCaseStatusInput = {
  revision: number;
  status: Exclude<MerchantCaseStatus, 'draft'>;
  reference?: string;
  note?: string;
};

export type MerchantCaseAssetRequest = { asset: OwnedProduct; kind?: MerchantCaseKind; details?: string };

export type MerchantCaseApi = {
  listMerchantCases(): Promise<MerchantCase[]>;
  merchantCase(id: string): Promise<MerchantCaseDetail>;
  createMerchantCase(scope: MerchantCaseInput): Promise<MerchantCaseDetail>;
  updateMerchantCase(id: string, input: MerchantCaseUpdate): Promise<MerchantCaseDetail>;
  previewMerchantCase(id: string): Promise<MerchantCasePreview>;
  authorizeMerchantCase(id: string, input: MerchantCaseAuthorizationInput): Promise<MerchantCaseDetail>;
  revokeMerchantCase(id: string, revision: number): Promise<MerchantCaseDetail>;
  dispatchMerchantCase(id: string, revision: number): Promise<MerchantCaseDetail>;
  recordMerchantCaseStatus(id: string, input: MerchantCaseStatusInput): Promise<MerchantCaseDetail>;
};
