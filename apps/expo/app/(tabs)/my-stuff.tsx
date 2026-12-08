import { Icon as UiIcon, type IconName } from '../../components/design/Icon';
import { Redirect, useFocusEffect, useLocalSearchParams, useRouter } from 'expo-router';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Linking, Platform, StyleSheet, Text, View } from 'react-native';

import { AssetFollowup, type AssetFollowupRequest } from '../../components/AssetFollowup';
import { OrderImport } from '../../components/OrderImport';
import { OwnedButton, OwnedDialog, OwnedField, OwnedProductEditor } from '../../components/OwnedProductEditor';
import { ProductVisual } from '../../components/ProductVisual';
import { Icon } from '../../components/design/Icon';
import { acknowledgeAction, MotionPressable, Reveal, useMotionLayout } from '../../components/design/Motion';
import { useResponsiveLayout } from '../../components/responsive';
import { PurchaseActionRow, PurchaseActionSheet } from '../../components/workspace/PurchaseActionSheet';
import { PurchaseSummary, PurchaseThumbnail } from '../../components/workspace/PurchaseSummary';
import { dateTime, Page, Skeleton, Status, taskKinds, useWorkspaceData } from '../../components/workspace/Workspace';
import type { AgentTask, AgentTaskInput } from '../../lib/agentWorkspace';
import { displayPrice, displayTitle } from '../../lib/format';
import { tasksForAsset, wishlistProducts, type WishlistProduct } from '../../lib/myStuff';
import { useSendToPicki } from '../../lib/sendToPicki';
import type { OrderImportResult } from '../../lib/orderImport';
import { ownedProductDate, ownedProductLink, ownedProductMoney, type OwnedProduct, type OwnedProductInput } from '../../lib/ownedProducts';
import { displayPurchaseDate as displayDate, purchaseIdentity } from '../../lib/purchasePresentation';
import { ACCOUNT_MODE } from '../../services/api/client';
import { usePickMate } from '../../store/PickMateStore';
import { radius, typography, useDesign, type DesignColors } from '../../theme';
import { consumerTaskTitle } from '../../lib/taskTitles';
import type { Product } from '../../types';

type ReminderKind = 'reminder' | 'return_reminder' | 'warranty_reminder';
type Reminder = { asset: OwnedProduct; kind: ReminderKind; deadline?: string };
type Editor = { asset?: OwnedProduct; catalog?: Product };
type Section = 'wishlist' | 'owned';
type MyStuffParams = {
  section?: Section | 'watching';
  purchase?: string;
  add?: string;
  productId?: string;
  replenishAsset?: string;
  cadence?: string;
  estimatedDue?: string;
  priceAdjustmentTask?: string;
  fromCare?: '1' | 'chat';
};

const sections = [
  { id: 'wishlist', label: 'Wishlist', icon: 'bookmark-outline' },
  { id: 'owned', label: 'Owned', icon: 'archive-outline' },
] as const;
const noTasks: AgentTask[] = [];

const reminderLabels = { reminder: 'Set a reminder', return_reminder: 'Return reminder', warranty_reminder: 'Warranty reminder' };
const dateFormat = new Intl.DateTimeFormat('en-US', { dateStyle: 'medium' });

export default function MyStuffScreen() {
  const params = useLocalSearchParams<MyStuffParams>();
  if (params.section === 'watching' && !params.purchase && !params.add && !params.productId && !params.replenishAsset && !params.priceAdjustmentTask) {
    return <Redirect href={{ pathname: '/ai', params: { view: 'tasks' } }} />;
  }
  return <MyStuffContent params={params} />;
}

