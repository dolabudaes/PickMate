import Constants from 'expo-constants';
import * as SecureStore from 'expo-secure-store';
import { Platform } from 'react-native';
import type { CartItem, ComparisonRecord, LivePickCard, MemoryEvent, PickAction, PickiClarificationOption, PickiComparisonData, PickiDetailSection, PickiProductRef, PickTurnResult, ProposedShoppingAction, RelatedChat, SavedPick, ShoppingMemory, StructuredPickiResponse, SuggestedPickiAction } from '../../lib/shoppingTurn';
import type { Product, RecommendationEvidence, RecommendationProduct, RecommendationResult, SavedDecision, UserIntent } from '../../types';
import { DEMO_MODE, DEMO_SESSION_ID } from '../../lib/demo';
import { parseIntent } from '../../lib/intent';
import { humanizeProduct } from '../../lib/presentation';
import { mapPersistedConversationState } from '../../lib/conversationHistory';
import type { AgentDelegation, AgentHome, AgentTask, AgentTaskDetail, AgentTaskInput, AgentTaskPatch } from '../../lib/agentWorkspace';
import type { PickiComposerTool } from '../../lib/pickiTools';
import { notificationTaskCreated } from '../../lib/notificationIntent';
import type {
  MerchantCase, MerchantCaseAuthorizationInput, MerchantCaseDetail, MerchantCaseInput, MerchantCasePreview,
  MerchantCaseStatusInput, MerchantCaseUpdate,
} from '../../lib/merchantCases';
import type { OrderImportConfirmInput, OrderImportPreview, OrderImportResult } from '../../lib/orderImport';
import type { OwnedProduct, OwnedProductInput, OwnedProductSettings } from '../../lib/ownedProducts';
import type { ShoppingSuggestion, ShoppingSuggestionSettings } from '../../lib/shoppingSuggestions';
import type {
  ShoppingPlan, ShoppingPlanDelegated, ShoppingPlanDelegation, ShoppingPlanDraft,
  ShoppingPlanEvent, ShoppingPlanFields, ShoppingPlanItemInput, ShoppingPlanSummary,
} from '../../lib/shoppingPlanner';

export const ACCOUNT_MODE = process.env.EXPO_PUBLIC_ACCOUNT_MODE === 'true';
const nativeAccountMode = ACCOUNT_MODE && Platform.OS !== 'web';
export const API_BASE_URL = resolveApiBaseUrl();
const nativeTokenKey = `pickmate.account.${API_BASE_URL.replace(/[^a-zA-Z0-9_.-]/g, '_')}`;

function resolveApiBaseUrl() {
  if (ACCOUNT_MODE && Platform.OS === 'web') return '/api';
  const configured = process.env.EXPO_PUBLIC_API_URL || 'http://127.0.0.1:8011';
  if (nativeAccountMode) return configured.replace(/\/+$/, '');
  const lanHost = lanHostFromExpo();
  if (lanHost && /127\.0\.0\.1|localhost/.test(configured)) {
    return configured.replace(/127\.0\.0\.1|localhost/, lanHost);
  }
  if (Platform.OS === 'web' && typeof window !== 'undefined') {
    const host = window.location.hostname;
    if (host && host !== 'localhost' && host !== '127.0.0.1') {
      return `http://${host}:8011`;
    }
  }
  return configured;
}

function lanHostFromExpo() {
  const constants = Constants as Record<string, any>;
  const candidates = [
    constants.expoGoConfig?.debuggerHost,
    constants.expoConfig?.hostUri,
    constants.manifest?.debuggerHost,
    constants.manifest2?.extra?.expoClient?.hostUri,
  ];
  for (const candidate of candidates) {
    if (!candidate) continue;
    const host = String(candidate).split(':')[0];
    if (host && host !== 'localhost' && host !== '127.0.0.1') return host;
  }
  return null;
}
const SESSION_KEY = 'pickmate_session_id';

type StorageLike = {
  getItem(key: string): Promise<string | null>;
  setItem(key: string, value: string): Promise<void>;
};

export class ApiError extends Error {
  constructor(readonly status: number, message: string) {
    super(message);
  }
}

export type RecentlyViewedProduct = { product: Product; viewedAt: string };
export type NotificationSettings = { show_unread_update_badges: boolean };
export type ReviewSort = 'newest' | 'oldest' | 'helpful';
export type ArchivedReview = {
  id: string;
  title: string;
  text: string;
  rating: number | null;
  verified_purchase: boolean;
  helpful_count: number;
  created_at: string;
};
export type ReviewPage = {
  items: ArchivedReview[];
  evidence?: { positive: ArchivedReview[]; critical: ArchivedReview[] };
  stars: Record<number, number>;
  archived_count: number;
  rating_count: number;
  average_rating: number | null;
  offset: number;
  limit: number;
  total: number;
};

export type CatalogSearch = {
  q?: string;
  category?: string;
  brand?: string;
  minPrice?: number | null;
  maxPrice?: number | null;
  minRating?: number | null;
  specKey?: string;
  specValue?: string;
  sort?: string;
  limit?: number;
  offset?: number;
};

export type CatalogCategory = {
  value: string;
  label: string;
  count: number;
  path: string[];
};

export class PickMateApiClient {
  private pendingSession: Promise<string> | undefined;
  private readonly reviewPages = new Map<string, Promise<ReviewPage>>();

  constructor(
    private readonly storage: StorageLike,
    private readonly baseUrl = API_BASE_URL,
    private readonly accountSessionId?: string,
  ) {}

