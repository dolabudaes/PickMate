import { useState } from 'react';
import { Switch, Text, View } from 'react-native';
import { usePickMate } from '../../store/PickMateStore';
import { useDesign } from '../../theme';
import { MyTastePanel } from '../MyTastePanel';
import { useWorkspaceStyles } from './Workspace';

export function PersonalMemory({ grouped = false }: { grouped?: boolean }) {
  const { colors } = useDesign();
  const w = useWorkspaceStyles();
  const { shoppingMemories, memoryEnabled, setMemoryEnabled, forgetShoppingMemory, saveShoppingPreference,
    confirmShoppingPreference, setShoppingPreferencePriority, dismissShoppingPreference } = usePickMate();
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);

  async function changeConsent(enabled: boolean) {
    if (saving) return;
    setSaving(true);
    setError('');
    try { await setMemoryEnabled(enabled); }
    catch { setError('Could not update personalization. Try again.'); }
    finally { setSaving(false); }
  }

  return <View style={w.block}>
    {grouped && <View style={[w.panel, w.between]}>
      <View style={w.shrink}>
        <Text style={w.rowTitle}>Use my preferences</Text>
        <Text style={w.caption}>Let Picki use your saved preferences when relevant.</Text>
      </View>
      <Switch accessibilityLabel='Use my preferences' value={memoryEnabled} disabled={saving}
        onValueChange={(value) => void changeConsent(value)} trackColor={{ true: colors.brand, false: colors.borderStrong }} />
    </View>}
    <View style={w.panel}>
      <MyTastePanel grouped={grouped} memories={shoppingMemories} memoryEnabled={memoryEnabled} memoryUpdating={saving}
        onToggleMemory={(value) => void changeConsent(value)} onForget={forgetShoppingMemory}
        onSavePreference={saveShoppingPreference} onConfirmPreference={confirmShoppingPreference}
        onSetPriority={setShoppingPreferencePriority} onDismissPreference={dismissShoppingPreference} />
    </View>
    {error ? <Text accessibilityRole='alert' style={w.error}>{error}</Text> : null}
  </View>;
}
