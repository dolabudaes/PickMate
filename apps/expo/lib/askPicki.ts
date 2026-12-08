import type { PickiComposerDraft } from './pickiTools';

type OwnedReference = NonNullable<PickiComposerDraft['owned']>;

export type AskPickiContext = { key: string; productId: string | null; purchase?: OwnedReference };

export function askPickiContext(productId: string | null, purchase?: OwnedReference): AskPickiContext | null {
  if (purchase) return { key: `purchase:${purchase.id}`, productId: productId ?? purchase.productId ?? null, purchase };
  return productId ? { key: `product:${productId}`, productId } : null;
}

export function askPickiMessage(
  text: string, context: AskPickiContext | null, references: readonly string[],
  selectedPurchase?: OwnedReference,
) {
  const purchase = context?.purchase ?? selectedPurchase;
  const productIds = [...new Set([context?.productId, ...references, selectedPurchase?.productId]
    .filter((id): id is string => Boolean(id)))];
  return { message: text.trim(), productIds, ownedProductId: purchase?.id };
}

export const productQuestions = [
  'Is it worth buying?',
  'What are the downsides?',
  'Find a cheaper alternative.',
] as const;

export const purchaseQuestions = [
  'Find compatible accessories.',
  'Watch for a price drop.',
  'Help me set a restock reminder.',
] as const;
