import { StyleSheet, Text, View } from 'react-native';
import { displayListingTitle } from '../lib/format';
import { pickiSuggestions } from '../lib/pickiTools';
import { usePickMate } from '../store/PickMateStore';
import { useDesign } from '../theme';
import { MotionPressable, Reveal } from './design/Motion';
import { PickiAvatar } from './PickiAvatar';

export function PickiGreeting() {
  const { colors } = useDesign();
  return <View style={styles.greeting}>
    <PickiAvatar hero />
    <Text accessibilityRole="header" style={[styles.title, { color: colors.textStrong }]}>How can I help you shop?</Text>
  </View>;
}

export function PickiStarterSuggestions({ onSelect }: { onSelect: (text: string) => void }) {
  const { colors } = useDesign();
  const { cart, savedPicks, shoppingMemories, memoryEnabled, pickiDraftProductIds } = usePickMate();
  const favorite = savedPicks.find((item) => item.productId && item.title.trim());
  const suggestions = pickiSuggestions({
    cart: cart.length,
    references: pickiDraftProductIds.length,
    favorite: favorite && { id: favorite.productId, title: favorite.product ? displayListingTitle(favorite.product) : favorite.title },
    hasMemory: memoryEnabled && shoppingMemories.some((memory) => memory.enabled && (!memory.status || memory.status === 'active')),
  });

  return <Reveal style={styles.suggestions}>
    {suggestions.map(({ prompt, label }) => <MotionPressable key={prompt} accessibilityRole="button"
      accessibilityHint="Fills the message field" onPress={() => onSelect(prompt)}
      style={[styles.suggestionHit, { backgroundColor: colors.surfaceMuted }]}>
      <Text style={[styles.suggestionText, { color: colors.textPrimary }]}>{label ?? prompt}</Text>
    </MotionPressable>)}
  </Reveal>;
}

const styles = StyleSheet.create({
  greeting: { alignItems: 'center', justifyContent: 'center', gap: 13, paddingVertical: 8 },
  title: { textAlign: 'center', fontSize: 29, fontWeight: '700', lineHeight: 35, letterSpacing: -1.1 },
  suggestions: { maxWidth: 315, alignItems: 'center', alignSelf: 'center', gap: 6 },
  suggestionHit: { justifyContent: 'center', minHeight: 44, paddingVertical: 8, paddingHorizontal: 15, borderRadius: 14 },
  suggestionText: { fontSize: 14, lineHeight: 20, fontWeight: '500', textAlign: 'center' },
});
