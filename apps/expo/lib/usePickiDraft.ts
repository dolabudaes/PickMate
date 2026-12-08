import AsyncStorage from '@react-native-async-storage/async-storage';
import { useCallback, useEffect, useMemo, useState, type SetStateAction } from 'react';
import { AppState, Platform } from 'react-native';
import type { PickMateApiClient } from '../services/api/client';
import { emptyPickiDraft, readPickiDraft, updateAskPickiDraft, type AskPickiDraft, type PickiDraftState } from './pickiDraft';
import type { PickiComposerDraft } from './pickiTools';

type DraftUpdate = (value: PickiDraftState) => PickiDraftState;
type DraftStorage = {
  value: PickiDraftState;
  beforeLoad?: DraftUpdate[];
  key?: string;
  timer?: ReturnType<typeof setTimeout>;
};

const queuedWrites = new Map<string, Promise<void>>();

function savePendingDraft(storage: DraftStorage) {
  if (storage.timer === undefined || !storage.key) return;
  clearTimeout(storage.timer);
  storage.timer = undefined;
  const { key, value } = storage;
  const write = (queuedWrites.get(key) ?? Promise.resolve())
    .then(() => AsyncStorage.setItem(key, JSON.stringify(value)))
    .catch(() => undefined)
    .finally(() => { if (queuedWrites.get(key) === write) queuedWrites.delete(key); });
  queuedWrites.set(key, write);
}

function scheduleDraftSave(storage: DraftStorage) {
  if (!storage.key) return;
  clearTimeout(storage.timer);
  storage.timer = setTimeout(() => savePendingDraft(storage), 180);
}

export function usePickiDraft(api: PickMateApiClient) {
  const native = Platform.OS !== 'web';
  // A new account gets its own state immediately, even before AsyncStorage returns.
  const storage = useMemo<DraftStorage>(() => ({ value: emptyPickiDraft, beforeLoad: native ? [] : undefined }), [api, native]);
  const [, render] = useState(0);

  useEffect(() => {
    if (!native) return;
    let active = true;
    void (async () => {
      try {
        const key = `pickmate.draft.v1.${await api.sessionId()}`;
        await queuedWrites.get(key);
        const saved = readPickiDraft(await AsyncStorage.getItem(key));
        if (!active) return;
        storage.key = key;
        // Apply edits or product shares that arrived while storage was opening.
        const pending = storage.beforeLoad ?? [];
        storage.value = pending.reduce((value, update) => update(value), saved);
        if (pending.length) scheduleDraftSave(storage);
      } catch {
        // Storage failure keeps the draft available in memory for this account.
      } finally {
        if (active) {
          storage.beforeLoad = undefined;
          render((version) => version + 1);
        }
      }
    })();
    const appState = AppState.addEventListener('change', (state) => {
      if (state !== 'active') savePendingDraft(storage);
    });
    return () => {
      active = false;
      appState.remove();
      savePendingDraft(storage);
    };
  }, [api, native, storage]);

  const update = useCallback((apply: DraftUpdate) => {
    storage.beforeLoad?.push(apply);
    storage.value = apply(storage.value);
    scheduleDraftSave(storage);
    render((version) => version + 1);
  }, [storage]);

  const setComposer = useCallback((next: SetStateAction<PickiComposerDraft>) => {
    update((state) => ({ ...state, composer: typeof next === 'function' ? next(state.composer) : next }));
  }, [update]);
  const setProductIds = useCallback((next: SetStateAction<string[]>) => {
    update((state) => ({ ...state, productIds: typeof next === 'function' ? next(state.productIds) : next }));
  }, [update]);
  const setSheet = useCallback((key: string, apply: (draft: AskPickiDraft) => AskPickiDraft) => {
    update((state) => updateAskPickiDraft(state, key, apply));
  }, [update]);

  return { ...storage.value, ready: !storage.beforeLoad, setComposer, setProductIds, setSheet };
}
