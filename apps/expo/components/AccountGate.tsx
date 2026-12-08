import AsyncStorage from '@react-native-async-storage/async-storage';
import { createContext, type ReactNode, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { ActivityIndicator, AppState, Platform, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';

import { ACCOUNT_MODE, ApiError, PickMateApiClient } from '../services/api/client';
import { radius, spacing, typography, useDesign, type DesignColors } from '../theme';
import { PickMateWordmark } from './design/Icon';
import { MotionPressable, Reveal } from './design/Motion';

type Account = { id: string; username: string; session_id: string };
type AuthResult = { account: Account; recovery_key?: string };
type Mode = 'login' | 'register' | 'recover' | 'password';
type AccountControls = { username: string; busy: boolean; changePassword: () => void; signOut: () => void };

const AccountControlsContext = createContext<AccountControls | null>(null);

const api = new PickMateApiClient(AsyncStorage);
const titles: Record<Mode, string> = {
  login: 'Sign in',
  register: 'Create account',
  recover: 'Recover your account',
  password: 'Change password',
};

export function AccountGate({ children }: { children: (sessionId?: string) => ReactNode }) {
  return ACCOUNT_MODE ? <AccountFlow>{children}</AccountFlow> : <>{children()}</>;
}

export function useAccountControls() {
  return useContext(AccountControlsContext);
}

function AccountFlow({ children }: { children: (sessionId: string) => ReactNode }) {
  const insets = useSafeAreaInsets();
  const { colors, styles } = useAccountStyles();
  const version = useRef(0);
  const channel = useRef<BroadcastChannel | null>(null);
  const [account, setAccount] = useState<Account | null>(null);
  const [loading, setLoading] = useState(true);
  const [bootError, setBootError] = useState('');
  const [registrationOpen, setRegistrationOpen] = useState(false);
  const [mode, setMode] = useState<Mode>('login');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [username, setUsername] = useState('');
  const [password, setPassword] = useState('');
  const [currentPassword, setCurrentPassword] = useState('');
  const [code, setCode] = useState('');
  const [recoveryKey, setRecoveryKey] = useState('');
  const [copied, setCopied] = useState(false);

  const refresh = useCallback(async (initial = false) => {
    const requestVersion = ++version.current;
    if (initial) {
      setLoading(true);
      setBootError('');
    }
    try {
      if (initial) {
        const config = await api.request<{ registration_open: boolean }>('/auth/config');
        if (requestVersion === version.current) setRegistrationOpen(config.registration_open);
      }
      const { account } = await api.request<AuthResult>('/auth/me');
      if (requestVersion === version.current) setAccount(account);
    } catch (failure) {
      if (requestVersion !== version.current) return;
      if (failure instanceof ApiError && failure.status === 401) {
        setAccount(null);
        setRecoveryKey('');
        setMode('login');
      } else if (initial) {
        if (__DEV__ && failure instanceof Error) console.warn('PickMate account connection failed:', failure.message);
        setBootError('PickMate could not connect. Try again in a moment.');
      }
    } finally {
      if (initial && requestVersion === version.current) setLoading(false);
    }
  }, []);

  useEffect(() => {
    void refresh(true);
  }, [refresh]);

  useEffect(() => {
    if (Platform.OS !== 'web' || typeof BroadcastChannel === 'undefined') return;
    const accountChannel = new BroadcastChannel('pickmate:account-session');
    channel.current = accountChannel;
    accountChannel.onmessage = () => {
      setAccount(null);
      setRecoveryKey('');
      setMode('login');
      setUsername('');
      setPassword('');
      setCurrentPassword('');
      setCode('');
      setError('');
      void refresh(true);
    };
    return () => {
      channel.current = null;
      accountChannel.close();
    };
  }, [refresh]);

  useEffect(() => {
    if (loading || busy || recoveryKey) return;
    const sync = () => { void refresh(); };
    if (Platform.OS !== 'web') {
      const listener = AppState.addEventListener('change', (state) => { if (state === 'active') sync(); });
      return () => listener.remove();
    }
    window.addEventListener('focus', sync);
    window.addEventListener('pickmate:account-changed', sync);
    return () => {
      window.removeEventListener('focus', sync);
      window.removeEventListener('pickmate:account-changed', sync);
    };
  }, [busy, loading, recoveryKey, refresh]);

  function switchMode(next: Mode) {
    setMode(next);
    setPassword('');
    setCurrentPassword('');
    setCode('');
    setError('');
  }

  async function submit() {
    if (busy) return;
    if (mode !== 'password' && !/^[A-Za-z0-9][A-Za-z0-9_.-]{2,31}$/.test(username.trim())) {
      setError('Use 3–32 characters for your username. Letters, numbers, dots, hyphens and underscores are allowed.');
      return;
    }
    if (mode === 'login' ? !password : Array.from(password).length < 12) {
      setError(mode === 'login' ? 'Enter your password.' : 'Use at least 12 characters for your password.');
      return;
    }
    const input = mode === 'password'
      ? { current_password: currentPassword, password }
      : { username: username.trim(), password, ...(mode === 'recover' ? { recovery_key: code.trim() } : {}) };
    ++version.current;
    setBusy(true);
    setError('');
    try {
      const result = await api.request<AuthResult>(`/auth/${mode}`, { method: 'POST', body: JSON.stringify(input) });
      setAccount(result.account);
      setRecoveryKey(result.recovery_key ?? '');
      setCopied(false);
      switchMode('login');
      channel.current?.postMessage('updated');
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : 'The request failed. Try again.');
    } finally {
      setBusy(false);
    }
  }

  async function signOut() {
    if (busy) return;
    ++version.current;
    setBusy(true);
    setError('');
    try {
      await api.request('/auth/logout', { method: 'POST' });
      setAccount(null);
      setUsername('');
      switchMode('login');
      channel.current?.postMessage('updated');
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : 'Could not sign out. Try again.');
    } finally {
      setBusy(false);
    }
  }

  async function copyKey() {
    try {
      await navigator.clipboard.writeText(recoveryKey);
      setCopied(true);
    } catch {
      setError('Select and copy the recovery key.');
    }
  }

  if (account && !recoveryKey && mode !== 'password') {
    const controls = { username: account.username, busy, changePassword: () => switchMode('password'), signOut: () => { void signOut(); } };
    return (
      <View style={styles.workspace}>
        {error ? <Text accessibilityRole="alert" style={[styles.error, styles.toolbarError]}>{error}</Text> : null}
        <AccountControlsContext.Provider value={controls}>
          <View style={styles.workspace} key={account.id}>{children(account.session_id)}</View>
        </AccountControlsContext.Provider>
      </View>
    );
  }

  return (
    <ScrollView
      keyboardShouldPersistTaps="handled"
      style={styles.screen}
      contentContainerStyle={[styles.center, { paddingTop: insets.top + spacing.xl, paddingBottom: insets.bottom + spacing.xl }]}
    >
      <Reveal phase="page" style={styles.card}>
        <PickMateWordmark />
        {loading ? <ActivityIndicator accessibilityLabel="Connecting" color={colors.brand} /> : bootError ? (
          <>
            <Text accessibilityRole="alert" style={styles.error}>{bootError}</Text>
            <Action label="Try again" onPress={() => void refresh(true)} primary />
          </>
        ) : recoveryKey ? (
          <>
            <Text accessibilityRole="header" style={styles.title}>Save your recovery key</Text>
            <Text style={styles.body}>Keep this one-time key somewhere safe. You’ll need it to reset a forgotten password.</Text>
            <Text selectable style={styles.recovery}>{recoveryKey}</Text>
            {error ? <Text accessibilityRole="alert" style={styles.error}>{error}</Text> : null}
            {Platform.OS === 'web' && <Action label={copied ? 'Copied' : 'Copy recovery key'} onPress={() => void copyKey()} />}
            <Action label="Continue to PickMate" onPress={() => { setRecoveryKey(''); setError(''); }} primary />
          </>
        ) : (
          <>
            <Text accessibilityRole="header" style={styles.title}>{titles[mode]}</Text>
            {mode === 'recover' ? <Text style={styles.body}>Enter the recovery key you saved and choose a new password.</Text> : null}
            {mode !== 'password' ? (
              <View style={styles.field}>
                <Text style={styles.label}>Username</Text>
                <TextInput accessibilityLabel="Username" value={username} onChangeText={setUsername} editable={!busy}
                  autoComplete="username" autoCapitalize="none" autoCorrect={false} maxLength={32} style={styles.input} />
              </View>
            ) : (
              <View style={styles.field}>
                <Text style={styles.label}>Current password</Text>
                <TextInput accessibilityLabel="Current password" value={currentPassword} onChangeText={setCurrentPassword}
                  editable={!busy} autoComplete="current-password" secureTextEntry maxLength={128} style={styles.input} />
              </View>
            )}
            {mode === 'recover' ? (
              <View style={styles.field}>
                <Text style={styles.label}>Recovery key</Text>
                <TextInput accessibilityLabel="Recovery key" value={code} onChangeText={setCode} editable={!busy}
                  autoCapitalize="none" autoCorrect={false} secureTextEntry style={styles.input} />
              </View>
            ) : null}
            <View style={styles.field}>
              <Text style={styles.label}>{mode === 'login' ? 'Password' : 'New password'}</Text>
              <TextInput accessibilityLabel={mode === 'login' ? 'Password' : 'New password'} value={password} onChangeText={setPassword}
                editable={!busy} autoComplete={mode === 'login' ? 'current-password' : 'new-password'} secureTextEntry
                maxLength={128} style={styles.input} onSubmitEditing={() => void submit()} />
              {mode !== 'login' ? <Text style={styles.hint}>At least 12 characters.</Text> : null}
            </View>
            {error ? <Text accessibilityRole="alert" style={styles.error}>{error}</Text> : null}
            <Action label={busy ? 'Please wait…' : titles[mode]} onPress={() => void submit()} disabled={busy} primary />
            {mode === 'login' ? (
              <View style={styles.links}>
                {registrationOpen ? <Action label="Create account" onPress={() => switchMode('register')} disabled={busy} /> : null}
                <Action label="Forgot password?" onPress={() => switchMode('recover')} disabled={busy} />
              </View>
            ) : <Action label={mode === 'password' ? 'Back to PickMate' : 'Back to sign in'} onPress={() => switchMode('login')} disabled={busy} />}
          </>
        )}
      </Reveal>
    </ScrollView>
  );
}

