import { Icon as UiIcon } from '../design/Icon';
import { Image } from 'expo-image';
import { useState } from 'react';
import { StyleSheet, Text, View } from 'react-native';

import { ownedProductMoney, type OwnedProduct } from '../../lib/ownedProducts';
import { displayPurchaseDate, purchaseCare, purchaseIdentity } from '../../lib/purchasePresentation';
import type { AgentTask } from '../../lib/agentWorkspace';
import { API_BASE_URL } from '../../services/api/client';
import { radius, useDesign } from '../../theme';
import { isApprovedImage } from '../OwnedProductEditor';

export function PurchaseThumbnail({ catalogId, imageUrl, size = 60 }: {
  catalogId?: string | null; imageUrl?: string | null; size?: number;
}) {
  const { colors, reduceMotion } = useDesign();
  const catalogImage = catalogId ? `${API_BASE_URL}/media/product/${encodeURIComponent(catalogId)}` : null;
  const explicitImage = imageUrl && isApprovedImage(imageUrl) ? imageUrl : null;
  const [failedImages, setFailedImages] = useState<string[]>([]);
  const tile = catalogImage ? `${catalogImage}/image/0?size=tile` : null;
  const image = [tile, catalogImage, explicitImage].find((url) => url && !failedImages.includes(url));
  return <View style={[styles.thumb, { width: size, height: size, backgroundColor: colors.surfaceMuted }]}>
    {image ? <Image source={{ uri: image }} contentFit="contain" style={styles.image} cachePolicy="memory-disk" transition={reduceMotion ? 0 : 130}
      onError={() => setFailedImages((current) => [...current, image])} />
      : <UiIcon name="cube-outline" size={size < 45 ? 18 : 23} color={colors.textSoft} />}
  </View>;
}

export function PurchaseSummary({ asset, tasks, expanded = false }: {
  asset: OwnedProduct; tasks: readonly AgentTask[]; expanded?: boolean;
}) {
  const { colors } = useDesign();
  const { title, subtitle } = purchaseIdentity(asset);
  const date = asset.purchased_on ? displayPurchaseDate(asset.purchased_on) : null;
  const paid = asset.amount_minor != null && asset.currency ? ownedProductMoney(asset.amount_minor, asset.currency) : null;
  const care = !expanded && purchaseCare(asset, tasks);
  return <>
    <PurchaseThumbnail catalogId={asset.catalog_product_id} imageUrl={asset.image_url} />
    <View style={styles.copy}>
      <Text numberOfLines={2} style={[styles.title, { color: colors.textStrong }]}>{title}</Text>
      {subtitle && <Text numberOfLines={1} style={[styles.detail, { color: colors.textSecondary }]}>{subtitle}</Text>}
      {(date || paid) && <Text style={[styles.detail, { color: colors.textSecondary }]}>{date}
        {date && paid ? ' · ' : ''}{paid && <Text style={[styles.paid, { color: colors.textPrimary }]}>{paid} paid</Text>}
      </Text>}
      {care && <View style={styles.care}>
        <UiIcon name={care.icon} size={14} color={care.tone === 'warning' ? colors.warning : colors.brandInk} />
        <Text numberOfLines={2} style={[styles.careText, { color: care.tone === 'warning' ? colors.warning : colors.textSecondary }]}>{care.label}</Text>
      </View>}
    </View>
  </>;
}

const styles = StyleSheet.create({
  thumb: { flexShrink: 0, borderRadius: radius.md, alignItems: 'center', justifyContent: 'center', overflow: 'hidden' },
  image: { width: '100%', height: '100%' },
  copy: { flex: 1, minWidth: 0, gap: 2 },
  title: { fontSize: 16, fontWeight: '700', lineHeight: 21 },
  detail: { fontSize: 13, lineHeight: 18 },
  paid: { fontWeight: '700', fontVariant: ['tabular-nums'] },
  care: { flexDirection: 'row', alignItems: 'center', gap: 5, marginTop: 3 },
  careText: { flex: 1, fontSize: 12, lineHeight: 16, fontWeight: '600' },
});
