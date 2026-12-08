import { Ionicons } from '@expo/vector-icons';
import { Image } from 'expo-image';
import type { ComponentProps } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { useDesign } from '../../theme';

type Glyph = ComponentProps<typeof Ionicons>['name'];
type IconPair = readonly [Glyph, Glyph];

export const iconGlyphs = {
  home: ['home-outline', 'home'],
  explore: ['compass-outline', 'compass'],
  cart: ['cart-outline', 'cart'],
  updates: ['notifications-outline', 'notifications'],
  'my-tasks': ['checkbox-outline', 'checkbox'],
  history: ['time-outline', 'time'],
  'new-chat': ['create-outline', 'create'],
  favorite: ['heart-outline', 'heart'],
  trend: ['trending-down-outline', 'trending-down'],
  deal: ['pricetag-outline', 'pricetag'],
  compare: ['git-compare-outline', 'git-compare'],
  plan: ['list-outline', 'list'],
  reminder: ['alarm-outline', 'alarm'],
  'smart-watch': ['radio-outline', 'radio'],
  care: ['cube-outline', 'cube'],
  research: ['document-text-outline', 'document-text'],
  more: ['ellipsis-horizontal', 'ellipsis-horizontal'],
  search: ['search-outline', 'search'],
  account: ['person-outline', 'person'],
  filter: ['options-outline', 'options'],
  share: ['share-social-outline', 'share-social'],
  check: ['checkmark-circle-outline', 'checkmark-circle'],
  target: ['locate-outline', 'locate'],
  back: ['chevron-back', 'chevron-back'],
  close: ['close', 'close'],
  add: ['add', 'add'],
  subtract: ['remove', 'remove'],
} as const satisfies Record<string, IconPair>;

type SemanticIcon = keyof typeof iconGlyphs;
export type IconName = SemanticIcon | Glyph | 'picki';

export const skillIcons = {
  price: 'trend', deals: 'deal', compare: 'compare', planner: 'plan', reminders: 'reminder',
  smart: 'smart-watch', care: 'care', research: 'research', memory: 'bookmark-outline',
} as const satisfies Record<string, IconName>;

export const pickiMascot = require('../../assets/picki-mascot.webp');
const pickMateLogo = require('../../assets/pickmate-icon.png');

export function Icon({ name, size = 20, color, selected = false, disabled = false }: {
  name: IconName;
  size?: number;
  color?: string;
  selected?: boolean;
  disabled?: boolean;
}) {
  const { colors } = useDesign();
  const ink = disabled ? colors.textSoft : color ?? (selected ? colors.brandInk : colors.textPrimary);
  if (name === 'picki') {
    return <Image source={pickiMascot} contentFit='contain' accessible={false}
      style={{ width: size, height: size, opacity: disabled ? 0.45 : 1 }} />;
  }
  const glyph = Object.prototype.hasOwnProperty.call(iconGlyphs, name)
    ? iconGlyphs[name as SemanticIcon][selected ? 1 : 0] : name as Glyph;
  return <Ionicons name={glyph} size={size} color={ink} allowFontScaling={false} accessible={false} />;
}

export function PickMateWordmark() {
  const { colors } = useDesign();
  return <View style={styles.brand}>
    <Image source={pickMateLogo} contentFit='contain' style={styles.brandIcon} accessible={false} />
    <Text style={[styles.brandName, { color: colors.textStrong }]}>PickMate</Text>
  </View>;
}

const styles = StyleSheet.create({
  brand: { alignItems: 'center', flexDirection: 'row', gap: 8 },
  brandIcon: { height: 30, width: 30, borderRadius: 8 },
  brandName: { fontSize: 23, letterSpacing: -1, fontWeight: '700', includeFontPadding: false },
});