  async request<T>(path: string, options: RequestInit = {}): Promise<T> {
    const headers = new Headers(options.headers);
    const nativeSession = nativeAccountMode && this.baseUrl === API_BASE_URL;
    if (nativeSession) {
      const localDebug = __DEV__ && /^http:\/\/(127\.0\.0\.1|localhost|10\.0\.2\.2)(:\d+)?(?:\/|$)/.test(this.baseUrl);
      if (!this.baseUrl.startsWith('https://') && !localDebug) throw new Error('PickMate accounts require an HTTPS server.');
      headers.set('X-PickMate-Client', 'native');
      const token = await SecureStore.getItemAsync(nativeTokenKey);
      if (token) headers.set('Authorization', `Bearer ${token}`);
    }
    if (options.body != null && !headers.has('content-type')) headers.set('content-type', 'application/json');
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 45000);
    try {
      const response = await fetch(`${this.baseUrl}${path}`, { ...options, ...(nativeSession ? { credentials: 'omit' as const } : {}), headers, signal: controller.signal });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) {
        if (this.accountSessionId && Platform.OS === 'web' && typeof window !== 'undefined' && (
          response.status === 401 || data.detail === 'This workspace belongs to another account.'
        )) {
          window.dispatchEvent(new Event('pickmate:account-changed'));
        }
        throw new ApiError(response.status, typeof data.detail === 'string' ? data.detail : `PickMate request failed (${response.status})`);
      }
      if (nativeSession && path.startsWith('/auth/')) {
        if (typeof data.access_token === 'string') {
          await SecureStore.setItemAsync(nativeTokenKey, data.access_token, { keychainAccessible: SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY });
          delete data.access_token;
        } else if (path === '/auth/logout') {
          await SecureStore.deleteItemAsync(nativeTokenKey);
        }
      }
      return data as T;
    } catch (error) {
      if (error instanceof Error && error.name === 'AbortError') throw new Error('The request timed out. Please try again.');
      throw error;
    } finally {
      clearTimeout(timeout);
    }
  }

  async sessionId() {
    if (this.accountSessionId) return this.accountSessionId;
    if (ACCOUNT_MODE) throw new Error('Please sign in.');
    if (DEMO_MODE) {
      await this.storage.setItem(SESSION_KEY, DEMO_SESSION_ID);
      return DEMO_SESSION_ID;
    }
    this.pendingSession ??= this.loadDevelopmentSession().finally(() => { this.pendingSession = undefined; });
    return this.pendingSession;
  }

  private async loadDevelopmentSession() {
    const existing = await this.storage.getItem(SESSION_KEY);
    if (existing && existing !== DEMO_SESSION_ID) return existing;
    const created = await this.request<{ session_id: string }>('/sessions', { method: 'POST' });
    await this.storage.setItem(SESSION_KEY, created.session_id);
    return created.session_id;
  }

  private async workspaceGet<T>(path: string, method = 'GET') {
    const sessionId = encodeURIComponent(await this.sessionId());
    return this.request<T>(`/agent/${path}?session_id=${sessionId}`, { method });
  }

  private async workspaceWrite<T>(path: string, method: 'POST' | 'PATCH', input: object) {
    const session_id = await this.sessionId();
    return this.request<T>(`/agent/${path}`, { method, body: JSON.stringify({ ...input, session_id }) });
  }

  agentHome() {
    return this.workspaceGet<AgentHome>('home');
  }

  agentTasks() {
    return this.workspaceGet<AgentTask[]>('tasks');
  }

  agentTask(id: string) {
    return this.workspaceGet<AgentTaskDetail>(`tasks/${encodeURIComponent(id)}`);
  }

  async createAgentTask(input: AgentTaskInput) {
    const task = await this.workspaceWrite<AgentTask>('tasks', 'POST', input);
    notificationTaskCreated(task);
    return task;
  }

  pushAvailability() {
    return this.workspaceGet<{ available: boolean }>('push');
  }

  async registerPushDevice(token: string) {
    const session_id = await this.sessionId();
    return this.request<void>('/agent/push', { method: 'PUT', body: JSON.stringify({ session_id, token }) });
  }

  unregisterPushDevice() {
    return this.workspaceGet<void>('push', 'DELETE');
  }

  updateAgentTask(id: string, input: AgentTaskPatch) {
    return this.workspaceWrite<AgentTask>(`tasks/${encodeURIComponent(id)}`, 'PATCH', input);
  }

  deleteAgentTask(id: string) {
    return this.workspaceGet<void>(`tasks/${encodeURIComponent(id)}`, 'DELETE');
  }

  readAgentNotification(id: string) {
    return this.workspaceWrite<void>(`notifications/${encodeURIComponent(id)}`, 'PATCH', {});
  }

  delegateShopping(input: { message: string; product_id?: string; conversation_id?: string }) {
    return this.workspaceWrite<AgentDelegation>('delegate', 'POST', input);
  }

  private async plannerRequest<T>(path = '', method = 'GET', input?: object): Promise<T> {
    const session_id = await this.sessionId();
    const base = `/shopping-plans${path}`;
    if (input) return this.request<T>(base, { method, body: JSON.stringify({ ...input, session_id }) });
    return this.request<T>(`${base}?session_id=${encodeURIComponent(session_id)}`, { method });
  }

  shoppingPlans() {
    return this.plannerRequest<ShoppingPlanSummary[]>();
  }

  shoppingPlanActivity() {
    return this.plannerRequest<ShoppingPlanEvent[]>('/activity');
  }

  shoppingPlan(planId: string) {
    return this.plannerRequest<ShoppingPlan>(`/${encodeURIComponent(planId)}`);
  }

  draftShoppingPlan(goal: string) {
    return this.plannerRequest<ShoppingPlanDraft>('/draft', 'POST', { goal });
  }

  createShoppingPlan(input: ShoppingPlanDraft) {
    return this.plannerRequest<ShoppingPlan>('', 'POST', input);
  }

  updateShoppingPlan(planId: string, input: ShoppingPlanFields) {
    return this.plannerRequest<ShoppingPlan>(`/${encodeURIComponent(planId)}`, 'PATCH', input);
  }

  deleteShoppingPlan(planId: string) {
    return this.plannerRequest<void>(`/${encodeURIComponent(planId)}`, 'DELETE');
  }

  addShoppingPlanItem(planId: string, input: ShoppingPlanItemInput) {
    return this.plannerRequest<ShoppingPlan>(`/${encodeURIComponent(planId)}/items`, 'POST', input);
  }

  updateShoppingPlanItem(planId: string, itemId: string, input: Partial<ShoppingPlanItemInput> & { purchased?: boolean }) {
    return this.plannerRequest<ShoppingPlan>(`/${encodeURIComponent(planId)}/items/${encodeURIComponent(itemId)}`, 'PATCH', input);
  }

  deleteShoppingPlanItem(planId: string, itemId: string) {
    return this.plannerRequest<ShoppingPlan>(`/${encodeURIComponent(planId)}/items/${encodeURIComponent(itemId)}`, 'DELETE');
  }

  reorderShoppingPlanItems(planId: string, itemIds: string[]) {
    return this.plannerRequest<ShoppingPlan>(`/${encodeURIComponent(planId)}/order`, 'PATCH', { item_ids: itemIds });
  }

  delegateShoppingPlanItem(planId: string, itemId: string, input: ShoppingPlanDelegation) {
    return this.plannerRequest<ShoppingPlanDelegated>(
      `/${encodeURIComponent(planId)}/items/${encodeURIComponent(itemId)}/delegate`, 'POST', input,
    );
  }

  listOwnedProducts() {
    return this.workspaceGet<OwnedProduct[]>('assets');
  }

  createOwnedProduct(input: OwnedProductInput) {
    return this.workspaceWrite<OwnedProduct>('assets', 'POST', input);
  }

  updateOwnedProduct(id: string, input: Partial<OwnedProductInput>) {
    return this.workspaceWrite<OwnedProduct>(`assets/${encodeURIComponent(id)}`, 'PATCH', input);
  }

  deleteOwnedProduct(id: string) {
    return this.workspaceGet<void>(`assets/${encodeURIComponent(id)}`, 'DELETE');
  }

  getOwnedProductSettings() {
    return this.workspaceGet<OwnedProductSettings>('asset-settings');
  }

  updateOwnedProductSettings(enabled: boolean) {
    return this.workspaceWrite<OwnedProductSettings>('asset-settings', 'PATCH', { use_owned_products: enabled });
  }

  shoppingSuggestions() {
    return this.workspaceGet<ShoppingSuggestion[]>('shopping-suggestions');
  }

  previewOrderImport(email: Blob) {
    return this.request<OrderImportPreview>('/agent/order-imports/preview', {
      method: 'POST', headers: { 'content-type': 'application/octet-stream' }, body: email,
    });
  }

  confirmOrderImport(input: OrderImportConfirmInput) {
    return this.request<OrderImportResult>('/agent/order-imports/confirm', { method: 'POST', body: JSON.stringify(input) });
  }

  listMerchantCases() {
    return this.workspaceGet<MerchantCase[]>('merchant-cases');
  }

  merchantCase(id: string) {
    return this.workspaceGet<MerchantCaseDetail>(`merchant-cases/${encodeURIComponent(id)}`);
  }

  createMerchantCase(scope: MerchantCaseInput) {
    return this.workspaceWrite<MerchantCaseDetail>('merchant-cases', 'POST', scope);
  }

  updateMerchantCase(id: string, input: MerchantCaseUpdate) {
    return this.workspaceWrite<MerchantCaseDetail>(`merchant-cases/${encodeURIComponent(id)}`, 'PATCH', input);
  }

  previewMerchantCase(id: string) {
    return this.workspaceGet<MerchantCasePreview>(`merchant-cases/${encodeURIComponent(id)}/preview`);
  }

  authorizeMerchantCase(id: string, input: MerchantCaseAuthorizationInput) {
    return this.workspaceWrite<MerchantCaseDetail>(`merchant-cases/${encodeURIComponent(id)}/authorize`, 'POST', input);
  }

  revokeMerchantCase(id: string, revision: number) {
    return this.workspaceWrite<MerchantCaseDetail>(`merchant-cases/${encodeURIComponent(id)}/revoke`, 'POST', { revision });
  }

  dispatchMerchantCase(id: string, revision: number) {
    return this.workspaceWrite<MerchantCaseDetail>(`merchant-cases/${encodeURIComponent(id)}/dispatch`, 'POST', { revision });
  }

  recordMerchantCaseStatus(id: string, input: MerchantCaseStatusInput) {
    return this.workspaceWrite<MerchantCaseDetail>(`merchant-cases/${encodeURIComponent(id)}/status`, 'POST', input);
  }

  dismissShoppingSuggestion(id: string) {
    return this.workspaceGet<void>(`shopping-suggestions/${encodeURIComponent(id)}`, 'DELETE');
  }

  getShoppingSuggestionSettings() {
    return this.workspaceGet<ShoppingSuggestionSettings>('suggestion-settings');
  }

  updateShoppingSuggestionSettings(enabled: boolean) {
    return this.workspaceWrite<ShoppingSuggestionSettings>('suggestion-settings', 'PATCH', { enabled });
  }

  async demoStatus() {
    return this.request<{ demo_version: string; session_id: string; conversations: Array<{ id: string; title: string }>; cart_ids: string[] }>('/demo/status');
  }

  async resetDemo() {
    return this.request<Record<string, unknown>>('/demo/reset', { method: 'POST' });
  }

  async catalog() {
    return this.request<{
      catalog: string;
      product_count: number;
      priced_count?: number;
      currency?: string;
      categories: string[];
      brands?: string[];
      taxonomy?: CatalogCategory[];
      product_types?: string[];
      specification_keys?: string[];
      schema: string;
    }>('/catalog');
  }

  async products(params: CatalogSearch = {}) {
    const query = new URLSearchParams();
    if (params.q) query.set('q', params.q);
    if (params.category && params.category !== 'All') query.set('category', params.category);
    if (params.brand && params.brand !== 'All') query.set('brand', params.brand);
    if (params.minPrice != null) query.set('min_price', String(params.minPrice));
    if (params.maxPrice != null) query.set('max_price', String(params.maxPrice));
    if (params.minRating != null) query.set('min_rating', String(params.minRating));
    if (params.specKey) query.set('spec_key', params.specKey);
    if (params.specKey && params.specValue) query.set('spec_value', params.specValue);
    if (params.sort) query.set('sort', params.sort);
    query.set('limit', String(params.limit ?? 24));
    query.set('offset', String(params.offset ?? 0));
    return this.request<{ items: Product[]; count: number; total?: number; limit: number; offset: number }>(`/products?${query.toString()}`);
  }

  async decisionState() {
    const session_id = await this.sessionId();
    return this.request<{ state: Record<string, unknown> }>(`/sessions/${session_id}/decision-state`);
  }

  async saveDecisionState(state: Record<string, unknown>) {
    const session_id = await this.sessionId();
    return this.request(`/sessions/${session_id}/decision-state`, { method: 'PUT', body: JSON.stringify(state) });
  }

  async listConversations() {
    const session_id = await this.sessionId();
    return this.request<Array<{ id: string; title: string; createdAt: string; updatedAt: string; manualTitle?: boolean }>>(`/sessions/${session_id}/conversations`);
  }

  async createConversation(input: { title?: string; state?: Record<string, unknown> } = {}) {
    const session_id = await this.sessionId();
    const row = await this.request<{ id: string; title: string; createdAt: string; updatedAt: string; state: Record<string, unknown> }>(`/sessions/${session_id}/conversations`, {
      method: 'POST',
      body: JSON.stringify({ title: input.title ?? 'New conversation', state: input.state ?? {} }),
    });
    return { ...row, state: mapPersistedConversationState(row.state || {}) };
  }

  async renameConversation(id: string, title: string) {
    const session_id = await this.sessionId();
    return this.request<{ id: string; title: string; createdAt: string; updatedAt: string; state?: Record<string, unknown> }>(`/sessions/${session_id}/conversations/${id}`, {
      method: 'PATCH',
      body: JSON.stringify({ title }),
    });
  }

  async deleteConversation(id: string) {
    const session_id = await this.sessionId();
    return this.request<{ deleted: boolean; id: string }>(`/sessions/${session_id}/conversations/${id}`, { method: 'DELETE' });
  }

  async getConversation(id: string) {
    const session_id = await this.sessionId();
    const row = await this.request<{ id: string; title: string; createdAt: string; updatedAt: string; state: Record<string, unknown> }>(`/sessions/${session_id}/conversations/${id}`);
    return { ...row, state: mapPersistedConversationState(row.state || {}) };
  }

  async saveConversation(id: string, title: string, state: Record<string, unknown>) {
    const session_id = await this.sessionId();
    return this.request(`/sessions/${session_id}/conversations/${id}`, {
      method: 'PUT',
      body: JSON.stringify({ title, state }),
    });
  }

  async product(id: string) {
    return this.request<Product>(`/products/${encodeURIComponent(id)}`);
  }

  productReviews(id: string, stars: number | null, sort: ReviewSort, offset: number) {
    const query = new URLSearchParams({ sort, offset: String(offset), limit: '6' });
    if (stars !== null) query.set('stars', String(stars));
    const path = `/products/${encodeURIComponent(id)}/reviews?${query}`;
    const cached = this.reviewPages.get(path);
    if (cached) return cached;
    const pending = this.request<ReviewPage>(path).catch((error) => {
      if (this.reviewPages.get(path) === pending) this.reviewPages.delete(path);
      throw error;
    });
    this.reviewPages.set(path, pending);
    if (this.reviewPages.size > 24) {
      const oldest = this.reviewPages.keys().next().value;
      if (oldest !== undefined) this.reviewPages.delete(oldest);
    }
    return pending;
  }

  async event(name: string, productId?: string) {
    const session_id = await this.sessionId();
    return this.request('/events', { method: 'POST', body: JSON.stringify({ session_id, name, product_id: productId }) });
  }

  async recentlyViewed(limit = 12) {
    const sessionId = encodeURIComponent(await this.sessionId());
    const items = await this.request<RecentlyViewedProduct[]>(`/events/recently-viewed?session_id=${sessionId}&limit=${limit}`);
    return items.map(({ product, viewedAt }) => ({ product: humanizeProduct(product), viewedAt }));
  }

  async getNotificationSettings() {
    const sessionId = encodeURIComponent(await this.sessionId());
    return this.request<NotificationSettings>(`/profile/notification-settings?session_id=${sessionId}`);
  }

  async updateNotificationSettings(showUnreadBadges: boolean) {
    const session_id = await this.sessionId();
    return this.request<NotificationSettings>('/profile/notification-settings', {
      method: 'PATCH', body: JSON.stringify({ session_id, show_unread_update_badges: showUnreadBadges }),
    });
  }

  async pickiTurn(input: { conversationId: string; requestId?: string; message?: string; action?: PickAction; productId?: string; productIds?: string[]; tool?: PickiComposerTool; ownedProductId?: string }) {
    const session_id = await this.sessionId();
    const response = await this.request<Record<string, unknown>>('/picki/turn', {
      method: 'POST',
      body: JSON.stringify({
        session_id,
        conversation_id: input.conversationId,
        request_id: input.requestId,
        message: input.message ?? '',
        action: input.action ?? 'message',
        product_id: input.productId,
        product_ids: input.productIds,
        tool: input.tool,
        owned_product_id: input.ownedProductId,
        time_zone: Intl.DateTimeFormat().resolvedOptions().timeZone,
      }),
    });
    return mapTurn(response);
  }

  async executeAgentAction(input: { proposalId: string; conversationId?: string }) {
    const session_id = await this.sessionId();
    return this.request<{ status: string; results?: unknown[]; reason?: string }>('/picki/actions/execute', {
      method: 'POST',
      body: JSON.stringify({
        session_id,
        proposal_id: input.proposalId,
        conversation_id: input.conversationId ?? null,
      }),
    });
  }

  async shoppingMemories() {
    const session_id = await this.sessionId();
    const response = await this.request<{ memory_enabled: boolean; items: Array<Record<string, unknown>> }>(`/shopping/memories?session_id=${encodeURIComponent(session_id)}`);
    return {
      memoryEnabled: response.memory_enabled !== false,
      items: (response.items ?? []).map(mapMemory),
    };
  }

  async forgetMemory(id: string) {
    const session_id = await this.sessionId();
    return this.request(`/shopping/memories/${encodeURIComponent(id)}?session_id=${encodeURIComponent(session_id)}`, { method: 'DELETE' });
  }

  async patchMyTaste(id: string, patch: { label?: string; normalizedPreference?: string; status?: string; userConfirmed?: boolean; priority?: number; category?: string }) {
    const session_id = await this.sessionId();
    return this.request(`/my-taste/${encodeURIComponent(id)}`, {
      method: 'PATCH',
      body: JSON.stringify({
        session_id,
        label: patch.label,
        category: patch.category,
        normalized_preference: patch.normalizedPreference ?? patch.label,
        status: patch.status,
        user_confirmed: patch.userConfirmed,
        priority: patch.priority,
      }),
    });
  }

  async setShoppingMemory(enabled: boolean) {
    const session_id = await this.sessionId();
    return this.request('/shopping/memory', { method: 'PUT', body: JSON.stringify({ session_id, enabled }) });
  }

  async savedPicks() {
    const session_id = await this.sessionId();
    const rows = await this.request<Array<Record<string, unknown>>>(`/shopping/saves?session_id=${encodeURIComponent(session_id)}`);
    return rows.map(mapSavedPick);
  }

  async savePick(productId: string, conversationId: string | null, reason: string) {
    const session_id = await this.sessionId();
    return this.request('/shopping/saves', {
      method: 'POST',
      body: JSON.stringify({ session_id, conversation_id: conversationId, product_id: productId, reason }),
    });
  }

  async cart() {
    const session_id = await this.sessionId();
    const rows = await this.request<Array<Record<string, unknown>>>(`/shopping/cart?session_id=${encodeURIComponent(session_id)}`);
    return rows.map(mapCartItem);
  }

  async addCartItem(productId: string, conversationId: string | null, sourceType: 'chat' | 'product') {
    const session_id = await this.sessionId();
    return this.request<{ saved: boolean; already?: boolean; reason?: string }>('/shopping/cart', {
      method: 'POST',
      body: JSON.stringify({ session_id, product_id: productId, conversation_id: conversationId, source_type: sourceType }),
    });
  }

  async updateCartQuantity(productId: string, quantity: number) {
    const session_id = await this.sessionId();
    return this.request<{ product_id: string; quantity: number }>(`/shopping/cart/${encodeURIComponent(productId)}`, {
      method: 'PATCH',
      body: JSON.stringify({ session_id, quantity }),
    });
  }

  async moveCartItemToWishlist(productId: string) {
    const session_id = await this.sessionId();
    const result = await this.request<{ wishlist_item: Record<string, unknown> }>(`/shopping/cart/${encodeURIComponent(productId)}/wishlist`, {
      method: 'POST',
      body: JSON.stringify({ session_id }),
    });
    return mapSavedPick(result.wishlist_item);
  }

  async removeCartItem(productId: string) {
    const session_id = await this.sessionId();
    return this.request(`/shopping/cart/${encodeURIComponent(productId)}?session_id=${encodeURIComponent(session_id)}`, { method: 'DELETE' });
  }

  async addTaste(label: string, category?: string) {
    const session_id = await this.sessionId();
    return this.request<{ id?: string; saved: boolean }>('/shopping/memories', {
      method: 'POST', body: JSON.stringify({ session_id, label, category }),
    });
  }

  async comparisons() {
    const session_id = await this.sessionId();
    const rows = await this.request<Array<Record<string, unknown>>>(`/shopping/comparisons?session_id=${encodeURIComponent(session_id)}`);
    return rows.map(mapComparison);
  }

  async createComparison(productIds: string[], conversationId?: string) {
    const session_id = await this.sessionId();
    const row = await this.request<Record<string, unknown>>('/shopping/comparisons', {
      method: 'POST',
      body: JSON.stringify({ session_id, product_ids: productIds, conversation_id: conversationId }),
    });
    return mapComparison(row);
  }

  async linkComparison(comparisonId: string, conversationId: string) {
    const session_id = await this.sessionId();
    const row = await this.request<Record<string, unknown>>(`/shopping/comparisons/${encodeURIComponent(comparisonId)}/conversation`, {
      method: 'POST',
      body: JSON.stringify({ session_id, conversation_id: conversationId }),
    });
    return mapComparison(row);
  }

  async productConversations(productId: string) {
    const session_id = await this.sessionId();
    const rows = await this.request<Array<Record<string, unknown>>>(`/shopping/products/${encodeURIComponent(productId)}/conversations?session_id=${encodeURIComponent(session_id)}`);
    return rows.map((row): RelatedChat => ({
      id: String(row.id),
      title: String(row.title ?? 'Conversation'),
      updatedAt: String(row.updated_at ?? ''),
    }));
  }

  async relatedConversations(productIds: string[]) {
    const session_id = await this.sessionId();
    const query = new URLSearchParams({ session_id });
    for (const productId of [...new Set(productIds.filter(Boolean))]) query.append('product_ids', productId);
    if (!query.getAll('product_ids').length) return [];
    const rows = await this.request<Array<Record<string, unknown>>>(`/shopping/related-conversations?${query.toString()}`);
    return rows.map((row): RelatedChat => ({
      id: String(row.id),
      title: String(row.title ?? 'Conversation'),
      updatedAt: String(row.updated_at ?? ''),
      relatedProductCount: Number(row.related_product_count ?? 0),
    }));
  }

  async removeSavedPick(productId: string) {
    const session_id = await this.sessionId();
    return this.request(`/shopping/saves/${encodeURIComponent(productId)}?session_id=${encodeURIComponent(session_id)}`, { method: 'DELETE' });
  }

  async recommend(message: string, candidateIds: string[] = [], currentProductId?: string, endpoint: 'recommend' | 'update' | 'compare' | 'decide' | 'price-check' | 'product-question' = 'recommend') {
    const session_id = await this.sessionId();
    const response = await this.request<HarnessResponse>(`/picki/${endpoint}`, {
      method: 'POST',
      body: JSON.stringify({ session_id, message, current_product_id: currentProductId, candidate_product_ids: candidateIds }),
    });
    return harnessToRecommendation(response, message);
  }

  async saveDecision(userNeed: string, result: RecommendationResult) {
    const session_id = await this.sessionId();
    return this.request<SavedDecision>('/decisions', { method: 'POST', body: JSON.stringify({ session_id, user_need: userNeed, result }) });
  }

  async savedDecisions() {
    const session_id = await this.sessionId();
    return this.request<SavedDecision[]>(`/sessions/${session_id}/decisions`);
  }

  async profile() {
    const session_id = await this.sessionId();
    return this.request(`/profile?session_id=${encodeURIComponent(session_id)}`);
  }

  async savePreference(
    preference: string,
    options: {
      weight?: number;
      value?: unknown;
      source?: 'explicit' | 'confirmed' | 'decision_history' | 'behavior_inferred';
      scope?: 'session' | 'long_term' | 'category' | 'observed';
    } = {},
  ) {
    const session_id = await this.sessionId();
    const source = options.source ?? 'explicit';
    return this.request('/profile/preferences', {
      method: 'POST',
      body: JSON.stringify({
        session_id,
        preference,
        weight: options.weight,
        value: options.value ?? options.weight,
        source,
        scope: options.scope ?? 'long_term',
        confidence: source === 'behavior_inferred' ? 0.62 : 0.92,
      }),
    });
  }

  async deletePreference(preference: string) {
    const session_id = await this.sessionId();
    return this.request(`/profile/preferences/${encodeURIComponent(preference)}?session_id=${encodeURIComponent(session_id)}`, { method: 'DELETE' });
  }
}

