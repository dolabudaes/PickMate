import { Icon as UiIcon, type IconName } from '../../components/design/Icon';
import { useLocalSearchParams, useRouter } from 'expo-router';
import { useCallback, useMemo, useState } from 'react';
import { ActivityIndicator, Alert, Platform, StyleSheet, Switch, Text, TextInput, View } from 'react-native';

import { useAccountControls } from '../../components/AccountGate';
import { OwnedButton } from '../../components/OwnedProductEditor';
import { MotionPressable, useMotionLayout } from '../../components/design/Motion';
import { useResponsiveLayout } from '../../components/responsive';
import { RecentlyViewedList, useRecentProducts } from '../../components/workspace/RecentProducts';
import { PersonalMemory } from '../../components/workspace/PersonalMemory';
import { EmptyState, Page, Skeleton, useWorkspaceData } from '../../components/workspace/Workspace';
import { usePickMate } from '../../store/PickMateStore';
import { radius, typography, useDesign, type DesignColors, type ThemePreference } from '../../theme';

type Icon = IconName;

const appearanceOptions = [
  { value: 'system', label: 'System', icon: 'contrast-outline' },
  { value: 'light', label: 'Light', icon: 'sunny-outline' },
  { value: 'dark', label: 'Dark', icon: 'moon-outline' },
] as const satisfies { value: ThemePreference; label: string; icon: Icon }[];

const sectionTitles = {
  recent: 'Recently Viewed', preferences: 'Shopping preferences', privacy: 'Privacy', memory: 'AI memory', notifications: 'Notifications',
  appearance: 'Appearance', account: 'Account',
} as const;
type ProfileSection = keyof typeof sectionTitles;

