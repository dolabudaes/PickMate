import { Icon as UiIcon } from '../design/Icon';
import { useRouter } from 'expo-router';
import { useCallback } from 'react';
import { StyleSheet, Text, View } from 'react-native';

import { displayTitle } from '../../lib/format';
import { useSendToPicki } from '../../lib/sendToPicki';
import type { RecentlyViewedProduct } from '../../services/api/client';
import { usePickMate } from '../../store/PickMateStore';
import { useDesign } from '../../theme';
import { ProductVisual } from '../ProductVisual';
import { MotionPressable } from '../design/Motion';
import { dateTime, useWorkspaceData, useWorkspaceStyles } from './Workspace';

export function useRecentProducts(limit = 12) {
  const { agentApi } = usePickMate();
  return useWorkspaceData(useCallback(() => agentApi.recentlyViewed(limit), [agentApi, limit]));
}

export function RecentlyViewedList({ items }: { items: RecentlyViewedProduct[] }) {
  const router = useRouter();
  const sendToPicki = useSendToPicki();
  const { colors } = useDesign();
  const w = useWorkspaceStyles();
  return (
    <View>
      {items.map(({ product, viewedAt }) => {
        const title = displayTitle(product);
        return (
          <View key={product.id} style={w.listRow}>
            <MotionPressable accessibilityRole="link" accessibilityLabel={`Open ${title}`}
              onPress={() => router.push({ pathname: '/product/[id]', params: { id: product.id } })}
              style={({ pressed }) => [w.shrink, styles.product, pressed && { backgroundColor: colors.surfaceMuted }]}>
              <ProductVisual product={product} compact size={52} />
              <View style={w.shrink}>
                <Text style={w.rowTitle} numberOfLines={2}>{title}</Text>
                <Text style={w.caption}>Viewed {dateTime(viewedAt)}</Text>
              </View>
            </MotionPressable>
            <MotionPressable accessibilityRole="button" accessibilityLabel={`Send ${title} to Picki`}
              style={[w.action, styles.send]} onPress={() => sendToPicki([product.id], [product])}>
              <UiIcon name="chatbubble-outline" size={17} color={colors.brandInk} />
              <Text style={[w.caption, { color: colors.brandInk }]}>Send to Picki</Text>
            </MotionPressable>
          </View>
        );
      })}
    </View>
  );
}

const styles = StyleSheet.create({
  product: { flexDirection: 'row', alignItems: 'center', gap: 10 },
  send: { alignSelf: 'center', paddingHorizontal: 8 },
});