type HarnessResponse = {
  run_id: string;
  intent: Record<string, any>;
  primary: RecommendationProduct | null;
  alternatives: RecommendationProduct[];
  regret_guard: string | { most_likely_regret: string; why_it_matters: string; switch_condition: string };
  evidence_summary: string;
  missing_information: string[];
  data_updated_at: string;
  used_preferences?: string[];
  switch_conditions?: Array<{ condition: string; new_primary: Product; reason: string }>;
  fallback_used?: boolean;
  trace_id?: string;
  excluded_products: Array<{ product: Product; reason: string }>;
};

export function harnessToRecommendation(response: HarnessResponse, rawText: string): RecommendationResult {
  const regretText = typeof response.regret_guard === 'string'
    ? response.regret_guard
    : `${response.regret_guard.most_likely_regret}. ${response.regret_guard.switch_condition}`;
  const primary = response.primary ? normalizeRecommendationProduct(response.primary, regretText) : null;
  return {
    id: response.run_id,
    parsedIntent: intentToClient(response.intent, rawText),
    excludedProducts: response.excluded_products ?? [],
    primaryRecommendation: primary,
    alternatives: (response.alternatives ?? []).map((item) => normalizeRecommendationProduct(item, item.regretGuard || regretText)),
    regretGuard: regretText,
    evidenceSummary: response.evidence_summary,
    switchConditions: (response.switch_conditions ?? []).map((item) => ({
      condition: item.condition,
      newPrimary: item.new_primary,
      reason: item.reason,
    })),
    fallbackUsed: response.fallback_used,
    traceId: response.trace_id,
    missingInformation: response.missing_information ?? [],
    dataUpdatedAt: response.data_updated_at,
    usedPreferences: response.used_preferences ?? [],
    trace: {
      profileSignalsUsed: [],
      inferredPreferencesUsed: [],
      confirmedPreferencesUsed: (response.used_preferences ?? []).map((label) => ({
        key: label,
        label,
        source: 'confirmed' as const,
      })),
      profileChangedRanking: Boolean(response.used_preferences?.length),
    },
  };
}