export default function ProfileScreen() {
  const router = useRouter();
  const { section } = useLocalSearchParams<{ section?: ProfileSection }>();
  const { width } = useResponsiveLayout();
  const account = useAccountControls();
  const { colors } = useDesign();
  const styles = useProfileStyles();
  const native = Platform.OS !== 'web';
  const requested = typeof section === 'string' && Object.prototype.hasOwnProperty.call(sectionTitles, section) ? section : null;
  const detail = native && (requested === 'preferences' || requested === 'memory') ? 'privacy' : requested;
  const openSection = (next: ProfileSection) => router.push({ pathname: '/profile', params: { section: next } });

  if (native && !detail) return (
    <Page>
      <View style={styles.accountHeader}>
        <View style={styles.accountIdentity}>
          <View style={styles.accountAvatar}>
            {account?.username ? <Text style={styles.initial}>{account.username.trim().charAt(0).toLocaleUpperCase()}</Text>
              : <UiIcon name="person-outline" size={23} color={colors.brandInk} />}
          </View>
          <View style={styles.rowCopy}>
            <Text accessibilityRole="header" style={styles.accountTitle}>Your account</Text>
            {!!account?.username && <Text style={styles.secondary} numberOfLines={1}>{account.username}</Text>}
          </View>
        </View>
        <MotionPressable accessibilityRole="button" accessibilityLabel="Close account" style={styles.close}
          onPress={() => router.canGoBack() ? router.back() : router.navigate('/')}>
          <UiIcon name="close" size={22} color={colors.textStrong} />
        </MotionPressable>
      </View>
      <View style={styles.accountGroup}>
        <Text accessibilityRole="header" style={styles.accountGroupTitle}>Shopping</Text>
        <AccountRow label="Favorites" icon="heart-outline" onPress={() => router.push({ pathname: '/my-stuff', params: { section: 'wishlist' } })} />
        <AccountRow label="Recently Viewed" icon="time-outline" onPress={() => openSection('recent')} />
        <AccountRow label="Purchases" icon="bag-check-outline" onPress={() => router.push({ pathname: '/my-stuff', params: { section: 'owned' } })} />
      </View>
      <View style={styles.accountGroup}>
        <Text accessibilityRole="header" style={styles.accountGroupTitle}>Settings</Text>
        <AccountRow label="Notifications" icon="notifications-outline" onPress={() => openSection('notifications')} />
        <AccountRow label="Appearance" icon="contrast-outline" onPress={() => openSection('appearance')} />
        <AccountRow label="Privacy" icon="shield-checkmark-outline" onPress={() => openSection('privacy')} />
        {account && <AccountRow label="Account" icon="person-outline" onPress={() => openSection('account')} />}
      </View>
    </Page>
  );

  return (
    <Page>
      {detail ? (
        <>
          <MotionPressable accessibilityRole="button" accessibilityLabel={native ? 'Back to account' : 'Back to Profile'} style={styles.back}
            onPress={() => router.replace('/profile')}>
            <UiIcon name="chevron-back" size={16} color={colors.brandInk} />
            <Text style={styles.backText}>{native ? 'Account' : 'Profile'}</Text>
          </MotionPressable>
          <View style={[styles.detail, native && styles.nativeDetail]}>
            <Text accessibilityRole="header" style={native ? styles.accountTitle : styles.title}>{sectionTitles[detail]}</Text>
            {detail === 'recent' ? <RecentHistory /> : null}
            {detail === 'privacy' ? <PrivacySettings /> : null}
            {detail === 'memory' ? <PersonalMemory /> : null}
            {detail === 'preferences' ? <PersonalMemory grouped /> : null}
            {detail === 'notifications' ? <NotificationSettings /> : null}
            {detail === 'appearance' ? <AppearanceSettings /> : null}
            {detail === 'account' ? <AccountSettings /> : null}
          </View>
        </>
      ) : (
        <>
          <View style={styles.header}>
            <Text accessibilityRole="header" style={styles.title}>Profile</Text>
            {account ? <View style={styles.identity}>
              <View style={styles.avatar}><UiIcon name="person-outline" size={18} color={colors.brandInk} /></View>
              <Text style={styles.settingLabel}>{account.username}</Text>
            </View> : null}
          </View>
          <View style={[styles.columns, width >= 900 && styles.columnsWide]}>
            <View style={styles.group}>
              <Text accessibilityRole="header" style={styles.groupTitle}>Shopping records</Text>
              <ProfileRow label="Favorites" icon="heart-outline" description="Products you’ve saved to your wishlist"
                onPress={() => router.push({ pathname: '/my-stuff', params: { section: 'wishlist' } })} />
              <ProfileRow label="Recently viewed" icon="time-outline" description="Product pages you’ve opened"
                onPress={() => openSection('recent')} />
              <ProfileRow label="My Stuff" icon="receipt-outline" description="Manage purchase history, owned products, imported orders, returns, and warranties"
                onPress={() => router.push({ pathname: '/my-stuff', params: { section: 'owned' } })} />
              <ProfileRow label="Shopping preferences" icon="options-outline" description="Set your budget, preferred brands, and other shopping priorities"
                onPress={() => openSection('preferences')} />
            </View>
            <View style={styles.group}>
              <Text accessibilityRole="header" style={styles.groupTitle}>Settings</Text>
              <ProfileRow label="Privacy" icon="shield-checkmark-outline" description="Control how Picki uses your purchases"
                onPress={() => openSection('privacy')} />
              <ProfileRow label="AI memory" icon="sparkles-outline" description="Manage what Picki remembers about your taste"
                onPress={() => openSection('memory')} />
              <ProfileRow label="Notifications" icon="notifications-outline" description="Manage unread update badges and open your updates"
                onPress={() => openSection('notifications')} />
              <ProfileRow label="Appearance" icon="contrast-outline" description="System, light, or dark theme"
                onPress={() => openSection('appearance')} />
              {account ? <ProfileRow label="Account" icon="person-outline" description="Password and sign-out"
                onPress={() => openSection('account')} /> : null}
            </View>
          </View>
        </>
      )}
    </Page>
  );
}

function AccountRow({ label, icon, onPress }: { label: string; icon: Icon; onPress: () => void }) {
  const { colors } = useDesign();
  const styles = useProfileStyles();
  return <MotionPressable accessibilityRole="button" accessibilityLabel={label} onPress={onPress}
    style={({ pressed }) => [styles.accountRow, pressed && styles.rowPressed]}>
    <UiIcon name={icon} size={21} color={colors.textSecondary} />
    <Text style={styles.accountRowLabel}>{label}</Text>
    <UiIcon name="chevron-forward" size={16} color={colors.textSoft} />
  </MotionPressable>;
}

function ProfileRow({ label, description, icon, onPress }: { label: string; description: string; icon: Icon; onPress: () => void }) {
  const { colors } = useDesign();
  const styles = useProfileStyles();
  return (
    <MotionPressable accessibilityRole="link" accessibilityLabel={label} accessibilityHint={description} onPress={onPress}
      style={({ pressed }) => [styles.row, pressed && styles.rowPressed]}>
      <View style={styles.rowIcon}><UiIcon name={icon} size={20} color={colors.brandInk} /></View>
      <View style={styles.rowCopy}>
        <Text style={styles.settingLabel}>{label}</Text>
        <Text style={styles.secondary}>{description}</Text>
      </View>
      <UiIcon name="chevron-forward" size={16} color={colors.textSoft} />
    </MotionPressable>
  );
}

