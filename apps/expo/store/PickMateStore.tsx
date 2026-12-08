import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { acknowledgeAction } from '../components/design/Motion';
import { createEvent } from '../lib/behavior';
import { parseIntent } from '../lib/intent';
import { humanizeProduct, humanizeRecommendationResult } from '../lib/presentation';
import { buildDecisionContext, defaultShoppingDecisionProfile, handleProfileUpdate, updateInferredPreference } from '../lib/profile';
import { copyPersistedData } from '../lib/copyPersistedData';
import { applyServerProfile, inferredToRankingKey, rankingKeyFromClient } from '../lib/shoppingProfile';
import { conversationTitle, pickiMessage, productIdsInMessages, replyFromFind, replyFromProduct, youMessage, type PickiChatMessage } from '../lib/pickiTalk';
import { productTitle } from '../lib/format';
import { askPickiContext, type AskPickiContext } from '../lib/askPicki';
import { blankPickiDraft, type AskPickiDraft } from '../lib/pickiDraft';
import type { PickiComposerDraft, PickiComposerTool } from '../lib/pickiTools';
import { usePickiDraft } from '../lib/usePickiDraft';
import { notificationTaskCreated } from '../lib/notificationIntent';
import { QUICK_ACTION_LABELS, type CartItem, type ComparisonRecord, type LivePickCard, type MemoryEvent, type PickAction, type RelatedChat, type SavedPick, type ShoppingMemory } from '../lib/shoppingTurn';
import type { BrowsingEvent, Product, RecommendationResult, ShoppingDecisionProfile, UserIntent } from '../types';
import { readJson, writeJson } from '../services/storage/storage';
import { PickMateApiClient, type CatalogSearch } from '../services/api/client';
import { DEMO_MODE, preferredDemoConversationId, readDemoConversationSelection, rememberDemoConversationSelection } from '../lib/demo';

const exampleNeed = '';
const PROFILE_KEY = 'pickmate_expo_profile';
const SAVED_KEY = 'pickmate_expo_saved';
const initialIntent = parseIntent('');

type SavedDecision = {
  id: string;
  createdAt: string;
  userNeed: string;
  result: RecommendationResult;
};

export type PickiConversationSummary = {
  id: string;
  title: string;
  updatedAt: string;
  contextProductId?: string | null;
  manualTitle?: boolean;
};

type PickMateStore = {
  agentApi: PickMateApiClient;
  refreshWorkspacePicks: () => Promise<void>;
  products: Product[];
  catalogCount: number | null;
  need: string;
  intent: UserIntent;
  result: RecommendationResult;
  compareIds: string[];
  saved: SavedDecision[];
  events: BrowsingEvent[];
  profile: ShoppingDecisionProfile;
  loadingProducts: boolean;
  runningDecision: boolean;
  conversationHydrating: boolean;
  conversationReadError: boolean;
  error: string | null;
  runRecommendation: (text?: string, candidateIds?: string[], currentProductId?: string, endpoint?: 'recommend' | 'update' | 'compare' | 'decide' | 'price-check' | 'product-question') => Promise<RecommendationResult>;
  reloadProducts: () => Promise<void>;
  openQuickTake: (productId: string | null, originConversationId?: string | null, purchase?: PickiComposerDraft['owned']) => void;
  openPickiFind: (text: string) => void;
  closeQuickTake: () => void;
  followUpQuickTake: (text: string) => Promise<void>;
  sendPickiMessage: (text: string, productIds?: string[], tool?: PickiComposerTool, ownedProductId?: string) => Promise<void>;
  pickiComposer: PickiComposerDraft;
  setPickiComposer: React.Dispatch<React.SetStateAction<PickiComposerDraft>>;
  pickiDraftProductIds: string[];
  pickiDraftReady: boolean;
  pickiSheetContext: AskPickiContext | null;
  pickiSheetDraft: AskPickiDraft;
  setPickiSheetDraft: (key: string, update: (draft: AskPickiDraft) => AskPickiDraft) => void;
  stagePickiProducts: (ids: string[], catalogProducts?: Product[], scope?: string) => void;
  removePickiDraftProducts: (ids: string[], scope?: string) => void;
  pickiOpen: boolean;
  pickiWorkspaceActive: boolean;
  pickiMessages: PickiChatMessage[];
  pickiProductId: string | null;
  quickTakeProductId: string | null;
  quickTakeResult: RecommendationResult | null;
  quickTakeLoading: boolean;
  quickTakeError: string | null;
  decisionStatus: string | null;
  updateNeed: (text: string) => string;
  toggleCompare: (id: string) => void;
  track: (name: BrowsingEvent['name'], productId?: string) => void;
  saveCurrentDecision: () => void;
  confirmInferredPreference: (key: string) => void;
  dismissInferredPreference: (key: string) => void;
  updateConfirmedPreference: (key: string, payload: { weight?: number; value?: unknown }) => void;
  removeConfirmedPreference: (key: string) => void;
  getProduct: (id: string | string[] | undefined) => Product | undefined;
  ensureProduct: (id: string) => Promise<Product | undefined>;
  searchCatalog: (params?: CatalogSearch) => Promise<{ items: Product[]; count: number; total?: number }>;
  catalogBrands: string[];
  resumeDecision: () => void;
  hasResumableDecision: boolean;
  conversations: PickiConversationSummary[];
  activeConversationId: string | null;
  startNewConversation: (contextProductId?: string | null) => Promise<void>;
  renameConversation: (id: string, title: string) => Promise<void>;
  deleteConversation: (id: string) => Promise<void>;
  selectConversation: (id: string, options?: { keepOverlay?: boolean; contextProductId?: string }) => Promise<void>;
  livePick: LivePickCard | null;
  liveAlternatives: LivePickCard[];
  quickActions: Array<'cheaper' | 'different_style' | 'compare' | 'why_this'>;
  changedSinceLastPick: string[];
  memoryEvent: MemoryEvent;
  shoppingMemories: ShoppingMemory[];
  memoryEnabled: boolean;
  savedPicks: SavedPick[];
  sendQuickAction: (action: 'cheaper' | 'different_style' | 'compare' | 'why_this') => Promise<void>;
  promoteAlternative: (productId: string) => Promise<void>;
  saveActivePick: () => Promise<void>;
  forgetShoppingMemory: (id: string) => Promise<void>;
  undoTasteSaved: (ids: string[]) => Promise<void>;
  saveShoppingPreference: (id: string, label: string, category?: string) => Promise<void>;
  confirmShoppingPreference: (id: string) => Promise<void>;
  setShoppingPreferencePriority: (id: string, priority: number) => Promise<void>;
  dismissShoppingPreference: (id: string) => Promise<void>;
  setMemoryEnabled: (enabled: boolean) => Promise<void>;
  saveProductToWishlist: (productId: string, conversationId?: string | null) => Promise<void>;
  removeSavedPick: (productId: string) => Promise<void>;
  cart: CartItem[];
  cartSelected: string[];
  refreshCart: () => Promise<void>;
  addToCart: (productId: string, source: { conversationId?: string | null; sourceType: 'chat' | 'product' }) => Promise<void>;
  cartNotice: { productId: string; already: boolean } | null;
  dismissCartNotice: () => void;
  removeFromCart: (productId: string) => Promise<void>;
  updateCartQuantity: (productId: string, quantity: number) => Promise<void>;
  moveCartItemToWishlist: (productId: string) => Promise<void>;
  toggleCartSelected: (productId: string) => void;
  setCartSelected: (productIds: string[]) => void;
  compareSelection: (productIds?: string[]) => Promise<void>;
  removeSelectedFromCart: () => Promise<void>;
  comparisons: ComparisonRecord[];
  activeComparison: ComparisonRecord | null;
  closeComparison: () => void;
  openComparison: (record: ComparisonRecord) => void;
  keepComparisonPick: () => Promise<void>;
  relatedChats: (productId: string) => Promise<RelatedChat[]>;
  relatedChatsForProducts: (productIds: string[]) => Promise<RelatedChat[]>;
  addTaste: (label: string, category?: string) => Promise<void>;
  openFullChat: () => void;
  setPickiWorkspaceActive: (active: boolean) => void;
  confirmAgentAction: (action: { id: string; type: 'cart_update' | 'preference_update'; payload: Record<string, unknown> }) => Promise<{ ok: boolean; message: string }>;
};

