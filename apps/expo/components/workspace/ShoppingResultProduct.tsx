import { Icon as UiIcon } from '../design/Icon';
import { Image } from 'expo-image';
import { router } from 'expo-router';
import { useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';
import { watchProductTitle } from '../../lib/myTasksOverview';
import { API_BASE_URL } from '../../services/api/client';
import { usePickMate } from '../../store/PickMateStore';
import { useDesign } from '../../theme';
import { MotionPressable } from '../design/Motion';
import { ProductVisual } from '../ProductVisual';

export function ShoppingResultPhoto({ id }: { id: string }) {
  return <ResultPhoto key={id} id={id} />;
}

function ResultPhoto({ id }: { id: string }) {
  const { getProduct } = usePickMate();
  const { colors, reduceMotion } = useDesign();
  const [variant, setVariant] = useState<'tile' | 'original' | 'unavailable'>('tile');
  const product = getProduct(id);
  const originalUri = `${API_BASE_URL}/media/product/${encodeURIComponent(id)}`;
  const uri = variant === 'tile' ? `${originalUri}/image/0?size=tile` : originalUri;

  return <View accessibilityElementsHidden importantForAccessibility='no-hide-descendants'
    style={[styles.photo, { backgroundColor: colors.surfaceMuted }]}>
    {product ? <ProductVisual product={product} /> : variant === 'unavailable'
      ? <UiIcon name='image-outline' size={23} color={colors.textSoft} />
      : <Image key={uri} source={{ uri }} style={styles.image} contentFit='contain' cachePolicy='memory-disk'
        transition={reduceMotion ? 0 : 130} onError={() => setVariant(variant === 'tile' ? 'original' : 'unavailable')} />}
  </View>;
}

export function ShoppingResultProduct({ id, title, price, detail, note }: {
  id: string; title: string; price?: string; detail?: string; note?: string;
}) {
  const { colors } = useDesign();
  const { getProduct } = usePickMate();
  const name = watchProductTitle(getProduct(id) ?? { name: title, id, brand: '' });

  return <MotionPressable accessibilityRole='link' accessibilityLabel={[title, price, detail, note].filter(Boolean).join(', ')}
    onPress={() => router.push({ pathname: '/product/[id]', params: { id } })}
    style={styles.card}>
    <ShoppingResultPhoto id={id} />
    <View style={styles.copy}>
      <Text numberOfLines={2} style={[styles.name, { color: colors.textStrong }]}>{name}</Text>
      {price && <Text style={[styles.price, { color: colors.textStrong }]}>{price}</Text>}
      {detail && <Text style={[styles.caption, { color: colors.textSecondary }]}>{detail}</Text>}
      {note && <Text style={[styles.caption, { color: colors.success, fontWeight: '700' }]}>{note}</Text>}
    </View>
  </MotionPressable>;
}

export const shoppingProductStyles = StyleSheet.create({
  grid: { flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'space-between', rowGap: 16 },
  column: { width: '48.5%' },
});

const styles = StyleSheet.create({
  card: { gap: 7, minHeight: 44 },
  photo: { width: '100%', aspectRatio: 1.24, borderRadius: 13, alignItems: 'center', justifyContent: 'center', overflow: 'hidden' },
  image: { width: '100%', height: '100%' },
  copy: { paddingHorizontal: 2, gap: 3 },
  name: { fontSize: 14, lineHeight: 18, fontWeight: '700' },
  price: { fontSize: 17, lineHeight: 22, fontWeight: '800', fontVariant: ['tabular-nums'] },
  caption: { fontSize: 12, lineHeight: 16 },
});