function RecentHistory() {
  const router = useRouter();
  const styles = useProfileStyles();
  const { data, error, refresh } = useRecentProducts(48);
  return (
    <>
      {error ? <View style={styles.actions}>
        <Text accessibilityRole="alert" style={styles.error}>Could not refresh recently viewed products.</Text>
        <OwnedButton label="Try again" onPress={() => { void refresh(); }} />
      </View> : null}
      {data?.length ? <RecentlyViewedList items={data} /> : !error && (
        data ? <EmptyState title="No products viewed yet" message="Open a product page to find it here later."
          action={<OwnedButton label="Explore products" icon="search-outline" onPress={() => router.push('/explore')} />} />
          : <Skeleton label="Loading recently viewed products" />
      )}
    </>
  );
}

function PrivacySettings() {
  const { agentApi } = usePickMate();
  const router = useRouter();
  const readOwned = useCallback(async () => (await agentApi.getOwnedProductSettings()).use_owned_products, [agentApi]);
  const readRestock = useCallback(async () => (await agentApi.getShoppingSuggestionSettings()).enabled, [agentApi]);
  return (
    <>
      {Platform.OS !== 'web' && <PrivatePreferences />}
      <SettingSwitch label="Use owned products in recommendations"
        description="Use the products you own to check compatibility and suggest purchases."
        read={readOwned} save={(value) => agentApi.updateOwnedProductSettings(value)} />
      <SettingSwitch label="Suggest restocks"
        description="Get reminder suggestions for things you buy regularly."
        read={readRestock} save={(value) => agentApi.updateShoppingSuggestionSettings(value)} />
      <OwnedButton label="Manage owned products" icon="archive-outline"
        onPress={() => router.push({ pathname: '/my-stuff', params: { section: 'owned' } })} />
    </>
  );
}

