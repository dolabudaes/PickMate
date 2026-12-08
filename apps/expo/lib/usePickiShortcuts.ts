import AsyncStorage from '@react-native-async-storage/async-storage';
import { useEffect, useRef, useState } from 'react';
import type { PickMateApiClient } from '../services/api/client';
import { emptyToolPreferences, movePinnedSkill, readToolPreferences, toolShortcuts, type PickiComposerTool, type ToolPreferences } from './pickiTools';

export function usePickiShortcuts(api: PickMateApiClient, enabled: boolean) {
  const [preferences, setPreferences] = useState<ToolPreferences>(emptyToolPreferences);
  const [ready, setReady] = useState(false);
  const stored = useRef({ key: '', data: emptyToolPreferences });
  const writes = useRef(Promise.resolve());
  useEffect(() => {
    if (!enabled) return;
    let live = true;
    setReady(false);
    setPreferences(emptyToolPreferences);
    stored.current = { key: '', data: emptyToolPreferences };
    void api.sessionId().then(async (session) => {
      const key = `pickmate.tools.v1.${session}`;
      await writes.current;
      const value = await AsyncStorage.getItem(key);
      if (!live) return;
      stored.current = { key, data: readToolPreferences(value) };
      setPreferences(stored.current.data);
      setReady(true);
    }).catch(() => { if (live) setReady(true); });
    return () => { live = false; };
  }, [api, enabled]);

  function change(update: (previous: ToolPreferences) => ToolPreferences) {
    const { key, data } = stored.current;
    const next = update(data);
    stored.current.data = next;
    setPreferences(next);
    if (key) writes.current = writes.current.then(() => AsyncStorage.setItem(key, JSON.stringify(next))).catch(() => undefined);
  }

  return {
    shortcuts: toolShortcuts(preferences), pinned: preferences.pinned, ready,
    useTool: (id: PickiComposerTool) => change((data) => ({ ...data, count: { ...data.count, [id]: (data.count[id] ?? 0) + 1 } })),
    togglePin: (id: PickiComposerTool) => change((data) => ({ ...data, pinned: data.pinned.includes(id) ? data.pinned.filter((item) => item !== id) : [...data.pinned, id] })),
    movePin: (id: PickiComposerTool, offset: number) => change((data) => ({ ...data, pinned: movePinnedSkill(data.pinned, id, offset) })),
  };
}