function MyStuffContent({ params }: { params: MyStuffParams }) {
  const router = useRouter();
  const native = Platform.OS !== 'web';
  const { colors } = useDesign();
  const styles = useMyStuffStyles();
  const { width } = useResponsiveLayout();
  const animateLayout = useMotionLayout();
  const { section: sectionParam, purchase, add, productId, replenishAsset, cadence, estimatedDue, priceAdjustmentTask, fromCare } = params;
  const { agentApi, savedPicks, refreshWorkspacePicks, removeSavedPick, cart, addToCart, compareSelection } = usePickMate();
  const backLabel = fromCare ? 'Product Care' : 'Account';
  const section = purchase || productId || add || replenishAsset || priceAdjustmentTask || sectionParam === 'owned' ? 'owned' : 'wishlist';
  const readTasks = useCallback(() => agentApi.agentTasks(), [agentApi]);
  const { data: taskData, error: taskError, refresh: refreshTasks } = useWorkspaceData(readTasks);
  const tasks = taskData ?? noTasks;
  const wishlist = useMemo(() => wishlistProducts(savedPicks), [savedPicks]);
  const [assets, setAssets] = useState<OwnedProduct[]>([]);
  const assetsReadVersion = useRef(0);
  const [loading, setLoading] = useState(true);
  const [refresh, setRefresh] = useState(0);
  const [loadingProduct, setLoadingProduct] = useState(false);
  const [editor, setEditor] = useState<Editor | null>(null);
  const [importing, setImporting] = useState(false);
  const [adding, setAdding] = useState(false);
  const [reminder, setReminder] = useState<Reminder | null>(null);
  const [followup, setFollowup] = useState<AssetFollowupRequest | null>(null);
  const [remove, setRemove] = useState<OwnedProduct | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [error, setError] = useState('');
  const [removeError, setRemoveError] = useState('');
  const [notice, setNotice] = useState<{ message: string; tone: 'success' | 'warning' | 'neutral' } | null>(null);
  const [wishlistLoading, setWishlistLoading] = useState(true);
  const [wishlistError, setWishlistError] = useState('');
  const [wishlistRetry, setWishlistRetry] = useState(0);
  const [wishlistRemoval, setWishlistRemoval] = useState<WishlistProduct | null>(null);
  const [wishSelection, setWishSelection] = useState<string[]>([]);
  const [comparing, setComparing] = useState(false);
  const selectedIds = wishSelection.filter((id) => wishlist.some((item) => item.productId === id));

  function toggleWishlistComparison(id: string) {
    if (wishSelection.includes(id)) {
      setWishSelection(selectedIds.filter((item) => item !== id));
    } else if (selectedIds.length < 4) {
      setWishSelection([...selectedIds, id]);
    } else {
      setNotice({ message: 'Choose up to four products to compare.', tone: 'neutral' });
    }
  }

  async function compareWishlist() {
    if (comparing || selectedIds.length < 2) return;
    setComparing(true);
    try { await compareSelection(selectedIds); }
    catch { setNotice({ message: 'Could not open this comparison. Try again.', tone: 'warning' }); }
    finally { setComparing(false); }
  }

  useFocusEffect(useCallback(() => {
    let current = true;
    setWishlistError('');
    setWishlistLoading(true);
    void refreshWorkspacePicks().catch(() => {
      if (current) setWishlistError('Could not refresh your Wishlist.');
    }).finally(() => {
      if (current) setWishlistLoading(false);
    });
    return () => { current = false; };
  }, [refreshWorkspacePicks, wishlistRetry]));

  useFocusEffect(useCallback(() => {
    const version = ++assetsReadVersion.current;
    const isCurrent = () => assetsReadVersion.current === version;
    setLoading(true);
    setError('');
    void agentApi.listOwnedProducts().then((items) => {
      if (isCurrent()) setAssets(items);
    }).catch((failure: unknown) => {
      if (isCurrent()) setError(failure instanceof Error ? failure.message : 'Could not load owned products.');
    }).finally(() => {
      if (isCurrent()) setLoading(false);
    });
    return () => { assetsReadVersion.current += 1; };
  }, [agentApi, refresh]));

  useEffect(() => {
    if (add !== '1' || productId) return;
    setEditor({});
    router.setParams({ section: 'owned', add: '' });
  }, [add, productId, router]);

  useEffect(() => {
    if (!productId) return;
    let current = true;
    setLoadingProduct(true);
    void agentApi.product(productId).then((catalog) => {
      if (current) setEditor({ catalog });
    }).catch(() => {
      if (current) {
        setNotice({ message: 'The catalog product could not be loaded. You can still add it manually.', tone: 'warning' });
        setEditor({});
      }
    }).finally(() => {
      if (current) {
        setLoadingProduct(false);
        router.setParams({ section: 'owned', productId: '', add: '' });
      }
    });
    return () => { current = false; };
  }, [agentApi, productId, router]);

  useEffect(() => {
    if (loading || error || !replenishAsset) return;
    const asset = assets.find((item) => item.id === replenishAsset);
    const suggestedCadence = Number(cadence);
    if (asset) {
      setFollowup({ asset, kind: 'replenishment', suggestedDate: estimatedDue,
        suggestedCadence: Number.isInteger(suggestedCadence) && suggestedCadence >= 1 && suggestedCadence <= 365 ? suggestedCadence : undefined });
    } else {
      setNotice({ message: 'This purchase is no longer in Purchases.', tone: 'warning' });
    }
    router.setParams({ section: 'owned', replenishAsset: '', cadence: '', estimatedDue: '' });
  }, [assets, cadence, error, estimatedDue, loading, replenishAsset, router]);

  useEffect(() => {
    if (loading || error || !priceAdjustmentTask) return;
    let current = true;
    void agentApi.agentTask(priceAdjustmentTask).then((detail) => {
      if (!current) return;
      const asset = assets.find((item) => item.id === detail.task.asset_id);
      if (asset) router.setParams({ section: 'owned', priceAdjustmentTask: '', purchase: asset.id });
      else {
        setNotice({ message: 'This purchase is no longer in Purchases.', tone: 'warning' });
        router.setParams({ section: 'owned', priceAdjustmentTask: '' });
      }
    }).catch(() => {
      if (current) {
        setNotice({ message: 'Could not open this purchase.', tone: 'warning' });
        router.setParams({ section: 'owned', priceAdjustmentTask: '' });
      }
    });
    return () => { current = false; };
  }, [agentApi, assets, error, loading, priceAdjustmentTask, router]);

  async function save(payload: OwnedProductInput) {
    const asset = editor?.asset ? await agentApi.updateOwnedProduct(editor.asset.id, payload) : await agentApi.createOwnedProduct(payload);
    updateAssets((items) => [asset, ...items.filter((item) => item.id !== asset.id)]);
    setNotice({ message: editor?.asset ? 'Purchase details updated.' : 'Purchase added.', tone: 'success' });
    acknowledgeAction();
    setEditor(null);
  }

  function finishImport({ product, already_imported }: OrderImportResult) {
    updateAssets((items) => [product, ...items.filter((item) => item.id !== product.id)]);
    setImporting(false);
    setNotice({ message: already_imported ? 'This purchase is already recorded.' : 'Purchase added.', tone: already_imported ? 'neutral' : 'success' });
    if (!already_imported) acknowledgeAction();
  }

  function updateAssets(update: (items: OwnedProduct[]) => OwnedProduct[]) {
    assetsReadVersion.current += 1;
    animateLayout();
    setAssets(update);
    setLoading(false);
  }

  async function removeAsset() {
    if (!remove || deleting) return;
    setDeleting(true);
    setRemoveError('');
    try {
      await agentApi.deleteOwnedProduct(remove.id);
      updateAssets((items) => items.filter((item) => item.id !== remove.id));
      setNotice({ message: 'Product removed.', tone: 'neutral' });
      setRemove(null);
    } catch (failure) {
      setRemoveError(failure instanceof Error ? failure.message : 'Could not remove this product.');
    } finally {
      setDeleting(false);
    }
  }

  async function removeWish() {
    if (!wishlistRemoval || deleting) return;
    setDeleting(true);
    setRemoveError('');
    try {
      await removeSavedPick(wishlistRemoval.productId);
      animateLayout();
      setNotice({ message: 'Product removed from Wishlist.', tone: 'neutral' });
      setWishlistRemoval(null);
    } catch {
      setRemoveError('Could not remove this saved product. Try again.');
    } finally {
      setDeleting(false);
    }
  }

  async function schedule(value: Reminder, date: Date, title: string) {
    const dueAt = date.toISOString();
    await agentApi.createAgentTask({
      kind: value.kind,
      title,
      product_name: value.asset.name,
      product_id: value.asset.catalog_product_id ?? undefined,
      asset_id: value.asset.id,
      due_at: dueAt,
      idempotency_key: `${value.asset.id}:${value.kind}:${dueAt}${value.kind === 'reminder' ? `:${title}` : ''}`,
    });
    setNotice({ message: `Reminder scheduled for ${dateFormat.format(date)}.`, tone: 'success' });
    acknowledgeAction();
    setReminder(null);
    void refreshTasks();
  }

  function openTask(id: string) {
    router.push({ pathname: '/ai', params: { view: 'tasks', taskId: id } });
  }

  const counts = {
    wishlist: wishlistLoading || wishlistError ? null : wishlist.length,
    owned: loading || error ? null : assets.length,
  };
  const selectedPurchase = purchase ? assets.find((asset) => asset.id === purchase) : undefined;
  const visibleAssets = selectedPurchase ? [selectedPurchase, ...assets.filter((asset) => asset.id !== purchase)] : assets;

  async function scheduleFollowup(input: AgentTaskInput) {
    const task = await agentApi.createAgentTask(input);
    setFollowup(null);
    acknowledgeAction();
    openTask(task.id);
  }

  function openLink(url: string) {
    const safe = ownedProductLink(url);
    if (!safe) return setNotice({ message: 'This link could not be opened.', tone: 'warning' });
    void Linking.openURL(safe.toString()).catch(() => setNotice({ message: 'This link could not be opened.', tone: 'warning' }));
  }

  return (
    <Page flushTop={native}>
      <View style={styles.header}>
        <View style={styles.headingCopy}>
          <MotionPressable accessibilityRole="button" accessibilityLabel={`Back to ${backLabel}`} style={styles.back}
            onPress={() => fromCare ? router.replace({
              pathname: '/ai', params: { view: 'tasks', module: 'care', fromChat: fromCare === 'chat' ? '1' : undefined },
            }) : router.replace('/profile')}>
            <UiIcon name="chevron-back" size={16} color={colors.brandInk} />
            <Text style={styles.backText}>{backLabel}</Text>
          </MotionPressable>
          <Text accessibilityRole="header" style={native ? styles.nativeTitle : styles.title}>
            {native ? (section === 'owned' ? 'Purchases' : 'Favorites') : 'My Stuff'}
          </Text>
          {!native && <Text style={styles.subtitle}>{section === 'owned' ? 'Purchase history, returns, and warranties' : 'Products you’ve saved to your wishlist'}</Text>}
        </View>
        {section === 'owned' ? (native
          ? <MotionPressable accessibilityRole="button" accessibilityLabel={loadingProduct ? 'Loading product' : 'Add a purchase'}
              accessibilityState={{ disabled: loadingProduct }} disabled={loadingProduct} style={styles.addPurchase}
              onPress={() => { setNotice(null); if (ACCOUNT_MODE) setAdding(true); else setEditor({}); }}>
              <UiIcon name="add" size={25} color={colors.brandInk} />
            </MotionPressable>
          : <OwnedButton label={loadingProduct ? 'Loading product…' : 'Add a purchase'} icon="add" primary disabled={loadingProduct}
              onPress={() => { setNotice(null); setEditor({}); }} />) : null}
      </View>
      {!native && <View accessibilityRole="tablist" accessibilityLabel="Product lifecycle" style={styles.tabs}>
        {sections.map(({ id, label, icon }) => {
          const selected = section === id;
          const count = counts[id];
          return (
            <MotionPressable key={id} accessibilityRole="tab" accessibilityState={{ selected }}
              accessibilityLabel={count !== null ? `${label}, ${count} products` : label}
              onPress={() => router.setParams({ section: id, purchase: '' })} style={[styles.tab, selected && styles.selectedTab]}>
              {width > 390 ? <UiIcon name={icon} size={16} color={selected ? colors.brandInk : colors.textSoft} /> : null}
              <Text style={[styles.tabText, selected && styles.selectedTabText]}>{label}</Text>
              {count !== null ? <Text style={styles.tabCount}>{count}</Text> : null}
            </MotionPressable>
          );
        })}
      </View>}
      {notice ? <Text accessibilityLiveRegion="polite"
        style={[styles.notice, notice.tone === 'success' && styles.successNotice, notice.tone === 'warning' && styles.warningNotice]}>{notice.message}</Text> : null}
      <Reveal playKey={section} style={styles.section}>
        {section === 'wishlist' ? (
          <>
            {wishlistError ? <DataError error={wishlistError} onRetry={() => setWishlistRetry((value) => value + 1)} /> : null}
            {wishlist.length ? (
              <View style={styles.list}>
                {wishlist.length > 1 ? <OwnedButton label={comparing ? 'Opening comparison…' : `Compare selected${selectedIds.length ? ` (${selectedIds.length})` : ''}`}
                  icon='git-compare-outline' disabled={comparing || selectedIds.length < 2} onPress={() => void compareWishlist()} /> : null}
                {wishlist.map((item) => {
                  const inCart = cart.some((entry) => entry.productId === item.productId);
                  return <WishlistRow key={item.productId} item={item}
                    asset={assets.find((asset) => asset.catalog_product_id === item.productId)}
                    compared={selectedIds.includes(item.productId)} onCompare={wishlist.length > 1 ? () => toggleWishlistComparison(item.productId) : undefined}
                    inCart={inCart} onCart={() => {
                      if (inCart) { router.push('/cart'); return; }
                      void addToCart(item.productId, { sourceType: 'product' }).catch(() => setNotice({ message: 'Could not add this item to Cart.', tone: 'warning' }));
                    }}
                    onRemove={() => { setRemoveError(''); setNotice(null); setWishlistRemoval(item); }} />;
                })}
              </View>
            ) : wishlistLoading ? <Skeleton label="Loading favorites" /> : !wishlistError ? (
              <Empty icon="heart-outline" title="No favorites yet" body="Tap the heart on a product to save it here."
                action="Explore products" onAction={() => router.push('/explore')} />
            ) : null}
          </>
        ) : (
          <View style={styles.ownedContent}>
            <View style={styles.ownedList}>
              {error ? <DataError error={error} onRetry={() => setRefresh((value) => value + 1)} /> : null}
              {!assets.length && loading ? <Skeleton label="Loading purchases" /> : null}
              {!assets.length && !loading && !error ? <Empty icon="archive-outline" title="Keep purchase details handy"
                body="Add a product to keep its purchase date, return window, and warranty in one place."
                action="Add manually" onAction={() => { setNotice(null); setEditor({}); }} /> : null}
              {!native && ACCOUNT_MODE ? <OwnedButton label="Import order email" icon="mail-outline" disabled={loading}
                onPress={() => { setNotice(null); setImporting(true); }} /> : null}
              {assets.length && taskError ? <DataError error="Related tasks are currently unavailable." onRetry={() => { void refreshTasks(); }} /> : null}
              {assets.length ? (
                <View style={styles.purchaseList}>
                  {visibleAssets.map((asset) => (
                    <AssetCard key={asset.id} asset={asset} selected={asset.id === purchase} tasks={tasksForAsset(tasks, asset)} onOpenTask={openTask} onEdit={() => setEditor({ asset })}
                      onDelete={() => { setRemoveError(''); setRemove(asset); }} onReminder={(kind, deadline) => setReminder({ asset, kind, deadline })}
                      onFollowup={(kind) => setFollowup({ asset, kind })}
                      onOpenLink={openLink} />
                  ))}
                </View>
              ) : null}
            </View>
          </View>
        )}
      </Reveal>
      {adding && <PurchaseActionSheet title="Add a purchase" onClose={() => setAdding(false)}>
        {(dismiss) => <>
          <PurchaseActionRow label="Add manually" icon="create-outline" onPress={() => dismiss(() => setEditor({}))} />
          <PurchaseActionRow label="Import order email" icon="mail-outline" disabled={loading}
            onPress={() => dismiss(() => setImporting(true))} />
        </>}
      </PurchaseActionSheet>}
      {editor ? <OwnedProductEditor key={editor.asset?.id ?? editor.catalog?.id ?? 'new'} asset={editor.asset} catalog={editor.catalog}
        onLookup={(id) => agentApi.product(id)} onSave={save} onClose={() => setEditor(null)} /> : null}
      {importing ? <OrderImport onPreview={(email) => agentApi.previewOrderImport(email)}
        onConfirm={(input) => agentApi.confirmOrderImport(input)} onImported={finishImport} onClose={() => setImporting(false)} /> : null}
      {reminder ? <ReminderDialog reminder={reminder} onSchedule={schedule} onClose={() => setReminder(null)} /> : null}
      {followup ? <AssetFollowup request={followup} onSchedule={scheduleFollowup} onClose={() => setFollowup(null)} /> : null}
      {wishlistRemoval ? (
        <OwnedDialog title="Remove from Wishlist?" busy={deleting} onClose={() => setWishlistRemoval(null)}>
          <Text style={styles.secondary}>{wishlistRemoval.title} will be removed from your saved picks.</Text>
          {removeError ? <Text accessibilityRole="alert" style={styles.error}>{removeError}</Text> : null}
          <View style={styles.dialogActions}>
            <OwnedButton label="Cancel" disabled={deleting} onPress={() => setWishlistRemoval(null)} />
            <OwnedButton label={deleting ? 'Removing…' : 'Remove from Wishlist'} danger disabled={deleting} onPress={() => { void removeWish(); }} />
          </View>
        </OwnedDialog>
      ) : null}
      {remove ? (
        <OwnedDialog title="Remove product?" busy={deleting} onClose={() => setRemove(null)}>
          <Text style={styles.secondary}>Remove {remove.name} from Purchases? Existing reminders stay in My Tasks.</Text>
          {removeError ? <Text accessibilityRole="alert" style={styles.error}>{removeError}</Text> : null}
          <View style={styles.dialogActions}>
            <OwnedButton label="Cancel" disabled={deleting} onPress={() => setRemove(null)} />
            <OwnedButton label={deleting ? 'Removing…' : 'Remove product'} danger disabled={deleting} onPress={() => { void removeAsset(); }} />
          </View>
        </OwnedDialog>
      ) : null}
    </Page>
  );
}

