import AsyncStorage from '@react-native-async-storage/async-storage';
import { createContext, createElement, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from 'react';
import { AccessibilityInfo, Platform, useColorScheme, type TextStyle } from 'react-native';

export const colors = {
  background: '#FAF9F7',
  surface: '#FFFFFF',
  surfaceRaised: '#FFFFFF',
  surfaceWarm: '#FBF0EB',
  surfaceMuted: '#F3F1EE',
  rail: '#FFFFFF',
  textPrimary: '#232326',
  textStrong: '#161619',
  textSecondary: '#56575F',
  textSoft: '#696A72',
  brand: '#C94D3B',
  brandSecondary: '#A9392A',
  brandSoft: '#FBEAE5',
  brandInk: '#A53729',
  brandContrast: '#FFFFFF',
  success: '#32624C',
  successSoft: '#E8F0E9',
  warning: '#89531A',
  warningSoft: '#F6EBDD',
  danger: '#A53D33',
  dangerSoft: '#F8EAE6',
  neutralStrong: '#27282D',
  border: '#E9E8E6',
  borderStrong: '#C6CCD5',
  chartGrid: '#E4E7EE',
  focus: '#C94D3B',
  white: '#FFFFFF',
  overlay: 'rgba(23,24,30,0.40)',
};

export type DesignColors = typeof colors;
const darkColors: DesignColors = {
  background: '#17181B', surface: '#202126', surfaceRaised: '#2A2B31', surfaceWarm: '#352728',
  surfaceMuted: '#292A30', rail: '#202126', textPrimary: '#EAEAF0', textStrong: '#FAFAFC',
  textSecondary: '#BFC0CA', textSoft: '#A6A8B3', brand: '#FF8A76', brandSecondary: '#FFA08F',
  brandSoft: '#3F2A2B', brandInk: '#FFA392', brandContrast: '#2B1412', success: '#A2D0B7',
  successSoft: '#26372E', warning: '#EDC18A', warningSoft: '#413328', danger: '#FFACA0',
  dangerSoft: '#442B2B', neutralStrong: '#16171B', border: '#363840', borderStrong: '#565863',
  chartGrid: '#383A43', focus: '#FFA392', white: '#FFFFFF', overlay: 'rgba(10,10,14,0.70)',
};

export type ThemePreference = 'system' | 'light' | 'dark';
type ThemeMode = Exclude<ThemePreference, 'system'>;
type Design = {
  colors: DesignColors;
  mode: ThemeMode;
  preference: ThemePreference;
  setPreference: (value: ThemePreference) => void;
  reduceMotion: boolean;
};
const appearanceKey = 'pickmate.appearance.v1';
const isPreference = (value: string | null): value is ThemePreference => value === 'system' || value === 'light' || value === 'dark';

function browserPreference(): ThemePreference {
  if (Platform.OS !== 'web') return 'light';
  try {
    const value = globalThis.localStorage?.getItem(appearanceKey) ?? null;
    return isPreference(value) ? value : 'light';
  } catch {
    return 'light';
  }
}

const DesignContext = createContext<Design>({ colors, mode: 'light', preference: 'system', setPreference: () => {}, reduceMotion: true });

export function DesignProvider({ children }: { children: ReactNode }) {
  const systemMode = useColorScheme();
  const [preference, choose] = useState<ThemePreference>(browserPreference);
  const [reduceMotion, setReduceMotion] = useState(true);
  const mode = preference === 'system' ? (systemMode === 'dark' ? 'dark' : 'light') : preference;
  const currentColors = mode === 'dark' ? darkColors : colors;

  useEffect(() => {
    if (Platform.OS === 'web') {
      const query = globalThis.matchMedia?.('(prefers-reduced-motion: reduce)');
      if (!query) return;
      const read = () => setReduceMotion(query.matches);
      read();
      query.addEventListener('change', read);
      return () => query.removeEventListener('change', read);
    }
    let mounted = true;
    void AsyncStorage.getItem(appearanceKey).then((stored) => {
      if (mounted && isPreference(stored)) choose(stored);
    }).catch(() => {});
    void AccessibilityInfo.isReduceMotionEnabled().then((value) => { if (mounted) setReduceMotion(value); }).catch(() => {});
    const listener = AccessibilityInfo.addEventListener('reduceMotionChanged', setReduceMotion);
    return () => { mounted = false; listener.remove(); };
  }, []);

  useEffect(() => {
    if (Platform.OS !== 'web' || typeof document === 'undefined') return;
    document.documentElement.style.colorScheme = mode;
    document.documentElement.style.backgroundColor = currentColors.background;
  }, [currentColors.background, mode]);

  const setPreference = useCallback((value: ThemePreference) => {
    choose(value);
    if (Platform.OS === 'web') {
      try { globalThis.localStorage?.setItem(appearanceKey, value); } catch { /* Retain the current session preference. */ }
    } else {
      void AsyncStorage.setItem(appearanceKey, value).catch(() => {});
    }
  }, []);
  const value = useMemo(() => ({ colors: currentColors, mode, preference, setPreference, reduceMotion }),
    [currentColors, mode, preference, reduceMotion, setPreference]);
  return createElement(DesignContext.Provider, { value }, children);
}

export function useDesign() {
  return useContext(DesignContext);
}

export const spacing = {
  xs: 4,
  sm: 8,
  md: 12,
  lg: 16,
  xl: 24,
  xxl: 32,
  section: 36,
};

export const radius = {
  sm: 8,
  md: 10,
  lg: 12,
  xl: 16,
  feature: 24,
  round: 999,
};

export const typography = {
  display: Platform.select({ web: 'system-ui, -apple-system, BlinkMacSystemFont, sans-serif', ios: 'System', default: 'sans-serif' }),
  title: 28,
  section: 20,
  body: 16,
  small: 13,
  price: { fontWeight: '800', fontVariant: ['tabular-nums'], letterSpacing: -0.75 } satisfies TextStyle,
};

export const shadow = Platform.select({
  web: {
    boxShadow: '0 2px 10px rgba(34, 34, 34, 0.06)',
  },
  default: {
    shadowColor: '#222222',
    shadowOffset: { width: 0, height: 2 },
    shadowOpacity: 0.05,
    shadowRadius: 6,
    elevation: 1,
  },
});