function normalizeRecommendationProduct(item: RecommendationProduct, regretGuard: string): RecommendationProduct {
  return {
    ...item,
    regretGuard,
    evidence: (item.evidence ?? []) as RecommendationEvidence[],
    relevantRisks: item.relevantRisks ?? [],
  };
}

function intentToClient(intent: Record<string, any>, rawText: string): UserIntent {
  const parsed = parseIntent(rawText);
  return {
    ...parsed,
    category: intent.category ?? parsed.category,
    budget: intent.budget ?? parsed.budget,
    hardConstraints: {
      inStock: intent.hard_constraints?.in_stock ?? parsed.hardConstraints.inStock,
      devicePlatform: intent.hard_constraints?.device_platform ?? parsed.hardConstraints.devicePlatform,
      formFactor: intent.hard_constraints?.form_factor ?? parsed.hardConstraints.formFactor,
      brandOrStore: intent.hard_constraints?.brand_or_store ?? parsed.hardConstraints.brandOrStore,
      requiredTerms: intent.hard_constraints?.required_terms ?? parsed.hardConstraints.requiredTerms,
      requiredAttributes: intent.hard_constraints?.required_attributes ?? parsed.hardConstraints.requiredAttributes,
    },
    useCases: intent.use_cases ?? parsed.useCases,
    softPreferences: {
      noiseCancellation: intent.priorities?.noise_cancellation ?? parsed.softPreferences.noiseCancellation,
      comfort: intent.priorities?.comfort ?? parsed.softPreferences.comfort,
      callQuality: intent.priorities?.call_quality ?? parsed.softPreferences.callQuality,
      battery: intent.priorities?.battery ?? parsed.softPreferences.battery,
      priceValue: intent.priorities?.price_value ?? parsed.softPreferences.priceValue,
      codecCompatibility: intent.priorities?.compatibility ?? parsed.softPreferences.codecCompatibility,
      waterResistance: intent.priorities?.water_resistance ?? parsed.softPreferences.waterResistance,
      multipoint: intent.priorities?.multipoint ?? parsed.softPreferences.multipoint,
      quality: intent.priorities?.quality ?? parsed.softPreferences.quality,
      durability: intent.priorities?.durability ?? parsed.softPreferences.durability,
      reviewConfidence: intent.priorities?.review_confidence ?? parsed.softPreferences.reviewConfidence,
    },
    fitNeeds: {
      smallEarFriendly: intent.small_ear_friendly ?? parsed.fitNeeds.smallEarFriendly,
      avoidDeepInsertion: intent.avoid_deep_insertion ?? parsed.fitNeeds.avoidDeepInsertion,
    },
    dealbreakers: intent.dealbreakers ?? parsed.dealbreakers,
    explicitConcerns: intent.explicit_concerns ?? parsed.explicitConcerns,
    missingCriticalInformation: intent.missing_information ?? parsed.missingCriticalInformation,
    productQuery: intent.product_query ?? parsed.productQuery,
    reviewEvidenceNeeds: intent.review_evidence_needs ?? parsed.reviewEvidenceNeeds,
    decisionDimensions: intent.decision_dimensions ?? parsed.decisionDimensions,
    rawText,
  };
}