function WishlistRow({ item, asset, onRemove, compared, onCompare, inCart, onCart }: {
  item: WishlistProduct;
  asset?: OwnedProduct;
  onRemove: () => void;
  compared: boolean;
  onCompare?: () => void;
  inCart: boolean;
  onCart: () => void;
}) {
  const router = useRouter();
  const sendToPicki = useSendToPicki();
  const { colors } = useDesign();
  const styles = useMyStuffStyles();
  const name = item.product ? displayTitle(item.product) : item.title;
  const price = item.product ? displayPrice(item.product) : item.price != null ? `$${item.price.toFixed(2)}` : 'Price unavailable';

  return (
    <View style={styles.asset}>
      <View style={styles.wishHeader}>
        <MotionPressable accessibilityRole="link" accessibilityLabel={`Open ${name}`}
          onPress={() => router.push({ pathname: '/product/[id]', params: { id: item.productId } })} style={[styles.assetTop, styles.wishHeading]}>
          {item.product ? <ProductVisual product={item.product} compact size={64} /> : <PurchaseThumbnail catalogId={item.productId} size={64} />}
          <View style={styles.assetHeading}>
            <Text style={styles.assetName}>{name}</Text>
            <Text style={styles.price}>{price}</Text>
          </View>
          <UiIcon name="chevron-forward" size={17} color={colors.textSoft} />
        </MotionPressable>
        <MotionPressable accessibilityRole="button" accessibilityLabel={`Remove ${name} from Wishlist`} onPress={onRemove} style={styles.removeWish}>
          <UiIcon name="bookmark" size={18} color={colors.brandInk} />
        </MotionPressable>
      </View>
      <View style={styles.rowActions}>
        <OwnedButton label={inCart ? 'View Cart' : 'Add to Cart'} icon='bag-handle-outline' onPress={onCart} />
        <OwnedButton label="Send to Picki" icon="chatbubble-outline"
          onPress={() => sendToPicki([item.productId], item.product ? [item.product] : undefined)} />
        {onCompare && <OwnedButton label={compared ? 'Remove from comparison' : 'Select to compare'} icon={compared ? 'checkmark' : 'git-compare-outline'} onPress={onCompare} />}
        {asset ? <OwnedButton label="View purchase" icon="archive-outline" onPress={() => router.setParams({ section: 'owned', purchase: asset.id })} /> : null}
      </View>
    </View>
  );
}