const StoreContext = createContext<PickMateStore | null>(null);

export function PickMateProvider({ children, accountSessionId }: { children: React.ReactNode; accountSessionId?: string }) {
  const [need, setNeed] = useState(exampleNeed);
  const [intent, setIntent] = useState(initialIntent);
  const [events, setEvents] = useState<BrowsingEvent[]>([]);
  const [compareIds, setCompareIds] = useState<string[]>([]);
  const [profile, setProfile] = useState(defaultShoppingDecisionProfile);
  const [saved, setSaved] = useState<SavedDecision[]>([]);
  const [products, setProducts] = useState<Product[]>([]);
  const [productCache, setProductCache] = useState<Record<string, Product>>({});
  const [catalogCount, setCatalogCount] = useState<number | null>(null);
  const [catalogBrands, setCatalogBrands] = useState<string[]>([]);
  const [hasResumableDecision, setHasResumableDecision] = useState(false);
  const [loadingProducts, setLoadingProducts] = useState(true);
  const [runningDecision, setRunningDecision] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [quickTakeProductId, setQuickTakeProductId] = useState<string | null>(null);
  const [quickTakeResult, setQuickTakeResult] = useState<RecommendationResult | null>(null);
  const [quickTakeLoading, setQuickTakeLoading] = useState(false);
  const [quickTakeError, setQuickTakeError] = useState<string | null>(null);
  const [quickTakeToken, setQuickTakeToken] = useState(0);
  const [decisionStatus, setDecisionStatus] = useState<string | null>(null);
  const [pickiOpen, setPickiOpen] = useState(false);
  const [pickiSheetContext, setPickiSheetContext] = useState<AskPickiContext | null>(null);
  const [pickiWorkspaceActive, setPickiWorkspaceActiveState] = useState(false);
  const [pickiMessages, setPickiMessages] = useState<PickiChatMessage[]>([]);
  const [conversations, setConversations] = useState<PickiConversationSummary[]>([]);
  const [activeConversationId, setActiveConversationId] = useState<string | null>(null);
  const activeConversationIdRef = useRef<string | null>(null);
  const conversationLoadTokenRef = useRef(0);
  const shoppingTurnPending = useRef(false);
  const failedShoppingTurn = useRef<{ draft: string; id: string }>();
  const [conversationHydrating, setConversationHydrating] = useState(false);
  const [conversationReadError, setConversationReadError] = useState(false);
  const [livePick, setLivePick] = useState<LivePickCard | null>(null);
  const [liveAlternatives, setLiveAlternatives] = useState<LivePickCard[]>([]);
  const [quickActions, setQuickActions] = useState<Array<'cheaper' | 'different_style' | 'compare' | 'why_this'>>([]);
  const [changedSinceLastPick, setChangedSinceLastPick] = useState<string[]>([]);
  const [memoryEvent, setMemoryEvent] = useState<MemoryEvent>(null);
  const [shoppingMemories, setShoppingMemories] = useState<ShoppingMemory[]>([]);
  const [memoryEnabled, setMemoryEnabledState] = useState(true);
  const [savedPicks, setSavedPicks] = useState<SavedPick[]>([]);
  const [cart, setCart] = useState<CartItem[]>([]);
  const cartVersion = useRef(0);
  const savedPicksVersion = useRef(0);
  const [cartNotice, setCartNotice] = useState<{ productId: string; already: boolean } | null>(null);
  const [cartSelected, setCartSelectedState] = useState<string[]>([]);
  const [comparisons, setComparisons] = useState<ComparisonRecord[]>([]);
  const [activeComparison, setActiveComparison] = useState<ComparisonRecord | null>(null);
  const [pendingProductId, setPendingProductId] = useState<string | null>(null);
  const pickiProductId = quickTakeProductId;
  const api = useMemo(() => new PickMateApiClient(AsyncStorage, undefined, accountSessionId), [accountSessionId]);
  const { composer: pickiComposer, setComposer: setPickiComposer, productIds: pickiDraftProductIds, setProductIds: setPickiDraftProductIds,
    ready: pickiDraftReady, sheets, setSheet: setPickiSheetDraft } = usePickiDraft(api);
  const pickiSheetDraft = (pickiSheetContext && sheets[pickiSheetContext.key]) || blankPickiDraft;
  const context = useMemo(() => buildDecisionContext(intent, events, profile), [events, intent, profile]);

  const [result, setResult] = useState<RecommendationResult>(() => emptyResult(initialIntent));

  const refreshCart = useCallback(async () => {
    const version = ++cartVersion.current;
    const entries = await api.cart();
    if (version !== cartVersion.current) return;
    setCart(entries);
    const present = new Set(entries.map((item) => item.productId));
    setCartSelectedState((selected) => selected.filter((id) => present.has(id)));
  }, [api]);

  const refreshSavedPicks = useCallback(async () => {
    const version = ++savedPicksVersion.current;
    const entries = await api.savedPicks();
    if (version === savedPicksVersion.current) setSavedPicks(entries);
  }, [api]);

  const refreshWorkspacePicks = useCallback(async () => {
    await Promise.all([refreshCart(), refreshSavedPicks()]);
  }, [refreshCart, refreshSavedPicks]);

  function activateConversation(id: string | null) {
    conversationLoadTokenRef.current += 1;
    setConversationHydrating(false);
    setConversationReadError(false);
    activeConversationIdRef.current = id;
    setActiveConversationId(id);
    if (DEMO_MODE) rememberDemoConversationSelection(id);
  }

  useEffect(() => {
    if (!accountSessionId) {
      readJson(PROFILE_KEY, defaultShoppingDecisionProfile).then(setProfile);
      readJson<SavedDecision[]>(SAVED_KEY, []).then((items) => setSaved(items.map(humanizeSavedDecision)));
    }
    void reloadProducts();
    api.savedDecisions().then((items) => setSaved(items.map(humanizeSavedDecision))).catch(() => undefined);
    void refreshWorkspacePicks().catch(() => undefined);
    const startingLoad = conversationLoadTokenRef.current;
    (async () => {
      const [items, memory, nextComparisons, serverProfile] = await Promise.all([
        api.listConversations(),
        api.shoppingMemories(),
        api.comparisons(),
        api.profile(),
      ]);
      setShoppingMemories(memory.items);
      setMemoryEnabledState(memory.memoryEnabled);
      setComparisons(nextComparisons);
      if (serverProfile && typeof serverProfile === 'object') {
        setProfile((current) => persistLocal(applyServerProfile(serverProfile as Record<string, unknown>, current)));
      }
      return items;
    })().then(async (items) => {
      if (!items) return;
      setConversations((current) => [...current, ...items.filter((item) => !current.some((loaded) => loaded.id === item.id))]);
      if (conversationLoadTokenRef.current !== startingLoad) return;
      const initialConversationId = DEMO_MODE
        ? preferredDemoConversationId(items, readDemoConversationSelection())
        : items[0]?.id ?? null;
      if (!initialConversationId) return;
      await selectConversation(initialConversationId);
    }).catch(() => undefined);
  }, [accountSessionId, api, refreshWorkspacePicks]);

  async function reloadProducts() {
    setLoadingProducts(true);
    setError(null);
    try {
      const catalog = await api.catalog();
      if (catalog.catalog !== 'amazon_home_audio' || catalog.schema !== 'ecomagentbench_product_db') {
        setProducts([]);
        setCatalogCount(null);
        throw new Error('The API is not connected to the authorized Amazon Home Audio & Theater catalog.');
      }
      const preview = await api.products({ limit: 8, sort: 'reviews' });
      const items = preview.items.map(humanizeProduct).filter((item) => item.category === 'Home Audio & Theater');
      setCatalogCount(catalog.product_count);
      setCatalogBrands(catalog.brands ?? []);
      setProducts((current) => items.map((item) => mergeCatalogProduct(current.find((product) => product.id === item.id), item)));
      setProductCache((current) => {
        const next = { ...current };
        for (const item of items) next[item.id] = mergeCatalogProduct(current[item.id], item);
        return next;
      });
      if (!items.length) setError('The catalog did not return any available products.');
      try {
        const session = await api.decisionState();
        if (session?.state && typeof session.state === 'object') setHasResumableDecision(true);
      } catch {
        setHasResumableDecision(false);
      }
    } catch (requestError) {
      setProducts([]);
      setCatalogCount(null);
      setError(requestError instanceof Error ? requestError.message : 'The catalog could not be loaded.');
    } finally {
      setLoadingProducts(false);
    }
  }

  async function runRecommendation(
    text = need,
    candidateIds = compareIds.length ? compareIds : undefined,
    currentProductId?: string,
    endpoint?: 'recommend' | 'update' | 'compare' | 'decide' | 'price-check' | 'product-question',
  ) {
    if (!text.trim()) throw new Error('Tell Picki what you are looking for first.');
    const nextIntent = parseIntent(text, intent);
    setNeed(text);
    setIntent(nextIntent);
    setRunningDecision(true);
    setDecisionStatus('Filtering products that meet your requirements…');
    setError(null);
    const action = endpoint
      || (candidateIds?.length && candidateIds.length > 1 ? 'compare' : currentProductId ? 'product-question' : 'recommend');
    try {
      const nextResult = humanizeRecommendationResult(await api.recommend(
        text,
        candidateIds ?? [],
        currentProductId,
        action,
      ));
      setResult(nextResult);
      setHasResumableDecision(true);
      api.saveDecisionState({
        message: text,
        runId: nextResult.id,
        primaryId: nextResult.primaryRecommendation?.product.id,
      }).catch(() => undefined);
      track('decision_generated');
      return nextResult;
    } catch (requestError) {
      const message = requestError instanceof Error ? requestError.message : 'Picki could not complete this analysis right now.';
      setError(message);
      throw requestError;
    } finally {
      setRunningDecision(false);
      setDecisionStatus(null);
    }
  }

  async function ensureActiveConversation() {
    if (activeConversationId) return activeConversationId;
    const product = pendingProductId ? productCache[pendingProductId] || products.find((item) => item.id === pendingProductId) : undefined;
    const title = product ? `Analyze ${productTitle(product)}`.slice(0, 42) : 'New conversation';
    const row = await api.createConversation({ title, state: { messages: [], productId: pendingProductId } });
    const id = row.id;
    activateConversation(row.id);
    if (pickiOpen && pickiSheetContext) {
      setPickiSheetDraft(pickiSheetContext.key, (draft) => ({ ...draft, conversationId: row.id }));
    }
    setConversations((current) => [{ id: row.id, title: row.title, updatedAt: row.updatedAt, contextProductId: pendingProductId }, ...current.filter((item) => item.id !== row.id)]);
    if (pendingProductId) setPendingProductId(null);
    return id;
  }

  function clearBoard() {
    setLivePick(null);
    setLiveAlternatives([]);
    setQuickActions([]);
    setChangedSinceLastPick([]);
    setMemoryEvent(null);
  }

  function restoreBoard(state: Record<string, unknown>) {
    setLivePick(state.livePick && typeof state.livePick === 'object' ? state.livePick as LivePickCard : null);
    setLiveAlternatives(Array.isArray(state.liveAlternatives) ? state.liveAlternatives as LivePickCard[] : []);
    setQuickActions(Array.isArray(state.quickActions) ? state.quickActions as Array<'cheaper' | 'different_style' | 'compare' | 'why_this'> : []);
    setChangedSinceLastPick(Array.isArray(state.changedSinceLastPick) ? state.changedSinceLastPick.map(String) : []);
    setMemoryEvent(null);
  }

  function rememberProducts(cards: Array<LivePickCard | null>) {
    setProductCache((current) => {
      const next = { ...current };
      for (const card of cards) {
        if (card?.product) next[card.product.id] = card.product;
      }
      return next;
    });
  }

  async function hydrateReferencedProducts(messages: PickiChatMessage[]) {
    const missing = productIdsInMessages(messages).filter((id) => !productCache[id]);
    if (!missing.length) return;
    const loaded = await Promise.all(missing.map((id) => api.product(id).catch(() => null)));
    setProductCache((current) => {
      const next = { ...current };
      for (const item of loaded) {
        if (!item?.id) continue;
        next[item.id] = mergeCatalogProduct(current[item.id], humanizeProduct(item));
      }
      return next;
    });
  }

  async function refreshShoppingMemory() {
    const memory = await api.shoppingMemories();
    setShoppingMemories(memory.items);
    setMemoryEnabledState(memory.memoryEnabled);
  }

  async function sendShoppingTurn(input: { message?: string; action?: PickAction; productId?: string; productIds?: string[]; tool?: PickiComposerTool; ownedProductId?: string; echo?: string; conversationId?: string; keepDraftOnError?: boolean }) {
    if (shoppingTurnPending.current) {
      if (input.keepDraftOnError) throw new Error('Picki is already sending a request. Try again in a moment.');
      return;
    }
    shoppingTurnPending.current = true;
    const previousConversationId = activeConversationIdRef.current;
    let conversationId: string | undefined;
    let optimisticMessage: PickiChatMessage | undefined;
    if (!pickiWorkspaceActive) setPickiOpen(true);
    setRunningDecision(true);
    setDecisionStatus('Sending…');
    setError(null);
    setMemoryEvent(null);
    try {
      conversationId = input.conversationId || await ensureActiveConversation();
      const echo = input.echo ?? input.message;
      if (echo?.trim()) {
        const sentMessage = youMessage(echo.trim(), input.productIds);
        optimisticMessage = sentMessage;
        setPickiMessages((current) => [...current, sentMessage]);
      }
      const draft = JSON.stringify([conversationId, input.message, input.action, input.productId, input.productIds, input.tool, input.ownedProductId]);
      const previous = failedShoppingTurn.current;
      const requestId = previous?.draft === draft ? previous.id : optimisticMessage?.id;
      failedShoppingTurn.current = requestId ? { draft, id: requestId } : undefined;
      const turn = await api.pickiTurn({
        conversationId,
        requestId,
        message: input.message ?? '',
        action: input.action ?? 'message',
        productId: input.productId,
        productIds: input.productIds,
        tool: input.tool,
        ownedProductId: input.ownedProductId,
      });
      failedShoppingTurn.current = undefined;
      // The server persists the response to its originating conversation. If
      // the user navigated elsewhere through another entry point while this
      // request was pending, do not leak A's transient UI state into B.
      if (activeConversationIdRef.current !== conversationId) return;
      if (turn.agentDelegation) {
        const { task, tasks, activity, product, asset_id, status, plan_draft, plan_id, plan_name, plan_budget_minor, plan_currency } = turn.agentDelegation;
        if (status === 'created' && (task || tasks?.length)) {
          acknowledgeAction();
          const notificationTask = tasks?.[0] ?? task;
          if (notificationTask) notificationTaskCreated(notificationTask);
        }
        setPickiMessages((current) => [...current, pickiMessage(turn.message, {
          agentTask: task, agentTasks: tasks, agentActivity: activity, product, ownedAssetId: asset_id, planDraft: plan_draft,
          planId: plan_id, planName: plan_name, planBudgetMinor: plan_budget_minor, planCurrency: plan_currency,
          structured: turn.structuredResponse ?? (status === 'clarification' ? { message: turn.message, responseType: 'CLARIFICATION' } : undefined),
          tasteSaved: turn.tasteSaved ?? null,
        })]);
        if (status === 'saved') void refreshWorkspacePicks().catch(() => undefined);
        if (turn.tasteSaved || turn.agentDelegation.memory_updated) void refreshShoppingMemory().catch(() => undefined);
        return;
      }
      setLivePick(turn.activePick);
      setLiveAlternatives(turn.alternatives);
      setQuickActions(turn.quickActions);
      setChangedSinceLastPick(turn.changedSinceLastPick);
      setMemoryEvent(turn.memoryEvent);
      rememberProducts([turn.activePick, ...turn.alternatives]);
      if (input.message?.trim()) setNeed(input.message.trim());
      setHasResumableDecision(Boolean(turn.activePick));
      setPickiMessages((current) => [...current, pickiMessage(turn.message, turn.activePick ? {
        product: turn.activePick.product,
        why: turn.activePick.whyForYou,
        check: turn.activePick.oneCaution,
        structured: turn.structuredResponse ?? null,
        proposedActions: turn.proposedActions ?? [],
        tasteSaved: turn.tasteSaved ?? null,
      } : {
        structured: turn.structuredResponse ?? null,
        proposedActions: turn.proposedActions ?? [],
        tasteSaved: turn.tasteSaved ?? null,
      })]);
      // A list refresh is separate from sending the chat turn.
      if (/\b(save|bookmark)\b|保存|保留.{0,4}清单/i.test(input.message ?? '')) {
        void refreshWorkspacePicks().catch(() => undefined);
      }
      if (turn.tasteSaved || turn.memoryEvent) void refreshShoppingMemory().catch(() => undefined);
    } catch (requestError) {
      const keepDraft = input.keepDraftOnError || !conversationId || Boolean(input.productIds?.length);
      if (!keepDraft) failedShoppingTurn.current = undefined;
      if (activeConversationIdRef.current === (conversationId ?? previousConversationId)) {
        const message = requestError instanceof Error ? requestError.message : 'Picki could not complete this request right now.';
        setError(message);
        if (keepDraft) setPickiMessages((current) => current.filter((item) => item.id !== optimisticMessage?.id));
        else setPickiMessages((current) => [...current, pickiMessage(message)]);
      }
      if (keepDraft) throw requestError;
    } finally {
      shoppingTurnPending.current = false;
      setRunningDecision(false);
      setDecisionStatus(null);
    }
  }

  function openPickiFind(text: string) {
    const value = text.trim();
    if (!value) return;
    setQuickTakeProductId(null);
    void sendShoppingTurn({ message: value }).catch(() => undefined);
  }

  async function startNewConversation(contextProductId: string | null = null) {
    if (runningDecision) return;
    const product = contextProductId ? productCache[contextProductId] || products.find((item) => item.id === contextProductId) : undefined;
    const title = product ? `Analyze ${productTitle(product)}`.slice(0, 42) : 'New conversation';
    const row = await api.createConversation({ title, state: { messages: [], productId: contextProductId } });
    setPickiComposer({ text: '' });
    setPickiDraftProductIds([]);
    activateConversation(row.id);
    setConversations((current) => [{ id: row.id, title: row.title, updatedAt: row.updatedAt, contextProductId }, ...current.filter((item) => item.id !== row.id)]);
    setPendingProductId(null);
    setPickiMessages([]);
    setNeed('');
    setIntent(initialIntent);
    setResult(emptyResult(initialIntent));
    setQuickTakeProductId(contextProductId);
    setQuickTakeResult(null);
    setPickiOpen(false);
    setError(null);
    clearBoard();
  }

  async function renameConversation(id: string, title: string) {
    if (runningDecision) return;
    const normalized = title.trim();
    if (!normalized) return;
    const row = await api.renameConversation(id, normalized);
    setConversations((current) => current.map((item) => item.id === id ? { ...item, title: row.title, updatedAt: row.updatedAt, manualTitle: true } : item));
  }

  async function deleteConversation(id: string) {
    if (runningDecision) return;
    await api.deleteConversation(id);
    for (const [key, draft] of Object.entries(sheets)) {
      if (draft.conversationId === id) setPickiSheetDraft(key, (current) => ({ ...current, conversationId: undefined }));
    }
    const remaining = conversations.filter((item) => item.id !== id);
    setConversations(remaining);
    if (activeConversationId !== id) return;
    if (remaining[0]) {
      await selectConversation(remaining[0].id);
    } else {
      activateConversation(null);
      setPickiMessages([]);
      setNeed('');
      setQuickTakeProductId(null);
      clearBoard();
    }
  }

  async function selectConversation(id: string, options?: { keepOverlay?: boolean; contextProductId?: string }) {
    if (runningDecision) return;
    setPendingProductId(null);
    activateConversation(id);
    setConversationHydrating(true);
    const loadToken = conversationLoadTokenRef.current;
    const isCurrentLoad = () => loadToken === conversationLoadTokenRef.current && activeConversationIdRef.current === id;
    setPickiMessages([]);
    if (options?.keepOverlay) setPickiOpen(true);
    else setPickiOpen(false);
    try {
      const row = await api.getConversation(id);
      if (!isCurrentLoad()) return;
      const state = row.state || {};
      const messages = Array.isArray(state.messages) ? state.messages as PickiChatMessage[] : [];
      setPickiMessages(messages);
      await hydrateReferencedProducts(messages);
      if (!isCurrentLoad()) return;
      setNeed(typeof state.need === 'string' ? state.need : '');
      if (state.result && typeof state.result === 'object') setResult(state.result as RecommendationResult);
      const contextProductId = options?.contextProductId ?? (typeof state.productId === 'string' ? state.productId : null);
      setQuickTakeProductId(contextProductId);
      setConversations((current) => current.map((item) => item.id === id ? { ...item, contextProductId } : item));
      restoreBoard(state);
    } catch {
      if (isCurrentLoad()) {
        setPickiMessages([]);
        setConversationReadError(true);
      }
    } finally {
      if (isCurrentLoad()) setConversationHydrating(false);
    }
  }

  const stagePickiProducts = useCallback((ids: string[], catalogProducts: Product[] = [], scope?: string) => {
    if (catalogProducts.length) {
      setProductCache((current) => {
        const next = { ...current };
        for (const product of catalogProducts) next[product.id] = mergeCatalogProduct(current[product.id], product);
        return next;
      });
    }
    const merge = (current: string[]) => [...new Set([...current, ...ids.filter(Boolean)])];
    if (scope) setPickiSheetDraft(scope, (draft) => ({ ...draft, productIds: merge(draft.productIds) }));
    else setPickiDraftProductIds(merge);
  }, [setPickiDraftProductIds, setPickiSheetDraft]);

  const removePickiDraftProducts = useCallback((ids: string[], scope?: string) => {
    const removing = new Set(ids);
    const remove = (current: string[]) => current.filter((id) => !removing.has(id));
    if (scope) setPickiSheetDraft(scope, (draft) => ({ ...draft, productIds: remove(draft.productIds) }));
    else setPickiDraftProductIds(remove);
  }, [setPickiDraftProductIds, setPickiSheetDraft]);

  function openQuickTake(productId: string | null, originConversationId?: string | null, purchase?: PickiComposerDraft['owned']) {
    const scope = askPickiContext(productId, purchase);
    if (!scope) return;
    const savedConversation = originConversationId ?? sheets[scope.key]?.conversationId ?? null;
    if (pickiSheetContext?.key === scope.key
      && (activeConversationIdRef.current === savedConversation || shoppingTurnPending.current)) {
      setPickiOpen(true);
      return;
    }
    if (shoppingTurnPending.current || runningDecision) return;
    setPickiSheetContext(scope);
    setQuickTakeProductId(scope.productId);
    setPickiOpen(true);
    if (savedConversation) {
      void selectConversation(savedConversation, { keepOverlay: true, contextProductId: scope.productId ?? undefined });
      return;
    }
    activateConversation(null);
    setPendingProductId(scope.productId);
    setPickiMessages([]);
    clearBoard();
    if (scope.productId) track('picki_opened', scope.productId);
  }

  function closeQuickTake() {
    setQuickTakeToken(Date.now());
    setPickiOpen(false);
    setQuickTakeLoading(false);
    setQuickTakeError(null);
  }

  async function sendPickiMessage(text: string, productIds?: string[], tool?: PickiComposerTool, ownedProductId?: string) {
    if (conversationHydrating) throw new Error('Wait for this conversation to load before sending.');
    const value = text.trim();
    if (!value) return;
    await sendShoppingTurn({
      message: value,
      tool,
      ownedProductId,
      keepDraftOnError: true,
      productIds: productIds?.length ? productIds : undefined,
      productId: productIds?.length || ownedProductId ? undefined : quickTakeProductId ?? undefined,
    });
  }

  async function sendQuickAction(action: 'cheaper' | 'different_style' | 'compare' | 'why_this') {
    if (conversationHydrating) return;
    await sendShoppingTurn({ action, echo: QUICK_ACTION_LABELS[action] });
  }

  async function promoteAlternative(productId: string) {
    await sendShoppingTurn({ action: 'promote', productId, echo: 'Make this my top choice' });
  }

  async function saveActivePick() {
    if (!livePick) return;
    await api.savePick(livePick.product.id, activeConversationId, livePick.whyForYou);
    await refreshSavedPicks();
  }

  async function forgetShoppingMemory(id: string) {
    await api.forgetMemory(id);
    setMemoryEvent((current) => current?.id === id ? null : current);
    await refreshShoppingMemory();
  }

  async function saveShoppingPreference(id: string, label: string, category?: string) {
    await api.patchMyTaste(id, { label, normalizedPreference: label, userConfirmed: true, category });
    await refreshShoppingMemory();
  }

  async function confirmShoppingPreference(id: string) {
    await api.patchMyTaste(id, { status: 'active', userConfirmed: true });
    await refreshShoppingMemory();
  }

  async function setShoppingPreferencePriority(id: string, priority: number) {
    await api.patchMyTaste(id, { priority });
    await refreshShoppingMemory();
  }

  async function dismissShoppingPreference(id: string) {
    await api.patchMyTaste(id, { status: 'dismissed', userConfirmed: false });
    await refreshShoppingMemory();
  }

  async function undoTasteSaved(ids: string[]) {
    const unique = [...new Set(ids.filter(Boolean))];
    for (const id of unique) await api.forgetMemory(id);
    setPickiMessages((current) => current.map((message) => (
      message.tasteSaved && unique.some((id) => message.tasteSaved?.ids.includes(id))
        ? { ...message, tasteSaved: null }
        : message
    )));
    await refreshShoppingMemory();
  }

  async function setMemoryEnabled(enabled: boolean) {
    await api.setShoppingMemory(enabled);
    setMemoryEnabledState(enabled);
  }

  async function saveProductToWishlist(productId: string, conversationId: string | null = null) {
    await api.savePick(productId, conversationId, 'Added to favorites');
    await refreshSavedPicks();
  }

  async function removeSavedPick(productId: string) {
    await api.removeSavedPick(productId);
    savedPicksVersion.current++;
    setSavedPicks((current) => current.filter((item) => item.productId !== productId));
  }

  async function addToCart(productId: string, source: { conversationId?: string | null; sourceType: 'chat' | 'product' }) {
    const result = await api.addCartItem(productId, source.sourceType === 'chat' ? source.conversationId ?? null : null, source.sourceType);
    if (!result.saved) throw new Error(result.reason || 'This item could not be added to the cart.');
    if (!result.already) acknowledgeAction();
    await refreshCart();
    setCartNotice({ productId, already: Boolean(result.already) });
  }

  function dismissCartNotice() {
    setCartNotice(null);
  }

  async function removeFromCart(productId: string) {
    await api.removeCartItem(productId);
    clearCartRow(productId);
  }

  function clearCartRow(productId: string) {
    cartVersion.current++;
    setCart((current) => current.filter((item) => item.productId !== productId));
    setCartSelectedState((current) => current.filter((id) => id !== productId));
    setCartNotice((current) => current?.productId === productId ? null : current);
  }

  async function updateCartQuantity(productId: string, quantity: number) {
    const updated = await api.updateCartQuantity(productId, quantity);
    cartVersion.current++;
    setCart((current) => current.map((item) => item.productId === productId ? { ...item, quantity: updated.quantity } : item));
  }

  async function moveCartItemToWishlist(productId: string) {
    const savedPick = await api.moveCartItemToWishlist(productId);
    clearCartRow(productId);
    savedPicksVersion.current++;
    setSavedPicks((current) => current.some((item) => item.productId === productId)
      ? current.map((item) => item.productId === productId ? savedPick : item)
      : [savedPick, ...current]);
  }

  function toggleCartSelected(productId: string) {
    setCartSelectedState((current) => current.includes(productId) ? current.filter((id) => id !== productId) : [...current, productId]);
  }

  function setCartSelected(productIds: string[]) {
    setCartSelectedState(productIds);
  }

  async function compareSelection(productIds = cartSelected) {
    const ids = [...new Set(productIds)];
    if (ids.length < 2 || ids.length > 4) return;
    const record = await api.createComparison(ids);
    setComparisons((current) => [record, ...current.filter((item) => item.id !== record.id)]);
    setActiveComparison(record);
  }

  async function removeSelectedFromCart() {
    for (const productId of cartSelected) await removeFromCart(productId);
  }

  function closeComparison() {
    setActiveComparison(null);
  }

  function openComparison(record: ComparisonRecord) {
    setActiveComparison(record);
  }

  async function keepComparisonPick() {
    const winnerId = activeComparison?.winnerProductId || activeComparison?.explanation?.winnerProductId;
    if (!winnerId) return;
    await api.savePick(winnerId, activeComparison?.conversationId ?? null, activeComparison?.explanation?.headline || activeComparison?.verdict || 'Saved from a comparison');
    await refreshSavedPicks();
    setActiveComparison(null);
  }

  async function relatedChats(productId: string) {
    return api.productConversations(productId);
  }

  async function relatedChatsForProducts(productIds: string[]) {
    return api.relatedConversations(productIds);
  }

  async function addTaste(label: string, category?: string) {
    const result = await api.addTaste(label, category);
    if (!result.saved && !result.id) throw new Error('Could not save this preference.');
    await refreshShoppingMemory();
  }

  function openFullChat() {
    setPickiOpen(false);
  }

  const setPickiWorkspaceActive = useCallback((active: boolean) => {
    setPickiWorkspaceActiveState(active);
    if (active) setPickiOpen(false);
  }, []);

  async function confirmAgentAction(action: { id: string; type: 'cart_update' | 'preference_update'; payload: Record<string, unknown> }) {
    try {
      const result = await api.executeAgentAction({
        proposalId: action.id,
        conversationId: activeConversationId ?? undefined,
      });
      if (result.status !== 'executed') {
        return { ok: false, message: result.reason || 'Picki could not complete that action.' };
      }
      await refreshCart();
      await refreshShoppingMemory();
      return { ok: true, message: action.type === 'cart_update' ? 'Cart updated.' : 'Preference saved.' };
    } catch (requestError) {
      return { ok: false, message: requestError instanceof Error ? requestError.message : 'The action failed. Please try again.' };
    }
  }

  async function followUpQuickTake(text: string) {
    const productId = quickTakeProductId;
    const value = text.trim();
    if (!productId || !value) return;
    const token = quickTakeToken;
    setQuickTakeLoading(true);
    setQuickTakeError(null);
    const prompt = need.trim() ? `${need}. ${value}` : value;
    try {
      const nextResult = humanizeRecommendationResult(await api.recommend(prompt, [productId], productId, 'product-question'));
      const product = products.find((item) => item.id === productId) || productCache[productId] || nextResult.primaryRecommendation?.product;
      if (token === quickTakeToken) {
        setQuickTakeResult(nextResult);
        if (product) setPickiMessages((current) => [...current, replyFromProduct(product, nextResult, need)]);
      }
    } catch (requestError) {
      if (token === quickTakeToken) {
        setQuickTakeError(requestError instanceof Error ? requestError.message : 'Picki could not answer that follow-up right now.');
        setPickiMessages((current) => [...current, pickiMessage(requestError instanceof Error ? requestError.message : 'Picki could not answer that follow-up right now.')]);
      }
    } finally {
      if (token === quickTakeToken) setQuickTakeLoading(false);
    }
  }

  function updateNeed(text: string) {
    const update = handleProfileUpdate(text, context.profileSnapshot);
    const nextProfile = update.changed ? update.profile : profile;
    if (update.changed) persistLocal(nextProfile);
    const nextIntent = parseIntent(text, intent);
    setNeed(text);
    setIntent(nextIntent);
    setRunningDecision(true);
    setDecisionStatus('Re-evaluating with the new condition…');
    api.recommend(text, compareIds, undefined, 'update')
      .then((nextResult) => setResult(humanizeRecommendationResult(nextResult)))
      .catch((requestError) => setError(requestError instanceof Error ? requestError.message : 'This decision could not be updated right now.'))
      .finally(() => {
        setRunningDecision(false);
        setDecisionStatus(null);
      });
    return update.message;
  }

  function toggleCompare(id: string) {
    setCompareIds((current) => {
      const next = current.includes(id) ? current.filter((item) => item !== id) : [...current, id];
      track(current.includes(id) ? 'product_removed_from_compare' : 'product_added_to_compare', id);
      return next;
    });
  }

  function track(name: BrowsingEvent['name'], productId?: string) {
    setEvents((current) => [...current, createEvent(name, productId)]);
    api.event(name, productId).catch(() => undefined);
  }

  function saveCurrentDecision() {
    if (!result.primaryRecommendation) return;
    if (accountSessionId) {
      api.saveDecision(need, result)
        .then((decision) => setSaved((current) => [humanizeSavedDecision(decision), ...current]))
        .catch((error) => setError(error instanceof Error ? error.message : 'Could not save this decision.'));
      return;
    }
    const next = [{ id: `decision-${Date.now()}`, createdAt: new Date().toISOString(), userNeed: need, result: humanizeRecommendationResult(result) }, ...saved];
    setSaved(next);
    writeJson(SAVED_KEY, next);
    api.saveDecision(need, result).catch(() => undefined);
  }

  function confirmInferredPreference(key: string) {
    const next = updateInferredPreference(context.profileSnapshot, key, 'confirmed');
    const rankingKey = inferredToRankingKey(key);
    if (rankingKey) {
      const camel = rankingKey === 'noise_cancellation' ? 'noiseCancellation' : rankingKey === 'price_value' ? 'priceValue' : rankingKey;
      next.longTerm.stablePriorities[camel] = next.longTerm.stablePriorities[camel] ?? 0.78;
      persistLocal(next);
      api.savePreference(rankingKey, { weight: next.longTerm.stablePriorities[camel], source: 'confirmed' }).catch(() => undefined);
    } else {
      persistLocal(next);
      api.savePreference('shopping_style', { value: key === 'comparison_style' ? 'likes_comparing' : 'evidence_moves_to_action', source: 'confirmed' }).catch(() => undefined);
    }
  }

  function dismissInferredPreference(key: string) {
    const next = updateInferredPreference(context.profileSnapshot, key, 'rejected');
    persistLocal(next);
    api.savePreference(key, { value: 'dismissed', source: 'behavior_inferred', scope: 'observed' }).catch(() => undefined);
  }

  function updateConfirmedPreference(key: string, payload: { weight?: number; value?: unknown }) {
    const next = copyPersistedData(profile);
    if (key === 'budget_max' && typeof payload.value === 'number') {
      next.longTerm.usualBudgetRange = { max: payload.value };
    } else if (payload.weight != null) {
      next.longTerm.stablePriorities[key.includes('_') ? key.replace(/_([a-z])/g, (_, letter: string) => letter.toUpperCase()) : key] = payload.weight;
    }
    next.lastUpdatedAt = new Date().toISOString();
    persistLocal(next);
    api.savePreference(rankingKeyFromClient(key), { ...payload, source: 'explicit' }).catch(() => undefined);
  }

  function removeConfirmedPreference(key: string) {
    const next = copyPersistedData(profile);
    if (key === 'budget_max') next.longTerm.usualBudgetRange = undefined;
    delete next.longTerm.stablePriorities[key];
    delete next.longTerm.stablePriorities[key.replace(/_([a-z])/g, (_, letter: string) => letter.toUpperCase())];
    next.longTerm.shoppingStyle = (next.longTerm.shoppingStyle ?? []).filter((item) => item !== key);
    next.lastUpdatedAt = new Date().toISOString();
    persistLocal(next);
    api.deletePreference(rankingKeyFromClient(key)).catch(() => undefined);
  }

  function persistLocal(next: ShoppingDecisionProfile) {
    setProfile(next);
    if (!accountSessionId) writeJson(PROFILE_KEY, next);
    return next;
  }

  function getProduct(id: string | string[] | undefined) {
    const normalized = Array.isArray(id) ? id[0] : id;
    if (!normalized) return undefined;
    return products.find((product) => product.id === normalized) || productCache[normalized];
  }

  const ensureProduct = useCallback(async (id: string) => {
    const existing = products.find((product) => product.id === id) || productCache[id];
    if (existing?.reviews?.length) return existing;
    try {
      const item = humanizeProduct(await api.product(id));
      if (item.category !== 'Home Audio & Theater') return undefined;
      setProductCache((current) => ({ ...current, [id]: mergeCatalogProduct(current[id], item) }));
      setProducts((current) => current.map((product) => (product.id === id ? mergeCatalogProduct(product, item) : product)));
      return item;
    } catch {
      return existing;
    }
  }, [api, productCache, products]);

  const searchCatalog = useCallback(async (params: CatalogSearch = {}) => {
    const page = await api.products(params);
    const items = page.items.map(humanizeProduct).filter((item) => item.category === 'Home Audio & Theater');
    setProductCache((current) => {
      const next = { ...current };
      for (const item of items) next[item.id] = mergeCatalogProduct(current[item.id], item);
      return next;
    });
    return { items, count: page.count, total: page.total };
  }, [api]);

  useEffect(() => {
    if (runningDecision || conversationHydrating || !activeConversationId || !pickiMessages.length) return;
    const activeSummary = conversations.find((item) => item.id === activeConversationId);
    const timer = setTimeout(() => {
      if (activeConversationIdRef.current !== activeConversationId) return;
      const title = activeSummary?.manualTitle ? activeSummary.title : conversationTitle(pickiMessages);
      api.saveConversation(activeConversationId, title, {
        messages: pickiMessages,
        need,
        result,
        productId: quickTakeProductId,
        livePick,
        liveAlternatives,
        quickActions,
        changedSinceLastPick,
      }).then((saved) => {
        if (activeConversationIdRef.current !== activeConversationId) return;
        const row = saved as { title?: string; updatedAt?: string; state?: { manualTitle?: boolean } };
        setConversations((current) => [{ id: activeConversationId, title: row.title || title, updatedAt: row.updatedAt || new Date().toISOString(), contextProductId: quickTakeProductId, manualTitle: row.state?.manualTitle ?? activeSummary?.manualTitle }, ...current.filter((item) => item.id !== activeConversationId)]);
      }).catch(() => undefined);
    }, 450);
    return () => clearTimeout(timer);
  }, [activeConversationId, api, changedSinceLastPick, conversationHydrating, liveAlternatives, livePick, need, pickiMessages, quickActions, quickTakeProductId, result, runningDecision, conversations.find((item) => item.id === activeConversationId)?.manualTitle, conversations.find((item) => item.id === activeConversationId)?.title]);

  function resumeDecision() {
    setPickiOpen(true);
    if (!result.primaryRecommendation && need) {
      void runRecommendation(need).then((nextResult) => {
        setPickiMessages((current) => current.length ? current : [youMessage(need), replyFromFind(nextResult, need)]);
      });
    }
  }

  return (
    <StoreContext.Provider value={{ agentApi: api, refreshWorkspacePicks, products, catalogCount, need, intent, result, compareIds, saved, events, profile, loadingProducts, runningDecision, conversationHydrating, conversationReadError, error, runRecommendation, reloadProducts, openQuickTake, openPickiFind, closeQuickTake, followUpQuickTake, sendPickiMessage, pickiComposer, setPickiComposer, pickiDraftProductIds, pickiDraftReady, pickiSheetContext, pickiSheetDraft, setPickiSheetDraft, stagePickiProducts, removePickiDraftProducts, pickiOpen, pickiWorkspaceActive, pickiMessages, pickiProductId, quickTakeProductId, quickTakeResult, quickTakeLoading, quickTakeError, decisionStatus, updateNeed, toggleCompare, track, saveCurrentDecision, confirmInferredPreference, dismissInferredPreference, updateConfirmedPreference, removeConfirmedPreference, getProduct, ensureProduct, searchCatalog, catalogBrands, resumeDecision, hasResumableDecision, conversations, activeConversationId, startNewConversation, renameConversation, deleteConversation, selectConversation, livePick, liveAlternatives, quickActions, changedSinceLastPick, memoryEvent, shoppingMemories, memoryEnabled, savedPicks, sendQuickAction, promoteAlternative, saveActivePick, forgetShoppingMemory, undoTasteSaved, saveShoppingPreference, confirmShoppingPreference, setShoppingPreferencePriority, dismissShoppingPreference, setMemoryEnabled, saveProductToWishlist, removeSavedPick, cart, cartSelected, refreshCart, addToCart, cartNotice, dismissCartNotice, removeFromCart, updateCartQuantity, moveCartItemToWishlist, toggleCartSelected, setCartSelected, compareSelection, removeSelectedFromCart, comparisons, activeComparison, closeComparison, openComparison, keepComparisonPick, relatedChats, relatedChatsForProducts, addTaste, confirmAgentAction, openFullChat, setPickiWorkspaceActive }}>
      {children}
    </StoreContext.Provider>
  );
}