function mapTurn(response: Record<string, unknown>): PickTurnResult {
  const actions = Array.isArray(response.quick_actions) ? response.quick_actions : [];
  const proposed = Array.isArray(response.proposed_actions) ? response.proposed_actions.map(mapProposedAction) : [];
  return {
    conversationId: String(response.conversation_id ?? ''),
    message: String(response.message ?? ''),
    activePick: mapCard(response.active_pick),
    alternatives: Array.isArray(response.alternatives) ? response.alternatives.map(mapCard).filter((item): item is LivePickCard => Boolean(item)) : [],
    quickActions: actions.filter((item): item is PickTurnResult['quickActions'][number] => item === 'cheaper' || item === 'different_style' || item === 'compare' || item === 'why_this'),
    changedSinceLastPick: Array.isArray(response.changed_since_last_pick) ? response.changed_since_last_pick.map(String) : [],
    memoryEvent: mapMemoryEvent(response.memory_event),
    structuredResponse: mapStructuredResponse(response.structured_response),
    proposedActions: proposed,
    agentTraceId: typeof response.agent_trace_id === 'string' ? response.agent_trace_id : null,
    agentDelegation: response.agent_delegation as AgentDelegation | undefined,
    tasteSaved: mapTasteSaved(response.taste_saved),
  };
}