function LinkedTask({ task, onOpen }: { task: AgentTask; onOpen: () => void }) {
  const { colors } = useDesign();
  const styles = useMyStuffStyles();
  return (
    <MotionPressable accessibilityRole="link" accessibilityHint="Opens task details" onPress={onOpen} style={styles.linkedTask}>
      <View style={styles.assetHeading}>
        <View style={styles.taskHeading}>
          <Text style={styles.meta}>{taskKinds[task.kind]}</Text>
          <Status status={task.status} kind={task.kind} />
        </View>
        {consumerTaskTitle(task) !== taskKinds[task.kind] ? <Text style={styles.secondary} numberOfLines={2}>{consumerTaskTitle(task)}</Text> : null}
        {task.next_run_at && ['reminder', 'return_reminder', 'warranty_reminder', 'replenishment'].includes(task.kind)
          ? <Text style={styles.secondary}>{dateTime(task.next_run_at)}</Text> : null}
      </View>
      <UiIcon name="chevron-forward" size={16} color={colors.textSoft} />
    </MotionPressable>
  );
}

function AssetCard({ asset, tasks, selected, onOpenTask, onEdit, onDelete, onReminder, onFollowup, onOpenLink }: {
  asset: OwnedProduct;
  tasks: AgentTask[];
  selected?: boolean;
  onOpenTask: (id: string) => void;
  onEdit: () => void;
  onDelete: () => void;
  onReminder: (kind: ReminderKind, deadline?: string) => void;
  onFollowup: (kind: AssetFollowupRequest['kind']) => void;
  onOpenLink: (url: string) => void;
}) {
  const router = useRouter();
  const { colors } = useDesign();
  const styles = useMyStuffStyles();
  const animateLayout = useMotionLayout();
  const { openQuickTake, setPickiComposer, pickiDraftProductIds, removePickiDraftProducts } = usePickMate();
  const [expanded, setExpanded] = useState(selected ?? false);
  const [settings, setSettings] = useState(false);
  const [menu, setMenu] = useState<'picki' | 'price' | 'reminder' | 'research' | null>(null);
  useEffect(() => { if (selected) setExpanded(true); }, [selected]);

  const { title } = purchaseIdentity(asset);
  const productName = asset.model && !asset.name.toLowerCase().includes(asset.model.toLowerCase()) ? `${asset.name} (${asset.model})` : asset.name;
  const askPurchase = () => openQuickTake(asset.catalog_product_id ?? null, undefined, {
    id: asset.id, title, productId: asset.catalog_product_id || undefined,
  });
  const ask = (q: string) => router.push({ pathname: '/ai', params: {
    view: 'chat', q, ...(asset.catalog_product_id ? { productId: asset.catalog_product_id, productName } : {}),
  } });
  const canTrackPaidPrice = Boolean(asset.catalog_product_id && asset.currency === 'USD' && (asset.amount_minor ?? 0) > 1);
  const trackPaidPrice = () => {
    if (!asset.catalog_product_id || asset.amount_minor == null || !canTrackPaidPrice) return;
    const target = ownedProductMoney(asset.amount_minor - 1, 'USD');
    removePickiDraftProducts(pickiDraftProductIds);
    setPickiComposer({
      text: `Watch this product and alert me at ${target} or less.`, tool: 'price',
      owned: { id: asset.id, title: productName, productId: asset.catalog_product_id },
    });
    router.push({ pathname: '/ai', params: { view: 'chat' } });
  };
  const details = [
    { label: 'Return by', value: asset.return_by && displayDate(asset.return_by) },
    { label: 'Warranty until', value: asset.warranty_until && displayDate(asset.warranty_until) },
  ].filter((detail) => detail.value);

  return (
    <View style={styles.purchaseAsset}>
      <MotionPressable accessibilityRole="button" accessibilityHint="Shows purchase details" accessibilityState={{ expanded }}
        style={styles.assetTop} onPress={() => { animateLayout(); setExpanded((value) => !value); }}>
        <PurchaseSummary asset={asset} tasks={tasks} expanded={expanded} />
        <UiIcon name={expanded ? 'chevron-up' : 'chevron-down'} size={16} color={colors.textSoft} />
      </MotionPressable>
      <MotionPressable accessibilityRole="button" accessibilityLabel={`Ask Picki about ${title}`}
        onPress={askPurchase} style={({ pressed }) => [styles.pickiButton, pressed && styles.pickiPressed]}>
        <Icon name="picki" size={17} />
        <Text style={styles.pickiLabel}>Ask Picki</Text>
      </MotionPressable>
      {expanded && (
        <Reveal style={styles.assetDetails}>
          {details.map(({ label, value }) => <View key={label} style={styles.fact}>
            <Text style={styles.secondary}>{label}</Text><Text style={styles.factValue}>{value}</Text>
          </View>)}
          {asset.order_import ? <Text style={styles.secondary}>Reviewed order email</Text> : null}
          {asset.related_gear.length ? <View style={styles.detailGroup}><Text style={styles.meta}>Related gear</Text><Text style={styles.secondary}>{asset.related_gear.join(' · ')}</Text></View> : null}
          {asset.notes ? <View style={styles.detailGroup}><Text style={styles.meta}>Purchase notes</Text><Text style={styles.secondary} selectable>{asset.notes}</Text></View> : null}
          {tasks.length > 0 && <View style={styles.linkedTasks}>
            <Text accessibilityRole="header" style={styles.meta}>Follow-ups</Text>
            {tasks.map((task) => <LinkedTask key={task.id} task={task} onOpen={() => onOpenTask(task.id)} />)}
          </View>}
          <PurchaseActionRow label="Follow-up options" icon="ellipsis-horizontal" onPress={() => setMenu('picki')} />
          <MotionPressable accessibilityRole="button" accessibilityState={{ expanded: settings }} style={styles.moreToggle}
            onPress={() => { animateLayout(); setSettings((value) => !value); }}>
            <Text style={styles.moreLabel}>Manage purchase</Text>
            <UiIcon name={settings ? 'chevron-up' : 'chevron-down'} size={15} color={colors.textSoft} />
          </MotionPressable>
          {settings && <View>
            {asset.catalog_product_id ? <PurchaseActionRow label="Catalog details" icon="cube-outline"
              onPress={() => router.push({ pathname: '/product/[id]', params: { id: asset.catalog_product_id! } })} /> : null}
            {asset.product_url ? <PurchaseActionRow label="Product link" icon="open-outline" onPress={() => onOpenLink(asset.product_url!)} /> : null}
            {asset.order_url ? <PurchaseActionRow label="Order link" icon="receipt-outline" onPress={() => onOpenLink(asset.order_url!)} /> : null}
            <PurchaseActionRow label="Edit purchase" icon="pencil-outline" onPress={onEdit} />
            <PurchaseActionRow label="Remove purchase" danger icon="trash-outline" onPress={onDelete} />
          </View>}
        </Reveal>
      )}
      {menu && <PurchaseActionSheet title="Follow-up options" onClose={() => setMenu(null)}>
        {(dismiss) => <>
          <PurchaseActionRow label="Find accessories" icon="headset-outline"
            onPress={() => dismiss(() => ask(`Help me find compatible accessories for my ${productName}.`))} />
          <PurchaseActionRow label="Track price" icon="trending-down-outline" expanded={menu === 'price'} onPress={() => setMenu(menu === 'price' ? 'picki' : 'price')} />
          {menu === 'price' && <>
            <PurchaseActionRow nested label="Watch price adjustment" icon="pricetag-outline" onPress={() => dismiss(() => onFollowup('price_adjustment'))} />
            {canTrackPaidPrice && <PurchaseActionRow nested label="Track below what I paid" icon="notifications-outline" onPress={() => dismiss(trackPaidPrice)} />}
          </>}
          <PurchaseActionRow label="Set a reminder" icon="alarm-outline" expanded={menu === 'reminder'} onPress={() => setMenu(menu === 'reminder' ? 'picki' : 'reminder')} />
          {menu === 'reminder' && <>
            <PurchaseActionRow nested label="New reminder" icon="notifications-outline" onPress={() => dismiss(() => onReminder('reminder'))} />
            {asset.return_by && <PurchaseActionRow nested label="Set return reminder" icon="arrow-undo-outline"
              onPress={() => dismiss(() => onReminder('return_reminder', asset.return_by!))} />}
            {asset.warranty_until && <PurchaseActionRow nested label="Set warranty reminder" icon="shield-checkmark-outline"
              onPress={() => dismiss(() => onReminder('warranty_reminder', asset.warranty_until!))} />}
            <PurchaseActionRow nested label="Set restock reminder" icon="repeat-outline" onPress={() => dismiss(() => onFollowup('replenishment'))} />
          </>}
          <PurchaseActionRow label="Research product" icon="search-outline" expanded={menu === 'research'} onPress={() => setMenu(menu === 'research' ? 'picki' : 'research')} />
          {menu === 'research' && <>
            <PurchaseActionRow nested label="Ask Picki" icon="chatbubble-outline"
              onPress={() => dismiss(askPurchase)} />
            <PurchaseActionRow nested label="Compare alternatives" icon="git-compare-outline"
              onPress={() => dismiss(() => ask(`Help me compare alternatives to my ${productName}.`))} />
          </>}
        </>}
      </PurchaseActionSheet>}
    </View>
  );
}

