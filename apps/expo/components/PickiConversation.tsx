import { router, useFocusEffect } from 'expo-router';
import { useCallback, useEffect, useRef, useState } from 'react';
import { ActivityIndicator, Keyboard, KeyboardAvoidingView, Platform, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { agentMoney, type AgentTask } from '../lib/agentWorkspace';
import { conversationInitialScrollTarget, conversationScrollOffset, rememberConversationScroll } from '../lib/conversationHistory';
import { askPickiMessage, productQuestions, purchaseQuestions } from '../lib/askPicki';
import { displayListingTitle } from '../lib/format';
import { togglePickiSkill, visiblePickiTools, type PickiTool } from '../lib/pickiTools';
import { usePickiShortcuts } from '../lib/usePickiShortcuts';
import { isCableShoppingConversation, isTaskReceipt, messageShowsGuidedActions, productIdsInMessages, taskReferences, type PickiChatMessage } from '../lib/pickiTalk';
import { usePickMate } from '../store/PickMateStore';
import { radius, useDesign } from '../theme';
import type { Product } from '../types';
import { Icon } from './design/Icon';
import { MotionPressable, Reveal, acknowledgeAction, useMotionLayout } from './design/Motion';
import { PickiAvatar } from './PickiAvatar';
import { FollowUp, hasPickiStructuredExtras, PickiResponseView, pickiDisplayMessage } from './PickiResponseView';
import { PickiTaskResults } from './PickiTaskResult';
import { PickiProductPicker, type OwnedProductReference } from './PickiProductPicker';
import { PickiComposer } from './PickiComposer';
import { PickiGreeting, PickiStarterSuggestions } from './PickiGreeting';
import { PickiToolsSheet } from './PickiTools';
import { ProductVisual } from './ProductVisual';
import { dateTime } from './workspace/Workspace';

export function PickiConversation({
  onClose, onOpenChats, embedded = false, sheet = false,
  initialDraft, initialDraftId, initialProductId, initialProductName, onNewChat, initialTools,
}: {
  onClose?: () => void;
  onOpenChats?: () => void;
  embedded?: boolean;
  sheet?: boolean;
  initialDraft?: string;
  initialDraftId?: string;
  initialProductId?: string;
  initialProductName?: string;
  onNewChat?: () => void;
  initialTools?: boolean;
}) {
  const insets = useSafeAreaInsets();
  const { colors, reduceMotion } = useDesign();
  const animateLayout = useMotionLayout();
  const {
    agentApi, pickiMessages, pickiProductId, runningDecision, conversationHydrating, conversationReadError, selectConversation, quickActions, quickTakeLoading, quickTakeError,
    sendPickiMessage, sendQuickAction, getProduct, ensureProduct, memoryEvent, forgetShoppingMemory, cart, savedPicks,
    activeConversationId, addToCart, saveProductToWishlist, compareSelection, cartSelected, openFullChat,
    confirmAgentAction, pickiDraftProductIds, stagePickiProducts, removePickiDraftProducts,
    pickiComposer, setPickiComposer, pickiDraftReady, pickiSheetContext, pickiSheetDraft, setPickiSheetDraft,
  } = usePickMate();
  const [sendError, setSendError] = useState('');
  const [tasks, setTasks] = useState<AgentTask[]>([]);
  const [referencesOpen, setReferencesOpen] = useState(false);
  const [composerFocused, setComposerFocused] = useState(false);
  const [toolsOpen, setToolsOpen] = useState(false);
  const tools = usePickiShortcuts(agentApi, !sheet);
  const sheetContext = sheet ? pickiSheetContext : null;
  const scope = sheetContext?.key;
  const composerState = sheet ? pickiSheetDraft.composer : pickiComposer;
  const referenceIds = sheet ? pickiSheetDraft.productIds : pickiDraftProductIds;
  const { text: draft, owned: ownedReference } = composerState;
  const selectedTool = !sheet ? visiblePickiTools.find((tool) => tool.id === composerState.tool) : undefined;
  const selectedToolId = selectedTool?.id;
  const setDraft = useCallback((text: string) => {
    if (scope) setPickiSheetDraft(scope, (previous) => ({ ...previous, composer: { ...previous.composer, text } }));
    else setPickiComposer((previous) => ({ ...previous, text }));
  }, [scope, setPickiComposer, setPickiSheetDraft]);
  const setOwnedReference = useCallback((owned?: OwnedProductReference) => {
    if (scope) setPickiSheetDraft(scope, (previous) => ({ ...previous, composer: { ...previous.composer, owned } }));
    else setPickiComposer((previous) => ({ ...previous, owned }));
  }, [scope, setPickiComposer, setPickiSheetDraft]);
  const scroller = useRef<ScrollView>(null);
  const composer = useRef<TextInput>(null);
  const scrollPositions = useRef<Record<string, number>>({});
  const activeScrollId = useRef<string | null>(activeConversationId);
  const currentScrollOffset = useRef(0);
  const pendingScrollRestore = useRef<number | null>(null);
  const messageCounts = useRef<Record<string, number>>({});
  const latestReplyLayout = useRef<{ id: string; y: number }>();
  const pendingReplyScroll = useRef<string>();
  const pendingSend = useRef(false);
  const productRequests = useRef(new Set<string>());
  const busy = runningDecision || quickTakeLoading || conversationHydrating;
  const contextProduct = pickiProductId ? getProduct(pickiProductId) : undefined;
  const latestPicki = [...pickiMessages].reverse().find((item) => item.from === 'picki');
  const latestTask = taskReferences(latestPicki)[0];
  const hasTaskMessages = pickiMessages.some((message) => taskReferences(message).length > 0);
  const hasInlineActions = Boolean(latestPicki?.structured?.suggestedActions?.length || latestPicki?.structured?.clarificationOptions?.length);

  useFocusEffect(useCallback(() => {
    if (!hasTaskMessages) return;
    let active = true;
    const refresh = () => {
      void agentApi.agentTasks().then((updated) => { if (active) setTasks(updated); }).catch(() => undefined);
    };
    refresh();
    const timer = setInterval(refresh, 30000);
    return () => { active = false; clearInterval(timer); };
  }, [agentApi, hasTaskMessages, latestTask?.id]));

  useEffect(() => {
    const ids = new Set([...referenceIds, ...productIdsInMessages(pickiMessages)]);
    if (ownedReference?.productId) ids.add(ownedReference.productId);
    for (const id of ids) {
      if (!getProduct(id) && !productRequests.current.has(id)) {
        productRequests.current.add(id);
        void ensureProduct(id);
      }
    }
  }, [ensureProduct, getProduct, ownedReference?.productId, referenceIds, pickiMessages]);

  useEffect(() => {
    scrollPositions.current = rememberConversationScroll(scrollPositions.current, activeScrollId.current, currentScrollOffset.current);
    activeScrollId.current = activeConversationId;
    currentScrollOffset.current = conversationScrollOffset(scrollPositions.current, activeConversationId);
    pendingScrollRestore.current = activeConversationId
      ? activeConversationId in scrollPositions.current ? currentScrollOffset.current : -1
      : null;
  }, [activeConversationId]);

  useEffect(() => {
    if (initialDraft) setDraft(initialDraft);
    if (initialProductId) stagePickiProducts([initialProductId]);
    if (!sheet && initialDraft) router.setParams({ q: '', draftId: '' });
  }, [initialDraft, initialDraftId, initialProductId, sheet, setDraft, stagePickiProducts]);

  useEffect(() => {
    if (sheet || !initialTools) return;
    setToolsOpen(true);
    router.setParams({ tools: '' });
  }, [initialTools, sheet]);

  const focusReply = useCallback((y: number) => {
    scroller.current?.scrollTo({ y: Math.max(0, y - 12), animated: !reduceMotion });
  }, [reduceMotion]);

  useEffect(() => {
    if (!activeConversationId) return;
    const previousCount = messageCounts.current[activeConversationId];
    messageCounts.current[activeConversationId] = pickiMessages.length;
    if (previousCount == null || pickiMessages.length <= previousCount) return;
    const latest = pickiMessages[pickiMessages.length - 1];
    if (latest?.from === 'picki') {
      pendingReplyScroll.current = latest.id;
      if (latestReplyLayout.current?.id === latest.id) {
        focusReply(latestReplyLayout.current.y);
        pendingReplyScroll.current = undefined;
      }
    } else {
      scroller.current?.scrollToEnd({ animated: !reduceMotion });
    }
  }, [activeConversationId, focusReply, pickiMessages, reduceMotion]);

  async function submit(value: string, fromComposer = false) {
    if (!value.trim() || busy || pendingSend.current) return;
    pendingSend.current = true;
    setSendError('');
    const selected = fromComposer ? referenceIds : [];
    const asset = fromComposer ? ownedReference : undefined;
    const outgoing = askPickiMessage(value, sheetContext, selected, asset);
    if (fromComposer) {
      Keyboard.dismiss();
      setReferencesOpen(false);
    }
    try {
      await sendPickiMessage(outgoing.message, outgoing.productIds, fromComposer ? selectedToolId : undefined, outgoing.ownedProductId);
      if (fromComposer) {
        const clearSent = (previous: typeof composerState) => ({
          text: previous.text === value ? '' : previous.text,
          owned: previous.owned?.id === asset?.id ? undefined : previous.owned,
          tool: previous.tool === selectedToolId ? undefined : previous.tool,
        });
        if (scope) setPickiSheetDraft(scope, (previous) => ({ ...previous, composer: clearSent(previous.composer) }));
        else setPickiComposer(clearSent);
      }
      if (fromComposer && selectedToolId) tools.useTool(selectedToolId);
      if (selected.length) {
        animateLayout();
        removePickiDraftProducts(selected, scope);
      }
    } catch (error) {
      setSendError(error instanceof Error ? error.message : 'Your message could not send. Try again.');
    } finally {
      pendingSend.current = false;
    }
  }

  function openProduct(id: string) {
    onClose?.();
    openFullChat();
    router.push({ pathname: '/product/[id]', params: { id, ...(activeConversationId ? { from: activeConversationId } : {}) } });
  }

  function toggleProduct(id: string, product?: Product) {
    animateLayout();
    acknowledgeAction();
    if (referenceIds.includes(id)) removePickiDraftProducts([id], scope);
    else stagePickiProducts([id], product ? [product] : undefined, scope);
  }

  function openTask(id: string) {
    onClose?.();
    openFullChat();
    router.push({ pathname: '/ai', params: { view: 'tasks', taskId: id, fromChat: '1' } });
  }

  function selectSkill(tool: PickiTool) {
    acknowledgeAction();
    animateLayout();
    setPickiComposer((previous) => ({ ...previous, tool: togglePickiSkill(previous.tool, tool.id) }));
  }

  function clearSkill() {
    animateLayout();
    setPickiComposer((previous) => ({ ...previous, tool: undefined }));
  }

  function showReferences() {
    Keyboard.dismiss();
    acknowledgeAction();
    setReferencesOpen((open) => !open);
  }

  function submitQuick(action: typeof quickActions[number]) {
    setSendError('');
    void sendQuickAction(action).catch(() => setSendError('The follow-up could not send. Try again.'));
  }

  const savedIds = savedPicks.map((item) => item.productId);
  const cartIds = cart.map((item) => item.productId);
  const catalogReferences = referenceIds.map((id) => {
    const product = getProduct(id);
    return { id, product, title: product ? displayListingTitle(product) : [...cart, ...savedPicks].find((item) => item.productId === id)?.title
      || (initialProductId === id ? initialProductName : undefined) || id };
  });
  const empty = !pickiMessages.length && !busy && !conversationReadError;
  const actionLabels = { cheaper: 'Find a cheaper option', different_style: 'Try another approach', why_this: 'Why this one?', compare: 'Compare My Picks' };
  const inlineQuickActions = hasInlineActions ? [] : quickActions.filter((action) => action !== 'different_style' || !isCableShoppingConversation(pickiMessages));
  const composerBottom = sheet || embedded ? 10 : Math.max(10, insets.bottom);
  const canSend = Boolean(draft.trim() && !busy && !conversationReadError && pickiDraftReady);
  const hasReferences = Boolean(catalogReferences.length || ownedReference);
  const placeholder = selectedToolId === 'price' && hasReferences ? 'What price should I watch for?'
    : selectedTool?.placeholder ?? (catalogReferences.length > 1 ? 'Ask about these products…'
      : hasReferences || sheetContext ? 'Ask about this product…' : 'Ask Picki…');
  const referenceItems = catalogReferences.map(({ id, title, product }) => (
    <Reveal key={id}><ReferencePhoto name={title} product={product} onPress={() => toggleProduct(id)} remove disabled={busy} /></Reveal>
  ));
  const ownedChip = ownedReference && <ReferencePhoto name={ownedReference.title}
    product={ownedReference.productId ? getProduct(ownedReference.productId) : undefined}
    purchase remove onPress={() => { animateLayout(); acknowledgeAction(); setOwnedReference(undefined); }} disabled={busy} />;

  return (
    <KeyboardAvoidingView behavior={!sheet && Platform.OS === 'ios' ? 'padding' : undefined}
      style={[styles.root, { backgroundColor: colors.surface }]}>
      {!sheet && (
        <View style={[styles.personalHeader, { backgroundColor: colors.surface }]}>
          <View style={styles.icon}>
            {onOpenChats && <MotionPressable accessibilityRole="button" accessibilityLabel="Chat History"
              onPress={() => { Keyboard.dismiss(); onOpenChats(); }} style={styles.icon}>
              <Icon name="history" size={22} />
            </MotionPressable>}
          </View>
          <View pointerEvents="none" style={styles.personalTitle}>
            <Text accessibilityRole="header" style={[styles.personalName, { color: colors.textStrong }]}>Picki</Text>
          </View>
          <View style={styles.personalActions}>
            <MotionPressable accessibilityRole="button" accessibilityLabel="My Tasks" onPress={() => {
              Keyboard.dismiss(); router.push({ pathname: '/ai', params: { view: 'tasks' } });
            }} style={styles.icon}>
              <Icon name="my-tasks" size={22} />
            </MotionPressable>
            <MotionPressable accessibilityRole="button" accessibilityLabel="New Chat" disabled={busy}
              accessibilityState={{ disabled: busy }} onPress={() => { Keyboard.dismiss(); onNewChat?.(); }} style={styles.icon}>
              <Icon name="new-chat" size={22} disabled={busy} />
            </MotionPressable>
          </View>
        </View>
      )}
      <ScrollView
        ref={scroller}
        style={styles.thread}
        contentContainerStyle={[styles.threadBody, styles.column, sheet && styles.sheetThread, empty && !sheet && styles.personalEmptyThread]}
        keyboardShouldPersistTaps="handled"
        keyboardDismissMode={Platform.OS === 'ios' ? 'interactive' : 'on-drag'}
        scrollEventThrottle={16}
        onScroll={(event) => { currentScrollOffset.current = event.nativeEvent.contentOffset.y; }}
        onContentSizeChange={() => {
          if (pendingScrollRestore.current === -1) {
            if (conversationInitialScrollTarget(pickiMessages.length) === 'end') scroller.current?.scrollToEnd({ animated: false });
            else scroller.current?.scrollTo({ y: 0, animated: false });
            pendingScrollRestore.current = null;
          } else if (pendingScrollRestore.current != null) {
            scroller.current?.scrollTo({ y: pendingScrollRestore.current, animated: false });
            pendingScrollRestore.current = null;
          }
        }}
      >
        {pickiProductId && !sheet ? (
          <MotionPressable onPress={() => openProduct(pickiProductId)} accessibilityRole="link" style={[styles.context, { backgroundColor: colors.rail }]}>
            {contextProduct ? <ProductVisual product={contextProduct} size={35} compact /> : <Icon name='deal' size={17} />}
            <Text numberOfLines={1} style={[styles.contextText, { color: colors.textPrimary }]}>{contextProduct ? displayListingTitle(contextProduct) : 'Product in this conversation'}</Text>
          </MotionPressable>
        ) : null}
        {conversationReadError && activeConversationId ? (
          <View style={styles.entry}>
            <Text accessibilityLiveRegion="polite" style={[styles.message, { color: colors.danger }]}>This conversation could not load.</Text>
            <View style={styles.wrap}>
              <FollowUp label="Try again" onPress={() => { void selectConversation(activeConversationId, { keepOverlay: sheet, contextProductId: sheetContext?.productId ?? undefined }); }} />
            </View>
          </View>
        ) : null}
        {empty && !sheet ? <Reveal style={styles.personalGreeting}>
          <PickiGreeting />
          {!composerFocused && !draft.trim() && <PickiStarterSuggestions onSelect={(text) => {
            setDraft(text);
            composer.current?.focus();
          }} />}
        </Reveal> : null}
        {empty && sheet && !composerFocused && !draft.trim() && <Reveal style={styles.sheetSuggestions}>
          {(sheetContext?.purchase ? purchaseQuestions : productQuestions).map((question) =>
            <MotionPressable key={question} accessibilityRole="button" accessibilityLabel={question} onPress={() => { void submit(question); }}
              style={[styles.sheetQuestion, { backgroundColor: colors.surfaceMuted }]}>
              <Text style={[styles.message, { color: colors.textPrimary }]}>{question}</Text>
              <Icon name="arrow-up" size={15} color={colors.textSecondary} />
            </MotionPressable>
          )}
        </Reveal>}
        {pickiMessages.map((message, index) => {
          const liveTasks = taskReferences(message).map((task) => tasks.find((item) => item.id === task.id) || task);
          const entry = (
            <ChatEntry
              key={message.id}
              message={message}
              showGuidedActions={messageShowsGuidedActions(message.id, latestPicki?.id)}
              hideProductId={sheet ? pickiProductId : null}
              busy={busy}
              tasked={liveTasks}
              getProduct={getProduct}
              onOpenProduct={openProduct}
              onOpenTask={openTask}
              onTrackProduct={(id, title) => {
                onClose?.();
                openFullChat();
                router.push({ pathname: '/ai', params: { view: 'tasks', module: 'price', productId: id, productName: title, fromChat: '1' } });
              }}
              onOpenAssets={() => {
                onClose?.();
                router.push({ pathname: '/my-stuff', params: { section: 'owned', purchase: message.ownedAssetId } });
              }}
              onReviewPlan={() => {
                onClose?.();
                router.push({ pathname: '/ai', params: {
                  view: 'tasks', module: 'planner', fromChat: '1',
                  ...(message.planId ? { planId: message.planId } : { plannerDraftId: message.id }),
                } });
              }}
              onSave={(id) => {
                if (savedIds.includes(id)) {
                  onClose?.();
                  router.push({ pathname: '/my-stuff', params: { section: 'wishlist' } });
                  return;
                }
                void saveProductToWishlist(id, activeConversationId)
                  .then(acknowledgeAction).catch(() => setSendError('This product could not be saved. Try again.'));
              }}
              onAdd={(id) => {
                if (cartIds.includes(id)) { onClose?.(); router.push('/cart'); return; }
                void addToCart(id, { conversationId: activeConversationId, sourceType: 'chat' })
                  .catch(() => setSendError('This product could not be added to Cart. Try again.'));
              }}
              onConfirmAction={confirmAgentAction}
              onCompareProducts={compareSelection}
              onSaveComparison={activeConversationId ? async (ids) => {
                await agentApi.createComparison(ids, activeConversationId);
                acknowledgeAction();
              } : undefined}
              onAskProduct={(id) => { animateLayout(); stagePickiProducts([id], undefined, scope); composer.current?.focus(); }}
              savedIds={savedIds} cartIds={cartIds}
              onQuickAction={submitQuick}
              onSendMessage={(text) => { void submit(text); }}
              animated={index === pickiMessages.length - 1}
            />
          );
          if (message.id !== latestPicki?.id) return entry;
          return <View key={message.id} onLayout={(event) => {
            const y = event.nativeEvent.layout.y;
            latestReplyLayout.current = { id: message.id, y };
            if (pendingReplyScroll.current === message.id) {
              focusReply(y);
              pendingReplyScroll.current = undefined;
            }
          }}>{entry}</View>;
        })}
        {busy ? (
          <Reveal style={styles.working}>
            <ActivityIndicator color={colors.brand} size="small" />
            <Text accessibilityLiveRegion="polite" style={[styles.meta, { color: colors.textSecondary }]}>
              {conversationHydrating ? 'Opening conversation…' : 'Sending your request…'}
            </Text>
          </Reveal>
        ) : null}
        {quickTakeError ? <Text style={[styles.meta, { color: colors.danger }]}>{quickTakeError}</Text> : null}
        {inlineQuickActions.length ? (
          <View style={styles.wrap}>
            {inlineQuickActions.slice(0, 3).map((action) => (
              <FollowUp key={action} label={actionLabels[action]} disabled={busy} onPress={() => {
                if (action !== 'compare') submitQuick(action);
                else if (cartSelected.length >= 2 && cartSelected.length <= 4) void compareSelection().catch(() => setSendError('The comparison could not load. Try again.'));
                else { onClose?.(); router.push('/cart'); }
              }} />
            ))}
          </View>
        ) : null}
      </ScrollView>

      <View style={[styles.composerDock, { borderColor: colors.border, paddingBottom: composerBottom }, styles.nativeDock]}>
        <View style={[styles.column, styles.composerColumn]}>
          {memoryEvent ? (
            <View style={styles.memory}>
              <Icon name="checkmark-circle-outline" size={17} color={colors.success} />
              <Text style={[styles.meta, { flex: 1, color: colors.textPrimary }]}>{memoryEvent.label}</Text>
              <MotionPressable accessibilityRole="button" style={styles.headerAction} onPress={() => { void forgetShoppingMemory(memoryEvent.id).catch(() => setSendError('The preference could not be removed.')); }}>
                <Text style={[styles.action, { color: colors.brandInk }]}>Undo</Text>
              </MotionPressable>
            </View>
          ) : null}
          {referencesOpen ? <PickiProductPicker selected={referenceIds} ownedReference={ownedReference} allowOwned={!sheetContext?.purchase}
            onToggle={toggleProduct} onOwned={setOwnedReference} onClose={() => setReferencesOpen(false)} /> : null}
          {sendError ? <Text accessibilityLiveRegion="polite" style={[styles.meta, { color: colors.danger }]}>{sendError}</Text> : null}
          <PickiComposer inputRef={composer} text={draft} placeholder={placeholder} focused={composerFocused}
            disabled={busy} canSend={canSend} references={hasReferences ? <>{referenceItems}{ownedChip}</> : undefined}
            referenceCount={catalogReferences.length + Number(Boolean(ownedReference))}
            pickerOpen={referencesOpen} selected={selectedTool} showSkills={!sheet} onText={setDraft}
            onFocus={() => setComposerFocused(true)} onBlur={() => setComposerFocused(false)} onPickReferences={showReferences}
            onSend={() => { void submit(draft, true); }} onSelectSkill={selectSkill} onClearSkill={clearSkill}
            onMoreSkills={() => { Keyboard.dismiss(); acknowledgeAction(); setToolsOpen(true); }} />
        </View>
      </View>
      {!sheet && <PickiToolsSheet open={toolsOpen} selected={selectedToolId} pinned={tools.pinned} preferred={tools.shortcuts} pinsReady={tools.ready}
        onTogglePin={tools.togglePin} onMovePin={tools.movePin} onSelect={selectSkill}
        onClose={() => setToolsOpen(false)} />}
    </KeyboardAvoidingView>
  );
}

function ReferencePhoto({ name, product, remove = false, purchase = false, disabled, onPress }: {
  name: string; product?: Product; remove?: boolean; purchase?: boolean; disabled?: boolean; onPress: () => void;
}) {
  const { colors } = useDesign();
  return <MotionPressable accessibilityRole={remove ? 'button' : 'link'} accessibilityLabel={remove ? `Remove ${purchase ? 'purchase' : 'product'} reference ${name}` : `Open ${name}`}
    disabled={disabled} onPress={onPress} style={[styles.photoTile, { backgroundColor: colors.surfaceRaised, borderColor: colors.border }]}>
    {product ? <ProductVisual product={product} size={39} compact />
      : <Icon name={purchase ? 'cube-outline' : 'image-outline'} size={19} color={colors.brandInk} />}
    {remove && <View style={[styles.photoRemove, { backgroundColor: colors.textStrong }]}
      accessibilityElementsHidden importantForAccessibility="no-hide-descendants">
      <Icon name='close' size={11} color={colors.surfaceRaised} />
    </View>}
  </MotionPressable>;
}

function ChatEntry({
  message, showGuidedActions, hideProductId, busy, tasked, getProduct, onOpenProduct, onOpenTask, onTrackProduct, onOpenAssets, onReviewPlan,
  onSave, onAdd, onConfirmAction, onCompareProducts, onSaveComparison, onAskProduct, savedIds, cartIds, onQuickAction, onSendMessage, animated,
}: {
  message: PickiChatMessage;
  showGuidedActions: boolean;
  hideProductId?: string | null;
  busy: boolean;
  tasked: AgentTask[];
  getProduct: (id: string) => Product | undefined;
  onOpenProduct: (id: string) => void;
  onOpenTask: (id: string) => void;
  onTrackProduct: (id: string, title: string) => void;
  onOpenAssets: () => void;
  onReviewPlan: () => void;
  onSave: (id: string) => void;
  onAdd: (id: string) => void;
  onConfirmAction: ReturnType<typeof usePickMate>['confirmAgentAction'];
  onCompareProducts: (ids: string[]) => Promise<void>;
  onSaveComparison?: (ids: string[]) => Promise<void>;
  onAskProduct: (id: string, title: string) => void;
  savedIds: string[];
  cartIds: string[];
  onQuickAction: (action: 'cheaper' | 'compare' | 'why_this') => void;
  onSendMessage: (text: string) => void;
  animated: boolean;
}) {
  const { colors } = useDesign();
  const [confirming, setConfirming] = useState('');
  const [actionResult, setActionResult] = useState<Record<string, { message: string; ok: boolean }>>({});
  if (message.from === 'you') {
    const references = message.productIds?.filter((id) => id !== hideProductId).map((id) => {
      const product = getProduct(id);
      return <ReferencePhoto key={id} name={product ? displayListingTitle(product) : id} product={product} onPress={() => onOpenProduct(id)} />;
    });
    const content = <>
      <Text style={[styles.message, { color: colors.textStrong }]}>{message.text}</Text>
      {!!references?.length && <ScrollView horizontal showsHorizontalScrollIndicator={false} keyboardShouldPersistTaps="handled"
        style={styles.sentReferenceStrip} contentContainerStyle={styles.sentReferences}>{references}</ScrollView>}
    </>;
    const bubble = [styles.userBubble, { backgroundColor: colors.surfaceMuted }];
    return animated ? <Reveal style={bubble}>{content}</Reveal> : <View style={bubble}>{content}</View>;
  }
  const products = (message.products?.length ? message.products : message.product ? [message.product] : []).filter((product) => product.id !== hideProductId);
  const current = message.structured || { message: message.text };
  const structured = {
    ...current,
    productRefs: current.productRefs?.length || tasked.length
      ? current.productRefs?.filter((product) => product.productId !== hideProductId)
      : products.map((product) => ({ productId: product.id, title: displayListingTitle(product) })),
    keyFacts: current.keyFacts?.length ? current.keyFacts : message.why ? [{ text: message.why }] : [],
    importantDrawbacks: current.comparisonData?.columns?.length || current.importantDrawbacks?.length
      ? current.importantDrawbacks : message.check ? [message.check] : [],
    suggestedActions: showGuidedActions ? current.suggestedActions : [],
    clarificationOptions: showGuidedActions ? current.clarificationOptions : [],
    decisionBrief: showGuidedActions || !current.decisionBrief ? current.decisionBrief : { ...current.decisionBrief, switches: [] },
  };
  const text = pickiDisplayMessage(message.text, current);
  const activity = message.agentActivity?.filter((entry) => entry.status !== 'observed') ?? [];
  const receipt = isTaskReceipt(message);
  const content = (
    <>
      <View accessible accessibilityLabel="Picki"><PickiAvatar tiny /></View>
      {text && !receipt ? <Text style={[styles.message, { color: colors.textStrong }]}>{text}</Text> : null}
      {!!activity.length && <View style={{ gap: 5 }}>
        {activity.slice(0, 5).map((entry) => <MotionPressable key={`${entry.task_id}:${entry.started_at}`} accessibilityRole='link'
          onPress={() => onOpenTask(entry.task_id)} style={[styles.activityEntry, { borderColor: colors.border }]}>
          <View style={styles.personalActivityText}>
            <Text numberOfLines={1} style={[styles.action, { color: colors.textStrong }]}>{entry.title}</Text>
            <Text numberOfLines={1} style={[styles.meta, { color: colors.textSecondary }]}>{dateTime(entry.finished_at || entry.started_at)}</Text>
          </View>
          <Icon name='chevron-forward' size={16} color={colors.textSecondary} />
        </MotionPressable>)}
      </View>}
      {message.planId && <MotionPressable accessibilityRole='link' accessibilityLabel={`View plan, ${message.planName || 'Shopping plan'}`}
        onPress={onReviewPlan} style={[styles.activityEntry, { borderColor: colors.border }]}>
        <View style={styles.personalActivityText}>
          <Text numberOfLines={1} style={[styles.action, { color: colors.textStrong }]}>{message.planName || 'Shopping plan'}</Text>
          <Text style={[styles.meta, { color: colors.textSecondary }]}>{message.planBudgetMinor != null
            ? `${agentMoney(message.planBudgetMinor, message.planCurrency || 'USD')} budget` : ''}</Text>
        </View>
        <Icon name='chevron-forward' size={16} color={colors.textSecondary} />
      </MotionPressable>}
      {message.planDraft && <View style={{ gap: 7 }}>
        <Text style={[styles.action, { color: colors.textStrong }]}>{message.planDraft.name}</Text>
        {message.planDraft.items.length > 0 && <Text style={[styles.meta, { color: colors.textSecondary }]}>
          {message.planDraft.items.slice(0, 3).map((item) => item.name).join(' · ')}
          {message.planDraft.items.length > 3 ? ` · +${message.planDraft.items.length - 3} more` : ''}
        </Text>}
        <FollowUp label="Review shopping plan" onPress={onReviewPlan} />
      </View>}
      <PickiTaskResults tasks={tasked} created={receipt} getProduct={getProduct} onOpen={onOpenTask} />
      {message.ownedAssetId ? <FollowUp label="View purchase" onPress={onOpenAssets} /> : null}
      {hasPickiStructuredExtras(structured) ? (
        <PickiResponseView structured={structured} getProduct={(id) => getProduct(id) || products.find((product) => product.id === id)}
          onQuickAction={onQuickAction} onSendMessage={onSendMessage} onSaveProduct={onSave} onAddProduct={onAdd} onOpenProduct={onOpenProduct}
          onCompareProducts={onCompareProducts} onSaveComparison={onSaveComparison} onAskProduct={onAskProduct}
          onTrackProduct={onTrackProduct}
          savedProductIds={savedIds} cartProductIds={cartIds} busy={busy}
        />
      ) : null}
      {message.proposedActions?.map((action) => (
        <View key={action.id}>
          {actionResult[action.id]?.ok || action.status === 'executed' ? null : (
            <FollowUp disabled={busy || Boolean(confirming)} label={confirming === action.id ? 'Confirming…' : `Confirm: ${action.summary}`}
              onPress={() => {
                setConfirming(action.id);
                void onConfirmAction(action).then((result) => {
                  if (result.ok) acknowledgeAction();
                  setActionResult((previous) => ({ ...previous, [action.id]: result }));
                }).finally(() => setConfirming(''));
              }}
            />
          )}
          {actionResult[action.id] ? <Text accessibilityLiveRegion="polite" style={[styles.meta, { color: actionResult[action.id].ok ? colors.success : colors.danger }]}>{actionResult[action.id].message}</Text> : null}
        </View>
      ))}
    </>
  );
  return animated ? <Reveal style={styles.entry}>{content}</Reveal> : <View style={styles.entry}>{content}</View>;
}

const styles = StyleSheet.create({
  root: { flex: 1, minHeight: 0 },
  column: { alignSelf: 'center', width: '100%', maxWidth: 780 },
  meta: { fontSize: 12, lineHeight: 17 },
  headerAction: { minHeight: 44, flexDirection: 'row', alignItems: 'center', gap: 5, borderRadius: radius.md },
  personalHeader: { minHeight: 50, paddingHorizontal: 10, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  personalName: { fontSize: 19, lineHeight: 24, fontWeight: '800', letterSpacing: -0.45 },
  personalTitle: { position: 'absolute', left: 103, right: 103, alignItems: 'center' },
  personalActions: { flexDirection: 'row', alignItems: 'center' },
  action: { fontSize: 12, lineHeight: 17, fontWeight: '700' },
  icon: { width: 44, height: 44, alignItems: 'center', justifyContent: 'center' },
  thread: { flex: 1, minHeight: 0 },
  threadBody: { paddingHorizontal: 18, paddingVertical: 18, gap: 18 },
  sheetThread: { paddingHorizontal: 16, paddingVertical: 10 },
  sheetSuggestions: { gap: 7, alignItems: 'flex-start' },
  sheetQuestion: { minHeight: 44, alignSelf: 'flex-start', flexDirection: 'row', alignItems: 'center',
    justifyContent: 'space-between', gap: 10, paddingHorizontal: 13, paddingVertical: 8, borderRadius: 13 },
  personalEmptyThread: { flexGrow: 1, justifyContent: 'center', paddingVertical: 12 },
  personalGreeting: { gap: 20 },
  context: { flexDirection: 'row', alignItems: 'center', gap: 7, paddingHorizontal: 11, minHeight: 44, alignSelf: 'flex-start', maxWidth: '100%', borderRadius: radius.md },
  contextText: { flexShrink: 1, fontSize: 12, lineHeight: 17, fontWeight: '600' },
  entry: { gap: 7, alignSelf: 'stretch', minWidth: 0 },
  activityEntry: { flexDirection: 'row', alignItems: 'center', gap: 8, minHeight: 47, borderBottomWidth: StyleSheet.hairlineWidth },
  personalActivityText: { flex: 1, minWidth: 0 },
  message: { fontSize: 15, lineHeight: 23 },
  userBubble: { alignSelf: 'flex-end', maxWidth: '91%', borderRadius: radius.xl, borderBottomRightRadius: 5, paddingHorizontal: 13, paddingVertical: 9 },
  working: { flexDirection: 'row', alignItems: 'center', gap: 8, minHeight: 29 },
  wrap: { flexDirection: 'row', flexWrap: 'wrap', gap: 7 },
  composerDock: { paddingTop: 9, paddingHorizontal: 14, borderTopWidth: StyleSheet.hairlineWidth },
  composerColumn: { gap: 6, paddingHorizontal: 4 },
  memory: { flexDirection: 'row', alignItems: 'center', gap: 7 },
  nativeDock: { borderTopWidth: 0, paddingHorizontal: 10, paddingTop: 4 },
  sentReferenceStrip: { height: 54, flexGrow: 0, flexShrink: 0 },
  sentReferences: { paddingTop: 5, alignItems: 'center', gap: 5 },
  photoTile: { width: 46, height: 46, borderRadius: 11, alignItems: 'center', justifyContent: 'center' },
  photoRemove: { position: 'absolute', top: 1, right: 1, width: 16, height: 16, borderRadius: 8, alignItems: 'center', justifyContent: 'center' },
});