function mapTasteSaved(value: unknown): PickTurnResult['tasteSaved'] {
  if (!value || typeof value !== 'object') return null;
  const row = value as Record<string, unknown>;
  const label = typeof row.label === 'string' ? row.label : '';
  const id = typeof row.id === 'string' ? row.id : '';
  if (!label || !id) return null;
  const ids = Array.isArray(row.ids) ? row.ids.map(String) : [id];
  const labels = Array.isArray(row.labels) ? row.labels.map(String) : [label];
  return {
    id,
    ids,
    labels,
    label,
    undoable: row.undoable !== false,
    sourceType: row.source_type === 'inferred' ? 'inferred' : 'explicit',
  };
}

function mapStructuredResponse(value: unknown): PickTurnResult['structuredResponse'] {
  if (!value || typeof value !== 'object') return null;
  const row = value as Record<string, unknown>;
  return {
    message: String(row.message ?? row.primary_message ?? ''),
    responseMode: row.response_mode === 'QUICK' || row.response_mode === 'STANDARD' || row.response_mode === 'DEEP'
      ? (row.response_mode as StructuredPickiResponse['responseMode'])
      : null,
    primaryMessage: typeof row.primary_message === 'string' ? row.primary_message : null,
    keyFacts: Array.isArray(row.key_facts)
      ? row.key_facts.filter((item) => item && typeof item === 'object').map((item) => ({ text: String((item as Record<string, unknown>).text ?? '') }))
      : [],
    productRefs: Array.isArray(row.product_refs) ? row.product_refs.map(mapProductRef) : [],
    detailSections: Array.isArray(row.detail_sections) ? row.detail_sections.map(mapDetailSection) : [],
    suggestedActions: Array.isArray(row.suggested_actions) ? row.suggested_actions.map(mapSuggestedAction) : [],
    directRecommendation: typeof row.direct_recommendation === 'string'
      ? row.direct_recommendation
      : typeof (row.product_brief as Record<string, unknown> | undefined)?.direct_recommendation === 'string'
        ? String((row.product_brief as Record<string, unknown>).direct_recommendation)
        : null,
    productHighlights: Array.isArray(row.product_highlights) ? row.product_highlights.map(String) : [],
    technicalSpecifications: Array.isArray(row.technical_specifications) ? row.technical_specifications.map(String) : [],
    priceValueAnalysis: typeof row.price_value_analysis === 'string' ? row.price_value_analysis : null,
    customerReviewSummary: typeof row.customer_review_summary === 'string' ? row.customer_review_summary : null,
    productComparisons: typeof row.product_comparisons === 'string' ? row.product_comparisons : null,
    importantDrawbacks: Array.isArray(row.important_drawbacks) ? row.important_drawbacks.map(String) : [],
    suggestedFollowUpQuestions: Array.isArray(row.suggested_follow_up_questions) ? row.suggested_follow_up_questions.map(String) : [],
    proposedActions: Array.isArray(row.proposed_actions) ? row.proposed_actions.map(mapProposedAction) : [],
    evidenceNotes: Array.isArray(row.evidence_notes) ? row.evidence_notes.map(String) : [],
    responseType: typeof row.response_type === 'string' ? row.response_type : null,
    comparisonData: mapComparisonData(row.comparison_data),
    clarificationOptions: Array.isArray(row.clarification_options) ? row.clarification_options.map(mapClarificationOption) : [],
    decisionHighlight: typeof row.decision_highlight === 'string' ? row.decision_highlight : null,
    evidenceStatus: typeof row.evidence_status === 'string' ? row.evidence_status : null,
    decisionBrief: mapDecisionBrief(row.decision_brief),
  };
}