function DataError({ error, onRetry }: { error: string; onRetry: () => void }) {
  const styles = useMyStuffStyles();
  return (
    <View style={styles.message}>
      <Text accessibilityRole="alert" style={styles.error}>{error}</Text>
      <OwnedButton label="Try again" onPress={onRetry} />
    </View>
  );
}

function Empty({ icon, title, body, action, onAction }: {
  icon: IconName;
  title: string;
  body: string;
  action: string;
  onAction: () => void;
}) {
  const { colors } = useDesign();
  const styles = useMyStuffStyles();
  return (
    <View style={styles.empty}>
      <View style={styles.emptyIcon}><UiIcon name={icon} size={25} color={colors.brandInk} /></View>
      <Text accessibilityRole="header" style={styles.emptyTitle}>{title}</Text>
      <Text style={styles.secondary}>{body}</Text>
      <OwnedButton label={action} primary onPress={onAction} />
    </View>
  );
}

function ReminderDialog({ reminder, onSchedule, onClose }: { reminder: Reminder; onSchedule: (reminder: Reminder, date: Date, title: string) => Promise<void>; onClose: () => void }) {
  const styles = useMyStuffStyles();
  const { title: productName } = purchaseIdentity(reminder.asset);
  const [input, setInput] = useState(reminder.deadline ?? '');
  const [title, setTitle] = useState(reminder.kind === 'reminder' ? '' : `${reminderLabels[reminder.kind]} for ${productName}`);
  const [scheduling, setScheduling] = useState(false);
  const pending = useRef(false);
  const [error, setError] = useState('');

  async function submit() {
    if (pending.current) return;
    const due = ownedProductDate(input, 9);
    if (!due) return setError('Enter a valid date in YYYY-MM-DD format.');
    if (due.getTime() <= Date.now()) return setError('Choose a date with a reminder time still ahead.');
    if (reminder.deadline && input.trim() > reminder.deadline) return setError('Choose a date on or before the deadline.');
    const name = title.trim();
    if (!name) return setError('Enter what you want to be reminded about.');
    setError('');
    pending.current = true;
    setScheduling(true);
    try {
      await onSchedule(reminder, due, name);
    } catch (failure) {
      setError(failure instanceof Error ? failure.message : 'Could not schedule this reminder.');
    } finally {
      pending.current = false;
      setScheduling(false);
    }
  }

  return (
    <OwnedDialog title={reminderLabels[reminder.kind]} busy={scheduling} onClose={onClose}>
      <Text style={styles.secondary}>{productName}{reminder.deadline ? ` · Deadline ${displayDate(reminder.deadline)}` : ''}</Text>
      {reminder.kind === 'reminder' && <OwnedField label="Remind me to" value={title} onChangeText={setTitle} maxLength={160} editable={!scheduling} />}
      <OwnedField label="Reminder date" placeholder="YYYY-MM-DD" value={input} onChangeText={setInput} maxLength={10} editable={!scheduling} />
      <Text style={styles.secondary}>Picki will send an in-app reminder at 9:00 AM in your current time zone.</Text>
      {error ? <Text accessibilityRole="alert" style={styles.error}>{error}</Text> : null}
      <View style={styles.dialogActions}>
        <OwnedButton label="Cancel" disabled={scheduling} onPress={onClose} />
        <OwnedButton label={scheduling ? 'Scheduling…' : 'Schedule reminder'} primary disabled={scheduling} onPress={() => { void submit(); }} />
      </View>
    </OwnedDialog>
  );
}

