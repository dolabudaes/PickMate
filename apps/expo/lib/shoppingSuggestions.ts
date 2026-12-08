export type ShoppingSuggestion = {
  id: string;
  asset_id: string;
  product_name: string;
  purchase_count: number;
  interval_days: number;
  estimated_due_on: string;
};

export type ShoppingSuggestionSettings = { enabled: boolean };