function emptyResult(parsedIntent: UserIntent): RecommendationResult {
  return {
    id: 'not-started',
    parsedIntent,
    excludedProducts: [],
    primaryRecommendation: null,
    alternatives: [],
    regretGuard: '',
    evidenceSummary: '',
    missingInformation: [],
    dataUpdatedAt: '',
    trace: {
      profileSignalsUsed: [],
      inferredPreferencesUsed: [],
      confirmedPreferencesUsed: [],
      profileChangedRanking: false,
    },
  };
}

export function usePickMate() {
  const value = useContext(StoreContext);
  if (!value) throw new Error('usePickMate must be used inside PickMateProvider');
  return value;
}

function mergeCatalogProduct(existing: Product | undefined, incoming: Product): Product {
  if (!existing) return incoming;
  if ((incoming.reviews?.length ?? 0) > 0 || !(existing.reviews?.length)) return incoming;
  return {
    ...incoming,
    reviews: existing.reviews,
    discussions: existing.discussions.length ? existing.discussions : incoming.discussions,
    questions: existing.questions.length ? existing.questions : incoming.questions,
    videos: existing.videos.length ? existing.videos : incoming.videos,
    priceHistory: incoming.priceHistory.length ? incoming.priceHistory : existing.priceHistory,
    positiveThemes: incoming.positiveThemes.length ? incoming.positiveThemes : existing.positiveThemes,
    negativeThemes: incoming.negativeThemes.length ? incoming.negativeThemes : existing.negativeThemes,
  };
}

function humanizeSavedDecision(item: SavedDecision): SavedDecision {
  return {
    ...item,
    result: humanizeRecommendationResult(item.result),
  };
}
