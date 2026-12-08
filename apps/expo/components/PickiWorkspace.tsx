import { Icon } from './design/Icon';
import { Portal } from '@gorhom/portal';
import { useFocusEffect, useLocalSearchParams } from 'expo-router';
import { useCallback, useEffect, useRef, useState } from 'react';
import { BackHandler, Modal, Platform, ScrollView, StyleSheet, Text, TextInput, View } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import { conversationDisplayTitle, DEMO_MODE, orderDemoConversations } from '../lib/demo';
import { chatExamples } from '../lib/examples';
import { conversationHistorySurface } from '../lib/navigation';
import { usePickMate } from '../store/PickMateStore';
import { radius, useDesign } from '../theme';
import { MotionPressable, Reveal, useMotionLayout } from './design/Motion';
import { PickiConversation } from './PickiConversation';
import { useResponsiveLayout } from './responsive';

export function PickiWorkspace() {
  const layout = useResponsiveLayout();
  const { colors, reduceMotion } = useDesign();
  const animateLayout = useMotionLayout();
  const { q, productId, productName, draftId, tools } = useLocalSearchParams<{ q?: string; productId?: string; productName?: string; draftId?: string; tools?: string }>();
  const {
    conversations, activeConversationId, runningDecision, conversationHydrating, startNewConversation,
    renameConversation, deleteConversation, selectConversation, openPickiFind, setPickiWorkspaceActive, setPickiComposer,
    pickiDraftProductIds, removePickiDraftProducts,
  } = usePickMate();
  const [listOpen, setListOpen] = useState(false);
  const [editingId, setEditingId] = useState<string>();
  const [editingTitle, setEditingTitle] = useState('');
  const [confirmDeleteId, setConfirmDeleteId] = useState<string>();
  const [changing, setChanging] = useState(false);
  const [error, setError] = useState('');
  const mutationPending = useRef(false);
  const visibleChats = DEMO_MODE ? orderDemoConversations(conversations) : conversations;
  const historySurface = conversationHistorySurface(Platform.OS, Platform.OS === 'web' && layout.isDesktop);
  const androidHistoryOpen = Platform.OS === 'android' && listOpen;
  const busy = runningDecision || conversationHydrating || changing;

  useFocusEffect(useCallback(() => {
    setPickiWorkspaceActive(true);
    return () => setPickiWorkspaceActive(false);
  }, [setPickiWorkspaceActive]));

  useEffect(() => {
    if (historySurface !== 'inline' || !listOpen || typeof window === 'undefined') return;
    const onKey = (event: KeyboardEvent) => { if (event.key === 'Escape') setListOpen(false); };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [historySurface, listOpen]);

  useEffect(() => {
    if (!androidHistoryOpen) return;
    const back = BackHandler.addEventListener('hardwareBackPress', () => {
      setListOpen(false);
      return true;
    });
    return () => back.remove();
  }, [androidHistoryOpen]);

  async function change(action: () => Promise<void>, failure: string, after?: () => void) {
    if (mutationPending.current) return;
    mutationPending.current = true;
    setChanging(true);
    setError('');
    try {
      await action();
      animateLayout();
      after?.();
    } catch {
      setError(failure);
    } finally {
      mutationPending.current = false;
      setChanging(false);
    }
  }
  const newChat = () => void change(() => startNewConversation(), 'A new conversation could not start. Try again.', () => setListOpen(false));
  function saveTitle(id: string) {
    if (!editingTitle.trim()) {
      setEditingId(undefined);
      return;
    }
    void change(() => renameConversation(id, editingTitle), 'The title could not be saved. Try again.', () => setEditingId(undefined));
  }

  const conversationRail = (
    <View style={[styles.rail, historySurface === 'rail' ? styles.railDesktop : styles.railMobile,
      { backgroundColor: historySurface === 'rail' ? colors.rail : colors.surfaceRaised, borderColor: colors.border }]}>
      <View style={styles.railHeader}>
        <Text accessibilityRole="header" style={[styles.railTitle, { color: colors.textStrong }]}>Chat History</Text>
        {historySurface !== 'rail' ? (
          <MotionPressable accessibilityLabel="Close conversation history" accessibilityRole="button" onPress={() => setListOpen(false)} style={styles.icon}>
            <Icon name="close" size={22} color={colors.textPrimary} />
          </MotionPressable>
        ) : null}
      </View>
      <MotionPressable accessibilityLabel="New Chat" accessibilityRole="button" disabled={busy}
        accessibilityState={{ disabled: busy }} onPress={newChat} style={[styles.create, { borderColor: colors.borderStrong, opacity: busy ? 0.55 : 1 }]}>
        <Icon name="new-chat" size={17} color={colors.brandInk} />
        <Text style={[styles.createText, { color: colors.brandInk }]}>New Chat</Text>
      </MotionPressable>
      {error ? <Text accessibilityLiveRegion="polite" style={[styles.error, { color: colors.danger }]}>{error}</Text> : null}
      <ScrollView keyboardShouldPersistTaps="handled" style={styles.railList} contentContainerStyle={styles.railListBody}>
        {visibleChats.length ? visibleChats.map((item) => {
          const active = item.id === activeConversationId;
          const displayTitle = conversationDisplayTitle(item);
          const editing = editingId === item.id;
          const confirming = confirmDeleteId === item.id;
          return (
            <View key={item.id} style={[styles.item, active && { backgroundColor: colors.brandSoft }]}>
              {editing ? (
                <TextInput autoFocus value={editingTitle} onChangeText={setEditingTitle} accessibilityLabel="Conversation title"
                  returnKeyType="done" onSubmitEditing={() => saveTitle(item.id)} onBlur={() => saveTitle(item.id)}
                  style={[styles.rename, { color: colors.textPrimary, borderColor: colors.focus, backgroundColor: colors.surfaceRaised }]}
                />
              ) : (
                <MotionPressable accessibilityRole="button" accessibilityState={{ selected: active, disabled: busy }} disabled={busy}
                  onPress={() => {
                    setError('');
                    setListOpen(false);
                    if (!active) {
                      setPickiComposer({ text: '' });
                      removePickiDraftProducts(pickiDraftProductIds);
                    }
                    void selectConversation(item.id);
                  }} style={styles.open}>
                  <Text style={[styles.itemTitle, { color: active ? colors.brandInk : colors.textPrimary }]} numberOfLines={2}>{displayTitle}</Text>
                </MotionPressable>
              )}
              {confirming ? (
                <View style={styles.itemActions}>
                  <MotionPressable accessibilityLabel="Cancel deletion" accessibilityRole="button" onPress={() => setConfirmDeleteId(undefined)} style={styles.smallAction}>
                    <Text style={[styles.actionLabel, { color: colors.textSecondary }]}>Cancel</Text>
                  </MotionPressable>
                  <MotionPressable accessibilityLabel="Delete conversation" accessibilityRole="button" disabled={busy} onPress={() => {
                    void change(() => deleteConversation(item.id), 'The conversation could not be deleted. Try again.', () => setConfirmDeleteId(undefined));
                  }} style={[styles.smallAction, { backgroundColor: colors.dangerSoft }]}>
                    <Text style={[styles.actionLabel, { color: colors.danger }]}>Delete</Text>
                  </MotionPressable>
                </View>
              ) : !editing ? (
                <View style={styles.itemActions}>
                  <MotionPressable accessibilityLabel={`Rename ${displayTitle}`} accessibilityRole="button" disabled={busy}
                    onPress={() => { setEditingId(item.id); setEditingTitle(displayTitle); }}
                    style={styles.railIcon}>
                    <Icon name="pencil-outline" size={14} color={colors.textSecondary} />
                  </MotionPressable>
                  <MotionPressable accessibilityLabel={`Delete ${displayTitle}`} accessibilityRole="button" disabled={busy}
                    onPress={() => setConfirmDeleteId(item.id)} style={styles.railIcon}>
                    <Icon name="trash-outline" size={14} color={colors.textSecondary} />
                  </MotionPressable>
                </View>
              ) : null}
            </View>
          );
        }) : (
          <>
            <Text style={[styles.error, { color: colors.textSecondary }]}>No conversations yet.</Text>
            {chatExamples.map((item) => (
              <MotionPressable accessibilityRole="button" disabled={busy} key={item.prompt} onPress={() => {
                setListOpen(false);
                if (Platform.OS === 'web') openPickiFind(item.prompt);
                else setPickiComposer((previous) => ({ ...previous, text: item.prompt }));
              }} style={styles.open}>
                <Text style={[styles.itemTitle, { color: colors.textPrimary }]}>{item.label}</Text>
              </MotionPressable>
            ))}
          </>
        )}
      </ScrollView>
    </View>
  );

  const historyContent = (
    <SafeAreaView accessibilityViewIsModal edges={['top', 'bottom', 'left', 'right']} style={[styles.root, { backgroundColor: colors.surfaceRaised }]}>
      {conversationRail}
    </SafeAreaView>
  );

  return (
    <View style={[styles.root, layout.isDesktop && styles.desktop, { backgroundColor: colors.background }]}>
      {historySurface === 'rail' && conversationRail}
      {historySurface === 'inline' && listOpen && <Reveal style={[styles.inlineHistory, { backgroundColor: colors.surfaceRaised }]}>{conversationRail}</Reveal>}
      {androidHistoryOpen && (
        <Portal hostName='android-browse-sheets'>
          <View style={styles.androidHistory}>{historyContent}</View>
        </Portal>
      )}
      {historySurface === 'modal' && Platform.OS !== 'android' && (
        <Modal visible={listOpen} animationType={reduceMotion ? 'none' : 'slide'} presentationStyle="fullScreen" onRequestClose={() => setListOpen(false)}>
          {historyContent}
        </Modal>
      )}
      <View style={styles.main} importantForAccessibility={androidHistoryOpen ? 'no-hide-descendants' : 'auto'}>
        {!!error && !listOpen && <Text accessibilityRole='alert' style={[styles.error, { color: colors.danger }]}>{error}</Text>}
        <PickiConversation
          embedded initialDraft={q} initialDraftId={draftId} initialProductId={productId} initialProductName={productName}
          initialTools={tools === '1'} onNewChat={newChat}
          onOpenChats={historySurface === 'rail' ? undefined : () => setListOpen((value) => !value)}
        />
      </View>
    </View>
  );
}

const styles = StyleSheet.create({
  root: { flex: 1, minHeight: 0 },
  desktop: { flexDirection: 'row' },
  inlineHistory: { ...StyleSheet.absoluteFillObject, zIndex: 40 },
  androidHistory: { ...StyleSheet.absoluteFillObject, zIndex: 3000, elevation: 3000 },
  rail: { minHeight: 0, paddingTop: 18, paddingHorizontal: 11, gap: 10 },
  railDesktop: { width: 222, borderRightWidth: StyleSheet.hairlineWidth },
  railMobile: { flex: 1, paddingHorizontal: 16 },
  railHeader: { minHeight: 44, paddingHorizontal: 6, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8 },
  railTitle: { fontSize: 15, lineHeight: 20, fontWeight: '700', letterSpacing: -0.15 },
  railList: { flex: 1 },
  railListBody: { paddingBottom: 14 },
  create: { flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: 7, minHeight: 44, borderWidth: StyleSheet.hairlineWidth, borderRadius: radius.md },
  createText: { fontSize: 13, lineHeight: 18, fontWeight: '700' },
  item: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', minHeight: 44, borderRadius: radius.md, marginBottom: 3 },
  open: { flex: 1, minWidth: 66, minHeight: 44, justifyContent: 'center', paddingHorizontal: 7 },
  itemTitle: { fontSize: 12, lineHeight: 17, fontWeight: '600' },
  itemActions: { flexDirection: 'row', alignItems: 'center' },
  icon: { width: 44, height: 44, alignItems: 'center', justifyContent: 'center' },
  railIcon: { minWidth: 37, height: 44, alignItems: 'center', justifyContent: 'center' },
  smallAction: { minHeight: 44, paddingHorizontal: 6, alignItems: 'center', justifyContent: 'center', borderRadius: radius.md },
  actionLabel: { fontSize: 11, fontWeight: '700', lineHeight: 16 },
  rename: { flex: 1, minHeight: 44, minWidth: 50, paddingHorizontal: 8, borderRadius: radius.md, borderWidth: 1, fontSize: 13 },
  error: { paddingHorizontal: 7, fontSize: 12, lineHeight: 17 },
  main: { flex: 1, minHeight: 0, minWidth: 0, overflow: 'hidden' },
});