function useMyStuffStyles() {
  const { colors } = useDesign();
  return useMemo(() => createStyles(colors), [colors]);
}

function createStyles(colors: DesignColors) {
  return StyleSheet.create({
    header: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'flex-end', justifyContent: 'space-between', gap: 16 },
    headingCopy: { gap: 6, flexShrink: 1 },
    back: { flexDirection: 'row', alignItems: 'center', gap: 4, alignSelf: 'flex-start', minHeight: 44 },
    backText: { color: colors.brandInk, fontSize: 14, fontWeight: '700' },
    title: { fontFamily: typography.display, fontSize: 44, letterSpacing: -1.5, color: colors.textStrong },
    nativeTitle: { fontFamily: typography.display, fontSize: 33, lineHeight: 38, letterSpacing: -1, fontWeight: '800', color: colors.textStrong },
    subtitle: { color: colors.textSecondary, fontSize: 15, lineHeight: 22 },
    tabs: { flexDirection: 'row', alignSelf: 'flex-start', maxWidth: '100%', gap: 3, padding: 4, backgroundColor: colors.surfaceMuted, borderRadius: radius.lg },
    tab: { minHeight: 44, flexShrink: 1, paddingHorizontal: 10, gap: 5, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', borderRadius: radius.sm },
    tabText: { color: colors.textPrimary, fontSize: 13, fontWeight: '600' },
    tabCount: { color: colors.textSecondary, fontSize: 11, fontVariant: ['tabular-nums'] },
    selectedTab: { backgroundColor: colors.surfaceRaised },
    selectedTabText: { color: colors.brandInk, fontWeight: '700' },
    section: { gap: 17 },
    secondary: { color: colors.textSecondary, fontSize: 13, lineHeight: 20 },
    message: { gap: 10, alignItems: 'flex-start', padding: 13, borderRadius: radius.md, backgroundColor: colors.dangerSoft },
    error: { color: colors.danger, fontSize: 14, lineHeight: 21 },
    notice: { color: colors.textPrimary, fontSize: 14, backgroundColor: colors.surfaceMuted, padding: 12, borderRadius: radius.md },
    successNotice: { color: colors.success, backgroundColor: colors.successSoft },
    warningNotice: { color: colors.warning, backgroundColor: colors.warningSoft },
    empty: { paddingVertical: 26, paddingHorizontal: 18, borderRadius: radius.xl, backgroundColor: colors.surface, alignItems: 'flex-start', gap: 9, maxWidth: 620 },
    emptyIcon: { borderRadius: radius.lg, backgroundColor: colors.brandSoft, padding: 10 },
    emptyTitle: { color: colors.textStrong, fontWeight: '700', fontSize: 21 },
    list: { borderTopWidth: StyleSheet.hairlineWidth, borderColor: colors.borderStrong },
    addPurchase: { width: 44, height: 44, alignItems: 'center', justifyContent: 'center', borderRadius: radius.round, backgroundColor: colors.brandSoft },
    purchaseList: { borderRadius: radius.xl, borderWidth: StyleSheet.hairlineWidth, borderColor: colors.border, overflow: 'hidden', backgroundColor: colors.surface },
    ownedContent: { gap: 16 },
    ownedList: { flex: 2, minWidth: 0, gap: 15 },
    asset: { paddingVertical: 14, gap: 9, borderBottomWidth: StyleSheet.hairlineWidth, borderColor: colors.borderStrong },
    assetTop: { minHeight: 64, flexDirection: 'row', gap: 12, alignItems: 'center' },
    purchaseAsset: { paddingTop: 13, paddingBottom: 4, paddingHorizontal: 13, borderBottomWidth: StyleSheet.hairlineWidth, borderColor: colors.border },
    pickiButton: { marginLeft: 68, alignSelf: 'flex-start', minHeight: 44, flexDirection: 'row', alignItems: 'center', gap: 6, paddingHorizontal: 5, borderRadius: radius.sm },
    pickiPressed: { backgroundColor: colors.brandSoft },
    pickiLabel: { fontSize: 13, fontWeight: '700', color: colors.brandInk },
    wishHeader: { flexDirection: 'row', alignItems: 'center', gap: 7 },
    wishHeading: { flex: 1, minWidth: 0 },
    removeWish: { width: 44, height: 44, alignItems: 'center', justifyContent: 'center' },
    assetHeading: { flex: 1, minWidth: 0, gap: 2 },
    assetName: { fontSize: 17, lineHeight: 23, fontWeight: '700', color: colors.textStrong },
    price: { fontSize: 14, color: colors.textPrimary, lineHeight: 20, fontWeight: '600', fontVariant: ['tabular-nums'] },
    rowActions: { flexDirection: 'row', gap: 7, flexWrap: 'wrap', paddingLeft: 76 },
    linkedTasks: { borderTopWidth: StyleSheet.hairlineWidth, borderColor: colors.border, paddingTop: 10, gap: 3 },
    linkedTask: { minHeight: 44, paddingVertical: 7, flexDirection: 'row', alignItems: 'center', gap: 8 },
    taskHeading: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 8 },
    meta: { color: colors.textPrimary, fontWeight: '700', fontSize: 13 },
    assetDetails: { borderTopWidth: StyleSheet.hairlineWidth, borderColor: colors.border, gap: 9, paddingTop: 10 },
    fact: { flexDirection: 'row', justifyContent: 'space-between', gap: 10, flexWrap: 'wrap' },
    factValue: { color: colors.textPrimary, fontSize: 13, fontWeight: '600' },
    moreToggle: { minHeight: 44, flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' },
    moreLabel: { color: colors.textPrimary, fontSize: 14, fontWeight: '700' },
    detailGroup: { gap: 5 },
    dialogActions: { flexDirection: 'row', gap: 8, justifyContent: 'flex-end', flexWrap: 'wrap' },
  });
}
