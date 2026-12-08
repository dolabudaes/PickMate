import { isPickiSkill, type PickiComposerDraft } from './pickiTools';

export type PickiDraft = { composer: PickiComposerDraft; productIds: string[] };
export type AskPickiDraft = PickiDraft & { conversationId?: string };
export type PickiDraftState = PickiDraft & { sheets: Record<string, AskPickiDraft> };

export const blankPickiDraft: PickiDraft = { composer: { text: '' }, productIds: [] };
export const emptyPickiDraft: PickiDraftState = { ...blankPickiDraft, sheets: {} };
const maxSheetDrafts = 20;

function readDraft(value?: Partial<AskPickiDraft> | null): AskPickiDraft {
  const { text, tool, owned } = value?.composer ?? {};
  const composer: PickiComposerDraft = { text: typeof text === 'string' ? text : '' };
  if (isPickiSkill(tool)) composer.tool = tool;
  if (owned && typeof owned.id === 'string' && typeof owned.title === 'string') {
    composer.owned = {
      id: owned.id,
      title: owned.title,
      ...(typeof owned.url === 'string' ? { url: owned.url } : {}),
      ...(typeof owned.productId === 'string' ? { productId: owned.productId } : {}),
    };
  }
  const productIds = Array.isArray(value?.productIds)
    ? [...new Set(value.productIds.filter((id) => typeof id === 'string' && id.length))] : [];
  return { composer, productIds, ...(typeof value?.conversationId === 'string' ? { conversationId: value.conversationId } : {}) };
}

export function readPickiDraft(raw: string | null): PickiDraftState {
  if (!raw) return emptyPickiDraft;
  try {
    const value = JSON.parse(raw) as Partial<PickiDraftState> | null;
    const { composer, productIds } = readDraft(value);
    const sheets = Object.fromEntries(Object.entries(value?.sheets ?? {}).filter(([key]) => /^(product|purchase):.+/.test(key))
      .slice(-maxSheetDrafts).map(([key, draft]) => [key, readDraft(draft)]));
    return { composer, productIds, sheets };
  } catch {
    return emptyPickiDraft;
  }
}

export function updateAskPickiDraft(state: PickiDraftState, key: string, update: (draft: AskPickiDraft) => AskPickiDraft): PickiDraftState {
  const { [key]: current, ...rest } = state.sheets;
  const sheets = Object.fromEntries([...Object.entries(rest), [key, update(current ?? blankPickiDraft)]].slice(-maxSheetDrafts));
  return { ...state, sheets };
}