function mapDecisionBrief(value: unknown): StructuredPickiResponse['decisionBrief'] {
  if (!value || typeof value !== 'object') return null;
  const row = value as Record<string, unknown>;
  const review = row.review && typeof row.review === 'object' ? row.review as Record<string, unknown> : null;
  return {
    angles: Array.isArray(row.angles)
      ? row.angles.filter((item) => item && typeof item === 'object').map((item) => {
        const angle = item as Record<string, unknown>;
        return { id: String(angle.id ?? ''), title: String(angle.title ?? ''), body: String(angle.body ?? '') };
      })
      : [],
    review: review
      ? {
        available: Boolean(review.available),
        lines: Array.isArray(review.lines) ? review.lines.map(String) : [],
        quotes: Array.isArray(review.quotes)
          ? review.quotes.filter((item) => item && typeof item === 'object').map((item) => {
            const quote = item as Record<string, unknown>;
            return { productId: typeof quote.product_id === 'string' ? quote.product_id : undefined, snippet: typeof quote.snippet === 'string' ? quote.snippet : undefined };
          })
          : [],
      }
      : null,
    gap: typeof row.gap === 'string' ? row.gap : null,
    changeCondition: typeof row.change_condition === 'string' ? row.change_condition : null,
    switches: Array.isArray(row.switches)
      ? row.switches.filter((item) => item && typeof item === 'object').map((item) => {
        const option = item as Record<string, unknown>;
        return { id: String(option.id ?? ''), label: String(option.label ?? ''), message: String(option.message ?? option.label ?? '') };
      })
      : [],
    evidence: Array.isArray(row.evidence)
      ? row.evidence.filter((item) => item && typeof item === 'object').map((item) => {
        const ev = item as Record<string, unknown>;
        return {
          source: typeof ev.source === 'string' ? ev.source : undefined,
          productId: typeof ev.product_id === 'string' ? ev.product_id : undefined,
          evidenceType: typeof ev.evidence_type === 'string' ? ev.evidence_type : undefined,
          claim: typeof ev.claim === 'string' ? ev.claim : undefined,
          availability: typeof ev.availability === 'string' ? ev.availability : undefined,
          decisionRelevance: typeof ev.decision_relevance === 'string' ? ev.decision_relevance : undefined,
        };
      })
      : [],
    winnerProductId: typeof row.winner_product_id === 'string' ? row.winner_product_id : null,
  };
}

function mapClarificationOption(value: unknown): PickiClarificationOption {
  const row = (value && typeof value === 'object' ? value : {}) as Record<string, unknown>;
  return {
    id: String(row.id ?? ''),
    label: String(row.label ?? ''),
    message: String(row.message ?? row.label ?? ''),
  };
}

function mapComparisonData(value: unknown): PickiComparisonData | null {
  if (!value || typeof value !== 'object') return null;
  const row = value as Record<string, unknown>;
  return {
    winnerProductId: typeof row.winner_product_id === 'string' ? row.winner_product_id : null,
    savedComparisonId: typeof row.saved_comparison_id === 'string' ? row.saved_comparison_id : undefined,
    columns: Array.isArray(row.columns)
      ? row.columns.filter((item) => item && typeof item === 'object').map((item) => {
        const col = item as Record<string, unknown>;
        return {
          productId: typeof col.product_id === 'string' ? col.product_id : undefined,
          title: typeof col.title === 'string' ? col.title : undefined,
          price: typeof col.price === 'number' ? col.price : null,
        };
      })
      : [],
    rows: Array.isArray(row.rows)
      ? row.rows.filter((item) => item && typeof item === 'object').map((item) => {
        const spec = item as Record<string, unknown>;
        return { label: String(spec.label ?? ''), values: Array.isArray(spec.values) ? spec.values.map(String) : [] };
      })
      : [],
    summary: typeof row.summary === 'string' ? row.summary : undefined,
  };
}

function mapProductRef(value: unknown): PickiProductRef {
  const row = (value && typeof value === 'object' ? value : {}) as Record<string, unknown>;
  return {
    productId: typeof row.product_id === 'string' ? row.product_id : undefined,
    role: typeof row.role === 'string' ? row.role : undefined,
    badge: typeof row.badge === 'string' ? row.badge : undefined,
    title: typeof row.title === 'string' ? row.title : undefined,
    brand: typeof row.brand === 'string' ? row.brand : undefined,
    price: typeof row.price === 'number' ? row.price : null,
    specLine: typeof row.spec_line === 'string' ? row.spec_line : null,
  };
}

function mapDetailSection(value: unknown): PickiDetailSection {
  const row = (value && typeof value === 'object' ? value : {}) as Record<string, unknown>;
  return {
    id: String(row.id ?? ''),
    title: String(row.title ?? 'Details'),
    collapsed: row.collapsed !== false,
    lines: Array.isArray(row.lines) ? row.lines.map(String) : [],
  };
}

function mapSuggestedAction(value: unknown): SuggestedPickiAction {
  const row = (value && typeof value === 'object' ? value : {}) as Record<string, unknown>;
  const action = row.action === 'compare' || row.action === 'why_this' ? row.action : row.action === 'cheaper' ? 'cheaper' : undefined;
  return {
    id: String(row.id ?? ''),
    label: String(row.label ?? ''),
    kind: row.kind === 'quick' ? 'quick' : 'message',
    action,
    message: typeof row.message === 'string' ? row.message : undefined,
    href: typeof row.href === 'string' ? row.href : undefined,
  };
}

function mapProposedAction(value: unknown): ProposedShoppingAction {
  const row = (value && typeof value === 'object' ? value : {}) as Record<string, unknown>;
  const type = row.type === 'preference_update' ? 'preference_update' : 'cart_update';
  const status = ['proposed', 'validated', 'confirmed', 'executed', 'failed'].includes(String(row.status))
    ? (String(row.status) as ProposedShoppingAction['status'])
    : 'proposed';
  return {
    id: String(row.id ?? ''),
    type,
    summary: String(row.summary ?? ''),
    payload: row.payload && typeof row.payload === 'object' ? row.payload as Record<string, unknown> : {},
    status,
  };
}

function mapCard(value: unknown): LivePickCard | null {
  if (!value || typeof value !== 'object') return null;
  const card = value as Record<string, unknown>;
  const product = card.product;
  if (!product || typeof product !== 'object') return null;
  return {
    product: humanizeProduct(product as Product),
    whyForYou: String(card.why_for_you ?? ''),
    oneCaution: String(card.one_caution ?? ''),
    referencePrice: typeof card.reference_price === 'number' ? card.reference_price : null,
    priceLabel: typeof card.price_label === 'string' ? card.price_label : null,
    amazonUrl: typeof card.amazon_url === 'string' ? card.amazon_url : null,
    priceVerifiedAt: typeof card.price_verified_at === 'string' ? card.price_verified_at : null,
  };
}