function PrivatePreferences() {
  const { memoryEnabled, setMemoryEnabled, shoppingMemories, forgetShoppingMemory, saveShoppingPreference } = usePickMate();
  const { colors } = useDesign();
  const styles = useProfileStyles();
  const animate = useMotionLayout();
  const [expanded, setExpanded] = useState(false);
  const [editing, setEditing] = useState<{ id: string; label: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  async function update(action: () => Promise<void>, failure: string) {
    if (busy) return;
    setBusy(true);
    setError('');
    try { await action(); }
    catch { setError(failure); }
    finally { setBusy(false); }
  }

  return <View style={styles.privatePreferences}>
    <View style={styles.settingRow}>
      <View style={styles.rowCopy}>
        <Text style={styles.settingLabel}>Shopping personalization</Text>
        <Text style={styles.secondary}>Let Picki remember your preferences for future shopping.</Text>
      </View>
      <Switch accessibilityLabel="Shopping personalization" value={memoryEnabled} disabled={busy}
        trackColor={{ true: colors.brand, false: colors.borderStrong }}
        thumbColor={Platform.OS === 'android' ? colors.white : undefined}
        onValueChange={(enabled) => void update(() => setMemoryEnabled(enabled), 'Could not save this setting. Try again.')} />
    </View>
    <MotionPressable accessibilityRole="button" accessibilityState={{ expanded }} style={styles.accountRow}
      onPress={() => { animate(); setExpanded(!expanded); }}>
      <Text style={styles.accountRowLabel}>Remembered preferences</Text>
      <UiIcon name={expanded ? 'chevron-up' : 'chevron-down'} size={16} color={colors.textSoft} />
    </MotionPressable>
    {expanded && (shoppingMemories.length ? shoppingMemories.map((item) => {
      const label = item.label || item.normalizedPreference || item.value;
      if (editing?.id === item.id) return <View key={item.id} style={styles.privatePreferences}>
        <TextInput accessibilityLabel="Preference wording" value={editing.label} maxLength={100} autoFocus editable={!busy}
          onChangeText={(text) => setEditing({ id: item.id, label: text })}
          style={[styles.preferenceText, { minHeight: 44, borderBottomWidth: 1, borderColor: colors.focus }]} />
        <View style={styles.actions}>
          <OwnedButton label="Save preference" primary disabled={busy || !editing.label.trim()}
            onPress={() => void update(async () => {
              await saveShoppingPreference(item.id, editing.label.trim(), item.category);
              setEditing(null);
            }, 'Could not save this preference. Try again.')} />
          <OwnedButton label="Cancel" disabled={busy} onPress={() => setEditing(null)} />
        </View>
      </View>;
      return <View key={item.id} style={styles.preferenceRow}>
        <Text style={styles.preferenceText}>{label}</Text>
        <MotionPressable accessibilityRole="button" accessibilityLabel={`Edit ${label}`} disabled={busy} style={styles.forget}
          onPress={() => { animate(); setEditing({ id: item.id, label }); }}>
          <UiIcon name="create-outline" size={18} color={colors.textSecondary} />
        </MotionPressable>
        <MotionPressable accessibilityRole="button" accessibilityLabel={`Forget ${label}`} disabled={busy} style={styles.forget}
          onPress={() => Alert.alert('Forget this preference?', label, [
            { text: 'Cancel', style: 'cancel' },
            { text: 'Forget', style: 'destructive', onPress: () => {
              animate();
              void update(() => forgetShoppingMemory(item.id), 'Could not forget this preference. Try again.');
            } },
          ])}>
          <UiIcon name="trash-outline" size={18} color={colors.textSecondary} />
        </MotionPressable>
      </View>;
    }) : <Text style={styles.secondary}>No remembered preferences.</Text>)}
    {!!error && <Text accessibilityRole="alert" style={styles.error}>{error}</Text>}
  </View>;
}

function NotificationSettings() {
  const { agentApi } = usePickMate();
  const router = useRouter();
  const read = useCallback(async () => (await agentApi.getNotificationSettings()).show_unread_update_badges, [agentApi]);
  return (
    <>
      <SettingSwitch label="Show unread update badges" description="Show a badge on the Home updates shortcut when Picki has a new update."
        read={read} save={(value) => agentApi.updateNotificationSettings(value)} />
      <OwnedButton label="Open updates" icon="notifications-outline"
        onPress={() => router.push({ pathname: '/ai', params: { view: 'updates' } })} />
    </>
  );
}

function AppearanceSettings() {
  const { colors, preference, setPreference } = useDesign();
  const styles = useProfileStyles();
  return (
    <View accessibilityRole="radiogroup" accessibilityLabel="Theme" style={styles.options}>
      {appearanceOptions.map(({ value, label, icon }) => {
        const selected = preference === value;
        const color = selected ? colors.brandInk : colors.textSecondary;
        return (
          <MotionPressable key={value} accessibilityRole="radio" accessibilityState={{ checked: selected }}
            accessibilityLabel={label} onPress={() => setPreference(value)} style={[styles.option, selected && styles.selected]}>
            <UiIcon name={icon} size={16} color={color} />
            <Text style={[styles.optionLabel, { color }]}>{label}</Text>
          </MotionPressable>
        );
      })}
    </View>
  );
}

function AccountSettings() {
  const account = useAccountControls();
  const styles = useProfileStyles();
  if (!account) return null;
  return (
    <>
      <Text style={styles.settingLabel}>{account.username}</Text>
      <Text style={styles.secondary}>To recover your account, choose Forgot password at sign-in and enter your recovery key.</Text>
      <View style={styles.actions}>
        <OwnedButton label="Change password" disabled={account.busy} onPress={account.changePassword} />
        <OwnedButton label="Sign out" disabled={account.busy} onPress={account.signOut} />
      </View>
    </>
  );
}

function SettingSwitch({ label, description, read, save }: {
  label: string;
  description: string;
  read: () => Promise<boolean>;
  save: (enabled: boolean) => Promise<unknown>;
}) {
  const { colors } = useDesign();
  const styles = useProfileStyles();
  const { data, error, refresh } = useWorkspaceData(read);
  const [saving, setSaving] = useState(false);
  const [saveError, setSaveError] = useState('');

  async function submit(value: boolean) {
    if (saving) return;
    setSaving(true);
    setSaveError('');
    try {
      await save(value);
      await refresh();
    } catch {
      setSaveError('Could not save this setting. Try again.');
    } finally {
      setSaving(false);
    }
  }

  return (
    <View style={styles.setting}>
      <View style={styles.settingRow}>
        <View style={styles.rowCopy}>
          <Text style={styles.settingLabel}>{label}</Text>
          <Text style={styles.secondary}>{description}</Text>
        </View>
        {saving || (data === null && !error) ? <ActivityIndicator accessibilityLabel={`Updating ${label}`} color={colors.brand} /> : data !== null ? (
          <Switch accessibilityLabel={label} value={data} trackColor={{ true: colors.brandSoft, false: colors.borderStrong }}
            thumbColor={Platform.OS === 'android' ? (data ? colors.brand : colors.white) : undefined}
            onValueChange={(value) => { void submit(value); }} />
        ) : null}
      </View>
      {saveError ? <Text accessibilityRole="alert" style={styles.error}>{saveError}</Text> : null}
      {error ? <View style={styles.actions}>
        <Text accessibilityRole="alert" style={styles.error}>Could not refresh this setting.</Text>
        <OwnedButton label="Retry" disabled={saving} onPress={() => { void refresh(); }} />
      </View> : null}
    </View>
  );
}

function useProfileStyles() {
  const { colors } = useDesign();
  return useMemo(() => createStyles(colors), [colors]);
}

function createStyles(colors: DesignColors) {
  return StyleSheet.create({
    header: { gap: 12 },
    title: { fontFamily: typography.display, fontSize: 44, letterSpacing: -1.5, color: colors.textStrong },
    back: { flexDirection: 'row', alignItems: 'center', gap: 4, alignSelf: 'flex-start', minHeight: 44 },
    backText: { color: colors.brandInk, fontSize: 14, fontWeight: '700' },
    columns: { gap: 24 },
    columnsWide: { flexDirection: 'row', alignItems: 'flex-start' },
    group: { flex: 1, minWidth: 0, padding: 16, borderRadius: radius.xl, backgroundColor: colors.surface },
    groupTitle: { color: colors.textStrong, fontSize: 20, fontWeight: '700', letterSpacing: -0.4, marginVertical: 6 },
    row: { flexDirection: 'row', alignItems: 'center', gap: 12, minHeight: 67, paddingVertical: 10,
      borderBottomWidth: StyleSheet.hairlineWidth, borderColor: colors.border },
    rowPressed: { backgroundColor: colors.surfaceMuted },
    rowIcon: { width: 39, height: 39, borderRadius: radius.md, backgroundColor: colors.brandSoft, alignItems: 'center', justifyContent: 'center' },
    rowCopy: { flex: 1, minWidth: 0, gap: 3 },
    detail: { width: '100%', maxWidth: 830, gap: 18 },
    nativeDetail: { gap: 14 },
    setting: { paddingVertical: 14, borderTopWidth: StyleSheet.hairlineWidth, borderColor: colors.borderStrong, gap: 9 },
    settingRow: { flexDirection: 'row', alignItems: 'center', gap: 12 },
    settingLabel: { color: colors.textPrimary, fontSize: 15, fontWeight: '700' },
    secondary: { color: colors.textSecondary, fontSize: 14, lineHeight: 20 },
    error: { color: colors.danger, fontSize: 14, lineHeight: 21 },
    identity: { flexDirection: 'row', alignItems: 'center', gap: 9 },
    avatar: { width: 34, height: 34, borderRadius: radius.round, backgroundColor: colors.brandSoft, alignItems: 'center', justifyContent: 'center' },
    accountHeader: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 12,
      minHeight: 90, borderRadius: radius.feature, padding: 16, backgroundColor: colors.surfaceWarm },
    accountIdentity: { flex: 1, flexDirection: 'row', alignItems: 'center', gap: 12 },
    accountTitle: { fontSize: 26, lineHeight: 32, fontWeight: '700', letterSpacing: -0.8, color: colors.textStrong },
    accountAvatar: { width: 54, height: 54, borderRadius: 27, alignItems: 'center', justifyContent: 'center', backgroundColor: colors.brandSoft },
    initial: { color: colors.brandInk, fontSize: 23, fontWeight: '700' },
    close: { width: 44, height: 44, borderRadius: 22, backgroundColor: colors.surface, alignItems: 'center', justifyContent: 'center' },
    accountGroup: { gap: 0 },
    accountGroupTitle: { color: colors.textStrong, fontSize: 17, fontWeight: '700', marginBottom: 4 },
    accountRow: { minHeight: 53, paddingVertical: 10, flexDirection: 'row', gap: 12, alignItems: 'center',
      borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: colors.border },
    accountRowLabel: { flex: 1, color: colors.textPrimary, fontSize: 16, fontWeight: '600' },
    privatePreferences: { gap: 7 },
    preferenceRow: { flexDirection: 'row', alignItems: 'center', paddingLeft: 8, minHeight: 44,
      borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: colors.border },
    preferenceText: { flex: 1, color: colors.textSecondary, fontSize: 14, paddingVertical: 8 },
    forget: { width: 44, height: 44, alignItems: 'center', justifyContent: 'center' },
    actions: { flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', gap: 8 },
    options: { flexDirection: 'row', alignSelf: 'flex-start', maxWidth: '100%', gap: 3, padding: 4, borderRadius: radius.lg, backgroundColor: colors.surfaceMuted },
    option: { flexShrink: 1, minHeight: 44, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', paddingHorizontal: 10, gap: 6, borderRadius: radius.sm },
    optionLabel: { fontSize: 13, fontWeight: '600' },
    selected: { backgroundColor: colors.surfaceRaised },
  });
}