function Action({ label, onPress, disabled, primary }: {
  label: string; onPress: () => void; disabled?: boolean; primary?: boolean;
}) {
  const { styles } = useAccountStyles();
  return (
    <MotionPressable accessibilityRole="button" disabled={disabled} onPress={onPress}
      style={({ pressed }) => [styles.button, primary && styles.primary, (disabled || pressed) && styles.dim]}>
      <Text style={[styles.action, primary && styles.actionPrimary]}>{label}</Text>
    </MotionPressable>
  );
}

function useAccountStyles() {
  const { colors } = useDesign();
  return { colors, styles: useMemo(() => accountStyles(colors), [colors]) };
}

const accountStyles = (colors: DesignColors) => StyleSheet.create({
  workspace: { flex: 1, minHeight: 0 },
  screen: { flex: 1, backgroundColor: colors.surfaceWarm },
  center: { flexGrow: 1, justifyContent: 'center', alignItems: 'center', paddingHorizontal: spacing.lg },
  card: {
    width: '100%', maxWidth: 460, padding: spacing.xl, gap: spacing.lg,
    borderWidth: 1, borderColor: colors.border, borderRadius: radius.xl, backgroundColor: colors.surface,
  },
  title: { fontFamily: typography.display, fontSize: 32, lineHeight: 38, color: colors.textPrimary },
  body: { fontSize: 16, lineHeight: 23, color: colors.textSecondary },
  field: { gap: spacing.xs },
  label: { fontSize: 14, lineHeight: 20, fontWeight: '700', color: colors.textPrimary },
  input: {
    minHeight: 46, fontSize: 16, paddingHorizontal: spacing.md, paddingVertical: spacing.sm,
    borderWidth: 1, borderRadius: radius.md, borderColor: colors.borderStrong, color: colors.textPrimary,
  },
  hint: { fontSize: 14, color: colors.textSecondary },
  error: { fontSize: 14, lineHeight: 20, color: colors.danger },
  button: { minHeight: 44, justifyContent: 'center', alignItems: 'center', paddingHorizontal: spacing.sm, borderRadius: radius.md },
  primary: { backgroundColor: colors.brand },
  action: { fontSize: 14, fontWeight: '700', color: colors.danger },
  actionPrimary: { fontSize: 16, color: colors.brandContrast },
  dim: { opacity: 0.72 },
  links: { flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'center', gap: spacing.xs },
  recovery: { fontSize: 17, lineHeight: 25, color: colors.textPrimary, backgroundColor: colors.surfaceMuted, padding: spacing.md },
  toolbarError: { paddingHorizontal: spacing.md, paddingVertical: spacing.sm },
});