function mapMemory(row: Record<string, unknown>): ShoppingMemory {
  const sourceType = row.source_type === 'inferred' ? 'inferred' : row.source === 'inferred' ? 'inferred' : 'explicit';
  const status = ['active', 'suggested', 'dismissed', 'superseded'].includes(String(row.status))
    ? (String(row.status) as ShoppingMemory['status'])
    : undefined;
  return {
    id: String(row.id),
    category: typeof row.category === 'string' ? row.category : undefined,
    facet: String(row.facet ?? ''),
    value: String(row.value ?? ''),
    label: String(row.label ?? row.normalized_preference ?? ''),
    scope: String(row.scope ?? 'personal'),
    source: String(row.source ?? sourceType),
    evidence: typeof row.original_user_expression === 'string'
      ? row.original_user_expression
      : typeof row.evidence === 'string'
        ? row.evidence
        : null,
    enabled: row.enabled !== false && status !== 'dismissed',
    sourceType,
    status,
    userConfirmed: row.user_confirmed === true || sourceType === 'explicit',
    normalizedPreference: typeof row.normalized_preference === 'string' ? row.normalized_preference : undefined,
    originalUserExpression: typeof row.original_user_expression === 'string' ? row.original_user_expression : null,
    supportingEvidenceCount: typeof row.supporting_evidence_count === 'number' ? row.supporting_evidence_count : undefined,
    evidenceSnippets: mapEvidenceSnippets(row.evidence_message_ids),
    conversationIds: mapEvidenceConversationIds(row.evidence_message_ids),
    priority: typeof row.priority === 'number' ? row.priority : 50,
  };
}

function mapEvidenceConversationIds(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  const ids: string[] = [];
  for (const item of value) {
    if (item && typeof item === 'object') {
      const id = (item as Record<string, unknown>).conversation_id;
      if (typeof id === 'string' && id && !ids.includes(id)) ids.push(id);
    }
  }
  return ids;
}

function mapEvidenceSnippets(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  const lines: string[] = [];
  for (const item of value) {
    if (typeof item === 'string' && item.trim()) lines.push(item.trim());
    if (item && typeof item === 'object') {
      const row = item as Record<string, unknown>;
      const snippet = typeof row.snippet === 'string' ? row.snippet : typeof row.text === 'string' ? row.text : '';
      if (snippet.trim()) lines.push(snippet.trim());
    }
  }
  return lines;
}

function mapExplanation(value: unknown): ComparisonRecord['explanation'] {
  if (!value || typeof value !== 'object') return null;
  const row = value as Record<string, unknown>;
  return {
    winnerProductId: typeof row.winner_product_id === 'string' ? row.winner_product_id : null,
    headline: String(row.headline ?? ''),
    summary: String(row.summary ?? ''),
    verdict: typeof row.verdict === 'string' ? row.verdict : '',
    reasons: Array.isArray(row.reasons)
      ? row.reasons.filter((item) => item && typeof item === 'object').map((item) => {
        const reason = item as Record<string, unknown>;
        return { title: String(reason.title ?? ''), body: String(reason.body ?? '') };
      })
      : [],
    diffs: Array.isArray(row.diffs)
      ? row.diffs.filter((item) => item && typeof item === 'object').map((item) => {
        const diff = item as Record<string, unknown>;
        return { label: String(diff.label ?? ''), values: Array.isArray(diff.values) ? diff.values.map(String) : [] };
      })
      : [],
    preferenceNote: typeof row.preference_note === 'string' ? row.preference_note : null,
    limitation: typeof row.limitation === 'string' ? row.limitation : null,
  };
}

function mapComparison(row: Record<string, unknown>): ComparisonRecord {
  const products = Array.isArray(row.products) ? row.products : [];
  return {
    id: String(row.id),
    title: String(row.title ?? 'Comparison'),
    verdict: String(row.verdict ?? ''),
    winnerProductId: typeof row.winner_product_id === 'string' ? row.winner_product_id : null,
    conversationId: typeof row.conversation_id === 'string' ? row.conversation_id : null,
    createdAt: String(row.created_at ?? ''),
    explanation: mapExplanation(row.explanation),
    products: products.filter((item) => item && typeof item === 'object').map((item) => {
      const shot = item as Record<string, unknown>;
      return {
        productId: String(shot.product_id ?? ''),
        title: String(shot.title ?? ''),
        brand: String(shot.brand ?? ''),
        kind: String(shot.kind ?? 'other'),
        referencePrice: typeof shot.reference_price === 'number' ? shot.reference_price : null,
        rating: typeof shot.rating === 'number' ? shot.rating : null,
        reviewCount: typeof shot.review_count === 'number' ? shot.review_count : 0,
        feature: typeof shot.feature === 'string' ? shot.feature : null,
        caution: typeof shot.caution === 'string' ? shot.caution : null,
      };
    }),
  };
}

function mapCartItem(row: Record<string, unknown>): CartItem {
  const product = row.product && typeof row.product === 'object' ? humanizeProduct(row.product as Product) : undefined;
  return {
    id: String(row.id),
    productId: String(row.product_id ?? ''),
    conversationId: typeof row.conversation_id === 'string' ? row.conversation_id : null,
    sourceType: String(row.source_type ?? 'product'),
    title: String(row.title ?? product?.name ?? ''),
    quantity: typeof row.quantity === 'number' && Number.isInteger(row.quantity) && row.quantity > 0 ? row.quantity : 1,
    price: typeof row.price === 'number' ? row.price : null,
    currency: typeof row.currency === 'string' && /^[A-Z]{3}$/.test(row.currency) ? row.currency : null,
    merchant: typeof row.merchant === 'string' ? row.merchant : null,
    purchaseUrl: typeof row.purchase_url === 'string' && row.purchase_url.startsWith('https://')
      ? `https://${row.purchase_url.slice(8)}` : null,
    createdAt: String(row.created_at ?? ''),
    product,
  };
}

function mapSavedPick(row: Record<string, unknown>): SavedPick {
  const product = row.product && typeof row.product === 'object' ? humanizeProduct(row.product as Product) : undefined;
  return {
    id: String(row.id),
    productId: String(row.product_id ?? ''),
    conversationId: typeof row.conversation_id === 'string' ? row.conversation_id : null,
    reason: String(row.reason ?? ''),
    title: String(row.title ?? product?.name ?? ''),
    price: typeof row.price === 'number' ? row.price : null,
    createdAt: String(row.created_at ?? ''),
    product,
  };
}

function mapMemoryEvent(value: unknown): MemoryEvent {
  if (!value || typeof value !== 'object') return null;
  const event = value as Record<string, unknown>;
  if (!event.id || !event.label) return null;
  return { id: String(event.id), label: String(event.label) };
}
