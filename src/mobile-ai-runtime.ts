import { Capacitor, registerPlugin } from '@capacitor/core';
import sha256 from 'fast-sha256';
import { jsonrepair } from 'jsonrepair';
import { getPlannerApiOrigin } from './api-base';
import { cloudApi, getCloudOrigin, getCloudToken, type FreeAiQuotaSnapshot } from './cloud-api';
import {
  addPlannerDays,
  calculatePlannerBudget,
  freshPlannerRequest,
  isSelfDriveTransport,
  plannerDayCount,
  plannerFillEstimates,
  plannerLocalTransport,
  plannerParty,
  updatePlannerDates,
  validatePlannerContent,
} from './planner-domain';
import { plannerPhotoCityName, plannerPhotoPlaceName } from './planner-photo';
import { loadProvinceMap } from './map-data';
import type {
  AiTravelPlan,
  DestinationRecommendation,
  PackingCategory,
  PackingItem,
  PackingList,
  PlannerActivity,
  PlannerContent,
  PlannerCost,
  PlannerDay,
  PlannerPeriod,
  PlannerRequest,
  PlannerSource,
  PlannerTransferModeKind,
  PlannerTransferOption,
  UnvisitedPopularSight,
} from './planner-types';
import type { JourneyCity } from './types';
import type {
  AiStatus,
  ModelCatalogItem,
  SavedAiProfile,
  SubscriptionProfile,
  SubscriptionQuota,
} from './components/PlannerAiSettings';

interface AiProviderMeta {
  id: string;
  label: string;
  baseUrl: string;
  model: string;
  models: ModelCatalogItem[];
  keyUrl: string;
}

export interface MobileAiState extends AiStatus {
  model: string;
  baseUrl: string;
  label: string;
  keyConfigured: boolean;
  providers: AiProviderMeta[];
  subscriptions: SubscriptionProfile[];
}

interface NativeHttpResponse {
  status: number;
  body: string;
  headers?: Record<string, string>;
}

interface NativeAiBridgePlugin {
  openExternalUrl(options: { url: string }): Promise<{ ok: boolean }>;
  httpRequest(options: {
    url: string;
    method?: string;
    headers?: Record<string, string>;
    body?: string;
    timeoutMs?: number;
  }): Promise<NativeHttpResponse>;
  startOAuthCallbackServer(options: { port: number; callbackPath: string }): Promise<{ ok: boolean; port: number }>;
  stopOAuthCallbackServer(): Promise<void>;
  addListener(
    eventName: 'oauthCallback',
    listener: (params: Record<string, string>) => void,
  ): Promise<{ remove: () => Promise<void> }>;
}

const NativeAiBridge = registerPlugin<NativeAiBridgePlugin>('NativeAiBridge');

function getNativeBridge(): NativeAiBridgePlugin | null {
  if (!Capacitor.isNativePlatform()) return null;
  if (!Capacitor.isPluginAvailable('NativeAiBridge')) return null;
  return NativeAiBridge;
}

/** 静态托管的网页 / PWA（无本地 Node 后端）也启用本地直连运行时，支持直接填 API Key 规划。 */
function isStaticHostedWebPwa(): boolean {
  if (Capacitor.isNativePlatform()) return false;
  if ((window as unknown as { zhouyouDesktop?: { isDesktop?: boolean } }).zhouyouDesktop?.isDesktop) return false;
  try {
    const params = new URLSearchParams(window.location.search);
    if (params.get('pwa') === '1') return true;
  } catch {
    // ignore
  }
  const host = (window.location.hostname || '').toLowerCase();
  return host.endsWith('.github.io') || host === 'zhouyou.online' || host.endsWith('.zhouyou.online') || host.endsWith('.pages.dev');
}

/** 原生手机端或静态托管 PWA（未指向外部远程服务器时）启用本机直连 AI 运行时。 */
export function isMobileNativeAiActive(): boolean {
  if (getPlannerApiOrigin()) return false;
  return Boolean(getNativeBridge() || isStaticHostedWebPwa());
}

const PROXY_ALLOWED_HOSTS = new Set([
  'auth.openai.com',
  'chatgpt.com',
  'api.openai.com',
  'platform.claude.com',
  'api.anthropic.com',
  'auth.kimi.com',
  'api.kimi.com',
  'api.deepseek.com',
  'generativelanguage.googleapis.com',
  'dashscope.aliyuncs.com',
  'open.bigmodel.cn',
  'api.moonshot.cn',
  'ark.cn-beijing.volces.com',
  'zh.wikipedia.org',
  'en.wikipedia.org',
  'commons.wikimedia.org',
  'baike.baidu.com',
  'cn.bing.com',
  'www.bing.com',
  'photon.komoot.io',
  'nominatim.openstreetmap.org',
]);

function resolveAiProxyEndpoint(): string {
  const host = (window.location.hostname || '').toLowerCase();
  if (host === 'zhouyou.online' || host === 'www.zhouyou.online' || host.endsWith('.zhouyou.online') || host.endsWith('.pages.dev')) {
    return `${window.location.origin}/api/ai-proxy`;
  }
  return 'https://zhouyou.online/api/ai-proxy';
}

const CUSTOM_AI_BLOCKED_SUFFIXES = ['.localhost', '.local', '.internal', '.lan', '.arpa', '.home', '.corp', '.intranet'];
const CUSTOM_AI_IPV4_RE = /^(?:\d{1,3}\.){3}\d{1,3}$/;
const CUSTOM_AI_POST_PATH_RE = /\/(?:chat\/completions|completions|responses|messages|embeddings)\/?$/i;
const CUSTOM_AI_GET_PATH_RE = /\/models\/?$/i;

function shouldUseEdgeProxy(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl);
    return parsed.protocol === 'https:' && !parsed.port && PROXY_ALLOWED_HOSTS.has(parsed.hostname.toLowerCase());
  } catch {
    return false;
  }
}

function shouldUseCustomAiEdgeProxy(
  rawUrl: string,
  method = 'GET',
  headers?: Record<string, string>,
): boolean {
  try {
    const parsed = new URL(rawUrl);
    if (parsed.protocol !== 'https:' || parsed.port || parsed.username || parsed.password) return false;
    const host = parsed.hostname.toLowerCase().replace(/\.$/, '');
    if (!host || !host.includes('.') || host === 'localhost') return false;
    if (host.includes(':') || host.startsWith('[') || CUSTOM_AI_IPV4_RE.test(host)) return false;
    if (CUSTOM_AI_BLOCKED_SUFFIXES.some((suffix) => host.endsWith(suffix))) return false;
    const upperMethod = method.toUpperCase();
    const pathOk = upperMethod === 'POST'
      ? CUSTOM_AI_POST_PATH_RE.test(parsed.pathname)
      : upperMethod === 'GET'
        ? CUSTOM_AI_GET_PATH_RE.test(parsed.pathname)
        : false;
    if (!pathOk) return false;
    if (!headers) return false;
    return Object.keys(headers).some((k) => {
      const lower = k.toLowerCase();
      return (lower === 'authorization' || lower === 'x-api-key') && Boolean(headers[k]?.trim());
    });
  } catch {
    return false;
  }
}

async function openAuthPage(url: string): Promise<void> {
  const bridge = getNativeBridge();
  if (bridge) {
    await bridge.openExternalUrl({ url });
    return;
  }
  try {
    window.open(url, '_blank', 'noopener,noreferrer');
  } catch {
    // 浏览器拦截弹窗时，用户可直接点击卡片上的授权链接
  }
}

/** 兼容旧版 Android WebView / Safari 的超时 + 外部取消信号组合器（避免依赖 AbortSignal.timeout/any）。 */
function createAbortTimeout(timeoutMs: number, parentSignal?: AbortSignal): { signal: AbortSignal; cleanup: () => void } {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | null = null;
  const onParentAbort = () => {
    controller.abort(parentSignal?.reason ?? new DOMException('已取消', 'AbortError'));
  };
  if (parentSignal?.aborted) {
    onParentAbort();
  } else {
    parentSignal?.addEventListener('abort', onParentAbort, { once: true });
    timer = setTimeout(() => {
      controller.abort(new Error('请求超时'));
    }, Math.max(1000, timeoutMs));
  }
  const cleanup = () => {
    if (timer !== null) {
      clearTimeout(timer);
      timer = null;
    }
    parentSignal?.removeEventListener('abort', onParentAbort);
  };
  return { signal: controller.signal, cleanup };
}

/** 为 Capacitor 原生桥接请求叠加 JS 侧硬超时与取消竞争，防止手机切后台/锁屏导致 Promise 悬空卡死。 */
function raceWithAbort<T>(promise: Promise<T>, timeoutMs: number, parentSignal?: AbortSignal): Promise<T> {
  if (parentSignal?.aborted) {
    return Promise.reject(new DOMException('已取消', 'AbortError'));
  }
  return new Promise<T>((resolve, reject) => {
    let settled = false;
    const finish = (fn: () => void) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      parentSignal?.removeEventListener('abort', onAbort);
      fn();
    };
    const onAbort = () => finish(() => reject(new DOMException('已取消', 'AbortError')));
    const timer = setTimeout(() => {
      finish(() => reject(new Error('timeout')));
    }, Math.max(5000, timeoutMs + 5000));
    parentSignal?.addEventListener('abort', onAbort, { once: true });
    promise.then(
      (value) => finish(() => resolve(value)),
      (err) => finish(() => reject(err)),
    );
  });
}

async function transportHttpRequest(options: {
  url: string;
  method?: string;
  headers?: Record<string, string>;
  body?: string;
  timeoutMs?: number;
  signal?: AbortSignal;
}): Promise<NativeHttpResponse> {
  const timeoutMs = options.timeoutMs ?? 90000;
  const bridge = getNativeBridge();
  if (bridge) {
    const { signal, ...nativeOpts } = options;
    return raceWithAbort(bridge.httpRequest(nativeOpts), timeoutMs, signal);
  }
  const useAllowlistedProxy = shouldUseEdgeProxy(options.url);
  const useCustomAiProxy = !useAllowlistedProxy && shouldUseCustomAiEdgeProxy(options.url, options.method, options.headers);
  if (useAllowlistedProxy || useCustomAiProxy) {
    const { signal, cleanup } = createAbortTimeout(timeoutMs + 5000, options.signal);
    try {
      const proxyRes = await fetch(resolveAiProxyEndpoint(), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({
          url: options.url,
          method: options.method || 'GET',
          headers: options.headers || {},
          body: options.body,
          timeoutMs,
        }),
        signal,
      });
      const rawText = await proxyRes.text();
      let parsed: { status?: number; body?: string; headers?: Record<string, string>; error?: string } | null = null;
      try {
        parsed = JSON.parse(rawText) as { status?: number; body?: string; headers?: Record<string, string>; error?: string };
      } catch {
        // non-json proxy response
      }
      if (!proxyRes.ok) {
        throw new Error(parsed?.error || `边缘转发接口返回异常（HTTP ${proxyRes.status}）`);
      }
      return {
        status: typeof parsed?.status === 'number' ? parsed.status : 502,
        body: typeof parsed?.body === 'string' ? parsed.body : '',
        headers: parsed?.headers,
      };
    } catch (proxyErr) {
      // 自定义第三方接口若因边缘代理暂不可达失败，允许尝试一次浏览器直连（兼容支持 CORS 的中转站）
      if (!useCustomAiProxy || options.signal?.aborted) {
        throw proxyErr;
      }
    } finally {
      cleanup();
    }
  }
  const { signal, cleanup } = createAbortTimeout(timeoutMs, options.signal);
  try {
    const resp = await fetch(options.url, {
      method: options.method || 'GET',
      headers: options.headers,
      body: options.body,
      signal,
    });
    const text = await resp.text();
    return { status: resp.status, body: text };
  } catch (err) {
    if (options.signal?.aborted) throw err;
    const msg = err instanceof Error ? err.message : String(err);
    if (/failed to fetch|load failed|networkerror/i.test(msg)) {
      throw new Error('网络请求被拦截或无法连接到接口地址（通常是第三方接口未开启跨域 CORS 或接口地址不可达，请确认使用标准 HTTPS 域名地址）');
    }
    throw err;
  } finally {
    cleanup();
  }
}

/* ============================================================================
 * 1. 全平台通用：API 与订阅本地调用统计（在「个人中心 → 偏好与设置」中展示）
 * ========================================================================== */
const USAGE_STORAGE_KEY = 'zhouyou-ai-usage-stats-v1';
export const AI_USAGE_UPDATED_EVENT = 'zhouyou-ai-usage-updated';
export const FREE_TRIAL_PROVIDER_ID = 'free-trial';
export const FREE_AI_QUOTA_EVENT = 'zhouyou-free-ai-quota-change';
const FREE_AI_QUOTA_CACHE_KEY = 'zhouyou-free-ai-quota-cache-v1';
const DESKTOP_FREE_TRIAL_KEY = 'zhouyou-desktop-free-trial';
const GUEST_TRIAL_ID_KEY = 'zhouyou-guest-trial-id-v1';
const GUEST_TRIAL_USED_KEY = 'zhouyou-guest-ai-plan-used-v1';
export const GUEST_TRIAL_EXHAUSTED_ERROR_TAG = '[GUEST_TRIAL_EXHAUSTED]';

let activeGuestGenerationSessionId: string | null = null;

export function getGuestTrialId(): string {
  try {
    let id = localStorage.getItem(GUEST_TRIAL_ID_KEY);
    if (!id) {
      id = `g_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`;
      localStorage.setItem(GUEST_TRIAL_ID_KEY, id);
    }
    return id;
  } catch {
    return 'g_ephemeral';
  }
}

export function hasUsedGuestAiTrial(): boolean {
  try {
    return localStorage.getItem(GUEST_TRIAL_USED_KEY) === '1';
  } catch {
    return false;
  }
}

export function markGuestAiTrialUsed(): void {
  try {
    localStorage.setItem(GUEST_TRIAL_USED_KEY, '1');
  } catch {
    // ignore
  }
  try {
    window.dispatchEvent(new CustomEvent(FREE_AI_QUOTA_EVENT, { detail: null }));
  } catch {
    // ignore
  }
}

let memoryFreeAiQuota: FreeAiQuotaSnapshot | null = null;

export function getCachedFreeAiQuota(): FreeAiQuotaSnapshot | null {
  if (memoryFreeAiQuota) return memoryFreeAiQuota;
  try {
    const raw = localStorage.getItem(FREE_AI_QUOTA_CACHE_KEY);
    if (!raw) return null;
    memoryFreeAiQuota = JSON.parse(raw) as FreeAiQuotaSnapshot;
    return memoryFreeAiQuota;
  } catch {
    return null;
  }
}

export function setCachedFreeAiQuota(quota: FreeAiQuotaSnapshot | null): void {
  memoryFreeAiQuota = quota;
  try {
    if (quota) localStorage.setItem(FREE_AI_QUOTA_CACHE_KEY, JSON.stringify(quota));
    else localStorage.removeItem(FREE_AI_QUOTA_CACHE_KEY);
  } catch {
    // ignore storage errors
  }
  try {
    window.dispatchEvent(new CustomEvent(FREE_AI_QUOTA_EVENT, { detail: quota }));
  } catch {
    // ignore
  }
}

export async function refreshFreeAiQuota(): Promise<FreeAiQuotaSnapshot | null> {
  if (!getCloudToken()) {
    setCachedFreeAiQuota(null);
    return null;
  }
  try {
    const res = await cloudApi.getFreeAiQuota();
    setCachedFreeAiQuota(res.quota);
    return res.quota;
  } catch {
    return getCachedFreeAiQuota();
  }
}

export function isDesktopFreeTrialEnabled(): boolean {
  try {
    return localStorage.getItem(DESKTOP_FREE_TRIAL_KEY) === '1';
  } catch {
    return false;
  }
}

export function setDesktopFreeTrialEnabled(enabled: boolean): void {
  try {
    if (enabled) localStorage.setItem(DESKTOP_FREE_TRIAL_KEY, '1');
    else localStorage.removeItem(DESKTOP_FREE_TRIAL_KEY);
  } catch {
    // ignore
  }
}

export interface ProviderUsageEntry {
  provider: string;
  label: string;
  authMode: 'api' | 'subscription' | 'free';
  requests: number;
  inputTokens: number;
  outputTokens: number;
  totalTokens: number;
  lastModel: string;
  lastUsedAt: string;
}

export interface AiUsageStats {
  totalRequests: number;
  totalInputTokens: number;
  totalOutputTokens: number;
  totalTokens: number;
  updatedAt: string;
  byProvider: Record<string, ProviderUsageEntry>;
}

function emptyUsageStats(): AiUsageStats {
  return {
    totalRequests: 0,
    totalInputTokens: 0,
    totalOutputTokens: 0,
    totalTokens: 0,
    updatedAt: '',
    byProvider: {},
  };
}

export function readAiUsageStats(): AiUsageStats {
  try {
    const raw = localStorage.getItem(USAGE_STORAGE_KEY);
    if (!raw) return emptyUsageStats();
    const parsed = JSON.parse(raw) as Partial<AiUsageStats>;
    return {
      totalRequests: Number(parsed.totalRequests) || 0,
      totalInputTokens: Number(parsed.totalInputTokens) || 0,
      totalOutputTokens: Number(parsed.totalOutputTokens) || 0,
      totalTokens: Number(parsed.totalTokens) || 0,
      updatedAt: typeof parsed.updatedAt === 'string' ? parsed.updatedAt : '',
      byProvider: parsed.byProvider && typeof parsed.byProvider === 'object' ? parsed.byProvider : {},
    };
  } catch {
    return emptyUsageStats();
  }
}

export function recordAiUsage(entry: {
  provider: string;
  label?: string;
  authMode?: 'api' | 'subscription' | 'free';
  model?: string;
  inputTokens?: number;
  outputTokens?: number;
}): void {
  const stats = readAiUsageStats();
  const inTok = Math.max(0, Math.round(entry.inputTokens ?? 0));
  const outTok = Math.max(0, Math.round(entry.outputTokens ?? 0));
  const totTok = inTok + outTok;
  const now = new Date().toISOString();
  const providerKey = entry.provider || 'unknown';
  const prev = stats.byProvider[providerKey];
  stats.totalRequests += 1;
  stats.totalInputTokens += inTok;
  stats.totalOutputTokens += outTok;
  stats.totalTokens += totTok;
  stats.updatedAt = now;
  stats.byProvider[providerKey] = {
    provider: providerKey,
    label: entry.label || prev?.label || providerKey,
    authMode: entry.authMode ?? (providerKey.startsWith('sub:') ? 'subscription' : 'api'),
    requests: (prev?.requests ?? 0) + 1,
    inputTokens: (prev?.inputTokens ?? 0) + inTok,
    outputTokens: (prev?.outputTokens ?? 0) + outTok,
    totalTokens: (prev?.totalTokens ?? 0) + totTok,
    lastModel: entry.model || prev?.lastModel || '',
    lastUsedAt: now,
  };
  try {
    localStorage.setItem(USAGE_STORAGE_KEY, JSON.stringify(stats));
    window.dispatchEvent(new CustomEvent(AI_USAGE_UPDATED_EVENT));
  } catch {
    // ignore quota errors
  }
}

export function resetAiUsageStats(): void {
  try {
    localStorage.removeItem(USAGE_STORAGE_KEY);
    window.dispatchEvent(new CustomEvent(AI_USAGE_UPDATED_EVENT));
  } catch {
    // ignore
  }
}

/* ============================================================================
 * 2. 手机端持久化凭据、模型目录与 OAuth 常量
 * ========================================================================== */
const STORE_KEY = 'zhouyou-mobile-ai-state-v1';

interface StoredSubCred {
  access: string;
  refresh: string;
  expires: number; // epoch ms
  accountId?: string;
}

interface StoredApiConfig {
  provider: string;
  apiKey: string;
  baseUrl: string;
  model: string;
  thinking: string;
}

interface MobileAiStore {
  activeProvider: string;
  subCreds: Record<string, StoredSubCred>;
  subModels: Record<string, string>;
  subThinking: Record<string, string>;
  apiConfigs: Record<string, StoredApiConfig>;
}

const CHATGPT_CLIENT_ID = 'app_EMoamEEZ73f0CkXaXp7hrann';
const CHATGPT_AUTHORIZE_URL = 'https://auth.openai.com/oauth/authorize';
const CHATGPT_TOKEN_URL = 'https://auth.openai.com/oauth/token';
const CHATGPT_REDIRECT_URI = 'http://localhost:1455/auth/callback';

const CLAUDE_CLIENT_ID = '9d1c250a-e61b-44d9-88ed-5944d1962f5e';
const CLAUDE_AUTHORIZE_URL = 'https://claude.ai/oauth/authorize';
const CLAUDE_TOKEN_URL = 'https://platform.claude.com/v1/oauth/token';
const CLAUDE_REDIRECT_URI = 'http://localhost:53692/callback';
const CLAUDE_COPY_CODE_REDIRECT_URI = 'https://platform.claude.com/oauth/code/callback';
const CLAUDE_SCOPES = 'org:create_api_key user:profile user:inference user:sessions:claude_code user:mcp_servers user:file_upload';

const KIMI_CLIENT_ID = '17e5f671-d194-4dfb-9706-5516cb48c098';
const KIMI_DEVICE_URL = 'https://auth.kimi.com/api/oauth/device_authorization';
const KIMI_TOKEN_URL = 'https://auth.kimi.com/api/oauth/token';

const SUB_CATALOG: Record<string, { name: string; defaultModel: string; manageUrl: string; loginKind: SubscriptionProfile['loginKind']; vision: boolean; models: ModelCatalogItem[] }> = {
  chatgpt: {
    name: 'ChatGPT',
    defaultModel: 'gpt-6.2-sol',
    manageUrl: 'https://chatgpt.com/#settings/Usage',
    loginKind: 'oauth_browser',
    vision: true,
    models: [
      { id: 'gpt-6.2-sol', name: 'GPT-6.2 Sol', vision: true, reasoning: true, thinkingLevels: ['low', 'medium', 'high'], latest: true },
      { id: 'gpt-6.2-astra', name: 'GPT-6.2 Astra', vision: true, reasoning: true, thinkingLevels: ['low', 'medium', 'high'], latest: true },
      { id: 'gpt-6.1-sol', name: 'GPT-6.1 Sol', vision: true, reasoning: true, thinkingLevels: ['low', 'medium', 'high'], latest: true },
      { id: 'gpt-6.1-terra', name: 'GPT-6.1 Terra', vision: true, reasoning: true, thinkingLevels: ['off', 'low', 'medium', 'high'], latest: true },
    ],
  },
  claude: {
    name: 'Claude',
    defaultModel: 'claude-sonnet-5-5',
    manageUrl: 'https://claude.ai/settings/usage',
    loginKind: 'oauth_browser',
    vision: true,
    models: [
      { id: 'claude-opus-5-5', name: 'Claude Opus 5.5', vision: true, reasoning: true, thinkingLevels: ['low', 'medium', 'high'], latest: true },
      { id: 'claude-sonnet-5-5', name: 'Claude Sonnet 5.5', vision: true, reasoning: true, thinkingLevels: ['low', 'medium', 'high'], latest: true },
      { id: 'claude-haiku-5-5', name: 'Claude Haiku 5.5', vision: true, reasoning: true, thinkingLevels: ['off', 'low', 'medium', 'high'], latest: true },
      { id: 'claude-fable-5-2', name: 'Claude Fable 5.2', vision: true, reasoning: true, thinkingLevels: ['minimal', 'low', 'medium', 'high'], latest: true },
    ],
  },
  kimi: {
    name: 'Kimi Code',
    defaultModel: 'k3.1-pro-highspeed',
    manageUrl: 'https://www.kimi.com/code/console',
    loginKind: 'device_code',
    vision: true,
    models: [
      { id: 'k3.1-pro-highspeed', name: 'Kimi K3.1 Pro Highspeed', vision: true, reasoning: true, thinkingLevels: ['low', 'high'], latest: true },
      { id: 'k3.1-pro', name: 'Kimi K3.1 Pro', vision: true, reasoning: true, thinkingLevels: ['low', 'high'], latest: true },
      { id: 'k3', name: 'Kimi K3', vision: true, reasoning: true, thinkingLevels: ['low', 'high'], latest: true },
    ],
  },
  gemini: {
    name: 'Gemini',
    defaultModel: 'gemini-4-neon',
    manageUrl: 'https://aistudio.google.com/apikey',
    loginKind: 'gemini_cli',
    vision: false,
    models: [
      { id: 'gemini-4-neon', name: 'Gemini 4 Neon', vision: false, reasoning: true, thinkingLevels: ['low', 'medium', 'high'], latest: true },
      { id: 'gemini-4-argon', name: 'Gemini 4 Argon', vision: false, reasoning: true, thinkingLevels: ['low', 'medium', 'high'], latest: true },
    ],
  },
};

const API_PROVIDERS: AiProviderMeta[] = [
  {
    id: 'deepseek',
    label: 'DeepSeek',
    baseUrl: 'https://api.deepseek.com',
    model: 'deepseek-flash',
    keyUrl: 'https://platform.deepseek.com/api_keys',
    models: [
      { id: 'deepseek-flash', name: 'DeepSeek V4.1 Flash', vision: false, reasoning: true, thinkingLevels: ['off', 'low', 'high'], latest: true },
      { id: 'deepseek-v4-pro', name: 'DeepSeek V4 Pro', vision: false, reasoning: true, thinkingLevels: ['off', 'high'], latest: true },
      { id: 'deepseek-chat', name: 'DeepSeek Chat', vision: false, reasoning: false, thinkingLevels: ['off', 'low'], latest: false },
    ],
  },
  {
    id: 'anthropic',
    label: 'Anthropic Claude',
    baseUrl: 'https://api.anthropic.com',
    model: 'claude-sonnet-5-5',
    keyUrl: 'https://platform.claude.com/settings/keys',
    models: SUB_CATALOG.claude.models,
  },
  {
    id: 'openai',
    label: 'OpenAI',
    baseUrl: 'https://api.openai.com/v1',
    model: 'gpt-6.2-sol',
    keyUrl: 'https://platform.openai.com/api-keys',
    models: SUB_CATALOG.chatgpt.models,
  },
  {
    id: 'gemini',
    label: 'Google Gemini',
    baseUrl: 'https://generativelanguage.googleapis.com/v1beta/openai',
    model: 'gemini-4-neon',
    keyUrl: 'https://aistudio.google.com/apikey',
    models: [
      { id: 'gemini-4-neon', name: 'Gemini 4 Neon', vision: true, reasoning: true, thinkingLevels: ['low', 'medium', 'high'], latest: true },
      { id: 'gemini-4-argon', name: 'Gemini 4 Argon', vision: true, reasoning: true, thinkingLevels: ['low', 'medium', 'high'], latest: true },
      { id: 'gemini-3.8-flash', name: 'Gemini 3.8 Flash', vision: true, reasoning: true, thinkingLevels: ['low', 'medium', 'high'], latest: false },
    ],
  },
  {
    id: 'qwen',
    label: '通义千问（阿里云百炼）',
    baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
    model: 'qwen4-max-preview',
    keyUrl: 'https://bailian.console.aliyun.com/',
    models: [
      { id: 'qwen4-max-preview', name: 'Qwen4 Max Preview', vision: true, reasoning: true, thinkingLevels: ['low', 'medium', 'high'], latest: true },
      { id: 'qwen3.8-flash', name: 'Qwen3.8 Flash', vision: true, reasoning: true, thinkingLevels: ['low', 'medium', 'high'], latest: false },
      { id: 'qwen3.8-max', name: 'Qwen3.8 Max', vision: true, reasoning: true, thinkingLevels: ['low', 'medium', 'high'], latest: false },
    ],
  },
  {
    id: 'zhipu',
    label: '智谱 GLM',
    baseUrl: 'https://open.bigmodel.cn/api/paas/v4',
    model: 'glm-5.3-highspeed',
    keyUrl: 'https://open.bigmodel.cn/usercenter/apikeys',
    models: [
      { id: 'glm-5.3-highspeed', name: 'GLM-5.3 Highspeed', vision: false, reasoning: true, thinkingLevels: ['low', 'high'], latest: true },
      { id: 'glm-5.3-flash', name: 'GLM-5.3-Flash', vision: true, reasoning: true, thinkingLevels: ['low', 'high'], latest: true },
      { id: 'glm-5.3', name: 'GLM-5.3', vision: false, reasoning: true, thinkingLevels: ['low', 'high'], latest: true },
    ],
  },
  {
    id: 'moonshot',
    label: 'Kimi（月之暗面）',
    baseUrl: 'https://api.moonshot.cn/v1',
    model: 'kimi-k3.1-pro-highspeed',
    keyUrl: 'https://platform.moonshot.cn/console/api-keys',
    models: [
      { id: 'kimi-k3.1-pro-highspeed', name: 'Kimi K3.1 Pro Highspeed', vision: true, reasoning: true, thinkingLevels: ['low', 'high'], latest: true },
      { id: 'kimi-k3.1-pro', name: 'Kimi K3.1 Pro', vision: true, reasoning: true, thinkingLevels: ['low', 'high'], latest: true },
      { id: 'kimi-k3', name: 'Kimi K3', vision: true, reasoning: true, thinkingLevels: ['low', 'high'], latest: true },
    ],
  },
  {
    id: 'doubao',
    label: '豆包（火山方舟）',
    baseUrl: 'https://ark.cn-beijing.volces.com/api/v3',
    model: 'doubao-seed-2-0-pro',
    keyUrl: 'https://console.volcengine.com/ark',
    models: [
      { id: 'doubao-seed-2-0-pro', name: 'Doubao Seed 2.0 Pro', vision: true, reasoning: true, thinkingLevels: ['off', 'low', 'medium', 'high'], latest: true },
    ],
  },
  { id: 'custom', label: '其他 OpenAI 兼容接口', baseUrl: '', model: '', keyUrl: '', models: [] },
];

/** 将模型展示名（如 "DeepSeek V4.1 Flash"）统一还原为真实 API 模型 ID（如 "deepseek-flash"）。 */
function normalizeModelId(provider: string, rawModel?: string): string {
  const trimmed = (rawModel ?? '').trim();
  const isSub = provider.startsWith('sub:');
  const subKey = isSub ? provider.slice(4) : '';
  const providerMeta = isSub ? undefined : API_PROVIDERS.find((p) => p.id === provider);
  const subSpec = isSub ? SUB_CATALOG[subKey] : undefined;
  const catalog = subSpec?.models ?? providerMeta?.models ?? [];
  const defaultId = subSpec?.defaultModel ?? providerMeta?.model ?? '';
  if (!trimmed) return defaultId;

  const exactId = catalog.find((m) => m.id === trimmed);
  if (exactId) return exactId.id;

  const lower = trimmed.toLowerCase();
  const matchedInProvider = catalog.find(
    (m) => m.id.toLowerCase() === lower || m.name.toLowerCase() === lower,
  );
  if (matchedInProvider) return matchedInProvider.id;

  // 兜底：若用户误填了其他服务商目录中的模型展示名，也尝试按展示名还原
  for (const p of API_PROVIDERS) {
    const found = p.models.find((m) => m.name.toLowerCase() === lower);
    if (found) return found.id;
  }
  for (const spec of Object.values(SUB_CATALOG)) {
    const found = spec.models.find((m) => m.name.toLowerCase() === lower);
    if (found) return found.id;
  }
  return trimmed;
}

function loadStore(): MobileAiStore {
  try {
    const raw = localStorage.getItem(STORE_KEY);
    if (!raw) return { activeProvider: '', subCreds: {}, subModels: {}, subThinking: {}, apiConfigs: {} };
    const parsed = JSON.parse(raw) as Partial<MobileAiStore>;
    const store: MobileAiStore = {
      activeProvider: typeof parsed.activeProvider === 'string' ? parsed.activeProvider : '',
      subCreds: parsed.subCreds && typeof parsed.subCreds === 'object' ? parsed.subCreds : {},
      subModels: parsed.subModels && typeof parsed.subModels === 'object' ? parsed.subModels : {},
      subThinking: parsed.subThinking && typeof parsed.subThinking === 'object' ? parsed.subThinking : {},
      apiConfigs: parsed.apiConfigs && typeof parsed.apiConfigs === 'object' ? parsed.apiConfigs : {},
    };
    let repaired = false;
    for (const [provId, cfg] of Object.entries(store.apiConfigs)) {
      if (!cfg || typeof cfg !== 'object') continue;
      const fixed = normalizeModelId(provId, cfg.model);
      if (fixed && fixed !== cfg.model) {
        cfg.model = fixed;
        repaired = true;
      }
    }
    for (const [subKey, model] of Object.entries(store.subModels)) {
      if (typeof model !== 'string') continue;
      const fixed = normalizeModelId(`sub:${subKey}`, model);
      if (fixed && fixed !== model) {
        store.subModels[subKey] = fixed;
        repaired = true;
      }
    }
    if (repaired) saveStore(store);
    return store;
  } catch {
    return { activeProvider: '', subCreds: {}, subModels: {}, subThinking: {}, apiConfigs: {} };
  }
}

function saveStore(store: MobileAiStore): void {
  try {
    localStorage.setItem(STORE_KEY, JSON.stringify(store));
  } catch {
    // ignore
  }
}

function base64Url(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.length; i += 1) binary += String.fromCharCode(bytes[i]);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function generatePkceSync(): { verifier: string; challenge: string; state: string } {
  const verifierBytes = new Uint8Array(32);
  crypto.getRandomValues(verifierBytes);
  const verifier = base64Url(verifierBytes);
  const encoded = new TextEncoder().encode(verifier);
  const challenge = base64Url(sha256(encoded));
  const stateBytes = new Uint8Array(16);
  crypto.getRandomValues(stateBytes);
  const state = base64Url(stateBytes);
  return { verifier, challenge, state };
}

function extractJwtAccountId(accessToken: string): string | undefined {
  try {
    const parts = accessToken.split('.');
    if (parts.length < 2) return undefined;
    const payload = JSON.parse(atob(parts[1].replace(/-/g, '+').replace(/_/g, '/'))) as Record<string, unknown>;
    const auth = payload['https://api.openai.com/auth'] as Record<string, unknown> | undefined;
    if (typeof auth?.chatgpt_account_id === 'string') return auth.chatgpt_account_id;
    if (typeof payload.chatgpt_account_id === 'string') return payload.chatgpt_account_id;
  } catch {
    // ignore
  }
  return undefined;
}

function formEncode(params: Record<string, string>): string {
  return Object.entries(params)
    .map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(v)}`)
    .join('&');
}

/* ============================================================================
 * 3. 登录会话管理（OAuth PKCE 本地回调 + 手动粘贴兜底 + Kimi 设备码）
 * ========================================================================== */
interface ActiveLoginSession {
  key: 'chatgpt' | 'claude' | 'kimi';
  state: 'pending' | 'completed' | 'failed';
  authUrl?: string;
  userCode?: string;
  verificationUri?: string;
  instructions?: string;
  error?: string;
  verifier?: string;
  oauthState?: string;
  redirectUri?: string;
  cancelled?: boolean;
  listenerRemove?: () => Promise<void>;
}

const loginSessions = new Map<string, ActiveLoginSession>();
const quotaCache = new Map<string, { fetchedAt: number; value: SubscriptionQuota }>();

async function cleanupLoginSession(key: string): Promise<void> {
  const existing = loginSessions.get(key);
  if (existing) {
    existing.cancelled = true;
    if (existing.listenerRemove) {
      await existing.listenerRemove().catch(() => {});
    }
    loginSessions.delete(key);
  }
  const bridge = getNativeBridge();
  if (bridge && (key === 'chatgpt' || key === 'claude')) {
    await bridge.stopOAuthCallbackServer().catch(() => {});
  }
}

async function exchangeChatGptCode(code: string, verifier: string, redirectUri: string): Promise<StoredSubCred> {
  const resp = await transportHttpRequest({
    url: CHATGPT_TOKEN_URL,
    method: 'POST',
    headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
    body: formEncode({
      grant_type: 'authorization_code',
      client_id: CHATGPT_CLIENT_ID,
      code,
      code_verifier: verifier,
      redirect_uri: redirectUri,
    }),
    timeoutMs: 30000,
  });
  if (resp.status < 200 || resp.status >= 300) {
    throw new Error(`ChatGPT 换取令牌失败（HTTP ${resp.status}）`);
  }
  const json = JSON.parse(resp.body) as { access_token?: string; refresh_token?: string; expires_in?: number };
  if (!json.access_token) throw new Error('ChatGPT 未返回 access_token');
  return {
    access: json.access_token,
    refresh: json.refresh_token || '',
    expires: Date.now() + (Number(json.expires_in) || 3600) * 1000,
    accountId: extractJwtAccountId(json.access_token),
  };
}

async function exchangeClaudeCode(code: string, state: string, verifier: string, redirectUri: string): Promise<StoredSubCred> {
  const resp = await transportHttpRequest({
    url: CLAUDE_TOKEN_URL,
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify({
      grant_type: 'authorization_code',
      client_id: CLAUDE_CLIENT_ID,
      code,
      state,
      code_verifier: verifier,
      redirect_uri: redirectUri,
    }),
    timeoutMs: 30000,
  });
  if (resp.status < 200 || resp.status >= 300) {
    throw new Error(`Claude 换取令牌失败（HTTP ${resp.status}）`);
  }
  const json = JSON.parse(resp.body) as { access_token?: string; refresh_token?: string; expires_in?: number };
  if (!json.access_token) throw new Error('Claude 未返回 access_token');
  return {
    access: json.access_token,
    refresh: json.refresh_token || '',
    expires: Date.now() + (Number(json.expires_in) || 3600) * 1000,
  };
}

async function ensureFreshSubCred(key: 'chatgpt' | 'claude' | 'kimi'): Promise<StoredSubCred> {
  const store = loadStore();
  const cred = store.subCreds[key];
  if (!cred?.access) throw new Error(`请先登录 ${SUB_CATALOG[key]?.name ?? key} 订阅账号`);
  if (!cred.refresh || Date.now() < cred.expires - 120_000) return cred;

  try {
    if (key === 'chatgpt') {
      const resp = await transportHttpRequest({
        url: CHATGPT_TOKEN_URL,
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
        body: formEncode({
          grant_type: 'refresh_token',
          client_id: CHATGPT_CLIENT_ID,
          refresh_token: cred.refresh,
        }),
        timeoutMs: 25000,
      });
      if (resp.status >= 200 && resp.status < 300) {
        const json = JSON.parse(resp.body) as { access_token?: string; refresh_token?: string; expires_in?: number };
        if (json.access_token) {
          const updated: StoredSubCred = {
            access: json.access_token,
            refresh: json.refresh_token || cred.refresh,
            expires: Date.now() + (Number(json.expires_in) || 3600) * 1000,
            accountId: extractJwtAccountId(json.access_token) || cred.accountId,
          };
          store.subCreds[key] = updated;
          saveStore(store);
          return updated;
        }
      }
    } else if (key === 'claude') {
      const resp = await transportHttpRequest({
        url: CLAUDE_TOKEN_URL,
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify({
          grant_type: 'refresh_token',
          client_id: CLAUDE_CLIENT_ID,
          refresh_token: cred.refresh,
        }),
        timeoutMs: 25000,
      });
      if (resp.status >= 200 && resp.status < 300) {
        const json = JSON.parse(resp.body) as { access_token?: string; refresh_token?: string; expires_in?: number };
        if (json.access_token) {
          const updated: StoredSubCred = {
            access: json.access_token,
            refresh: json.refresh_token || cred.refresh,
            expires: Date.now() + (Number(json.expires_in) || 3600) * 1000,
          };
          store.subCreds[key] = updated;
          saveStore(store);
          return updated;
        }
      }
    } else if (key === 'kimi') {
      const resp = await transportHttpRequest({
        url: KIMI_TOKEN_URL,
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
        body: formEncode({
          grant_type: 'refresh_token',
          client_id: KIMI_CLIENT_ID,
          refresh_token: cred.refresh,
        }),
        timeoutMs: 25000,
      });
      if (resp.status >= 200 && resp.status < 300) {
        const json = JSON.parse(resp.body) as { access_token?: string; refresh_token?: string; expires_in?: number };
        if (json.access_token) {
          const updated: StoredSubCred = {
            access: json.access_token,
            refresh: json.refresh_token || cred.refresh,
            expires: Date.now() + (Number(json.expires_in) || 3600) * 1000,
          };
          store.subCreds[key] = updated;
          saveStore(store);
          return updated;
        }
      }
    }
  } catch {
    // 刷新失败时先尝试旧 token，调用报错时再提示重登
  }
  return cred;
}

function parseManualCodeInput(raw: string): { code: string; state?: string } {
  const trimmed = raw.trim();
  if (!trimmed) throw new Error('请粘贴浏览器回调地址或授权码');
  if (/^https?:\/\//i.test(trimmed)) {
    const u = new URL(trimmed);
    const code = u.searchParams.get('code') || '';
    const state = u.searchParams.get('state') || undefined;
    if (!code) throw new Error('回调地址中未找到 code 参数');
    return { code, state };
  }
  if (trimmed.includes('#')) {
    const [code, state] = trimmed.split('#');
    if (code) return { code: code.trim(), state: state?.trim() };
  }
  return { code: trimmed };
}

async function finishOAuthLogin(session: ActiveLoginSession, code: string, returnedState?: string): Promise<void> {
  if (session.cancelled) return;
  if (returnedState && session.oauthState && returnedState !== session.oauthState) {
    session.state = 'failed';
    session.error = 'OAuth 状态校验不匹配，请重新点击登录';
    return;
  }
  try {
    const cred = session.key === 'chatgpt'
      ? await exchangeChatGptCode(code, session.verifier || '', session.redirectUri || CHATGPT_REDIRECT_URI)
      : await exchangeClaudeCode(code, returnedState || session.oauthState || '', session.verifier || '', session.redirectUri || CLAUDE_REDIRECT_URI);
    const store = loadStore();
    store.subCreds[session.key] = cred;
    store.activeProvider = `sub:${session.key}`;
    if (!store.subModels[session.key]) store.subModels[session.key] = SUB_CATALOG[session.key].defaultModel;
    if (!store.subThinking[session.key]) store.subThinking[session.key] = 'low';
    saveStore(store);
    quotaCache.delete(session.key);
    session.state = 'completed';
    if (session.listenerRemove) {
      await session.listenerRemove().catch(() => {});
      session.listenerRemove = undefined;
    }
  } catch (err) {
    session.state = 'failed';
    session.error = err instanceof Error ? err.message : '登录交换令牌失败';
  }
}

async function startSubLogin(providerKey: string, method?: string): Promise<Record<string, unknown>> {
  const key = providerKey.replace(/^sub:/, '') as 'chatgpt' | 'claude' | 'kimi' | 'gemini';
  if (key === 'gemini') {
    throw new Error('手机端与 PWA 不支持电脑命令行 Gemini CLI；请在下方「API Key」中填写 Google AI Studio 免费 API Key，即可直接用 Gemini 4 Neon。');
  }
  const bridge = getNativeBridge();

  await cleanupLoginSession(key);

  // 仅当用户显式点击「设备码登录（免回调）」时走设备码流；默认统一走标准 OAuth（无需去安全设置开开关）
  if (key === 'chatgpt' && method === 'device_code') {
    const resp = await transportHttpRequest({
      url: 'https://auth.openai.com/api/accounts/deviceauth/usercode',
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({ client_id: CHATGPT_CLIENT_ID }),
      timeoutMs: 25000,
    });
    if (resp.status < 200 || resp.status >= 300) {
      throw new Error(`ChatGPT 设备码申请失败（HTTP ${resp.status}），请稍后重试或安装 Android APK 客户端`);
    }
    const json = JSON.parse(resp.body) as { device_auth_id?: string; user_code?: string; interval?: number };
    if (!json.device_auth_id || !json.user_code) throw new Error('ChatGPT 未返回有效设备码');
    const authUrl = 'https://auth.openai.com/codex/device';
    const session: ActiveLoginSession = {
      key: 'chatgpt',
      state: 'pending',
      authUrl,
      userCode: json.user_code,
      verificationUri: authUrl,
      instructions: `请在浏览器打开页面并输入设备码 ${json.user_code}，确认后会自动保存登录状态（无需电脑端）。`,
    };
    loginSessions.set('chatgpt', session);
    void openAuthPage(authUrl).catch(() => {});

    const intervalMs = Math.max(3000, (Number(json.interval) || 5) * 1000);
    const deadline = Date.now() + 15 * 60 * 1000;
    void (async () => {
      while (!session.cancelled && session.state === 'pending' && Date.now() < deadline) {
        await new Promise((r) => setTimeout(r, intervalMs));
        if (session.cancelled || session.state !== 'pending') break;
        try {
          const poll = await transportHttpRequest({
            url: 'https://auth.openai.com/api/accounts/deviceauth/token',
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
            body: JSON.stringify({
              device_auth_id: json.device_auth_id,
              user_code: json.user_code,
            }),
            timeoutMs: 20000,
          });
          if (poll.status >= 200 && poll.status < 300) {
            const data = JSON.parse(poll.body || '{}') as { authorization_code?: string; code_verifier?: string };
            if (data.authorization_code && data.code_verifier) {
              const cred = await exchangeChatGptCode(
                data.authorization_code,
                data.code_verifier,
                'https://auth.openai.com/deviceauth/callback',
              );
              const store = loadStore();
              store.subCreds.chatgpt = cred;
              store.activeProvider = 'sub:chatgpt';
              if (!store.subModels.chatgpt) store.subModels.chatgpt = SUB_CATALOG.chatgpt.defaultModel;
              if (!store.subThinking.chatgpt) store.subThinking.chatgpt = 'low';
              saveStore(store);
              quotaCache.delete('chatgpt');
              session.state = 'completed';
              return;
            }
          }
        } catch {
          // keep polling
        }
      }
      if (!session.cancelled && session.state === 'pending') {
        session.state = 'failed';
        session.error = '设备码登录超时，请重试';
      }
    })();

    return {
      status: 'pending',
      authUrl: session.authUrl,
      userCode: session.userCode,
      verificationUri: session.verificationUri,
      instructions: session.instructions,
    };
  }

  if (key === 'kimi') {
    const resp = await transportHttpRequest({
      url: KIMI_DEVICE_URL,
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
      body: formEncode({ client_id: KIMI_CLIENT_ID }),
      timeoutMs: 25000,
    });
    if (resp.status < 200 || resp.status >= 300) {
      throw new Error(`Kimi 设备码申请失败（HTTP ${resp.status}）`);
    }
    const json = JSON.parse(resp.body) as {
      device_code?: string;
      user_code?: string;
      verification_uri?: string;
      verification_uri_complete?: string;
      interval?: number;
      expires_in?: number;
    };
    if (!json.device_code || !json.user_code) throw new Error('Kimi 未返回有效的设备码');
    const authUrl = json.verification_uri_complete || json.verification_uri || 'https://www.kimi.com/code';
    const session: ActiveLoginSession = {
      key: 'kimi',
      state: 'pending',
      authUrl,
      userCode: json.user_code,
      verificationUri: json.verification_uri || authUrl,
      instructions: `请在浏览器中确认设备码 ${json.user_code}，确认后会自动保存登录状态。`,
    };
    loginSessions.set('kimi', session);
    void openAuthPage(authUrl).catch(() => {});

    // 后台轮询 Kimi 设备码
    const intervalMs = Math.max(3000, (Number(json.interval) || 5) * 1000);
    const deadline = Date.now() + Math.min(900, Number(json.expires_in) || 600) * 1000;
    void (async () => {
      while (!session.cancelled && session.state === 'pending' && Date.now() < deadline) {
        await new Promise((r) => setTimeout(r, intervalMs));
        if (session.cancelled || session.state !== 'pending') break;
        try {
          const poll = await transportHttpRequest({
            url: KIMI_TOKEN_URL,
            method: 'POST',
            headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
            body: formEncode({
              client_id: KIMI_CLIENT_ID,
              device_code: json.device_code || '',
              grant_type: 'urn:ietf:params:oauth:grant-type:device_code',
            }),
            timeoutMs: 20000,
          });
          const data = JSON.parse(poll.body || '{}') as {
            access_token?: string;
            refresh_token?: string;
            expires_in?: number;
            error?: string;
          };
          if (poll.status >= 200 && poll.status < 300 && data.access_token) {
            const store = loadStore();
            store.subCreds.kimi = {
              access: data.access_token,
              refresh: data.refresh_token || '',
              expires: Date.now() + (Number(data.expires_in) || 3600) * 1000,
            };
            store.activeProvider = 'sub:kimi';
            if (!store.subModels.kimi) store.subModels.kimi = SUB_CATALOG.kimi.defaultModel;
            if (!store.subThinking.kimi) store.subThinking.kimi = 'low';
            saveStore(store);
            session.state = 'completed';
            return;
          }
          if (data.error === 'expired_token' || data.error === 'access_denied') {
            session.state = 'failed';
            session.error = data.error === 'access_denied' ? '已拒绝授权' : '设备码已过期，请重试';
            return;
          }
        } catch {
          // continue polling
        }
      }
      if (!session.cancelled && session.state === 'pending') {
        session.state = 'failed';
        session.error = '设备码确认超时，请重试';
      }
    })();

    return {
      status: 'pending',
      authUrl: session.authUrl,
      userCode: session.userCode,
      verificationUri: session.verificationUri,
      instructions: session.instructions,
    };
  }

  // ChatGPT / Claude 标准 OAuth PKCE（同步构造链接，避免浏览器拦截弹窗）
  const { verifier, challenge, state } = generatePkceSync();
  const isChatGpt = key === 'chatgpt';
  const port = isChatGpt ? 1455 : 53692;
  const callbackPath = isChatGpt ? '/auth/callback' : '/callback';
  const redirectUri = isChatGpt
    ? CHATGPT_REDIRECT_URI
    : (bridge ? CLAUDE_REDIRECT_URI : CLAUDE_COPY_CODE_REDIRECT_URI);

  const params = new URLSearchParams(
    isChatGpt
      ? {
          response_type: 'code',
          client_id: CHATGPT_CLIENT_ID,
          redirect_uri: redirectUri,
          scope: 'openid profile email offline_access',
          code_challenge: challenge,
          code_challenge_method: 'S256',
          state,
          id_token_add_organizations: 'true',
          codex_cli_simplified_flow: 'true',
          originator: 'pi',
        }
      : {
          code: 'true',
          client_id: CLAUDE_CLIENT_ID,
          response_type: 'code',
          redirect_uri: redirectUri,
          scope: CLAUDE_SCOPES,
          code_challenge: challenge,
          code_challenge_method: 'S256',
          state,
        },
  );
  const authUrl = `${isChatGpt ? CHATGPT_AUTHORIZE_URL : CLAUDE_AUTHORIZE_URL}?${params.toString()}`;

  // 无原生桥接（PWA 网页版）时在进入任何 await 前同步打开授权页，防止 Chrome / Safari 拦截弹窗
  if (!bridge) {
    try {
      window.open(authUrl, '_blank', 'noopener,noreferrer');
    } catch {
      // 用户也可点击下方链接手动打开
    }
  }

  const session: ActiveLoginSession = {
    key,
    state: 'pending',
    authUrl,
    verifier,
    oauthState: state,
    redirectUri,
    instructions: bridge
      ? '已在手机浏览器打开登录页，完成授权后会自动跳回本机并保存；如浏览器未自动跳转，也可复制回调网址粘贴到下方完成登录。'
      : (isChatGpt
          ? '请在打开的 ChatGPT 页面点「继续」；跳转后显示无法访问页面属正常现象，复制浏览器地址栏完整网址粘贴到下方提交即可（仅需一次，之后自动续期）。'
          : '请点击上方链接完成 Claude 授权，授权后网页会显示授权码，复制粘贴到下方输入框即可完成登录并保存在本机。'),
  };
  loginSessions.set(key, session);

  if (bridge) {
    try {
      await bridge.startOAuthCallbackServer({ port, callbackPath });
      const handle = await bridge.addListener('oauthCallback', (cbParams) => {
        if (session.cancelled || session.state !== 'pending') return;
        if (cbParams.error) {
          session.state = 'failed';
          session.error = cbParams.error_description || cbParams.error;
          return;
        }
        if (cbParams.code) {
          void finishOAuthLogin(session, cbParams.code, cbParams.state);
        }
      });
      session.listenerRemove = handle.remove;
    } catch {
      // 即使本地回调端口被占用，用户仍可粘贴回调网址手动完成
    }
    await openAuthPage(authUrl);
  }

  return {
    status: 'pending',
    authUrl,
    instructions: session.instructions,
    needsCodeInput: true,
  };
}

/* ============================================================================
 * 4. 订阅剩余额度查询（ChatGPT / Claude / Kimi）
 * ========================================================================== */
export async function fetchMobileSubscriptionQuota(idOrKey: string, force = false): Promise<SubscriptionQuota> {
  const key = idOrKey.replace(/^sub:/, '') as 'chatgpt' | 'claude' | 'kimi' | 'gemini';
  const spec = SUB_CATALOG[key];
  if (!spec) return { status: 'disconnected', title: '', note: '不支持的订阅', manageUrl: '' };
  if (key === 'gemini') {
    return { status: 'disconnected', title: 'Gemini', note: '手机端请使用 Google Gemini API Key', manageUrl: spec.manageUrl };
  }

  const store = loadStore();
  if (!store.subCreds[key]?.access) {
    return { status: 'disconnected', title: '', note: '未登录', manageUrl: spec.manageUrl };
  }

  const cached = quotaCache.get(key);
  if (!force && cached && Date.now() - cached.fetchedAt < 60_000) return cached.value;

  try {
    const cred = await ensureFreshSubCred(key);
    if (key === 'chatgpt') {
      const headers: Record<string, string> = {
        Authorization: `Bearer ${cred.access}`,
        Accept: 'application/json',
        'User-Agent': 'codex_cli_rs/0.38.0',
      };
      if (cred.accountId) headers['chatgpt-account-id'] = cred.accountId;
      const resp = await transportHttpRequest({
        url: 'https://chatgpt.com/backend-api/wham/usage',
        method: 'GET',
        headers,
        timeoutMs: 12000,
      });
      if (resp.status >= 200 && resp.status < 300) {
        const data = JSON.parse(resp.body) as {
          rate_limit?: {
            primary_window?: { used_percent?: number; reset_at?: number };
            secondary_window?: { used_percent?: number; reset_at?: number };
          };
          plan_type?: string;
        };
        const secondary = data.rate_limit?.secondary_window;
        const primary = data.rate_limit?.primary_window;
        if (typeof secondary?.used_percent === 'number' || typeof primary?.used_percent === 'number') {
          const mainWindow = secondary ?? primary;
          const remaining = Math.max(0, Math.min(100, Math.round(100 - (mainWindow?.used_percent ?? 0))));
          const fiveHourRemaining = typeof primary?.used_percent === 'number'
            ? Math.max(0, Math.min(100, Math.round(100 - primary.used_percent)))
            : undefined;
          const value: SubscriptionQuota = {
            status: 'ok',
            title: secondary ? '7 天剩余额度' : '5 小时剩余额度',
            remainingPercent: remaining,
            resetsAt: mainWindow?.reset_at ? new Date(mainWindow.reset_at * 1000).toISOString() : undefined,
            fiveHourRemainingPercent: secondary ? fiveHourRemaining : undefined,
            fiveHourResetsAt: secondary && primary?.reset_at ? new Date(primary.reset_at * 1000).toISOString() : undefined,
            note: data.plan_type ? `当前订阅：${data.plan_type}` : undefined,
            manageUrl: spec.manageUrl,
          };
          quotaCache.set(key, { fetchedAt: Date.now(), value });
          return value;
        }
      }
      const fallback: SubscriptionQuota = {
        status: 'info',
        title: 'ChatGPT 订阅',
        note: '已登录并保存在本机，可点击「查看用量」前往官网查看详细限额',
        manageUrl: spec.manageUrl,
      };
      quotaCache.set(key, { fetchedAt: Date.now(), value: fallback });
      return fallback;
    }

    if (key === 'claude') {
      const resp = await transportHttpRequest({
        url: 'https://api.anthropic.com/api/oauth/usage',
        method: 'GET',
        headers: {
          Authorization: `Bearer ${cred.access}`,
          'anthropic-beta': 'oauth-2025-04-20',
          'User-Agent': 'claude-code/2.1.0',
          Accept: 'application/json',
        },
        timeoutMs: 12000,
      });
      if (resp.status >= 200 && resp.status < 300) {
        const data = JSON.parse(resp.body) as {
          seven_day?: { utilization?: number; resets_at?: string };
          five_hour?: { utilization?: number; resets_at?: string };
        };
        if (typeof data.seven_day?.utilization === 'number') {
          const remaining = Math.max(0, Math.min(100, Math.round(100 - data.seven_day.utilization)));
          const fiveHourRemaining = typeof data.five_hour?.utilization === 'number'
            ? Math.max(0, Math.min(100, Math.round(100 - data.five_hour.utilization)))
            : undefined;
          const value: SubscriptionQuota = {
            status: 'ok',
            title: '7 天剩余额度',
            remainingPercent: remaining,
            resetsAt: data.seven_day.resets_at,
            fiveHourRemainingPercent: fiveHourRemaining,
            fiveHourResetsAt: data.five_hour?.resets_at,
            manageUrl: spec.manageUrl,
          };
          quotaCache.set(key, { fetchedAt: Date.now(), value });
          return value;
        }
      }
      const fallback: SubscriptionQuota = {
        status: 'unavailable',
        title: '7 天额度',
        note: '暂无法获取 Claude 实时额度，请在 Claude 用量设置中查看',
        manageUrl: spec.manageUrl,
      };
      quotaCache.set(key, { fetchedAt: Date.now(), value: fallback });
      return fallback;
    }

    if (key === 'kimi') {
      const resp = await transportHttpRequest({
        url: 'https://api.kimi.com/coding/v1/usages',
        method: 'GET',
        headers: { Authorization: `Bearer ${cred.access}`, Accept: 'application/json' },
        timeoutMs: 10000,
      });
      if (resp.status >= 200 && resp.status < 300) {
        const data = JSON.parse(resp.body || '{}') as {
          usage?: { limit?: number; used?: number; remaining?: number };
        };
        const limit = Number(data.usage?.limit);
        const remainingNum = Number(data.usage?.remaining);
        if (limit > 0 && Number.isFinite(remainingNum)) {
          const pct = Math.max(0, Math.min(100, Math.round((remainingNum / limit) * 100)));
          const value: SubscriptionQuota = {
            status: 'ok',
            title: '当前周期剩余额度',
            remainingPercent: pct,
            note: `剩余 ${remainingNum} / ${limit}`,
            manageUrl: spec.manageUrl,
          };
          quotaCache.set(key, { fetchedAt: Date.now(), value });
          return value;
        }
      }
      const fallback: SubscriptionQuota = {
        status: 'info',
        title: 'Kimi Code 订阅',
        note: '已登录并保存在本机，可在 Kimi 控制台查看用量',
        manageUrl: spec.manageUrl,
      };
      quotaCache.set(key, { fetchedAt: Date.now(), value: fallback });
      return fallback;
    }
  } catch {
    // fall through
  }

  return {
    status: 'unavailable',
    title: '订阅额度',
    note: '额度刷新失败，请检查网络或稍后重试',
    manageUrl: spec.manageUrl,
  };
}

/* ============================================================================
 * 5. 构建 AiStatus 快照（供 PlannerAiSettings / ProfileView / PlannerWorkspace 消费）
 * ========================================================================== */
export function buildMobileAiStatus(): MobileAiState {
  const store = loadStore();
  const subscriptions: SubscriptionProfile[] = (['chatgpt', 'claude', 'kimi', 'gemini'] as const).map((key) => {
    const spec = SUB_CATALOG[key];
    const connected = Boolean(store.subCreds[key]?.access);
    const active = connected && store.activeProvider === `sub:${key}`;
    const model = store.subModels[key] || spec.defaultModel;
    const modelMeta = spec.models.find((m) => m.id === model) || spec.models[0];
    return {
      id: `sub:${key}`,
      key,
      name: spec.name,
      loginKind: spec.loginKind,
      connected,
      active,
      model,
      defaultModel: spec.defaultModel,
      thinking: store.subThinking[key] || 'low',
      thinkingLevels: modelMeta?.thinkingLevels ?? ['off', 'low', 'medium', 'high'],
      vision: modelMeta?.vision ?? spec.vision,
      models: spec.models,
      manageUrl: spec.manageUrl,
      search: key === 'chatgpt' ? 'direct' : 'none',
      quota: quotaCache.get(key)?.value ?? (connected ? { status: 'info', title: '已登录', note: '点击刷新查看最新剩余额度', manageUrl: spec.manageUrl } : null),
      cliInstalled: false,
      cliLoggedIn: false,
    };
  });

  const saved: SavedAiProfile[] = [];
  for (const sub of subscriptions) {
    if (sub.connected) {
      saved.push({
        id: sub.id,
        label: `${sub.name} 订阅`,
        model: sub.model,
        thinking: sub.thinking,
        thinkingLevels: sub.thinkingLevels,
        vision: sub.vision,
        search: sub.search,
        authMode: 'subscription',
      });
    }
  }
  for (const [provId, cfg] of Object.entries(store.apiConfigs)) {
    if (!cfg?.apiKey || provId === FREE_TRIAL_PROVIDER_ID) continue;
    const meta = API_PROVIDERS.find((p) => p.id === provId);
    const normalizedModel = normalizeModelId(provId, cfg.model || meta?.model || '');
    const modelMeta = meta?.models.find((m: ModelCatalogItem) => m.id === normalizedModel);
    saved.push({
      id: provId,
      label: meta?.label || provId,
      model: normalizedModel,
      thinking: cfg.thinking || 'low',
      thinkingLevels: modelMeta?.thinkingLevels,
      vision: modelMeta?.vision ?? true,
      search: 'none',
      authMode: 'api',
    });
  }

  const cachedFreeQuota = getCachedFreeAiQuota();
  const freeModelId = cachedFreeQuota?.model || 'glm-5.3-flash';
  const freeTrialItem: SavedAiProfile = {
    id: FREE_TRIAL_PROVIDER_ID,
    label: '周游免费体验 AI',
    model: freeModelId,
    thinking: 'off',
    thinkingLevels: ['off'],
    vision: false,
    search: 'none',
    authMode: 'free',
  };
  saved.push(freeTrialItem);

  let activeProvider = store.activeProvider;
  if (!saved.some((item) => item.id === activeProvider)) {
    activeProvider = saved[0]?.id || FREE_TRIAL_PROVIDER_ID;
  }
  const activeItem = saved.find((item) => item.id === activeProvider);
  const configured = Boolean(activeItem);
  const isFreeTrial = activeProvider === FREE_TRIAL_PROVIDER_ID;
  const isSub = activeProvider.startsWith('sub:');
  const activeSub = isSub ? subscriptions.find((s) => s.id === activeProvider) : undefined;
  const activeApiCfg = !isSub && !isFreeTrial ? store.apiConfigs[activeProvider] : undefined;
  const activeApiMeta = !isSub && !isFreeTrial ? API_PROVIDERS.find((p) => p.id === activeProvider) : undefined;
  const activeModel = isFreeTrial
    ? freeModelId
    : normalizeModelId(
        activeProvider,
        activeSub?.model || activeApiCfg?.model || activeApiMeta?.model || 'deepseek-flash',
      );
  const activeModelsList: ModelCatalogItem[] = isFreeTrial
    ? [{ id: freeModelId, name: `${freeModelId}（免费体验）`, vision: false, thinkingLevels: ['off'], latest: true }]
    : (activeSub?.models || activeApiMeta?.models || []);
  const activeModelMeta = activeModelsList.find((m: ModelCatalogItem) => m.id === activeModel);

  return {
    configured,
    provider: activeProvider,
    authMode: isFreeTrial ? 'free' : (isSub ? 'subscription' : 'api'),
    label: activeItem?.label || activeApiMeta?.label || '',
    model: activeModel,
    modelId: activeModel,
    models: activeModelsList,
    baseUrl: activeApiCfg?.baseUrl || activeApiMeta?.baseUrl || '',
    keyConfigured: isFreeTrial ? true : Boolean(activeApiCfg?.apiKey),
    thinking: isFreeTrial ? 'off' : (activeSub?.thinking || activeApiCfg?.thinking || 'low'),
    thinkingLevels: isFreeTrial ? ['off'] : (activeModelMeta?.thinkingLevels ?? ['off', 'low', 'medium', 'high']),
    vision: isFreeTrial ? false : (activeModelMeta?.vision ?? true),
    searchAvailable: activeProvider === 'sub:chatgpt',
    searchLabel: activeProvider === 'sub:chatgpt' ? 'ChatGPT 内置联网' : '',
    saved,
    subscriptions,
    providers: API_PROVIDERS,
  };
}

/* ============================================================================
 * 6. 底层手机端原生 AI 模型调用（支持 ChatGPT 订阅 / Claude 订阅 / Kimi / 全 API）
 * ========================================================================== */
function parseSseResponsesText(sseBody: string): { text: string; inputTokens: number; outputTokens: number } {
  let text = '';
  let inputTokens = 0;
  let outputTokens = 0;
  for (const rawLine of sseBody.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line.startsWith('data:')) continue;
    const payload = line.slice(5).trim();
    if (!payload || payload === '[DONE]') continue;
    try {
      const evt = JSON.parse(payload) as Record<string, unknown>;
      if (evt.type === 'response.output_text.delta' && typeof evt.delta === 'string') {
        text += evt.delta;
      } else if (evt.type === 'response.completed' && evt.response && typeof evt.response === 'object') {
        const resp = evt.response as {
          output_text?: string;
          usage?: { input_tokens?: number; output_tokens?: number };
        };
        if (!text && typeof resp.output_text === 'string') text = resp.output_text;
        inputTokens = Number(resp.usage?.input_tokens) || inputTokens;
        outputTokens = Number(resp.usage?.output_tokens) || outputTokens;
      }
    } catch {
      // skip malformed SSE chunk
    }
  }
  return { text, inputTokens, outputTokens };
}

interface MobileCallOverride {
  provider?: string;
  apiKey?: string;
  model?: string;
  baseUrl?: string;
  thinking?: string;
}

async function callMobileModel(
  systemPrompt: string,
  userPrompt: string,
  {
    maxTokens = 4096,
    timeoutMs = 95000,
    jsonMode = false,
    override,
    signal,
  }: { maxTokens?: number; timeoutMs?: number; jsonMode?: boolean; override?: MobileCallOverride; signal?: AbortSignal } = {},
): Promise<{ text: string; latencyMs: number; model: string; provider: string; label: string; thinkingUsed: string }> {
  const status = buildMobileAiStatus();
  const store = loadStore();
  const provider = (override?.provider || '').trim() || status.provider;
  const isFreeTrial = provider === FREE_TRIAL_PROVIDER_ID;
  const isSub = provider.startsWith('sub:');
  const subKey = isSub ? provider.slice(4) : '';
  const apiMeta = !isSub && !isFreeTrial ? API_PROVIDERS.find((p) => p.id === provider) : undefined;
  const subMeta = isSub ? SUB_CATALOG[subKey] : undefined;
  const savedApiCfg = !isSub && !isFreeTrial ? store.apiConfigs[provider] : undefined;
  const hasCred = isFreeTrial
    ? true
    : isSub
      ? Boolean(store.subCreds[subKey]?.access)
      : Boolean((override?.apiKey || '').trim() || savedApiCfg?.apiKey);
  if (!override && !status.configured) throw new Error('请先在 AI 设置中登录订阅账号或填入 API Key');
  if (!hasCred) {
    throw new Error(
      isSub
        ? `请先登录 ${subMeta?.name ?? provider} 订阅账号`
        : `请先填写 ${apiMeta?.label || provider} 的 API Key`,
    );
  }

  const rawModel = isFreeTrial
    ? (getCachedFreeAiQuota()?.model || 'glm-5.3-flash')
    : (override?.model || '').trim() ||
      (isSub ? store.subModels[subKey] : savedApiCfg?.model) ||
      (provider === status.provider ? status.modelId || status.model : '');
  const modelId = isFreeTrial ? rawModel : normalizeModelId(provider, rawModel);
  const thinkingUsed = isFreeTrial
    ? 'off'
    : (override?.thinking || '').trim() ||
      (isSub ? store.subThinking[subKey] : savedApiCfg?.thinking) ||
      status.thinking ||
      'low';
  const providerLabel = isFreeTrial
    ? '周游免费体验 AI'
    : (isSub ? `${subMeta?.name ?? subKey} 订阅` : (apiMeta?.label || provider));
  const displayLabel = modelId ? `${providerLabel} · ${modelId}` : providerLabel;
  const startedAt = Date.now();

  let text = '';
  let inputTokens = 0;
  let outputTokens = 0;

  if (isFreeTrial) {
    const cloudToken = getCloudToken();
    const isGuest = !cloudToken;
    if (isGuest) {
      if (hasUsedGuestAiTrial() || !activeGuestGenerationSessionId) {
        throw new Error(
          `${GUEST_TRIAL_EXHAUSTED_ERROR_TAG} 你的 1 次免费游客 AI 规划体验已用完（或当前操作需要登录）。登录周游账号即可享受每日 5 万 / 每月 12 万 tokens 免费 AI 额度，还支持多端同步保存攻略！`,
        );
      }
    }
    const cloudOrigin = getCloudOrigin();
    const freeUrl = `${cloudOrigin}/api/free-ai/chat`;
    const freeHeaders: Record<string, string> = isGuest
      ? {
          'Content-Type': 'application/json',
          'X-Guest-Trial-Id': getGuestTrialId(),
        }
      : {
          Authorization: `Bearer ${cloudToken}`,
          'Content-Type': 'application/json',
        };
    const freeBody = JSON.stringify({
      messages: [
        { role: 'system', content: systemPrompt },
        { role: 'user', content: userPrompt },
      ],
      maxTokens,
      ...(jsonMode ? { jsonMode: true } : {}),
      ...(isGuest ? { guestSessionId: activeGuestGenerationSessionId, guestAction: 'generate' } : {}),
    });
    const nativeBridge = getNativeBridge();
    let statusCode = 0;
    let rawBody = '';
    if (nativeBridge) {
      try {
        const nativeResp = await raceWithAbort(
          nativeBridge.httpRequest({
            url: freeUrl,
            method: 'POST',
            headers: freeHeaders,
            body: freeBody,
            timeoutMs,
          }),
          timeoutMs,
          signal,
        );
        statusCode = nativeResp.status;
        rawBody = nativeResp.body;
      } catch (err) {
        if (signal?.aborted || (err instanceof Error && err.name === 'AbortError')) {
          throw new DOMException('已取消', 'AbortError');
        }
        const msg = err instanceof Error ? err.message : '';
        throw new Error(
          /timeout|timed out|abort/i.test(msg)
            ? '连接周游免费体验通道超时，请稍后重试，或点击「借用外部免费 AI 导入」'
            : `无法连接周游免费体验通道（${msg || '网络异常'}），请检查网络后重试，或点击「借用外部免费 AI 导入」`,
        );
      }
    } else {
      const { signal: reqSignal, cleanup } = createAbortTimeout(timeoutMs, signal);
      try {
        const resp = await fetch(freeUrl, {
          method: 'POST',
          headers: freeHeaders,
          body: freeBody,
          signal: reqSignal,
        });
        statusCode = resp.status;
        rawBody = await resp.text().catch(() => '');
      } catch (err) {
        if (signal?.aborted) {
          throw new DOMException('已取消', 'AbortError');
        }
        const isAbort = err instanceof Error && (err.name === 'AbortError' || /abort|timeout/i.test(err.message));
        if (isAbort) {
          throw new Error('连接周游免费体验通道超时，请稍后重试，或点击「借用外部免费 AI 导入」');
        }
        throw new Error(`无法连接周游免费体验通道（${err instanceof Error ? err.message : '网络异常'}），请检查网络后重试，或点击「借用外部免费 AI 导入」`);
      } finally {
        cleanup();
      }
    }
    let data: {
      ok?: boolean;
      code?: string;
      content?: string;
      error?: string;
      model?: string;
      usage?: { promptTokens?: number; completionTokens?: number; totalTokens?: number };
      quota?: FreeAiQuotaSnapshot;
    } = {};
    try {
      data = JSON.parse(rawBody) as typeof data;
    } catch {
      // non-json response
    }
    if (data.quota) {
      setCachedFreeAiQuota(data.quota);
    }
    if (statusCode < 200 || statusCode >= 300 || !data.ok) {
      if (data.code === 'GUEST_TRIAL_EXHAUSTED') {
        markGuestAiTrialUsed();
        throw new Error(`${GUEST_TRIAL_EXHAUSTED_ERROR_TAG} ${data.error || '免费游客 AI 规划次数已用完，请登录账号享每日大量免费额度！'}`);
      }
      throw new Error(data.error || `免费体验 AI 请求失败（HTTP ${statusCode || 502}）`);
    }
    text = String(data.content || '');
    inputTokens = Number(data.usage?.promptTokens) || 0;
    outputTokens = Number(data.usage?.completionTokens) || 0;
  } else if (provider === 'sub:chatgpt') {
    const cred = await ensureFreshSubCred('chatgpt');
    const headers: Record<string, string> = {
      Authorization: `Bearer ${cred.access}`,
      'Content-Type': 'application/json',
      Accept: 'text/event-stream',
      originator: 'pi',
      'User-Agent': 'codex_cli_rs/0.38.0',
    };
    if (cred.accountId) headers['chatgpt-account-id'] = cred.accountId;
    const resp = await transportHttpRequest({
      url: 'https://chatgpt.com/backend-api/codex/responses',
      method: 'POST',
      headers,
      body: JSON.stringify({
        model: modelId,
        instructions: systemPrompt,
        input: [{ role: 'user', content: [{ type: 'input_text', text: userPrompt }] }],
        stream: true,
        store: false,
      }),
      timeoutMs,
      signal,
    });
    if (resp.status === 401 || resp.status === 403) {
      throw new Error('ChatGPT 登录已过期，请在 AI 设置中重新登录 ChatGPT');
    }
    if (resp.status < 200 || resp.status >= 300) {
      throw new Error(`ChatGPT 请求失败（HTTP ${resp.status}）：${resp.body.slice(0, 180)}`);
    }
    if (resp.body.includes('data:')) {
      const parsed = parseSseResponsesText(resp.body);
      text = parsed.text;
      inputTokens = parsed.inputTokens;
      outputTokens = parsed.outputTokens;
    } else {
      const json = JSON.parse(resp.body) as {
        output_text?: string;
        output?: Array<{ content?: Array<{ text?: string }> }>;
        usage?: { input_tokens?: number; output_tokens?: number };
      };
      text = json.output_text || json.output?.flatMap((o) => o.content ?? []).map((c) => c.text ?? '').join('') || '';
      inputTokens = Number(json.usage?.input_tokens) || 0;
      outputTokens = Number(json.usage?.output_tokens) || 0;
    }
  } else if (provider === 'sub:claude' || provider === 'sub:kimi' || provider === 'anthropic') {
    const isSubClaude = provider === 'sub:claude';
    const isSubKimi = provider === 'sub:kimi';
    let url = 'https://api.anthropic.com/v1/messages';
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      'anthropic-version': '2023-06-01',
    };
    if (isSubClaude) {
      const cred = await ensureFreshSubCred('claude');
      headers.Authorization = `Bearer ${cred.access}`;
      headers['anthropic-beta'] = 'oauth-2025-04-20';
      headers['User-Agent'] = 'claude-code/2.1.0';
    } else if (isSubKimi) {
      const cred = await ensureFreshSubCred('kimi');
      url = 'https://api.kimi.com/coding/v1/messages';
      headers.Authorization = `Bearer ${cred.access}`;
    } else {
      const cfg = store.apiConfigs.anthropic;
      const apiKey = (override?.apiKey || '').trim() || cfg?.apiKey || '';
      if (!apiKey) throw new Error('请先填写 Anthropic API Key');
      const base = ((override?.baseUrl || '').trim() || cfg?.baseUrl || 'https://api.anthropic.com').replace(/\/+$/, '');
      url = `${base}/v1/messages`;
      headers['x-api-key'] = apiKey;
    }

    const resp = await transportHttpRequest({
      url,
      method: 'POST',
      headers,
      body: JSON.stringify({
        model: modelId,
        max_tokens: maxTokens,
        system: systemPrompt,
        messages: [{ role: 'user', content: userPrompt }],
      }),
      timeoutMs,
      signal,
    });
    if (resp.status === 401 || resp.status === 403) {
      throw new Error(`${providerLabel} 鉴权失败（HTTP ${resp.status}），请检查登录状态或 API Key`);
    }
    if (resp.status < 200 || resp.status >= 300) {
      throw new Error(`AI 请求失败（HTTP ${resp.status}）：${resp.body.slice(0, 180)}`);
    }
    const json = JSON.parse(resp.body) as {
      content?: Array<{ type?: string; text?: string }>;
      usage?: { input_tokens?: number; output_tokens?: number };
    };
    text = (json.content ?? []).filter((b) => b.type === 'text' || typeof b.text === 'string').map((b) => b.text ?? '').join('\n');
    inputTokens = Number(json.usage?.input_tokens) || 0;
    outputTokens = Number(json.usage?.output_tokens) || 0;
  } else {
    // OpenAI 兼容接口（DeepSeek / OpenAI / Gemini / 通义千问 / 智谱 / Kimi API / 豆包 / 自定义）
    const cfg = store.apiConfigs[provider];
    const meta = API_PROVIDERS.find((p) => p.id === provider);
    const apiKey = (override?.apiKey || '').trim() || cfg?.apiKey || '';
    if (!apiKey) throw new Error(`请先填写 ${meta?.label || provider} 的 API Key`);
    const base = ((override?.baseUrl || '').trim() || cfg?.baseUrl || meta?.baseUrl || '').replace(/\/+$/, '');
    if (!base) throw new Error('请填写有效的接口地址（Base URL）');
    const url = /\/chat\/completions$/i.test(base) ? base : `${base}/chat/completions`;
    const supportsJsonObject = ['openai', 'deepseek', 'zhipu', 'qwen', 'moonshot', 'doubao'].includes(provider);
    const reqPayload: Record<string, unknown> = {
      model: modelId,
      max_tokens: maxTokens,
      messages: [
        { role: 'system', content: systemPrompt },
        { role: 'user', content: userPrompt },
      ],
      ...(jsonMode && supportsJsonObject ? { response_format: { type: 'json_object' } } : {}),
    };
    const resp = await transportHttpRequest({
      url,
      method: 'POST',
      headers: {
        Authorization: `Bearer ${apiKey}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify(reqPayload),
      timeoutMs,
      signal,
    });
    if (resp.status === 401 || resp.status === 403) {
      throw new Error(`${meta?.label || provider} API Key 无效或无权限（HTTP ${resp.status}）`);
    }
    if (resp.status < 200 || resp.status >= 300) {
      throw new Error(`AI 请求失败（HTTP ${resp.status}）：${resp.body.slice(0, 180)}`);
    }
    const json = JSON.parse(resp.body) as {
      choices?: Array<{
        message?: {
          content?: string | Array<{ type?: string; text?: string }>;
          reasoning_content?: string;
        };
      }>;
      usage?: { prompt_tokens?: number; completion_tokens?: number };
    };
    const rawContent = json.choices?.[0]?.message?.content;
    if (Array.isArray(rawContent)) {
      text = rawContent.map((part) => (typeof part?.text === 'string' ? part.text : '')).join('');
    } else {
      text = typeof rawContent === 'string' ? rawContent : '';
    }
    if (!text.trim() && typeof json.choices?.[0]?.message?.reasoning_content === 'string') {
      text = json.choices[0].message.reasoning_content;
    }
    inputTokens = Number(json.usage?.prompt_tokens) || 0;
    outputTokens = Number(json.usage?.completion_tokens) || 0;
  }

  // 若服务端未返回 usage 字段，按字符粗估以便统计面板有直观反馈
  if (!inputTokens && !outputTokens) {
    inputTokens = Math.ceil((systemPrompt.length + userPrompt.length) / 2.2);
    outputTokens = Math.ceil(text.length / 2.2);
  }
  recordAiUsage({
    provider,
    label: providerLabel,
    authMode: isFreeTrial ? 'free' : (isSub ? 'subscription' : 'api'),
    model: modelId,
    inputTokens,
    outputTokens,
  });

  return {
    text: text.trim(),
    latencyMs: Date.now() - startedAt,
    model: modelId || '',
    provider,
    label: displayLabel,
    thinkingUsed,
  };
}

export function extractJsonObject<T>(raw: string): T {
  const trimmed = String(raw || '').trim();
  // 1) 直接解析（大多数开启 json_object 模式的响应本身就是合法 JSON）
  if (trimmed.startsWith('{') && trimmed.endsWith('}')) {
    try {
      return JSON.parse(trimmed) as T;
    } catch {
      // fall through to repair
    }
  }
  const fenced = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidate = (fenced ? fenced[1] : trimmed).trim();
  const tryParseSlice = (text: string): T | null => {
    try {
      return JSON.parse(text) as T;
    } catch {
      try {
        return JSON.parse(jsonrepair(text)) as T;
      } catch {
        return null;
      }
    }
  };
  // 2) 若正文前面夹杂了带花括号的说明文字，优先从标准 JSON 键名处定位对象起点
  const anchorMatch = candidate.match(/\{\s*"(?:action|title|summary|patchDays|updatedDays|days|content|activity|answer|reply|recommendations|options)"\s*:/);
  const start = anchorMatch && typeof anchorMatch.index === 'number'
    ? anchorMatch.index
    : candidate.indexOf('{');
  const end = candidate.lastIndexOf('}');
  const slice = start >= 0 && end > start ? candidate.slice(start, end + 1) : (start >= 0 ? candidate.slice(start) : candidate);
  const parsed = tryParseSlice(slice);
  if (parsed && typeof parsed === 'object') return parsed;
  // 3) 回退：从第一个 '{' 到末尾尝试修复（兼容尾部缺少 '}' 的轻微截断）
  const firstBrace = candidate.indexOf('{');
  if (firstBrace >= 0) {
    const repaired = tryParseSlice(candidate.slice(firstBrace));
    if (repaired && typeof repaired === 'object') return repaired;
  }
  return JSON.parse(jsonrepair(slice)) as T;
}

const MOBILE_CITY_ADCODES: Array<[string, string, string]> = [
  ['北京', '110100', '110000'], ['天津', '120100', '120000'], ['上海', '310100', '310000'], ['重庆', '500100', '500000'],
  ['广州', '440100', '440000'], ['深圳', '440300', '440000'], ['珠海', '440400', '440000'], ['佛山', '440600', '440000'],
  ['潮州', '445100', '440000'], ['汕头', '440500', '440000'], ['杭州', '330100', '330000'], ['宁波', '330200', '330000'],
  ['绍兴', '330600', '330000'], ['嘉兴', '330400', '330000'], ['舟山', '330900', '330000'], ['南京', '320100', '320000'],
  ['苏州', '320500', '320000'], ['无锡', '320200', '320000'], ['扬州', '321000', '320000'], ['成都', '510100', '510000'],
  ['乐山', '511100', '510000'], ['阿坝', '513200', '510000'], ['甘孜', '513300', '510000'], ['西安', '610100', '610000'],
  ['武汉', '420100', '420000'], ['宜昌', '420500', '420000'], ['恩施', '422800', '420000'], ['长沙', '430100', '430000'],
  ['张家界', '430800', '430000'], ['湘西', '433100', '430000'], ['青岛', '370200', '370000'], ['济南', '370100', '370000'],
  ['烟台', '370600', '370000'], ['威海', '371000', '370000'], ['泰安', '370900', '370000'], ['厦门', '350200', '350000'],
  ['福州', '350100', '350000'], ['泉州', '350500', '350000'], ['三亚', '460200', '460000'], ['海口', '460100', '460000'],
  ['昆明', '530100', '530000'], ['大理', '532900', '530000'], ['丽江', '530700', '530000'], ['西双版纳', '532800', '530000'],
  ['迪庆', '533400', '530000'], ['香格里拉', '533400', '530000'], ['贵阳', '520100', '520000'], ['黔东南', '522600', '520000'],
  ['桂林', '450300', '450000'], ['北海', '450500', '450000'], ['南宁', '450100', '450000'], ['拉萨', '540100', '540000'],
  ['林芝', '540400', '540000'], ['乌鲁木齐', '650100', '650000'], ['伊犁', '654000', '650000'], ['喀什', '653100', '650000'],
  ['阿勒泰', '654300', '650000'], ['哈尔滨', '230100', '230000'], ['沈阳', '210100', '210000'], ['大连', '210200', '210000'],
  ['长春', '220100', '220000'], ['延边', '222400', '220000'], ['郑州', '410100', '410000'], ['洛阳', '410300', '410000'],
  ['开封', '410200', '410000'], ['合肥', '340100', '340000'], ['黄山', '341000', '340000'], ['南昌', '360100', '360000'],
  ['景德镇', '360200', '360000'], ['上饶', '361100', '360000'], ['太原', '140100', '140000'], ['大同', '140200', '140000'],
  ['晋中', '140700', '140000'], ['石家庄', '130100', '130000'], ['秦皇岛', '130300', '130000'], ['承德', '130800', '130000'],
  ['兰州', '620100', '620000'], ['敦煌', '620900', '620000'], ['酒泉', '620900', '620000'], ['张掖', '620700', '620000'],
  ['西宁', '630100', '630000'], ['银川', '640100', '640000'], ['呼和浩特', '150100', '150000'], ['呼伦贝尔', '150700', '150000'],
  ['香港', '810000', '810000'], ['澳门', '820000', '820000'], ['台北', '710000', '710000'],
];

/* ============================================================================
 * 7. 统一处理手机端所有 /api/planner/* 路由
 * ========================================================================== */
export async function handleMobilePlannerApi<T>(
  endpoint: string,
  body: unknown,
  signal: AbortSignal,
  onProgress: (stage: string) => void,
): Promise<T> {
  const payload = (body && typeof body === 'object' ? body : {}) as Record<string, unknown>;

  if (endpoint === 'health') {
    return buildMobileAiStatus() as unknown as T;
  }

  if (endpoint === 'booking-parse') {
    // 票据不走现有在线模型通道，付费/免费模型及登录状态均不影响本机识别。
    const { recognizeBookingOnDevice } = await import('./booking-ocr');
    return await recognizeBookingOnDevice(payload.imageDataUrl, payload.planContext, signal, onProgress) as T;
  }

  if (endpoint === 'normalize-external') {
    const raw = (payload.raw && typeof payload.raw === 'object' ? payload.raw : {}) as Record<string, unknown>;
    return normalizeMobilePlanContent(raw, payload.request, { patchMode: Boolean(payload.patchMode) }) as unknown as T;
  }

  if (endpoint === 'ai-settings') {
    const store = loadStore();
    if (typeof payload.provider === 'string' && payload.provider) {
      const prov = payload.provider === FREE_TRIAL_PROVIDER_ID ? 'custom' : payload.provider;
      const prev = store.apiConfigs[prov];
      const meta = API_PROVIDERS.find((p) => p.id === prov);
      const apiKey = typeof payload.apiKey === 'string' && payload.apiKey.trim()
        ? payload.apiKey.trim()
        : (prev?.apiKey ?? '');
      if (apiKey) {
        store.apiConfigs[prov] = {
          provider: prov,
          apiKey,
          baseUrl: typeof payload.baseUrl === 'string' && payload.baseUrl.trim() ? payload.baseUrl.trim() : (prev?.baseUrl || meta?.baseUrl || ''),
          model: normalizeModelId(
            prov,
            typeof payload.model === 'string' && payload.model.trim() ? payload.model.trim() : (prev?.model || meta?.model || ''),
          ),
          thinking: typeof payload.thinking === 'string' ? payload.thinking : (prev?.thinking || 'low'),
        };
        store.activeProvider = prov;
        saveStore(store);
      }
    }
    return buildMobileAiStatus() as unknown as T;
  }

  if (endpoint === 'ai-switch') {
    const store = loadStore();
    const prov = String(payload.provider || '');
    if (prov === FREE_TRIAL_PROVIDER_ID) {
      store.activeProvider = FREE_TRIAL_PROVIDER_ID;
      saveStore(store);
    } else if (prov.startsWith('sub:')) {
      const key = prov.slice(4);
      if (store.subCreds[key]?.access) {
        store.activeProvider = prov;
        if (typeof payload.model === 'string' && payload.model.trim()) {
          store.subModels[key] = normalizeModelId(prov, payload.model);
        }
        if (typeof payload.thinking === 'string' && payload.thinking.trim()) store.subThinking[key] = payload.thinking.trim();
        saveStore(store);
      }
    } else if (store.apiConfigs[prov]?.apiKey) {
      store.activeProvider = prov;
      if (typeof payload.model === 'string' && payload.model.trim()) {
        store.apiConfigs[prov].model = normalizeModelId(prov, payload.model);
      }
      if (typeof payload.thinking === 'string' && payload.thinking.trim()) store.apiConfigs[prov].thinking = payload.thinking.trim();
      saveStore(store);
    }
    return buildMobileAiStatus() as unknown as T;
  }

  if (endpoint === 'ai-test') {
    const override: MobileCallOverride | undefined =
      typeof payload.provider === 'string' && payload.provider.trim()
        ? {
            provider: payload.provider.trim(),
            apiKey: typeof payload.apiKey === 'string' ? payload.apiKey.trim() : undefined,
            model: typeof payload.model === 'string' ? payload.model.trim() : undefined,
            baseUrl: typeof payload.baseUrl === 'string' ? payload.baseUrl.trim() : undefined,
            thinking: typeof payload.thinking === 'string' ? payload.thinking.trim() : undefined,
          }
        : undefined;
    const startedAt = Date.now();
    const isDeepThinking = (override?.thinking || '') === 'high';
    try {
      const res = await callMobileModel('你是一个连通性测试助手。', '请只回复：连接正常', {
        maxTokens: isDeepThinking ? 1024 : 256,
        timeoutMs: isDeepThinking ? 90000 : 45000,
        override,
      });
      const seconds = Math.round(res.latencyMs / 100) / 10;
      const speedTier = seconds <= 2.5 ? 'fast' : seconds <= 7 ? 'normal' : 'slow';
      return {
        ok: true,
        label: res.label,
        seconds,
        speedTier,
        thinkingUsed: res.thinkingUsed,
        reply: res.text || '连接正常',
        latencyMs: res.latencyMs,
        model: res.model,
      } as unknown as T;
    } catch (error) {
      const seconds = Math.round((Date.now() - startedAt) / 100) / 10;
      return {
        ok: false,
        seconds,
        speedTier: 'unknown',
        error: error instanceof Error ? error.message : String(error),
      } as unknown as T;
    }
  }

  if (endpoint === 'ai-models-refresh') {
    const status = buildMobileAiStatus();
    return { count: status.models?.length ?? 0, state: status } as unknown as T;
  }

  if (endpoint === 'ai-sub-login') {
    return await startSubLogin(String(payload.provider || ''), typeof payload.method === 'string' ? payload.method : undefined) as unknown as T;
  }

  if (endpoint === 'ai-sub-status') {
    const key = String(payload.provider || '').replace(/^sub:/, '');
    const session = loginSessions.get(key);
    if (!session) {
      const store = loadStore();
      return { status: store.subCreds[key]?.access ? 'completed' : 'idle' } as unknown as T;
    }
    return {
      status: session.state,
      authUrl: session.authUrl,
      userCode: session.userCode,
      verificationUri: session.verificationUri,
      instructions: session.instructions,
      error: session.error,
      needsCodeInput: session.key === 'chatgpt' || session.key === 'claude',
    } as unknown as T;
  }

  if (endpoint === 'ai-sub-code') {
    const key = String(payload.provider || '').replace(/^sub:/, '');
    const session = loginSessions.get(key);
    if (!session) throw new Error('没有正在进行的登录会话，请先点击「去登录」');
    const parsed = parseManualCodeInput(String(payload.code || ''));
    await finishOAuthLogin(session, parsed.code, parsed.state);
    if (session.state === 'failed') throw new Error(session.error || '授权码验证失败');
    return { status: 'completed', settings: buildMobileAiStatus() } as unknown as T;
  }

  if (endpoint === 'ai-sub-cancel') {
    const key = String(payload.provider || '').replace(/^sub:/, '');
    await cleanupLoginSession(key);
    return { ok: true } as unknown as T;
  }

  if (endpoint === 'ai-sub-logout') {
    const key = String(payload.provider || '').replace(/^sub:/, '');
    await cleanupLoginSession(key);
    const store = loadStore();
    delete store.subCreds[key];
    if (store.activeProvider === `sub:${key}`) store.activeProvider = '';
    saveStore(store);
    quotaCache.delete(key);
    return buildMobileAiStatus() as unknown as T;
  }

  if (endpoint === 'ai-sub-model') {
    const key = String(payload.provider || '').replace(/^sub:/, '');
    const store = loadStore();
    if (typeof payload.model === 'string' && payload.model.trim()) {
      store.subModels[key] = normalizeModelId(`sub:${key}`, payload.model);
    }
    if (typeof payload.thinking === 'string' && payload.thinking.trim()) store.subThinking[key] = payload.thinking.trim();
    saveStore(store);
    return buildMobileAiStatus() as unknown as T;
  }

  if (endpoint === 'ai-sub-quota') {
    const key = String(payload.provider || '').replace(/^sub:/, '');
    const quota = await fetchMobileSubscriptionQuota(key, Boolean(payload.force));
    return { quota } as unknown as T;
  }

function lookupMobileCity(name: string, rawCode?: unknown, rawProvinceCode?: unknown): JourneyCity {
  const cleanName = String(name || '').trim() || '目的地';
  const validCode = typeof rawCode === 'string' && /^\d{6}$/.test(rawCode.trim()) ? rawCode.trim() : '';
  const validProv = typeof rawProvinceCode === 'string' && /^\d{6}$/.test(rawProvinceCode.trim()) ? rawProvinceCode.trim() : '';
  if (validCode) {
    return { code: validCode, provinceCode: validProv || `${validCode.slice(0, 2)}0000`, name: cleanName };
  }
  const matched = MOBILE_CITY_ADCODES.find(([key]) => cleanName.includes(key) || key.includes(cleanName.replace(/[市省州区县]$/, '')));
  if (matched) {
    return { code: matched[1], provinceCode: matched[2], name: cleanName };
  }
  return { code: '110100', provinceCode: '110000', name: cleanName };
}

function mobileClock(minutes: number): string {
  const clamped = Math.max(0, Math.min(23 * 60 + 59, Math.round(minutes)));
  return `${String(Math.floor(clamped / 60)).padStart(2, '0')}:${String(clamped % 60).padStart(2, '0')}`;
}

function parseMobileMinutes(value: unknown): number | null {
  if (typeof value !== 'string') return null;
  const raw = value.normalize('NFKC').replace(/：/g, ':').trim();
  const match = raw.match(/(\d{1,2})\s*(?::|点|时)\s*(半|\d{1,2})?/) ?? raw.match(/^(\d{1,2})$/);
  if (!match) return null;
  const h = Number(match[1]);
  const m = match[2] === '半' ? 30 : Number(match[2] ?? 0);
  return h <= 24 && m < 60 ? Math.min(h * 60 + m, 23 * 60 + 59) : null;
}

function periodFromMinutes(minutes: number): PlannerPeriod {
  if (minutes < 11 * 60) return 'morning';
  if (minutes < 13 * 60 + 30) return 'noon';
  if (minutes < 17 * 60 + 30) return 'afternoon';
  return 'evening';
}

function normalizeMobileKind(value: unknown): PlannerActivity['kind'] {
  const raw = String(value ?? '').trim().toLowerCase();
  if (raw === 'food' || /meal|dining|restaurant|eat|breakfast|lunch|dinner|snack|cafe|coffee|餐饮|美食|用餐|吃饭|早餐|午餐|晚餐|小吃|下午茶/.test(raw)) return 'food';
  if (raw === 'transport' || /transit|traffic|transfer|flight|train|car|bus|drive|交通|换乘|出行|乘车|包车|返程|抵达|出发/.test(raw)) return 'transport';
  if (raw === 'rest' || /free|break|hotel|lodging|checkin|check-in|checkout|stay|relax|休息|自由|入住|退房|酒店|住宿|散步|夜景/.test(raw)) return 'rest';
  return 'sight';
}

function parseFlexibleYuanToCents(val: unknown): number | null {
  if (typeof val === 'number' && Number.isFinite(val) && val >= 0) {
    return Math.round(val * 100);
  }
  if (typeof val === 'string') {
    const clean = val.trim();
    if (!clean) return null;
    if (/免费|free|无|0元/i.test(clean) && !/[1-9]/.test(clean)) return 0;
    const m = clean.replace(/,/g, '').match(/(\d+(?:\.\d+)?)/);
    if (m) {
      const n = Number(m[1]);
      if (Number.isFinite(n) && n >= 0) return Math.round(n * 100);
    }
  }
  return null;
}

function normalizeCostCategory(raw: unknown, fallback: PlannerCost['category']): PlannerCost['category'] {
  const s = String(raw ?? '').trim().toLowerCase();
  if (s === 'transport' || s === 'lodging' || s === 'tickets' || s === 'food' || s === 'other') return s;
  if (/ticket|entry|admission|门票|票/.test(s)) return 'tickets';
  if (/food|meal|dining|drink|snack|餐|吃|美食|饮|茶|咖啡/.test(s)) return 'food';
  if (/transport|traffic|transfer|car|taxi|train|flight|bus|交通|车|船|机票|高铁|地铁/.test(s)) return 'transport';
  if (/lodging|hotel|stay|room|住|酒店|民宿|客栈/.test(s)) return 'lodging';
  if (/shop|souvenir|gift|购物|伴手礼|特产/.test(s)) return 'other';
  return fallback;
}

function normalizeCostUnit(raw: unknown, cat: PlannerCost['category']): PlannerCost['unit'] {
  const s = String(raw ?? '').trim().toLowerCase();
  if (s === 'ticket' || s === 'person' || s === 'room' || s === 'vehicle' || s === 'group') return s;
  if (/person|people|pax|人|人均/.test(s)) return 'person';
  if (/room|night|间|房/.test(s)) return 'room';
  if (/vehicle|car|bus|车|辆/.test(s)) return 'vehicle';
  if (/ticket|张|票/.test(s)) return 'ticket';
  if (/group|total|order|团|组|次|总/.test(s)) return 'group';
  return cat === 'tickets' ? 'ticket' : cat === 'lodging' ? 'room' : cat === 'food' ? 'person' : 'group';
}

function normalizeMobilePeriod(value: unknown, startMinutes: number): PlannerPeriod {
  const raw = String(value ?? '').trim().toLowerCase();
  if (raw === 'morning' || raw === 'noon' || raw === 'afternoon' || raw === 'evening') return raw;
  if (/早|上午/.test(raw)) return 'morning';
  if (/中|午/.test(raw)) return 'noon';
  if (/下午/.test(raw)) return 'afternoon';
  if (/晚|夜/.test(raw)) return 'evening';
  return periodFromMinutes(startMinutes);
}

function normalizeMobileMeal(value: unknown, kind: PlannerActivity['kind'], startMinutes: number): PlannerActivity['meal'] {
  const raw = String(value ?? '').trim().toLowerCase();
  if (raw === 'breakfast' || raw === 'lunch' || raw === 'dinner' || raw === 'snack') return raw;
  if (/早/.test(raw)) return 'breakfast';
  if (/午/.test(raw)) return 'lunch';
  if (/晚/.test(raw)) return 'dinner';
  if (/小吃|夜宵|茶/.test(raw)) return 'snack';
  if (kind !== 'food') return null;
  if (startMinutes < 10 * 60 + 30) return 'breakfast';
  if (startMinutes < 14 * 60 + 30) return 'lunch';
  if (startMinutes >= 17 * 60 && startMinutes <= 21 * 60) return 'dinner';
  return 'snack';
}

function normalizeMobileCosts(
  rawCosts: unknown,
  prefix: string,
  usedCostIds: Set<string>,
  defaultCategory: PlannerCost['category'],
  fallbackCents?: unknown,
  fallbackLabel?: string,
): PlannerCost[] {
  const list = Array.isArray(rawCosts) ? rawCosts : [];
  const out: PlannerCost[] = [];
  for (let i = 0; i < list.length; i += 1) {
    const item = list[i] as Record<string, unknown> | null;
    if (!item || typeof item !== 'object') continue;
    let id = typeof item.id === 'string' && item.id.trim() ? item.id.trim() : `${prefix}-${i + 1}`;
    while (usedCostIds.has(id)) id = `${prefix}-${i + 1}-${usedCostIds.size + 1}`;
    usedCostIds.add(id);
    const cat = normalizeCostCategory(item.category ?? item.type, defaultCategory);
    const hasExplicitTotalPrice =
      item.totalCents != null || item.totalYuan != null || item.totalCostYuan != null || item.lineTotalYuan != null;
    const unit = item.unit != null && String(item.unit).trim()
      ? normalizeCostUnit(item.unit, cat)
      : (hasExplicitTotalPrice ? 'group' : normalizeCostUnit(item.unit, cat));
    const rawPriceCents = item.unitPriceCents ?? item.priceCents ?? item.amountCents ?? item.totalCents;
    let unitPriceCents: number | null =
      typeof rawPriceCents === 'number' && Number.isFinite(rawPriceCents) && rawPriceCents >= 0
        ? Math.round(rawPriceCents)
        : null;
    if (unitPriceCents === null) {
      unitPriceCents =
        parseFlexibleYuanToCents(item.unitPriceYuan)
        ?? parseFlexibleYuanToCents(item.unitAmountYuan)
        ?? parseFlexibleYuanToCents(item.amountYuan)
        ?? parseFlexibleYuanToCents(item.priceYuan)
        ?? parseFlexibleYuanToCents(item.costYuan)
        ?? parseFlexibleYuanToCents(item.totalYuan)
        ?? parseFlexibleYuanToCents(item.totalCostYuan)
        ?? parseFlexibleYuanToCents(item.lineTotalYuan)
        ?? parseFlexibleYuanToCents(item.yuan)
        ?? parseFlexibleYuanToCents(item.unitPrice)
        ?? parseFlexibleYuanToCents(item.price)
        ?? parseFlexibleYuanToCents(item.amount)
        ?? parseFlexibleYuanToCents(item.cost);
    }
    const rawQty = Number(item.quantity ?? item.count ?? 1);
    const qty = Number.isSafeInteger(rawQty) && rawQty >= 1 ? rawQty : 1;
    const rawOcc = Number(item.occurrences ?? item.nights ?? 1);
    const occ = Number.isSafeInteger(rawOcc) && rawOcc >= 1 ? rawOcc : 1;
    const studentPriceCents =
      typeof item.studentPriceCents === 'number' && Number.isFinite(item.studentPriceCents) && item.studentPriceCents >= 0
        ? Math.round(item.studentPriceCents)
        : parseFlexibleYuanToCents(item.studentYuan);
    const seniorPriceCents =
      typeof item.seniorPriceCents === 'number' && Number.isFinite(item.seniorPriceCents) && item.seniorPriceCents >= 0
        ? Math.round(item.seniorPriceCents)
        : parseFlexibleYuanToCents(item.seniorYuan);
    const childPriceCents =
      typeof item.childPriceCents === 'number' && Number.isFinite(item.childPriceCents) && item.childPriceCents >= 0
        ? Math.round(item.childPriceCents)
        : parseFlexibleYuanToCents(item.childYuan);
    out.push({
      id,
      label: String(item.label ?? item.name ?? item.title ?? fallbackLabel ?? '预估费用').trim() || '预估费用',
      category: cat,
      unit,
      unitPriceCents,
      studentPriceCents,
      seniorPriceCents,
      childPriceCents,
      quantity: qty,
      occurrences: occ,
      status: unitPriceCents === null ? 'unknown' : 'estimate',
      qualification: String(item.qualification ?? item.basis ?? '').trim(),
      sourceIds: [],
      includedIn: typeof item.includedIn === 'string' && item.includedIn.trim() ? item.includedIn.trim() : null,
    });
  }
  if (!out.length && typeof fallbackCents === 'number' && Number.isFinite(fallbackCents) && fallbackCents > 0) {
    let id = `${prefix}-1`;
    while (usedCostIds.has(id)) id = `${prefix}-${usedCostIds.size + 1}`;
    usedCostIds.add(id);
    out.push({
      id,
      label: fallbackLabel || '预估费用',
      category: defaultCategory,
      unit: defaultCategory === 'tickets' ? 'ticket' : defaultCategory === 'lodging' ? 'room' : defaultCategory === 'food' ? 'person' : 'group',
      unitPriceCents: Math.round(fallbackCents),
      studentPriceCents: null,
      seniorPriceCents: null,
      childPriceCents: null,
      quantity: 1,
      occurrences: 1,
      status: 'estimate',
      qualification: '',
      sourceIds: [],
      includedIn: null,
    });
  }
  return out;
}

function normalizeMobileRequest(rawReq: unknown): PlannerRequest {
  const base = freshPlannerRequest();
  const src = rawReq && typeof rawReq === 'object' ? (rawReq as Partial<PlannerRequest>) : {};
  const merged: PlannerRequest = {
    ...base,
    destination: typeof src.destination === 'string' ? src.destination : base.destination,
    base: typeof src.base === 'string' ? src.base : base.base,
    people: typeof src.people === 'number' && Number.isSafeInteger(src.people) && src.people >= 1 ? src.people : base.people,
    students: typeof src.students === 'number' && Number.isInteger(src.students) && src.students >= 0 ? src.students : 0,
    seniors: typeof src.seniors === 'number' && Number.isInteger(src.seniors) && src.seniors >= 0 ? src.seniors : 0,
    children: typeof src.children === 'number' && Number.isInteger(src.children) && src.children >= 0 ? src.children : 0,
    travelersText: typeof src.travelersText === 'string' ? src.travelersText : '',
    startDate: typeof src.startDate === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(src.startDate) ? src.startDate : base.startDate,
    days: typeof src.days === 'number' && Number.isSafeInteger(src.days) && src.days >= 1 ? src.days : null,
    endDate: typeof src.endDate === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(src.endDate) ? src.endDate : '',
    budgetCents: typeof src.budgetCents === 'number' && Number.isSafeInteger(src.budgetCents) && src.budgetCents >= 0 ? src.budgetCents : null,
    pace: typeof src.pace === 'string' && src.pace.trim() ? src.pace : base.pace,
    transport: plannerLocalTransport(typeof src.transport === 'string' ? src.transport : base.transport),
    luggageMode: src.luggageMode === 'backpack' ? 'backpack' : 'suitcase',
    foodMode: Boolean(src.foodMode),
    skipBreakfast: Boolean(src.skipBreakfast),
    dietary: typeof src.dietary === 'string' ? src.dietary : '',
    lodgingLevel: typeof src.lodgingLevel === 'string' && src.lodgingLevel.trim() ? src.lodgingLevel : base.lodgingLevel,
    rooms: typeof src.rooms === 'number' && Number.isSafeInteger(src.rooms) && src.rooms >= 1 ? src.rooms : null,
    notes: typeof src.notes === 'string' ? src.notes : '',
  };
  if (merged.students + (merged.seniors ?? 0) + (merged.children ?? 0) > merged.people) {
    merged.students = 0;
    merged.seniors = 0;
    merged.children = 0;
  }
  const synced = merged.endDate
    ? updatePlannerDates(merged, { endDate: merged.endDate })
    : updatePlannerDates(merged, { days: merged.days ?? 3 });
  if (!synced.days || synced.days < 1) {
    return updatePlannerDates(synced, { days: 3 });
  }
  return synced;
}

function normalizeMobilePlanContent(
  raw: Record<string, unknown>,
  rawRequest: unknown,
  options: { patchMode?: boolean; allowEmptyDays?: boolean } = {},
): PlannerContent {
  const req = normalizeMobileRequest(rawRequest);
  const patchMode = Boolean(options.patchMode);
  const allowEmptyDays = Boolean(options.allowEmptyDays);
  const rawDays = Array.isArray(raw.days) ? raw.days : [];
  const expectedDays = patchMode
    ? Math.max(1, rawDays.length)
    : (req.endDate ? plannerDayCount(req.startDate, req.endDate) : (req.days ?? 3));
  const rawCities = Array.isArray(raw.cities) ? raw.cities : [];
  const cities: JourneyCity[] = rawCities
    .map((item) => {
      if (typeof item === 'string') return lookupMobileCity(item);
      if (!item || typeof item !== 'object') return null;
      const obj = item as Record<string, unknown>;
      return lookupMobileCity(String(obj.name ?? obj.city ?? ''), obj.code, obj.provinceCode);
    })
    .filter((c): c is JourneyCity => Boolean(c));
  if (!cities.length) {
    cities.push(lookupMobileCity(req.destination || String(raw.destination ?? '') || '北京'));
  }
  const primaryCity = cities[0].name;

  const usedActIds = new Set<string>();
  const usedCostIds = new Set<string>();
  const days: PlannerDay[] = [];
  const extraWarnings: string[] = [];
  let inferredRooms: number | null = null;

  for (let d = 0; d < expectedDays; d += 1) {
    const srcDay = (rawDays[d] && typeof rawDays[d] === 'object' ? rawDays[d] : {}) as Record<string, unknown>;
    const date = addPlannerDays(req.startDate, d);
    const dayCity = String(srcDay.city ?? primaryCity).trim() || primaryCity;
    const rawActs = Array.isArray(srcDay.activities)
      ? srcDay.activities
      : Array.isArray(srcDay.items)
        ? srcDay.items
        : Array.isArray(srcDay.schedule)
          ? srcDay.schedule
          : Array.isArray(srcDay.spots)
            ? srcDay.spots
            : Array.isArray(srcDay.places)
              ? srcDay.places
              : Array.isArray(srcDay.events)
                ? srcDay.events
                : [];
    const activities: PlannerActivity[] = [];
    let cursor = 9 * 60;

    for (let i = 0; i < rawActs.length; i += 1) {
      const a = rawActs[i] as Record<string, unknown> | null;
      if (!a || typeof a !== 'object') continue;
      const kind = normalizeMobileKind(a.kind ?? a.type ?? a.category);
      // 兼容 "09:00-11:30" 或 "09:00 ~ 11:30" 这样的单字段时间区间
      const timeRangeText = typeof a.time === 'string' ? a.time : (typeof a.timeRange === 'string' ? a.timeRange : '');
      const rangeParts = timeRangeText.split(/[-~至到—–]+/).map((s) => s.trim()).filter(Boolean);
      const explicitStart = parseMobileMinutes(a.startTime ?? a.start) ?? parseMobileMinutes(rangeParts[0]);
      // 有显式时间时保留完整 24 小时制（00:00–23:58），不再把凌晨看日出/深夜航班强裁到 06:00–22:30。
      const startMin = explicitStart !== null
        ? Math.min(23 * 60 + 58, Math.max(0, explicitStart))
        : Math.min(22 * 60 + 30, Math.max(6 * 60, cursor));
      const dur = typeof a.durationMinutes === 'number' && a.durationMinutes > 0 ? Math.min(360, Math.round(a.durationMinutes)) : 90;
      const parsedEnd = parseMobileMinutes(a.endTime ?? a.end) ?? (rangeParts[1] ? parseMobileMinutes(rangeParts[1]) : null);
      const endMin = parsedEnd !== null && parsedEnd > startMin
        ? Math.min(23 * 60 + 59, parsedEnd)
        : Math.min(23 * 60 + 59, startMin + Math.max(1, dur));
      cursor = Math.min(22 * 60, endMin + 30);

      const title = String(a.title ?? a.name ?? a.spot ?? a.place ?? `${dayCity}行程安排`).trim() || `${dayCity}行程安排`;
      let meal = normalizeMobileMeal(a.meal, kind, startMin);
      // 勾选「不安排早餐」时直接过滤早餐餐饮活动，避免只清空 meal 字段导致早餐卡残留并照常计费。
      if (req.skipBreakfast && kind === 'food' && (meal === 'breakfast' || (/早餐|早饭/.test(title) && startMin < 10 * 60 + 30))) {
        continue;
      }
      if (req.skipBreakfast && meal === 'breakfast') meal = null;

      let id = typeof a.id === 'string' && a.id.trim() ? a.id.trim() : `d${d + 1}-a${i + 1}`;
      while (usedActIds.has(id)) id = `d${d + 1}-a${i + 1}-${usedActIds.size + 1}`;
      usedActIds.add(id);

      const defaultCat: PlannerCost['category'] =
        kind === 'food' ? 'food' : kind === 'transport' ? 'transport' : kind === 'sight' ? 'tickets' : 'other';
      const fallbackCostCents =
        typeof a.estimatedCostCents === 'number'
          ? a.estimatedCostCents
          : (parseFlexibleYuanToCents(a.costYuan ?? a.priceYuan ?? a.cost ?? a.price) ?? undefined);
      const costs = normalizeMobileCosts(
        a.costs ?? a.expenses,
        `cost-${d + 1}-${i + 1}`,
        usedCostIds,
        defaultCat,
        fallbackCostCents,
        title,
      );

      const descParts = [
        String(a.description ?? a.desc ?? a.detail ?? a.summary ?? '').trim(),
        typeof a.tips === 'string' && a.tips.trim() && !String(a.description ?? '').includes(a.tips.trim()) ? `贴士：${a.tips.trim()}` : '',
        typeof a.reservation === 'string' && a.reservation.trim() && !String(a.description ?? '').includes(a.reservation.trim()) ? `预约：${a.reservation.trim()}` : '',
      ].filter(Boolean);

      const rawDistanceKm =
        kind === 'transport' && typeof a.distanceKm === 'number' && Number.isFinite(a.distanceKm) && a.distanceKm > 0
          ? Math.round(a.distanceKm * 100) / 100
          : undefined;
      const rawTransferOpts =
        kind === 'transport' && Array.isArray(a.transferOptions)
          ? normalizeSingleTransferOptions(a.transferOptions, isSelfDriveTransport(req.transport))
          : undefined;

      const rawPhotoQuery = typeof a.photoQuery === 'string' ? a.photoQuery.trim() : '';
      activities.push({
        id,
        kind,
        period: normalizeMobilePeriod(a.period, startMin),
        startTime: mobileClock(startMin),
        endTime: mobileClock(endMin),
        title,
        city: String(a.city ?? dayCity).trim() || dayCity,
        location: String(a.location ?? a.address ?? title).trim() || title,
        ...(rawPhotoQuery ? { photoQuery: rawPhotoQuery } : {}),
        description: descParts.join(' · '),
        transportMode: kind === 'transport' ? (String(a.transportMode ?? req.transport).trim() || '公共交通') : '',
        ...(rawDistanceKm !== undefined ? { distanceKm: rawDistanceKm } : {}),
        ...(rawTransferOpts?.length ? { transferOptions: rawTransferOpts } : {}),
        meal,
        locked: Boolean(a.locked),
        photo: null,
        sourceIds: [],
        costs,
        fromActivityId: null,
        toActivityId: null,
      });
    }

    const explicitEmptyActivities =
      Boolean(srcDay.clear)
      || (Array.isArray(srcDay.activities) && srcDay.activities.length === 0);

    if (!activities.length && !(allowEmptyDays && explicitEmptyActivities)) {
      const id = `d${d + 1}-a1`;
      usedActIds.add(id);
      extraWarnings.push(`第 ${d + 1} 天未解析到具体活动，已暂填待补充项，请确认 AI 回复是否完整。`);
      activities.push({
        id,
        kind: 'rest',
        period: 'morning',
        startTime: '09:30',
        endTime: '12:00',
        title: `${dayCity}自由安排（待补充）`,
        city: dayCity,
        location: `${dayCity}市区`,
        description: '该日暂无具体活动，可自由补充景点或美食安排。',
        transportMode: '',
        meal: null,
        locked: false,
        photo: null,
        sourceIds: [],
        costs: [],
        fromActivityId: null,
        toActivityId: null,
      });
    }

    const isLastDay = !patchMode && d === expectedDays - 1;
    let lodging: PlannerDay['lodging'] = null;
    const hasExplicitLodging = Object.prototype.hasOwnProperty.call(srcDay, 'lodging') || Object.prototype.hasOwnProperty.call(srcDay, 'stayArea');
    if (!isLastDay && (!patchMode || (hasExplicitLodging && srcDay.lodging !== null))) {
      const rawLodging = srcDay.lodging && typeof srcDay.lodging === 'object'
        ? (srcDay.lodging as Record<string, unknown>)
        : null;
      const area = String(rawLodging?.area ?? srcDay.stayArea ?? `${dayCity}市中心商圈`).trim() || `${dayCity}市中心商圈`;
      const lodgingCity = String(rawLodging?.city ?? dayCity).trim() || dayCity;
      const lodgingNightlyCents =
        parseFlexibleYuanToCents(rawLodging?.nightlyCostYuan ?? rawLodging?.costYuan ?? rawLodging?.priceYuan ?? rawLodging?.price) ?? undefined;
      const lodgingCosts = normalizeMobileCosts(
        rawLodging?.costs,
        `lodging-${d + 1}`,
        usedCostIds,
        'lodging',
        lodgingNightlyCents,
        `${lodgingCity}住宿`,
      );
      if (typeof rawLodging?.roomCount === 'number' && Number.isSafeInteger(rawLodging.roomCount) && rawLodging.roomCount >= 1) {
        if (inferredRooms === null) inferredRooms = rawLodging.roomCount;
        if (lodgingCosts.length === 1) {
          lodgingCosts[0].quantity = rawLodging.roomCount;
          lodgingCosts[0].unit = 'room';
        }
      }
      lodging = {
        city: lodgingCity,
        area,
        searchKeyword: String(rawLodging?.searchKeyword ?? `${lodgingCity} ${area} 酒店`).trim(),
        reason: String(rawLodging?.reason ?? '交通便利，方便次日游览与夜间觅食。').trim(),
        costs: lodgingCosts,
        sourceIds: [],
      };
    }

    days.push({
      date,
      title: String(srcDay.title ?? `第 ${d + 1} 天 · ${dayCity}`).trim() || `第 ${d + 1} 天 · ${dayCity}`,
      weather: String(srcDay.weather ?? '请出发前关注当地实时天气').trim(),
      activities,
      lodging,
    });
  }

  if (req.rooms === null && inferredRooms !== null) {
    req.rooms = inferredRooms;
  }

  const rawAlts = Array.isArray(raw.alternatives) ? raw.alternatives : [];
  const alternatives = rawAlts
    .filter((item): item is Record<string, unknown> => Boolean(item && typeof item === 'object'))
    .map((item) => ({
      title: String(item.title ?? item.name ?? '').trim(),
      city: String(item.city ?? primaryCity).trim() || primaryCity,
      reason: String(item.reason ?? item.description ?? '备选游览去处').trim(),
      rainyDay: Boolean(item.rainyDay),
    }))
    .filter((item) => Boolean(item.title));

  const unvisitedHighlights = normalizeMobileUnvisitedHighlights(
    raw.unvisitedHighlights,
    primaryCity,
    days,
  );

  const toStringList = (v: unknown): string[] =>
    Array.isArray(v) ? v.map((item) => String(item ?? '').trim()).filter(Boolean) : [];

  const content: PlannerContent = {
    title: String(raw.title ?? `${req.destination || primaryCity}${expectedDays}日游`).trim() || `${primaryCity}${expectedDays}日游`,
    summary: String(raw.summary ?? `围绕${primaryCity}规划的 ${expectedDays} 天行程。`).trim(),
    request: req,
    cities,
    constraints: toStringList(raw.constraints),
    warnings: [...new Set([...toStringList(raw.warnings ?? raw.tips), ...extraWarnings])],
    days,
    alternatives,
    ...(unvisitedHighlights.length ? { unvisitedHighlights } : {}),
    sources: [],
  };

  let filled: PlannerContent = content;
  try {
    filled = plannerFillEstimates(content);
  } catch {
    filled = content;
  }
  // patchMode 下只包含局部修改的 1~N 天（天数小于总行程天数），合并回完整行程后再由 revisePlanner 统一做全量校验
  if (!patchMode) {
    validatePlannerContent(filled);
  }
  return filled;
}

function normalizeMobileUnvisitedHighlights(
  rawList: unknown,
  fallbackCity: string,
  days: PlannerDay[] = [],
): UnvisitedPopularSight[] {
  if (!Array.isArray(rawList)) return [];
  const normName = (value: unknown) =>
    String(value ?? '')
      .toLowerCase()
      .replace(/[\s·\-—_()（）【】「」《》,，.。]/g, '')
      .replace(/(?:国家)?[45]a级?(?:旅游)?(?:景区|景点)?/gi, '')
      .replace(/(?:风景区|旅游区|景区|公园|博物馆|遗址|故居|古镇|古城)$/g, '');
  const scheduled = new Set<string>();
  for (const day of days) {
    for (const act of Array.isArray(day.activities) ? day.activities : []) {
      const t = normName(act.title);
      if (t.length >= 2) scheduled.add(t);
    }
  }
  const seen = new Set<string>();
  const result: UnvisitedPopularSight[] = [];
  for (const item of rawList) {
    if (!item || typeof item !== 'object') continue;
    const rec = item as Record<string, unknown>;
    const title = String(rec.title ?? rec.name ?? '').trim();
    if (!title) continue;
    const key = normName(title);
    if (!key || seen.has(key)) continue;
    let alreadyScheduled = false;
    for (const s of scheduled) {
      if (s === key || (s.length >= 3 && key.length >= 3 && (s.includes(key) || key.includes(s)))) {
        alreadyScheduled = true;
        break;
      }
    }
    if (alreadyScheduled) continue;
    seen.add(key);
    const rawGrade = String(rec.grade ?? rec.level ?? '').trim().toUpperCase();
    const gradeMatch = rawGrade.match(/([345]A)/);
    const grade = gradeMatch ? gradeMatch[1] : rawGrade.slice(0, 12);
    result.push({
      title,
      city: String(rec.city ?? fallbackCity).trim() || fallbackCity,
      grade,
      feature: String(rec.feature ?? rec.highlight ?? rec.reason ?? rec.description ?? '').trim().slice(0, 60),
      location: String(rec.location ?? rec.address ?? title).trim().slice(0, 80),
    });
    if (result.length >= 8) break;
  }
  return result;
}

function normalizeMobileRecommendations(raw: Record<string, unknown>): {
  recommendations: DestinationRecommendation[];
  sources: PlannerSource[];
} {
  const list = Array.isArray(raw.recommendations) ? raw.recommendations : [];
  const recommendations: DestinationRecommendation[] = [];
  for (const entry of list.slice(0, 6)) {
    if (!entry || typeof entry !== 'object') continue;
    const item = entry as Record<string, unknown>;
    const destination = String(item.destination ?? item.city ?? item.title ?? '').trim();
    const title = String(item.title ?? item.city ?? item.destination ?? '').trim();
    if (!title && !destination) continue;
    const highlights = Array.isArray(item.highlights)
      ? item.highlights.map((h) => String(h ?? '').trim()).filter(Boolean).join('、')
      : '';
    const baseReason = String(item.reason ?? item.summary ?? '').trim();
    const reason = [baseReason, highlights ? `亮点：${highlights}` : ''].filter(Boolean).join(' ') || '当季景色与体验俱佳，适合按当前节奏出行。';
    const season = String(item.season ?? item.bestSeason ?? '四季皆宜').trim();
    const rawDays = item.suggestedDays ?? item.days;
    const suggestedDays =
      typeof rawDays === 'number' && rawDays > 0
        ? `建议 ${rawDays} 天`
        : String(rawDays ?? '建议 3~4 天').trim() || '建议 3~4 天';
    const access = String(item.access ?? item.budgetHint ?? '高铁 / 航班直达').trim();
    recommendations.push({
      title: title || destination,
      destination: destination || title,
      reason,
      season,
      suggestedDays,
      access,
      photo: null,
      sourceIds: [],
    });
  }
  if (!recommendations.length) {
    throw new Error('未能生成有效的目的地推荐，请重试');
  }
  return { recommendations, sources: [] };
}

function normalizeMobileDurations(raw: Record<string, unknown>): {
  options: Array<{ days: number; title: string; reason: string }>;
  sources: PlannerSource[];
} {
  const list = Array.isArray(raw.options) ? raw.options : [];
  const options = list
    .filter((item): item is Record<string, unknown> => Boolean(item && typeof item === 'object'))
    .map((item) => {
      const days = Math.round(Number(item.days));
      const title = String(item.title ?? item.label ?? `${days} 日游`).trim();
      const reason = String(item.reason ?? item.summary ?? '节奏适中，覆盖核心景点与当地美食。').trim();
      return { days, title, reason };
    })
    .filter((item) => Number.isInteger(item.days) && item.days >= 1 && Boolean(item.title))
    .slice(0, 3);
  if (!options.length) {
    throw new Error('建议时长无效，请重试');
  }
  return { options, sources: [] };
}

function normalizeMobilePacking(raw: Record<string, unknown>): PackingList {
  const validCategories = new Set<PackingCategory>(['documents', 'clothing', 'medicine', 'electronics', 'bookings', 'other']);
  const rawItems = Array.isArray(raw.items) ? raw.items : [];
  const seen = new Set<string>();
  const items: PackingItem[] = [];
  for (let i = 0; i < rawItems.length; i += 1) {
    const row = rawItems[i] as Record<string, unknown> | null;
    if (!row || typeof row !== 'object') continue;
    const name = String(row.name ?? row.title ?? '').trim().slice(0, 60);
    if (!name || seen.has(name)) continue;
    seen.add(name);
    const cat = validCategories.has(row.category as PackingCategory) ? (row.category as PackingCategory) : 'other';
    const note = String(row.note ?? '').trim().slice(0, 80);
    items.push({
      id: `pack-${Date.now()}-${i + 1}`,
      category: cat,
      name,
      ...(note ? { note } : {}),
      checked: false,
    });
  }
  if (!items.length) throw new Error('未能生成有效的行前清单，请重试');
  return { items, updatedAt: new Date().toISOString(), generatedByAi: true };
}

function normalizeMobileTickets(
  raw: Record<string, unknown>,
  plan: AiTravelPlan | undefined,
): NonNullable<AiTravelPlan['ticketPlan']> {
  const days = Array.isArray(plan?.content?.days) ? plan.content.days : [];
  const sights = days.flatMap((day) =>
    (Array.isArray(day.activities) ? day.activities : [])
      .filter((item) => item.kind === 'sight' && !item.bookingId && !item.bookingTiming?.deferred)
      .map((item) => ({ activityId: item.id, title: item.title, travelDate: day.date })),
  );
  const rows = Array.isArray(raw.items) ? (raw.items as Array<Record<string, unknown>>) : [];
  const items = sights.map((sight) => {
    const row = rows.find((r) => r && r.activityId === sight.activityId) ?? {};
    const saleDate = typeof row.saleDate === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(row.saleDate) ? row.saleDate : '';
    const saleTime = typeof row.saleTime === 'string' && /^([01]\d|2[0-3]):[0-5]\d$/.test(row.saleTime) ? row.saleTime : '';
    const difficulty = typeof row.difficulty === 'string' && ['难', '中', '易', '待核实'].includes(row.difficulty)
      ? row.difficulty
      : '待核实';
    return {
      activityId: sight.activityId,
      title: sight.title,
      travelDate: sight.travelDate,
      ...(typeof row.bookingRequired === 'boolean' ? { bookingRequired: row.bookingRequired } : {}),
      saleDate,
      saleTime,
      difficulty,
      platform: String(row.platform ?? '官方公众号 / 小程序（请核实）').trim() || '官方预约渠道待核实',
      note: String(row.note ?? '手机直连模式未联网核验，请以景区官方公告为准。').trim(),
      sources: [] as Array<{ title: string; url: string }>,
    };
  });
  return {
    signature: '',
    checkedAt: new Date().toISOString(),
    networkAvailable: false,
    items,
  };
}

function normalizeSingleTransferOptions(
  rawOpts: unknown[],
  selfDrive: boolean,
): PlannerTransferOption[] {
  const validModes = new Set<PlannerTransferModeKind>(['walk', 'subway', 'bus', 'taxi', 'drive', 'train', 'flight', 'other']);
  const opts: PlannerTransferOption[] = [];
  for (const rawOpt of rawOpts.slice(0, selfDrive ? 1 : 4)) {
    if (!rawOpt || typeof rawOpt !== 'object') continue;
    const o = rawOpt as Record<string, unknown>;
    const mode: PlannerTransferModeKind = selfDrive
      ? 'drive'
      : validModes.has(o.mode as PlannerTransferModeKind)
        ? (o.mode as PlannerTransferModeKind)
        : 'other';
    const opt: PlannerTransferOption = {
      mode,
      ...(typeof o.recommended === 'boolean' ? { recommended: o.recommended } : {}),
      ...(typeof o.line === 'string' && o.line.trim() ? { line: o.line.trim() } : {}),
      ...(typeof o.fromStation === 'string' && o.fromStation.trim() ? { fromStation: o.fromStation.trim() } : {}),
      ...(typeof o.toStation === 'string' && o.toStation.trim() ? { toStation: o.toStation.trim() } : {}),
      ...(typeof o.transferNote === 'string' && o.transferNote.trim() ? { transferNote: o.transferNote.trim() } : {}),
      ...(typeof o.durationMinutes === 'number' && Number.isFinite(o.durationMinutes) && o.durationMinutes > 0
        ? { durationMinutes: Math.round(o.durationMinutes) }
        : {}),
      ...(typeof o.distanceKm === 'number' && Number.isFinite(o.distanceKm) && o.distanceKm > 0
        ? { distanceKm: Math.round(o.distanceKm * 100) / 100 }
        : {}),
      ...(typeof o.costCents === 'number' && Number.isFinite(o.costCents) && o.costCents >= 0
        ? { costCents: Math.round(o.costCents) }
        : {}),
      ...(o.costUnit === 'person' || o.costUnit === 'vehicle' ? { costUnit: o.costUnit } : {}),
      ...(typeof o.carpoolCostCents === 'number' && Number.isFinite(o.carpoolCostCents) && o.carpoolCostCents >= 0
        ? { carpoolCostCents: Math.round(o.carpoolCostCents) }
        : {}),
      ...(typeof o.carpoolNote === 'string' && o.carpoolNote.trim() ? { carpoolNote: o.carpoolNote.trim() } : {}),
    };
    opts.push(opt);
  }
  return opts;
}

function normalizeMobileTransfers(
  raw: Record<string, unknown>,
  allowedKeys: Set<string>,
  selfDrive: boolean,
): { legs: Record<string, PlannerTransferOption[]> } {
  const items = Array.isArray(raw.items) ? (raw.items as Array<Record<string, unknown>>) : [];
  const legs: Record<string, PlannerTransferOption[]> = {};
  for (const item of items) {
    if (!item || typeof item.key !== 'string' || !allowedKeys.has(item.key)) continue;
    const rawOpts = Array.isArray(item.transferOptions) ? item.transferOptions : [];
    const opts = normalizeSingleTransferOptions(rawOpts, selfDrive);
    if (opts.length) legs[item.key] = opts;
  }
  return { legs };
}

/** 通用公开 GET 文本请求：原生 APK 走 NativeAiBridge（国内受阻域名自动降级走边缘代理），浏览器/PWA 走边缘代理避开 CORS 与网络拦截。 */
async function fetchPublicText(url: string, timeoutMs = 8000, accept = 'application/json'): Promise<string | null> {
  const headers = {
    Accept: accept,
    'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36',
  };
  const bridge = getNativeBridge();
  if (bridge) {
    try {
      const resp = await bridge.httpRequest({ url, method: 'GET', headers, timeoutMs });
      if (resp.status >= 200 && resp.status < 300 && resp.body) {
        return resp.body;
      }
    } catch {
      // 直连失败时尝试边缘代理（如国内访问维基百科）
    }
    if (shouldUseEdgeProxy(url)) {
      try {
        const proxyResp = await bridge.httpRequest({
          url: resolveAiProxyEndpoint(),
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
          body: JSON.stringify({ url, method: 'GET', headers, timeoutMs }),
          timeoutMs: timeoutMs + 4000,
        });
        if (proxyResp.status >= 200 && proxyResp.status < 300) {
          const parsed = JSON.parse(proxyResp.body) as { status?: number; body?: string };
          if (typeof parsed.status === 'number' && parsed.status >= 200 && parsed.status < 300 && typeof parsed.body === 'string') {
            return parsed.body;
          }
        }
      } catch {
        // ignore proxy fallback error
      }
    }
    return null;
  }

  // 浏览器 / PWA：白名单域名优先走边缘代理，避免 CORS 与国内直连超时
  if (shouldUseEdgeProxy(url)) {
    try {
      const resp = await transportHttpRequest({ url, method: 'GET', headers, timeoutMs });
      if (resp.status >= 200 && resp.status < 300 && resp.body) {
        return resp.body;
      }
    } catch {
      // 边缘代理不可用时回退直接 fetch（适用于支持 CORS 的接口）
    }
  }
  const { signal: pubSignal, cleanup: cleanupPub } = createAbortTimeout(timeoutMs);
  try {
    const resp = await fetch(url, {
      method: 'GET',
      headers: { Accept: accept },
      signal: pubSignal,
    });
    if (!resp.ok) return null;
    return await resp.text();
  } catch {
    return null;
  } finally {
    cleanupPub();
  }
}

/** 通用公开 GET JSON 请求：自动兼容原生 APK 与浏览器/PWA 边缘代理。 */
async function fetchPublicJson<T>(url: string, timeoutMs = 8000): Promise<T | null> {
  const text = await fetchPublicText(url, timeoutMs, 'application/json');
  if (!text) return null;
  try {
    return JSON.parse(text) as T;
  } catch {
    return null;
  }
}

/** 通过多源公开图库（百度百科 → 必应图片 → 中文/英文维基百科 → Wikimedia Commons → 城市实景兜底）搜索真实景点实景图。
 * 优先国内直连高速图源，确保全端、任意景点都能稳定搜到清晰实景图。
 */
async function searchMobilePlacePhoto(
  city: string,
  title: string,
  location = '',
  options: { forceRefresh?: boolean; excludeUrl?: string } = {},
): Promise<{ url: string; sourceUrl: string; attribution: string } | null> {
  const forceRefresh = Boolean(options.forceRefresh);
  const excludeUrl = String(options.excludeUrl || '').trim();
  const isExcluded = (u: string) => Boolean(excludeUrl && u && u.trim() === excludeUrl);
  let fallbackExcluded: { url: string; sourceUrl: string; attribution: string } | null = null;
  const acceptOrDefer = (
    candidate: { url: string; sourceUrl: string; attribution: string } | null,
  ): { url: string; sourceUrl: string; attribution: string } | null => {
    if (!candidate) return null;
    if (isExcluded(candidate.url)) {
      if (!fallbackExcluded) fallbackExcluded = candidate;
      return null;
    }
    return candidate;
  };

  const normalizedPlace = plannerPhotoPlaceName(title);
  const cleanTitle = normalizedPlace.replace(/[·•｜|].*$/, '').replace(/（.*?）|\(.*?\)/g, '').trim() || title.trim();
  const shortTitle = cleanTitle
    .replace(/(?:国家级?)?(?:文化旅游区|风景名胜区|旅游度假区|历史文化街区|民俗风貌区|生态旅游区|森林公园|地质公园|遗址公园|步行街|商业街|旅游区|风景区|景区)$/g, '')
    .trim();
  const cleanCity = plannerPhotoCityName(city).replace(/(?:市|自治州|地区|盟)$/, '').trim();
  const cleanLocation = location ? plannerPhotoPlaceName(location).replace(/[·•｜|].*$/, '').replace(/（.*?）|\(.*?\)/g, '').trim() : '';

  const placeCandidates = [...new Set([
    cleanTitle,
    shortTitle && shortTitle.length >= 2 ? shortTitle : '',
    cleanLocation && cleanLocation.length >= 2 && cleanLocation !== cleanTitle ? cleanLocation : '',
  ].filter(Boolean))];

  const queries = [...new Set([
    ...placeCandidates.flatMap((p) => [
      cleanCity && !p.includes(cleanCity) ? `${cleanCity} ${p}` : '',
      p,
    ]),
  ].filter(Boolean))];

  const tradMap: Record<string, string> = {
    園: '园', 臺: '台', 門: '门', 雲: '云', 麗: '丽', 縣: '县', 館: '馆', 區: '区',
    廣: '广', 場: '场', 東: '东', 國: '国', 長: '长', 陽: '阳', 這: '这', 華: '华',
    會: '会', 廟: '庙', 橋: '桥', 樓: '楼', 島: '岛', 嶺: '岭', 峽: '峡', 灣: '湾', 學: '学',
  };
  const norm = (s = '') =>
    s
      .replace(/[園臺門雲麗縣館區廣場東國長陽這華會廟橋樓島嶺峽灣學]/g, (c) => tradMap[c] || c)
      .replace(/[\s·•・（）()《》「」【】\-—–_]+/g, '')
      .toLowerCase();

  const matchesPlace = (text = '') => {
    const nt = norm(text);
    if (!nt) return false;
    for (const candidate of placeCandidates) {
      const nc = norm(candidate);
      if (nc.length >= 2 && (nt.includes(nc) || nc.includes(nt))) return true;
    }
    return false;
  };

  const isBiography = (pageTitle = '', description = '', extract = '') =>
    /\b(born|died|politician|general|emperor|king|queen|actor|actress|singer|author|writer|painter|scientist|athlete|footballer|businessman|military|officer|prime minister|president|statesman)\b|人物|政治家|军人|将军|陆军|海军|元帅|首相|总理|大臣|皇帝|演员|歌手|作家|画家|运动员|科学家|企业家|出生于|生于\d|逝世|（\d{4}年[—–-]\d{4}年）|\(\d{4}[—–-]\d{4}\)/i.test(
      `${pageTitle} ${description} ${extract}`,
    );

  const isBadImage = (url: string, meta = '') => {
    const combined = `${meta} ${url}`;
    if (/\.(svg|pdf|tif|tiff|ogv|webm|gif)(?:$|\?)/i.test(url)) return true;
    if (/locator|flag|coat_of_arms|logo|icon|symbol|emblem|blank|signature|seal|stamp|diagram|chart|blueprint|poster|newspaper|qrcode|avatar/i.test(url)) return true;
    if (/china\s*news\s*service|中新网|中新社|新华社|xinhua|cctv|cgtn|视频截图|screenshot|screencap|press\s*conference|发布会|采访|记者/i.test(combined)) return true;
    if (/portrait|selfie|headshot|group\s*photo|ceremony|opening\s*ceremony|speech|lecture|人像|肖像|合照|合影|自拍|仪式|典礼|演讲|会议/i.test(combined)) return true;
    return false;
  };

  const scoreScenery = (text = '', width = 0, height = 0) => {
    let score = 0;
    if (width > 0 && height > 0) {
      const ratio = width / height;
      if (ratio >= 1.15 && ratio <= 2.4) score += 30;
      else if (ratio >= 0.85) score += 10;
      else score -= 15;
    }
    if (width >= 640) score += 10;
    if (/exterior|building|facade|entrance|view|scenery|landscape|night|panorama|street|plaza|square|hall|外观|全景|夜景|建筑|大门|风景|实景|正门|外景/i.test(text)) {
      score += 25;
    }
    return score;
  };

  const searchBaike = async (keyword: string, checkCityConflict = true) => {
    const baikeUrl = `https://baike.baidu.com/api/openapi/BaikeLemmaCardApi?scope=103&format=json&appid=379020&bk_key=${encodeURIComponent(keyword)}`;
    const data = await fetchPublicJson<{
      title?: string;
      desc?: string;
      abstract?: string;
      url?: string;
      image?: string;
      imageWidth?: number;
      imageHeight?: number;
    }>(baikeUrl, 5500);
    const rawImage = typeof data?.image === 'string' ? data.image.trim() : '';
    const imageUrl = rawImage.replace(/^http:\/\//i, 'https://');
    if (!imageUrl || !imageUrl.startsWith('https://')) return null;
    if (isBiography(data?.title || '', data?.desc || '', data?.abstract || '')) return null;
    if (isBadImage(imageUrl, `${data?.title || ''} ${data?.desc || ''}`)) return null;
    const w = Number(data?.imageWidth || 0);
    const h = Number(data?.imageHeight || 0);
    if (w && w < 200) return null;
    if (w && h && h > w * 2.2) return null;
    if (checkCityConflict && cleanCity) {
      const metaText = `${data?.desc || ''} ${data?.abstract || ''}`;
      if (!metaText.includes(cleanCity)) {
        const nonCityWords = /(?:夜市|城市|都市|集市|菜市|闹市|门市|上市|超市|早市|花市|鱼市|海鲜市|市中心|市区|市集|市场|街市|古市|老市|鬼市|黑市)$/;
        const explicitCities = [...metaText.matchAll(/(?:位于|地处|坐落于|属|在)([\u4e00-\u9fff]{2,5})市/g)]
          .map((m) => m[1])
          .filter((c) => c && !nonCityWords.test(`${c}市`));
        if (explicitCities.length && !explicitCities.some((c) => c === cleanCity || c.endsWith(cleanCity) || cleanCity.endsWith(c))) {
          return null;
        }
      }
    }
    const pageUrl = (data?.url || '').replace(/^http:\/\//i, 'https://') || `https://baike.baidu.com/item/${encodeURIComponent(data?.title || keyword)}`;
    return {
      url: imageUrl,
      sourceUrl: pageUrl,
      attribution: `百度百科 · ${data?.title || keyword}`,
    };
  };

  const searchBingImages = async (keyword: string, labelSuffix = '') => {
    const parseBingHtml = (html: string) => {
      const items: Array<{ t: string; murl: string; turl: string; purl: string; score: number }> = [];
      for (const match of html.matchAll(/\bm=(?:"([^"]+)"|'([^']+)')/g)) {
        const rawAttr = match[1] || match[2] || '';
        if (!rawAttr) continue;
        try {
          const parsed = JSON.parse(
            rawAttr.replace(/&quot;/g, '"').replace(/&#34;/g, '"').replace(/&amp;/g, '&'),
          ) as {
            t?: string;
            murl?: string;
            turl?: string;
            purl?: string;
          };
          const t = String(parsed.t || '');
          const murl = String(parsed.murl || '').replace(/^http:\/\//i, 'https://');
          const turl = String(parsed.turl || '').replace(/^http:\/\//i, 'https://');
          const purl = String(parsed.purl || '');
          const bestUrl = turl.startsWith('https://') ? turl : (murl.startsWith('https://') ? murl : '');
          if (!bestUrl || isExcluded(bestUrl)) continue;
          if (isBadImage(murl || bestUrl, t)) continue;
          if (/地图|路线图|导览图|平面图|攻略图|手绘|票价|时刻表|二维码|微信|小红书封面/i.test(t)) continue;
          const score = scoreScenery(t) + (turl.startsWith('https://') ? 15 : 0);
          items.push({ t, murl, turl, purl, score });
        } catch {
          // skip malformed item
        }
      }
      // 兼容移动端 / 精简版必应 HTML：直接提取必应官方 HTTPS 缩略图 CDN 链接
      if (!items.length) {
        const seenTse = new Set<string>();
        for (const match of html.matchAll(/https:\/\/tse\d*\.mm\.bing\.net\/th\?[^"'\s<>\\]+/g)) {
          const tseUrl = match[0].replace(/&amp;/g, '&');
          if (!tseUrl || seenTse.has(tseUrl) || isExcluded(tseUrl)) continue;
          seenTse.add(tseUrl);
          items.push({ t: keyword, murl: tseUrl, turl: tseUrl, purl: '', score: 10 });
          if (items.length >= 8) break;
        }
      }
      items.sort((a, b) => b.score - a.score);
      return items[0] ?? null;
    };

    const hosts = ['cn.bing.com', 'www.bing.com'];
    for (const host of hosts) {
      const bingUrl = `https://${host}/images/async?q=${encodeURIComponent(keyword)}&first=${forceRefresh ? 2 : 0}&count=16&mmasync=1`;
      const html = await fetchPublicText(bingUrl, 7000, 'text/html');
      if (!html) continue;
      const chosen = parseBingHtml(html);
      if (!chosen) continue;
      const finalUrl = chosen.turl.startsWith('https://') ? chosen.turl : chosen.murl;
      const sourceUrl = chosen.purl.startsWith('https://')
        ? chosen.purl
        : chosen.purl.startsWith('http://')
          ? chosen.purl
          : `https://${host}/images/search?q=${encodeURIComponent(keyword)}`;
      return {
        url: finalUrl,
        sourceUrl,
        attribution: labelSuffix ? `必应实景参考 · ${labelSuffix}` : `必应实景参考 · ${cleanTitle || keyword}`,
      };
    }
    return null;
  };

  // 1) 百度百科（国内直连 HTTPS、覆盖率高、秒开）
  const baikeKeywords = [...new Set([
    ...placeCandidates,
    ...(cleanCity ? placeCandidates.filter((p) => !p.includes(cleanCity)).map((p) => `${cleanCity}${p}`) : []),
  ])].slice(0, 4);
  for (const kw of baikeKeywords) {
    const found = acceptOrDefer(await searchBaike(kw, true));
    if (found) return found;
  }

  // 2) 必应图片（全网高覆盖率，使用必应官方 HTTPS CDN，多候选词依次尝试）
  const bingQueries = [...new Set([
    [cleanCity && !cleanTitle.includes(cleanCity) ? cleanCity : '', cleanTitle, '风景 实景'].filter(Boolean).join(' '),
    shortTitle && shortTitle.length >= 2 && shortTitle !== cleanTitle
      ? [cleanCity && !shortTitle.includes(cleanCity) ? cleanCity : '', shortTitle, '风景 实景'].filter(Boolean).join(' ')
      : '',
    cleanLocation && cleanLocation.length >= 2 && cleanLocation !== cleanTitle
      ? [cleanCity && !cleanLocation.includes(cleanCity) ? cleanCity : '', cleanLocation, '实景'].filter(Boolean).join(' ')
      : '',
    cleanTitle ? `${cleanTitle} 旅游` : '',
    shortTitle && shortTitle.length >= 2 ? shortTitle : '',
  ].filter(Boolean))];
  for (const bq of bingQueries) {
    const bingFound = acceptOrDefer(await searchBingImages(bq));
    if (bingFound) return bingFound;
  }

  // 3) 中文维基百科
  for (const q of queries.slice(0, 3)) {
    const wikiUrl =
      `https://zh.wikipedia.org/w/api.php?action=query&generator=search&gsrsearch=${encodeURIComponent(q)}` +
      '&gsrlimit=6&prop=pageimages|info|description|extracts&piprop=thumbnail|original&pithumbsize=960&inprop=url&exintro=1&exchars=160&explaintext=1&format=json&origin=*';
    const data = await fetchPublicJson<{
      query?: {
        pages?: Record<string, {
          index?: number;
          title?: string;
          description?: string;
          extract?: string;
          fullurl?: string;
          thumbnail?: { source?: string; width?: number; height?: number };
          original?: { source?: string };
        }>;
      };
    }>(wikiUrl, 7000);
    const pages = Object.values(data?.query?.pages ?? {}).sort((a, b) => (a.index ?? 99) - (b.index ?? 99));
    for (const p of pages) {
      const img = p.thumbnail?.source || p.original?.source || '';
      if (!img || !img.startsWith('https://')) continue;
      if (!forceRefresh && !matchesPlace(p.title || '')) continue;
      if (isBiography(p.title, p.description, p.extract)) continue;
      if (isBadImage(img, `${p.title || ''} ${p.description || ''}`)) continue;
      const w = Number(p.thumbnail?.width || 0);
      const h = Number(p.thumbnail?.height || 0);
      if (w && w < 220) continue;
      if (w && h && h > w * 2.2) continue;
      const accepted = acceptOrDefer({
        url: img,
        sourceUrl: p.fullurl || `https://zh.wikipedia.org/wiki/${encodeURIComponent(p.title || q)}`,
        attribution: `维基百科 · ${p.title || q}`,
      });
      if (accepted) return accepted;
    }
  }

  // 4) Wikimedia Commons 实景图
  const stripHtml = (html = '') => html.replace(/<[^>]*>/g, ' ').replace(/&[^;]+;/g, ' ').trim();
  for (const q of queries.slice(0, 2)) {
    const commonsUrl =
      `https://commons.wikimedia.org/w/api.php?action=query&generator=search&gsrnamespace=6&gsrsearch=${encodeURIComponent(q)}` +
      '&gsrlimit=10&prop=imageinfo&iiprop=url|extmetadata|size&iiurlwidth=960&format=json&origin=*';
    const data = await fetchPublicJson<{
      query?: {
        pages?: Record<string, {
          index?: number;
          title?: string;
          imageinfo?: Array<{
            thumburl?: string;
            url?: string;
            descriptionurl?: string;
            width?: number;
            height?: number;
            extmetadata?: {
              Artist?: { value?: string };
              ImageDescription?: { value?: string };
            };
          }>;
        }>;
      };
    }>(commonsUrl, 7000);
    const ranked = Object.values(data?.query?.pages ?? {})
      .map((p) => {
        const info = p.imageinfo?.[0];
        const artist = stripHtml(info?.extmetadata?.Artist?.value || '');
        const desc = stripHtml(info?.extmetadata?.ImageDescription?.value || '');
        const evidence = `${p.title || ''} ${desc}`;
        return {
          p,
          info,
          artist,
          evidence,
          score: scoreScenery(`${evidence} ${artist}`, Number(info?.width || 0), Number(info?.height || 0)),
        };
      })
      .sort((a, b) => b.score - a.score || (a.p.index ?? 99) - (b.p.index ?? 99));
    for (const { info, artist, evidence } of ranked) {
      const img = info?.thumburl || info?.url || '';
      if (!img || !img.startsWith('https://')) continue;
      if (!forceRefresh && !matchesPlace(evidence)) continue;
      if (isBadImage(img, `${evidence} ${artist}`)) continue;
      if (info?.width && info?.height && info.height > info.width * 2.2) continue;
      const accepted = acceptOrDefer({
        url: img,
        sourceUrl: info?.descriptionurl || img,
        attribution: 'Wikimedia Commons 实景图',
      });
      if (accepted) return accepted;
    }
  }

  // 5) 最终保底：放宽为城市风景实景图（百度百科 → 必应 → 中文维基百科 → 必应景点名兜底），确保重新查找一定能找到实景图
  const fallbackTargets = [...new Set([cleanCity, shortTitle, cleanTitle].filter((s) => s && s.length >= 2))];
  for (const target of fallbackTargets) {
    const cityBaike = acceptOrDefer(await searchBaike(target, false));
    if (cityBaike) {
      return { ...cityBaike, attribution: target === cleanCity ? `${cleanCity} 城市实景参考 · 百度百科` : cityBaike.attribution };
    }
    const cityBing = acceptOrDefer(await searchBingImages(`${target} 风景 地标`, target === cleanCity ? `${cleanCity} 城市实景` : target));
    if (cityBing) return cityBing;
    const cityWikiUrl =
      `https://zh.wikipedia.org/w/api.php?action=query&generator=search&gsrsearch=${encodeURIComponent(target)}` +
      '&gsrlimit=4&prop=pageimages|info&piprop=thumbnail|original&pithumbsize=960&inprop=url&format=json&origin=*';
    const cityWiki = await fetchPublicJson<{
      query?: {
        pages?: Record<string, {
          index?: number;
          title?: string;
          fullurl?: string;
          thumbnail?: { source?: string; width?: number; height?: number };
          original?: { source?: string };
        }>;
      };
    }>(cityWikiUrl, 6000);
    const cityPages = Object.values(cityWiki?.query?.pages ?? {}).sort((a, b) => (a.index ?? 99) - (b.index ?? 99));
    for (const p of cityPages) {
      const img = p.thumbnail?.source || p.original?.source || '';
      if (!img || !img.startsWith('https://')) continue;
      if (isBadImage(img, p.title || '')) continue;
      const accepted = acceptOrDefer({
        url: img,
        sourceUrl: p.fullurl || `https://zh.wikipedia.org/wiki/${encodeURIComponent(p.title || target)}`,
        attribution: target === cleanCity ? `${cleanCity} 城市实景参考 · 维基百科` : `维基百科 · ${p.title || target}`,
      });
      if (accepted) return accepted;
    }
  }

  return fallbackExcluded;
}

interface MobileGeoBounds {
  minLon: number;
  minLat: number;
  maxLon: number;
  maxLat: number;
  centerLon: number;
  centerLat: number;
  provinceName: string;
  provinceCode: string;
}

/** 全国 34 省级行政区地理边界 [minLon, minLat, maxLon, maxLat, name]（含适度外扩，杜绝跨省错标如海南飞到江西/山东/台湾）。 */
const CHINA_PROVINCE_BOUNDS: Record<string, [number, number, number, number, string]> = {
  '110000': [115.2, 39.2, 117.7, 41.2, '北京'],
  '120000': [116.5, 38.4, 118.2, 40.4, '天津'],
  '130000': [113.3, 35.9, 120.0, 42.8, '河北'],
  '140000': [110.1, 34.4, 114.7, 40.9, '山西'],
  '150000': [97.0, 37.2, 126.2, 53.5, '内蒙古'],
  '210000': [118.7, 38.6, 125.9, 43.6, '辽宁'],
  '220000': [121.5, 40.7, 131.4, 46.4, '吉林'],
  '230000': [121.0, 43.3, 135.2, 53.7, '黑龙江'],
  '310000': [120.7, 30.5, 122.3, 32.0, '上海'],
  '320000': [116.2, 30.6, 122.1, 35.3, '江苏'],
  '330000': [117.9, 27.0, 123.3, 31.3, '浙江'],
  '340000': [114.7, 29.2, 119.8, 34.8, '安徽'],
  '350000': [115.7, 23.4, 120.8, 28.5, '福建'],
  '360000': [113.4, 24.3, 118.6, 30.2, '江西'],
  '370000': [114.7, 34.2, 122.9, 38.5, '山东'],
  '410000': [110.2, 31.2, 116.8, 36.5, '河南'],
  '420000': [108.2, 28.9, 116.3, 33.4, '湖北'],
  '430000': [108.6, 24.5, 114.4, 30.3, '湖南'],
  '440000': [109.5, 20.0, 117.5, 25.7, '广东'],
  '450000': [104.3, 20.7, 112.2, 26.5, '广西'],
  '460000': [108.3, 17.9, 111.4, 20.4, '海南'],
  '500000': [105.1, 28.0, 110.4, 32.4, '重庆'],
  '510000': [97.2, 25.9, 108.7, 34.5, '四川'],
  '520000': [103.4, 24.5, 109.8, 29.4, '贵州'],
  '530000': [97.3, 21.0, 106.4, 29.4, '云南'],
  '540000': [78.2, 26.7, 99.3, 36.7, '西藏'],
  '610000': [105.3, 31.5, 111.4, 39.7, '陕西'],
  '620000': [92.2, 32.4, 108.9, 43.0, '甘肃'],
  '630000': [89.2, 31.4, 103.2, 39.4, '青海'],
  '640000': [104.1, 35.1, 107.8, 39.5, '宁夏'],
  '650000': [73.4, 34.2, 96.6, 49.3, '新疆'],
  '710000': [119.2, 21.7, 122.2, 25.5, '台湾'],
  '810000': [113.7, 22.0, 114.6, 22.7, '香港'],
  '820000': [113.4, 22.0, 113.7, 22.3, '澳门'],
};

/** 常见县级/海岛/热门景区所属省级编码，补齐 MOBILE_CITY_ADCODES 未覆盖的省直管县市与热门目的地。 */
const EXTRA_PLACE_PROVINCE: Record<string, string> = {
  // 海南全岛 19 市县及常见湾岛名称
  海南: '460000', 海南岛: '460000', 海口: '460000', 三亚: '460000', 三沙: '460000',
  儋州: '460000', 五指山: '460000', 琼海: '460000', 文昌: '460000', 万宁: '460000',
  东方: '460000', 定安: '460000', 屯昌: '460000', 澄迈: '460000', 临高: '460000',
  白沙: '460000', 昌江: '460000', 乐东: '460000', 陵水: '460000', 保亭: '460000', 琼中: '460000',
  棋子湾: '460000', 分界洲岛: '460000', 蜈支洲岛: '460000', 日月湾: '460000', 石梅湾: '460000',
  清水湾: '460000', 海棠湾: '460000', 亚龙湾: '460000', 大东海: '460000', 后海村: '460000',
  // 其他热门县级目的地
  阳朔: '450000', 涠洲岛: '450000', 崇左: '450000', 腾冲: '530000', 瑞丽: '530000',
  建水: '530000', 弥勒: '530000', 泸沽湖: '530000', 景洪: '530000', 九寨沟: '510000',
  稻城: '510000', 都江堰: '510000', 峨眉山: '510000', 康定: '510000', 凤凰: '430000',
  婺源: '360000', 庐山: '360000', 三清山: '360000', 九江: '360000', 赣州: '360000',
  宏村: '340000', 西递: '340000', 乌镇: '330000', 西塘: '330000', 千岛湖: '330000',
  普陀山: '330000', 莫干山: '330000', 平潭: '350000', 武夷山: '350000', 鼓浪屿: '350000',
  霞浦: '350000', 平遥: '140000', 五台山: '140000', 蓬莱: '370000', 曲阜: '370000',
  长白山: '220000', 延吉: '220000', 漠河: '230000', 喀纳斯: '650000', 吐鲁番: '650000',
  赛里木湖: '650000', 伊宁: '650000', 茶卡: '630000', 青海湖: '630000',
  台中: '710000', 台南: '710000', 高雄: '710000', 花莲: '710000', 垦丁: '710000',
};

function resolveMobileProvinceBounds(cityText: string, placeName = ''): MobileGeoBounds | null {
  const combined = `${cityText || ''} ${placeName || ''}`.trim();
  if (!combined) return null;
  const cleanTokens = [
    ...String(cityText || '')
      .split(/[·•・\s/,，\-—]+/)
      .map((s) => s.replace(/(?:黎族苗族|黎族|苗族|藏族|回族|维吾尔|壮族|蒙古族|朝鲜族|傣族|白族|彝族|土家族|布依族|侗族)?(?:特别行政区|自治区|自治州|自治县|省|市|地区|盟|县|区)$/, '').trim())
      .filter(Boolean),
    String(placeName || '').replace(/（[^）]*）|\([^)]*\)/g, '').trim(),
  ].filter(Boolean);

  let provCode = '';
  for (const token of cleanTokens) {
    if (token.length < 2) continue;
    if (EXTRA_PLACE_PROVINCE[token]) {
      provCode = EXTRA_PLACE_PROVINCE[token];
      break;
    }
    const adMatch = MOBILE_CITY_ADCODES.find(([name]) => token === name || token.includes(name) || (token.length >= 2 && name.includes(token)));
    if (adMatch) {
      provCode = adMatch[2];
      break;
    }
    for (const [code, [, , , , pName]] of Object.entries(CHINA_PROVINCE_BOUNDS)) {
      if (token === pName || token.includes(pName)) {
        provCode = code;
        break;
      }
    }
    if (provCode) break;
  }
  if (!provCode) {
    for (const [k, code] of Object.entries(EXTRA_PLACE_PROVINCE)) {
      if (k.length >= 2 && combined.includes(k)) {
        provCode = code;
        break;
      }
    }
  }
  if (!provCode) return null;
  const box = CHINA_PROVINCE_BOUNDS[provCode];
  if (!box) return null;
  const [minLon, minLat, maxLon, maxLat, provinceName] = box;
  return {
    minLon,
    minLat,
    maxLon,
    maxLat,
    centerLon: (minLon + maxLon) / 2,
    centerLat: (minLat + maxLat) / 2,
    provinceName,
    provinceCode: provCode,
  };
}

const mobileCityBoundsCache = new Map<string, MobileGeoBounds | null>();

function computeFeatureBBox(geometry: { type: string; coordinates: unknown } | null | undefined): [number, number, number, number] | null {
  if (!geometry || !geometry.coordinates) return null;
  let minLon = Infinity;
  let minLat = Infinity;
  let maxLon = -Infinity;
  let maxLat = -Infinity;
  const walk = (coords: unknown) => {
    if (!Array.isArray(coords)) return;
    if (coords.length >= 2 && typeof coords[0] === 'number' && typeof coords[1] === 'number') {
      const lon = coords[0];
      const lat = coords[1];
      if (lon < minLon) minLon = lon;
      if (lon > maxLon) maxLon = lon;
      if (lat < minLat) minLat = lat;
      if (lat > maxLat) maxLat = lat;
      return;
    }
    for (const item of coords) walk(item);
  };
  walk(geometry.coordinates);
  if (!Number.isFinite(minLon) || !Number.isFinite(minLat) || !Number.isFinite(maxLon) || !Number.isFinite(maxLat)) {
    return null;
  }
  return [minLon, minLat, maxLon, maxLat];
}

/** 从本地内置省市行政区 GeoJSON 解析目标城市/区县精确地理边界（例如海口市精确边界），彻底杜绝搜到外城或外省。 */
async function resolveMobileCityBounds(
  cityText: string,
  provinceBounds: MobileGeoBounds | null,
): Promise<MobileGeoBounds | null> {
  if (!provinceBounds || !cityText.trim()) return null;
  const tokens = cityText
    .split(/[·•・\s/,，\-—→]+/)
    .map((s) => s.replace(/(?:黎族苗族|黎族|苗族|藏族|回族|维吾尔|壮族|蒙古族|朝鲜族|傣族|白族|彝族|土家族|布依族|侗族)?(?:特别行政区|自治区|自治州|自治县|省|市|地区|盟|县|区)$/, '').trim())
    .filter((s) => s.length >= 2);
  if (!tokens.length) return null;
  const targetToken = tokens[tokens.length - 1];
  if (targetToken === provinceBounds.provinceName) return null;

  const cacheKey = `${provinceBounds.provinceCode}|${targetToken}`;
  if (mobileCityBoundsCache.has(cacheKey)) {
    return mobileCityBoundsCache.get(cacheKey) ?? null;
  }
  try {
    const geo = await loadProvinceMap(provinceBounds.provinceCode);
    const cleanFeatureName = (raw: string) =>
      raw.replace(/(?:黎族苗族|黎族|苗族|藏族|回族|维吾尔|壮族|蒙古族|朝鲜族|傣族|白族|彝族|土家族|布依族|侗族)?(?:特别行政区|自治区|自治州|自治县|省|市|地区|盟|县|区)$/, '').trim();
    const matched = geo.features.find((f) => {
      const name = cleanFeatureName(String(f.properties?.name || ''));
      return name && (name === targetToken || name.includes(targetToken) || targetToken.includes(name));
    });
    if (!matched) {
      mobileCityBoundsCache.set(cacheKey, null);
      return null;
    }
    const bbox = computeFeatureBBox(matched.geometry as unknown as { type: string; coordinates: unknown });
    if (!bbox) {
      mobileCityBoundsCache.set(cacheKey, null);
      return null;
    }
    const [rawMinLon, rawMinLat, rawMaxLon, rawMaxLat] = bbox;
    const centerLon = Array.isArray(matched.properties?.center) && typeof matched.properties.center[0] === 'number'
      ? matched.properties.center[0]
      : (rawMinLon + rawMaxLon) / 2;
    const centerLat = Array.isArray(matched.properties?.center) && typeof matched.properties.center[1] === 'number'
      ? matched.properties.center[1]
      : (rawMinLat + rawMaxLat) / 2;
    // 适度外扩约 15~20km（0.18°），覆盖郊区景点同时严格锁在目标城市范围内
    const pad = 0.18;
    const result: MobileGeoBounds = {
      minLon: Math.max(provinceBounds.minLon, rawMinLon - pad),
      minLat: Math.max(provinceBounds.minLat, rawMinLat - pad),
      maxLon: Math.min(provinceBounds.maxLon, rawMaxLon + pad),
      maxLat: Math.min(provinceBounds.maxLat, rawMaxLat + pad),
      centerLon,
      centerLat,
      provinceName: provinceBounds.provinceName,
      provinceCode: provinceBounds.provinceCode,
    };
    mobileCityBoundsCache.set(cacheKey, result);
    return result;
  } catch {
    mobileCityBoundsCache.set(cacheKey, null);
    return null;
  }
}

function deterministicCityJitter(seed: string): [number, number] {
  let h = 2166136261;
  for (let i = 0; i < seed.length; i += 1) {
    h ^= seed.charCodeAt(i);
    h = Math.imul(h, 16777619);
  }
  const angle = ((h >>> 0) % 360) * (Math.PI / 180);
  const radius = 0.008 + (((h >>> 8) & 0xff) / 255) * 0.014;
  return [Math.sin(angle) * radius, Math.cos(angle) * radius];
}

function haversineKm(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const rad = Math.PI / 180;
  const dLat = (lat2 - lat1) * rad;
  const dLon = (lon2 - lon1) * rad;
  const a = Math.sin(dLat / 2) ** 2 + Math.cos(lat1 * rad) * Math.cos(lat2 * rad) * Math.sin(dLon / 2) ** 2;
  return 6371 * 2 * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

function isWithinGeoBounds(lat: number, lng: number, bounds: MobileGeoBounds | null): boolean {
  if (!bounds) return true;
  return lat >= bounds.minLat && lat <= bounds.maxLat && lng >= bounds.minLon && lng <= bounds.maxLon;
}

/** 通过 维基百科 / Photon / OpenStreetMap Nominatim 公开地理编码接口获取景点 WGS84 坐标（带省市地理边界约束，杜绝跨省误标）。 */
async function locateSingleMobilePlace(
  place: { key: string; name: string; city?: string },
  fallbackBounds: MobileGeoBounds | null = null,
): Promise<{
  key: string;
  status: 'located' | 'unresolved';
  latitude?: number;
  longitude?: number;
  label?: string;
  source?: string;
  sourceUrl?: string;
  precision?: 'place' | 'area';
  coordinateSystem?: string;
  reason?: string;
  candidates?: Array<{ latitude: number; longitude: number; label: string; source?: string; precision?: 'area' | 'place' }>;
}> {
  const name = String(place.name || '').trim();
  const city = String(place.city || '').trim();
  // 处理 "云南保山·腾冲" / "保山·腾冲" 这类复合地名，拆出最具体的区县/市名
  const cityParts = city
    .split(/[·•・\s/,，]+/)
    .map((s) => s.replace(/(?:市|自治州|地区|县|区)$/, '').trim())
    .filter(Boolean);
  const specificCity = cityParts[cityParts.length - 1] || city.replace(/(?:市|自治州|地区)$/, '').trim();
  // 去掉括号内的冗长说明（如 "和顺古镇景区（和顺图书馆、弯楼子民居博物馆…）" -> "和顺古镇景区"）
  const baseName = name.replace(/（[^）]*）|\([^)]*\)/g, '').replace(/[·•・]/g, ' ').replace(/市区$/g, '').trim();
  const shortScenic = baseName
    .replace(/(?:国家级?)?(?:文化旅游区|风景名胜区|旅游度假区|海洋公园|森林公园|地质公园|风景区|旅游区|景区|公园|博物馆|纪念馆)$/, '')
    .trim();
  const looksChinese = /[\u4e00-\u9fff]/.test(`${city}${name}`);
  const inChina = (lat: number, lng: number) => lat >= 17 && lat <= 55 && lng >= 72 && lng <= 136;

  // 解析目标省/区域边界与目标城市精确边界，防止同名景点飞到外省或外城（例如海口只搜海口，海南只搜海南）
  const provinceBounds = resolveMobileProvinceBounds(city, baseName) ?? fallbackBounds;
  const cityBounds = await resolveMobileCityBounds(city || baseName, provinceBounds);
  const strictBounds = cityBounds ?? provinceBounds;
  const provPrefix = provinceBounds?.provinceName && !city.includes(provinceBounds.provinceName)
    ? provinceBounds.provinceName
    : '';

  const withinBounds = (lat: number, lng: number, bounds: MobileGeoBounds | null) => {
    if (looksChinese && !inChina(lat, lng)) return false;
    return isWithinGeoBounds(lat, lng, bounds);
  };

  const scenicQueries = [...new Set([
    specificCity && baseName && !baseName.includes(specificCity) ? `${specificCity} ${baseName}` : baseName,
    provPrefix && baseName && !baseName.includes(provPrefix) ? `${provPrefix} ${baseName}` : '',
    specificCity && shortScenic && shortScenic.length >= 2 && !shortScenic.includes(specificCity)
      ? `${specificCity} ${shortScenic}`
      : '',
    provPrefix && shortScenic && shortScenic.length >= 2 && !shortScenic.includes(provPrefix)
      ? `${provPrefix} ${shortScenic}`
      : '',
    baseName,
    shortScenic.length >= 2 && shortScenic !== baseName ? shortScenic : '',
  ].filter(Boolean))];

  // 0) 优先查中文维基百科精确景点坐标（国内知名景区覆盖率极高，先锁目标城市，再放宽至同省）
  for (const activeBounds of cityBounds && provinceBounds ? [cityBounds, provinceBounds] : [strictBounds]) {
    for (const q of scenicQueries.slice(0, 2)) {
      const wikiCoordUrl =
        `https://zh.wikipedia.org/w/api.php?action=query&generator=search&gsrsearch=${encodeURIComponent(q)}` +
        '&gsrlimit=6&prop=coordinates|info&inprop=url&format=json&origin=*';
      const wiki = await fetchPublicJson<{
        query?: {
          pages?: Record<string, {
            index?: number;
            title?: string;
            fullurl?: string;
            coordinates?: Array<{ lat?: number; lon?: number }>;
          }>;
        };
      }>(wikiCoordUrl, 5500);
      const wikiPages = Object.values(wiki?.query?.pages ?? {}).sort((a, b) => (a.index ?? 99) - (b.index ?? 99));
      for (const p of wikiPages) {
        const c = p.coordinates?.[0];
        if (!c || !Number.isFinite(c.lat) || !Number.isFinite(c.lon)) continue;
        const lat = Number(c.lat);
        const lng = Number(c.lon);
        if (!withinBounds(lat, lng, activeBounds)) continue;
        // 避免匹配到毫不相干词条：标题需与景点名有明确重叠
        const title = String(p.title || '');
        const cleanKey = shortScenic.length >= 2 ? shortScenic : baseName;
        if (cleanKey.length >= 2 && !title.includes(cleanKey) && !cleanKey.includes(title) && !title.includes(cleanKey.slice(0, 2))) {
          continue;
        }
        return {
          key: place.key,
          status: 'located',
          latitude: lat,
          longitude: lng,
          label: title || baseName,
          source: '维基百科坐标',
          sourceUrl: p.fullurl || `https://zh.wikipedia.org/wiki/${encodeURIComponent(title || q)}`,
          precision: 'place',
          coordinateSystem: 'WGS84',
        };
      }
    }
  }

  const cityFallbackQueries = [...new Set([
    provPrefix && specificCity ? `${provPrefix} ${specificCity}` : '',
    specificCity,
    cityParts[0] && cityParts[0] !== specificCity ? cityParts[0] : '',
  ].filter(Boolean))];
  const queries = [...new Set([
    ...scenicQueries,
    specificCity && baseName ? `${baseName} ${specificCity}` : '',
    ...cityFallbackQueries,
  ].filter(Boolean))];

  const scoreCandidate = (
    cand: { latitude: number; longitude: number; label: string; state?: string; city?: string; county?: string },
    anchorBounds: MobileGeoBounds | null,
  ) => {
    let score = 0;
    const text = `${cand.label} ${cand.state || ''} ${cand.city || ''} ${cand.county || ''}`;
    if (anchorBounds?.provinceName && text.includes(anchorBounds.provinceName)) score += 60;
    if (specificCity && text.includes(specificCity)) score += 55;
    if (shortScenic.length >= 2 && text.includes(shortScenic)) score += 35;
    if (anchorBounds) {
      const dist = haversineKm(cand.latitude, cand.longitude, anchorBounds.centerLat, anchorBounds.centerLon);
      score -= Math.min(45, dist / 12);
    }
    return score;
  };

  // 先在目标城市精确边界内检索（例如海口只搜海口），若未命中再放宽至同省边界（兼顾跨区县/海岛景区），绝不越省
  const searchPhases: Array<{ bounds: MobileGeoBounds | null; queryList: string[] }> = cityBounds && provinceBounds
    ? [
        { bounds: cityBounds, queryList: scenicQueries },
        { bounds: provinceBounds, queryList: scenicQueries.slice(0, 4) },
        { bounds: cityBounds, queryList: cityFallbackQueries },
      ]
    : [{ bounds: strictBounds, queryList: queries }];

  for (const phase of searchPhases) {
    const activeBounds = phase.bounds;
    const photonBias = activeBounds
      ? `&lat=${activeBounds.centerLat.toFixed(4)}&lon=${activeBounds.centerLon.toFixed(4)}&bbox=${activeBounds.minLon.toFixed(3)},${activeBounds.minLat.toFixed(3)},${activeBounds.maxLon.toFixed(3)},${activeBounds.maxLat.toFixed(3)}`
      : '';
    const nomViewbox = activeBounds
      ? `&viewbox=${activeBounds.minLon.toFixed(3)},${activeBounds.maxLat.toFixed(3)},${activeBounds.maxLon.toFixed(3)},${activeBounds.minLat.toFixed(3)}&bounded=1`
      : '';

    for (let qi = 0; qi < phase.queryList.length; qi += 1) {
      const q = phase.queryList[qi];
      const isCityFallback = cityFallbackQueries.includes(q) && q !== baseName && q !== shortScenic;

      // 1) Komoot Photon（带省市 bbox + center 偏置，严格校验目标范围边界）
      const photonUrl = `https://photon.komoot.io/api/?q=${encodeURIComponent(q)}&limit=8${photonBias}`;
      const photon = await fetchPublicJson<{
        features?: Array<{
          geometry?: { coordinates?: [number, number] };
          properties?: { name?: string; city?: string; county?: string; state?: string; country?: string };
        }>;
      }>(photonUrl, 6000);
      const photonHits = (photon?.features ?? [])
        .map((f) => {
          const coords = f.geometry?.coordinates;
          if (!coords || coords.length < 2) return null;
          const [lng, lat] = coords;
          if (!Number.isFinite(lat) || !Number.isFinite(lng)) return null;
          if (!withinBounds(lat, lng, activeBounds)) return null;
          const p = f.properties ?? {};
          const label = [p.name, p.county || p.city, p.state].filter(Boolean).join(' · ') || q;
          return {
            latitude: lat,
            longitude: lng,
            label,
            state: p.state,
            city: p.city,
            county: p.county,
            source: 'OpenStreetMap',
            precision: (isCityFallback ? 'area' : 'place') as 'area' | 'place',
          };
        })
        .filter((x): x is NonNullable<typeof x> => Boolean(x))
        .sort((a, b) => scoreCandidate(b, activeBounds) - scoreCandidate(a, activeBounds));

      if (photonHits.length) {
        const best = photonHits[0];
        return {
          key: place.key,
          status: 'located',
          latitude: best.latitude,
          longitude: best.longitude,
          label: best.label,
          source: best.source,
          sourceUrl: `https://www.openstreetmap.org/?mlat=${best.latitude}&mlon=${best.longitude}#map=15/${best.latitude}/${best.longitude}`,
          precision: best.precision,
          coordinateSystem: 'WGS84',
          ...(photonHits.length > 1 ? {
            candidates: photonHits.slice(0, 4).map(({ latitude, longitude, label, source, precision }) => ({
              latitude, longitude, label, source, precision,
            })),
          } : {}),
        };
      }

      // 2) OpenStreetMap Nominatim 兜底（带 viewbox + bounded=1 严格约束在目标城市/省范围内）
      const nomUrl = `https://nominatim.openstreetmap.org/search?q=${encodeURIComponent(q)}&format=json&limit=6&accept-language=zh-CN${nomViewbox}`;
      const nom = await fetchPublicJson<Array<{ lat?: string; lon?: string; display_name?: string }>>(nomUrl, 6500);
      const nomHits = (Array.isArray(nom) ? nom : [])
        .map((item) => {
          const lat = Number(item.lat);
          const lng = Number(item.lon);
          if (!Number.isFinite(lat) || !Number.isFinite(lng)) return null;
          if (!withinBounds(lat, lng, activeBounds)) return null;
          return {
            latitude: lat,
            longitude: lng,
            label: String(item.display_name || q).split(',').slice(0, 3).join(' · '),
            source: 'OpenStreetMap',
            precision: (isCityFallback ? 'area' : 'place') as 'area' | 'place',
          };
        })
        .filter((x): x is NonNullable<typeof x> => Boolean(x))
        .sort((a, b) => scoreCandidate(b, activeBounds) - scoreCandidate(a, activeBounds));

      if (nomHits.length) {
        const best = nomHits[0];
        return {
          key: place.key,
          status: 'located',
          latitude: best.latitude,
          longitude: best.longitude,
          label: best.label,
          source: best.source,
          sourceUrl: `https://www.openstreetmap.org/?mlat=${best.latitude}&mlon=${best.longitude}#map=15/${best.latitude}/${best.longitude}`,
          precision: best.precision,
          coordinateSystem: 'WGS84',
          ...(nomHits.length > 1 ? { candidates: nomHits.slice(0, 4) } : {}),
        };
      }
    }
  }

  // 3) 最终保底：若外部地图接口未收录该小众景点，直接落点在目标城市（或省）内置行政区中心附近，确保不丢失且绝不飘到外地
  if (strictBounds) {
    const [dLat, dLng] = deterministicCityJitter(`${city}|${baseName}`);
    const lat = Math.min(strictBounds.maxLat, Math.max(strictBounds.minLat, strictBounds.centerLat + dLat));
    const lng = Math.min(strictBounds.maxLon, Math.max(strictBounds.minLon, strictBounds.centerLon + dLng));
    return {
      key: place.key,
      status: 'located',
      latitude: lat,
      longitude: lng,
      label: [specificCity || strictBounds.provinceName, baseName].filter(Boolean).join(' · ') || baseName,
      source: '城市区域参考定位',
      sourceUrl: `https://www.openstreetmap.org/?mlat=${lat}&mlon=${lng}#map=13/${lat}/${lng}`,
      precision: 'area',
      coordinateSystem: 'WGS84',
    };
  }

  return {
    key: place.key,
    status: 'unresolved',
    reason: '未检索到精确坐标，可点击地图手动标点',
  };
}

const mobilePhotoCache = new Map<string, { url: string; sourceUrl: string; attribution: string } | null>();
const mobileGeoCache = new Map<string, Awaited<ReturnType<typeof locateSingleMobilePlace>>>();

async function runWithConcurrency<T, R>(
  items: T[],
  limit: number,
  worker: (item: T, index: number) => Promise<R>,
): Promise<R[]> {
  const results = new Array<R>(items.length);
  let cursor = 0;
  const runWorker = async () => {
    while (cursor < items.length) {
      const idx = cursor;
      cursor += 1;
      results[idx] = await worker(items[idx], idx);
    }
  };
  const workers = Array.from({ length: Math.min(Math.max(1, limit), items.length) }, () => runWorker());
  await Promise.all(workers);
  return results;
}

/** 生成行程后限时并发预取景点实景图（默认 4.5s 上限），让行程一展示就能直接看到实景照片，未赶上的再由卡片后台自动补齐。 */
async function prefetchMobilePlanPhotos(content: PlannerContent, budgetMs = 4500): Promise<void> {
  const sights = content.days
    .flatMap((day) => day.activities)
    .filter((act) => act.kind === 'sight' && !act.photo);
  if (!sights.length) return;
  const work = runWithConcurrency(sights, 4, async (act) => {
    const queryTitle = (act.photoQuery || act.title).trim();
    const cacheKey = `${act.city.trim()}|${queryTitle}`;
    try {
      if (mobilePhotoCache.has(cacheKey)) {
        const cached = mobilePhotoCache.get(cacheKey);
        if (cached) act.photo = cached;
        return;
      }
      const found = await searchMobilePlacePhoto(act.city, queryTitle, act.location);
      mobilePhotoCache.set(cacheKey, found);
      if (mobilePhotoCache.size > 300) {
        const firstKey = mobilePhotoCache.keys().next().value;
        if (firstKey) mobilePhotoCache.delete(firstKey);
      }
      if (found) act.photo = found;
    } catch {
      // 单张失败不阻塞整份行程
    }
  });
  await Promise.race([
    work,
    new Promise<void>((resolve) => setTimeout(resolve, budgetMs)),
  ]);
}

  if (endpoint === 'generate') {
    onProgress('规划行程中…');
    const req = normalizeMobileRequest(payload.request);
    const expectedDays = req.endDate ? plannerDayCount(req.startDate, req.endDate) : (req.days ?? 3);
    const selfDrive = isSelfDriveTransport(req.transport);
    const transitRule = selfDrive
      ? '市内交通卡填 1 条自驾项：transferOptions:[{"mode":"drive","recommended":true,"distanceKm":4.2,"durationMinutes":14}]，transportMode写"自驾"。'
      : '市内交通卡（kind:"transport"）仅写 transportMode 与 distanceKm，不要展开 transferOptions（系统会在展示后异步补全详细换乘方案）。';
    const sys = [
      '你是周游地图专业中文旅行规划师。请严格返回紧凑合法 JSON 对象，不要输出 Markdown 围栏或多余说明。',
      `必须严格按以下精简结构返回，共 ${expectedDays} 天（从 ${req.startDate} 起连续每一天，每天 3~5 个核心活动，简洁实用勿冗长）：`,
      '{"title":"行程标题","summary":"30字内亮点概要","cities":[{"name":"城市名"}],"constraints":["约束"],"warnings":["实用提醒"],"days":[{"date":"YYYY-MM-DD","title":"当天主题","weather":"简短天气","activities":[{"kind":"sight|food|transport|rest","period":"morning|noon|afternoon|evening","startTime":"09:00","endTime":"11:30","title":"活动名","city":"城市","location":"具体地点","photoQuery":"规范景点名","description":"国家5A级景区 · 18~35字核心特色","costYuan":60}],"lodging":{"city":"城市","area":"推荐住宿片区","searchKeyword":"酒店搜索词","reason":"15字内选址理由","nightlyCostYuan":350}}],"alternatives":[{"title":"备选景点","city":"城市","reason":"15字内理由","rainyDay":true}]}',
      '字段精简要求：1）活动直接写整数人民币 costYuan（免费写 0，住宿写 nightlyCostYuan），不要写冗长的 costs 数组，系统会自动展开明细；2）每个 sight 必须写规范 photoQuery（不加玩法词或括号，方便精准配图），并在 description 注明 5A/4A 级别与特色；3）alternatives 写 2~3 个即可；4）省略 id、空 transportMode、null 的 meal 与 unvisitedHighlights（系统展示后自动补全）。',
      transitRule,
      '注意：最后一天 lodging 必须为 null；kind 仅取 sight/food/transport/rest；period 仅取 morning/noon/afternoon/evening。',
    ].join('\n');
    const isGuestGen = !getCloudToken();
    if (isGuestGen) {
      activeGuestGenerationSessionId = `gs_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
    }
    try {
      const res = await callMobileModel(sys, `旅行需求：\n${JSON.stringify(req)}`, { maxTokens: 6500, jsonMode: true, signal });
      onProgress('整理路线、预算与实景配图…');
      const raw = extractJsonObject<Record<string, unknown>>(res.text);
      const content = normalizeMobilePlanContent(raw, req);
      // 限时并发预取景点实景图，让行程一出现就带真实配图
      await prefetchMobilePlanPhotos(content, 4500);
      if (isGuestGen && res.provider === FREE_TRIAL_PROVIDER_ID) {
        markGuestAiTrialUsed();
      }
      return { content } as unknown as T;
    } finally {
      if (isGuestGen) activeGuestGenerationSessionId = null;
    }
  }

  if (endpoint === 'chat') {
    onProgress('AI 思考中…');
    const baseVersion = Number(payload.baseVersion ?? (payload.plan as AiTravelPlan | undefined)?.version ?? 1);
    const scopeId = typeof payload.scopeId === 'string' && payload.scopeId.trim() ? payload.scopeId.trim() : null;
    const mode = typeof payload.mode === 'string' ? payload.mode : '';
    const forceEdit = mode === 'edit' || mode === 'apply-suggestion';
    if (payload.activityGuide === true) {
      const sys = '你是周游地图专业旅行攻略助手。请直接输出清晰、实用、分段的中文攻略正文，使用【短标题】分段，不要输出 JSON，不要使用 ** 星号或 Markdown 井号。';
      const res = await callMobileModel(sys, String(payload.message ?? ''), { maxTokens: 3000, signal });
      return { action: 'answer', answer: res.text.trim(), baseVersion, scopeId } as unknown as T;
    }
    const plan = payload.plan as AiTravelPlan | undefined;
    const origContent = plan?.content;

    const looksLikeRawJson = (raw: string): boolean => {
      const s = raw.trim();
      if (!s) return false;
      if (/^```(?:json)?/i.test(s) && /"(?:action|days|activities|startTime|unitPriceCents|content|patchDays)"/.test(s)) return true;
      if ((s.startsWith('{') || s.startsWith('[')) && /"(?:action|days|activities|startTime|unitPriceCents|content|patchDays)"/.test(s)) return true;
      if (/"(?:startTime|endTime|unitPriceCents|transportMode|fromActivityId|toActivityId|sourceIds)"\s*:/.test(s)) return true;
      return false;
    };

    const centsToYuan = (cents: number | null | undefined): number | null =>
      typeof cents === 'number' && Number.isFinite(cents) ? Math.round(cents) / 100 : null;

    // 精简发给 AI 的当前行程上下文：同时带上同行人数、页面「费用概览」真实汇总和每项费用的计费 unit 与实际小计，
    // 彻底避免 AI 误把单人价当总价（或反之）导致回答金额与页面「费用概览」不同步。
    const compactPlanForChat = (c: PlannerContent) => {
      const budget = calculatePlannerBudget(c);
      const itemTotalById = new Map(budget.items.map((item) => [item.id, item.totalCents]));
      const party = plannerParty(c.request);
      const rooms = c.request.rooms ?? Math.ceil(c.request.people / 2);
      const compactCosts = (costs: PlannerCost[] | undefined) =>
        (Array.isArray(costs) ? costs : []).map((item) => ({
          id: item.id,
          label: item.label,
          category: item.category,
          unit: item.unit,
          unitPriceYuan: centsToYuan(item.unitPriceCents),
          ...(item.quantity !== 1 ? { quantity: item.quantity } : {}),
          ...(item.occurrences !== 1 ? { occurrences: item.occurrences } : {}),
          lineTotalYuan: centsToYuan(itemTotalById.get(item.id) ?? null),
        }));
      return {
        title: c.title,
        summary: String(c.summary || '').slice(0, 140),
        cities: c.cities.map((x) => x.name),
        party: {
          people: c.request.people,
          adults: party.adults,
          ...(party.students ? { students: party.students } : {}),
          ...(party.seniors ? { seniors: party.seniors } : {}),
          ...(party.children ? { children: party.children } : {}),
          rooms,
          ...(c.request.budgetCents !== null ? { targetBudgetYuan: centsToYuan(c.request.budgetCents) } : {}),
        },
        budgetOverview: {
          totalYuan: centsToYuan(budget.totalCents),
          perPersonYuan: centsToYuan(Math.round(budget.totalCents / Math.max(1, c.request.people))),
          categories: {
            transport: centsToYuan(budget.categories.transport),
            lodging: centsToYuan(budget.categories.lodging),
            tickets: centsToYuan(budget.categories.tickets),
            food: centsToYuan(budget.categories.food),
            other: centsToYuan(budget.categories.other),
          },
        },
        days: c.days.map((d, idx) => ({
          dayIndex: idx + 1,
          date: d.date,
          title: d.title,
          ...(d.weather ? { weather: d.weather } : {}),
          activities: d.activities.map((a) => {
            const costs = compactCosts(a.costs);
            return {
              id: a.id,
              kind: a.kind,
              period: a.period,
              startTime: a.startTime,
              endTime: a.endTime,
              title: a.title,
              city: a.city,
              ...(a.location && a.location !== a.title ? { location: a.location } : {}),
              ...(a.description ? { description: a.description.slice(0, 60) } : {}),
              ...(a.transportMode ? { transportMode: a.transportMode } : {}),
              ...(a.meal ? { meal: a.meal } : {}),
              ...(a.locked ? { locked: true } : {}),
              ...(costs.length ? { costs } : {}),
            };
          }),
          lodging: d.lodging
            ? {
                city: d.lodging.city,
                area: d.lodging.area,
                ...(d.lodging.reason ? { reason: d.lodging.reason.slice(0, 40) } : {}),
                ...(d.lodging.costs.length ? { costs: compactCosts(d.lodging.costs) } : {}),
              }
            : null,
        })),
      };
    };

    const preserveExistingPhotos = (next: PlannerContent, prev: PlannerContent): PlannerContent => {
      type ActivityPhoto = NonNullable<PlannerActivity['photo']>;
      const photoById = new Map<string, ActivityPhoto>();
      const photoByPlace = new Map<string, ActivityPhoto>();
      for (const day of prev.days) {
        for (const act of day.activities) {
          if (!act.photo) continue;
          photoById.set(act.id, act.photo);
          const key = `${act.city}|${(act.photoQuery || act.title).trim()}`;
          if (!photoByPlace.has(key)) photoByPlace.set(key, act.photo);
        }
      }
      return {
        ...next,
        days: next.days.map((day) => ({
          ...day,
          activities: day.activities.map((act) => {
            if (act.photo) return act;
            const placeKey = `${act.city}|${(act.photoQuery || act.title).trim()}`;
            const reused = photoByPlace.get(placeKey) ?? (photoById.get(act.id) && prev.days.flatMap((d) => d.activities).find((a) => a.id === act.id)?.title === act.title ? photoById.get(act.id) : null);
            return reused ? { ...act, photo: reused } : act;
          }),
        })),
      };
    };

    const scopedDayIdx = scopeId && origContent
      ? origContent.days.findIndex((d) => d.activities.some((a) => a.id === scopeId))
      : -1;
    const scopedActivity = scopedDayIdx >= 0 && origContent
      ? origContent.days[scopedDayIdx].activities.find((a) => a.id === scopeId) ?? null
      : null;

    const sys = scopedActivity && origContent
      ? [
          '你是周游地图 AI 旅行助手。请严格返回单个合法 JSON 对象，不要输出 Markdown 代码块或任何多余文字；回答正文使用简洁中文，不要使用 ** 星号。',
          `当前局部修改目标：第 ${scopedDayIdx + 1} 天（${origContent.days[scopedDayIdx].date}）的活动 id="${scopedActivity.id}"（${scopedActivity.title}）。`,
          forceEdit
            ? '用户已明确要求直接修改该活动，请必须返回：{"action":"revision","summary":"一句话改动说明","activity":{"id":"保持原id","kind":"sight|food|transport|rest","period":"morning|noon|afternoon|evening","startTime":"HH:MM","endTime":"HH:MM","title":"活动名","city":"城市","location":"具体地点","photoQuery":"规范景点名（非景点可省略）","description":"简明特色描述","transportMode":"","meal":null,"costs":[{"id":"c1","label":"费用项","category":"tickets|food|transport|lodging|other","unit":"person|ticket|room|vehicle|group","unitPriceCents":0,"quantity":1,"occurrences":1}]}}'
            : '- 若是咨询问答，返回：{"action":"answer","answer":"清晰中文回答"}\n- 若用户明确要求修改该活动，返回：{"action":"revision","summary":"一句话改动说明","activity":{修改后的该活动对象，id必须保持原值}}',
          '注意：只需返回该单个 activity 对象，不要输出其他天或其他活动；所有金额为人民币整数分；费用计费规则：unit="person"会自动乘总人数，unit="ticket"会自动乘各人群人数，unit="room"会自动乘房间数，unit="group"或"vehicle"为整组/整车总价（不乘人数）；切勿把多人总价填进 unit="person" 或 "ticket"；省略值为 null 的无关字段以保持紧凑。',
        ].join('\n')
      : [
          '你是周游地图 AI 旅行助手。请严格返回单个合法 JSON 对象，不要输出 Markdown 代码块或任何多余文字；回答正文使用简洁中文分段，不要使用 ** 星号。',
          forceEdit
            ? '用户已明确要求直接修改行程，请返回：{"action":"revision","summary":"一句话改动说明","planTitle":"若行程名称需同步更新则填，否则省略","planSummary":"同步更新后的行程总览摘要（2~3句概括全程路线与看点，不写修改过程）","cities":["同步更新后的途经城市名列表（若城市有增减）"],"patchDays":[必须包含本次所有修改、补全或清空的天对象]}'
            : '- 若是咨询问答或方案建议，返回：{"action":"answer","answer":"你的清晰中文回答"}\n- 当用户要求修改、补全、清空/删除某几天行程、更新每日行程、调整/同步费用到费用概览、替换或重排日程时，返回：{"action":"revision","summary":"一句话改动说明","planTitle":"可选，若标题变化则更新","planSummary":"同步更新后的行程总览摘要（2~3句概括全程，不写修改过程）","cities":["可选，若途经城市变化则更新"],"patchDays":[必须包含本次所有修改、补全或清空的天对象]}',
          'patchDays 对应页面中的「每日行程」模块（DAY 1 ~ DAY N），每天格式：{"dayIndex":5,"date":"YYYY-MM-DD","title":"当天主题（若清空留白可写“待规划”）","weather":"天气或季节说明","activities":[{"id":"d5-a1","kind":"sight|food|transport|rest","period":"morning|noon|afternoon|evening","startTime":"09:00","endTime":"11:30","title":"活动名","city":"城市","location":"具体地点","photoQuery":"规范景点名","description":"简明特色","transportMode":"","meal":null,"costs":[{"id":"c5-1","label":"门票","category":"tickets","unit":"ticket","unitPriceCents":6000,"quantity":1,"occurrences":1}]}],"lodging":{"city":"城市","area":"住宿片区","searchKeyword":"酒店搜索词","reason":"选址理由","costs":[{"id":"l5","label":"住宿","category":"lodging","unit":"room","unitPriceCents":35000,"quantity":1,"occurrences":1}]}}',
          '关键规则：1）修改或补全某一天时，必须在 patchDays 中给出该天完整的 dayIndex、date、title、activities（一般至少 2 项真实活动，含餐饮/景点/交通及预估费用 costs）与 lodging；2）若用户明确要求删除/清空某一天或后面几天的行程以留白重新规划，请在 patchDays 中输出这些天，将 activities 设为 []（如需同时清空住宿则将 lodging 设为 null），绝不要拒绝清空或硬塞占位活动；3）费用概览由系统根据每日活动与住宿的 costs 自动实时汇总：unit="person" 会自动乘以 party.people（unitPriceCents 必须填人均单价），unit="ticket" 会自动乘以人数（填单张成人票价），unit="room" 会自动乘以 rooms（填每间每晚单价），unit="group" 或 "vehicle" 才是多人合计/整单/整车总价（不乘人数）。当用户核对预算或要求“同步到费用概览”时，必须核对 budgetOverview 与每项 lineTotalYuan，通过 patchDays 准确修改对应活动/住宿的 costs（多人合餐/总价用 unit:"group" 或换算成人均单价配 unit:"person"），严禁把多人总价填进 unit:"person"/"ticket" 导致金额翻倍；4）同时输出同步后的 planSummary（以及变动时的 planTitle、cities）；5）未改的天不要重复输出，系统会自动保留原样与照片；6）已锁定（locked:true）的活动不得修改或删除；7）最后一天 lodging 必须为 null；8）金额为人民币整数分；9）省略无关的 null 字段保持输出紧凑完整。',
        ].join('\n');

    const recentHistory = Array.isArray(plan?.messages)
      ? plan.messages
          .slice(-6)
          .map((m) => `${m.role === 'user' ? '用户' : '助手'}：${String(m.text || '').slice(0, 260)}`)
          .join('\n')
      : '';

    const userMsg = origContent
      ? [
          `当前行程（含总览与每日行程 DAY 1~DAY ${origContent.days.length}）：${JSON.stringify(compactPlanForChat(origContent))}`,
          recentHistory ? `最近对话上下文：\n${recentHistory}` : '',
          `用户最新消息：${String(payload.message ?? '')}`,
        ].filter(Boolean).join('\n')
      : `用户消息：${String(payload.message ?? '')}`;

    type ChatRevisionJson = {
      action?: string;
      answer?: string;
      reply?: string;
      summary?: string;
      planTitle?: string;
      planSummary?: string;
      cities?: unknown[];
      activity?: Record<string, unknown>;
      patchDays?: unknown[];
      updatedDays?: unknown[];
      revisedDays?: unknown[];
      days?: unknown[];
      content?: Record<string, unknown>;
      plan?: Record<string, unknown>;
      itinerary?: Record<string, unknown>;
      schedule?: unknown[];
    };

    const parseDayIndexToken = (raw: unknown): number => {
      if (typeof raw === 'number' && Number.isInteger(raw)) return raw;
      const s = String(raw ?? '').trim();
      if (!s) return 0;
      const m = s.match(/(?:day|d|第)\s*(\d{1,2})\s*天?/i) ?? s.match(/^(\d{1,2})$/);
      return m ? Number(m[1]) : 0;
    };

    const matchPatchDayIndex = (
      rawObj: Record<string, unknown>,
      idx: number,
      totalCount: number,
      nextDays: PlannerDay[],
    ): number => {
      const rawDate = typeof rawObj.date === 'string' ? rawObj.date.trim() : '';
      if (rawDate) {
        const exact = nextDays.findIndex((d) => d.date === rawDate);
        if (exact >= 0) return exact;
        // 兼容 2027-2-1 / 02-01 / 02/01 / 2月1日 等不规范日期写法
        const ymd = rawDate.match(/(\d{4})[-/.年](\d{1,2})[-/.月](\d{1,2})/);
        if (ymd) {
          const normalizedYmd = `${ymd[1]}-${ymd[2].padStart(2, '0')}-${ymd[3].padStart(2, '0')}`;
          const byYmd = nextDays.findIndex((d) => d.date === normalizedYmd);
          if (byYmd >= 0) return byYmd;
          const mdTail = `-${ymd[2].padStart(2, '0')}-${ymd[3].padStart(2, '0')}`;
          const byMd = nextDays.findIndex((d) => d.date.endsWith(mdTail));
          if (byMd >= 0) return byMd;
        }
        const md = rawDate.match(/(?:^|[^\d])(\d{1,2})[-/.月](\d{1,2})/);
        if (md) {
          const mdTail = `-${md[1].padStart(2, '0')}-${md[2].padStart(2, '0')}`;
          const byMd = nextDays.findIndex((d) => d.date.endsWith(mdTail));
          if (byMd >= 0) return byMd;
        }
      }
      const targetDayNum =
        parseDayIndexToken(rawObj.dayIndex)
        || parseDayIndexToken(rawObj.dayNumber)
        || parseDayIndexToken(rawObj.dayNum)
        || parseDayIndexToken(rawObj.day)
        || parseDayIndexToken(rawObj.title);
      if (targetDayNum >= 1 && targetDayNum <= nextDays.length) {
        return targetDayNum - 1;
      }
      if (totalCount === nextDays.length) return idx;
      return -1;
    };

    const isPlaceholderDay = (day: PlannerDay): boolean =>
      day.activities.length === 1 && /自由安排（待补充）/.test(day.activities[0]?.title || '');

    const daysHaveRealDiff = (prevDays: PlannerDay[], nextDays: PlannerDay[]): boolean => {
      if (prevDays.length !== nextDays.length) return true;
      for (let i = 0; i < prevDays.length; i += 1) {
        const a = prevDays[i];
        const b = nextDays[i];
        if (a.title !== b.title || a.weather !== b.weather) return true;
        if (JSON.stringify(a.lodging) !== JSON.stringify(b.lodging)) return true;
        if (a.activities.length !== b.activities.length) return true;
        for (let j = 0; j < a.activities.length; j += 1) {
          const aa = a.activities[j];
          const bb = b.activities[j];
          if (
            aa.title !== bb.title
            || aa.startTime !== bb.startTime
            || aa.endTime !== bb.endTime
            || aa.city !== bb.city
            || aa.location !== bb.location
            || aa.description !== bb.description
            || JSON.stringify(aa.costs) !== JSON.stringify(bb.costs)
          ) {
            return true;
          }
        }
      }
      return false;
    };

    /** 全局唯一化活动 ID 与费用 ID：防止 patchDays / 单卡片局部修改生成的新编号与原行程其他天碰撞，导致 validatePlannerContent 报编号重复。 */
    const ensureUniquePlanIds = (planContent: PlannerContent): PlannerContent => {
      const usedActIds = new Set<string>();
      const usedCostIds = new Set<string>();

      // 先预占所有已锁定活动及其费用编号，确保 enforcePlannerScope 的锁定完整性校验永远不被破坏
      for (const day of planContent.days) {
        for (const act of day.activities) {
          if (!act.locked) continue;
          if (act.id) usedActIds.add(act.id);
          for (const c of act.costs) {
            if (c.id) usedCostIds.add(c.id);
          }
        }
      }

      const allocUnique = (preferred: string, fallbackPrefix: string, used: Set<string>): string => {
        const base = preferred.trim() || fallbackPrefix;
        if (!used.has(base)) {
          used.add(base);
          return base;
        }
        let n = 2;
        while (used.has(`${fallbackPrefix}-${n}`)) n += 1;
        const nextId = `${fallbackPrefix}-${n}`;
        used.add(nextId);
        return nextId;
      };

      const remappedDays = planContent.days.map((day, dIdx) => {
        const dayNo = dIdx + 1;
        const nextActivities = day.activities.map((act, aIdx) => {
          if (act.locked) return act;
          const actId = allocUnique(act.id || '', `d${dayNo}-a${aIdx + 1}`, usedActIds);
          const localCostMap = new Map<string, string>();
          const nextCosts = act.costs.map((c, cIdx) => {
            const nextCid = allocUnique(c.id || '', `cost-${dayNo}-${aIdx + 1}-${cIdx + 1}`, usedCostIds);
            if (c.id && c.id !== nextCid) localCostMap.set(c.id, nextCid);
            return nextCid === c.id ? c : { ...c, id: nextCid };
          });
          const fixedCosts = localCostMap.size
            ? nextCosts.map((c) => (c.includedIn && localCostMap.has(c.includedIn) ? { ...c, includedIn: localCostMap.get(c.includedIn)! } : c))
            : nextCosts;
          return { ...act, id: actId, costs: fixedCosts };
        });

        let nextLodging = day.lodging;
        if (nextLodging) {
          const nextLodgingCosts = nextLodging.costs.map((c, cIdx) => {
            const nextCid = allocUnique(c.id || '', `lodging-${dayNo}-${cIdx + 1}`, usedCostIds);
            return nextCid === c.id ? c : { ...c, id: nextCid };
          });
          nextLodging = { ...nextLodging, costs: nextLodgingCosts };
        }

        return { ...day, activities: nextActivities, lodging: nextLodging };
      });

      // 清理任何可能悬空的交通起止引用与费用 includedIn 引用
      const finalDays = remappedDays.map((day) => ({
        ...day,
        activities: day.activities.map((act) => ({
          ...act,
          fromActivityId: act.fromActivityId && usedActIds.has(act.fromActivityId) ? act.fromActivityId : null,
          toActivityId: act.toActivityId && usedActIds.has(act.toActivityId) ? act.toActivityId : null,
          costs: act.costs.map((c) => (
            c.includedIn && (!usedCostIds.has(c.includedIn) || c.includedIn === c.id)
              ? { ...c, includedIn: null }
              : c
          )),
        })),
        lodging: day.lodging
          ? {
              ...day.lodging,
              costs: day.lodging.costs.map((c) => (
                c.includedIn && (!usedCostIds.has(c.includedIn) || c.includedIn === c.id)
                  ? { ...c, includedIn: null }
                  : c
              )),
            }
          : null,
      }));

      return { ...planContent, days: finalDays };
    };

    const syncDerivedPlanFields = (
      merged: PlannerContent,
      orig: PlannerContent,
      meta: { title?: unknown; summary?: unknown; cities?: unknown },
    ): PlannerContent => {
      const nextTitle = typeof meta.title === 'string' && meta.title.trim() ? meta.title.trim() : merged.title;
      const nextSummary = typeof meta.summary === 'string' && meta.summary.trim() ? meta.summary.trim() : merged.summary;

      // 同步途经城市列表：优先复用原行程中已有城市的精确行政区划编码（避免县级市退回北京编码），再回退查表
      const origCityByName = new Map<string, JourneyCity>();
      for (const oc of orig.cities) {
        const key = String(oc.name || '').trim();
        if (key && !origCityByName.has(key)) origCityByName.set(key, oc);
      }
      let nextCities: JourneyCity[] = Array.isArray(meta.cities) && meta.cities.length
        ? meta.cities
            .map((item) => {
              if (typeof item === 'string') {
                const name = item.trim();
                return origCityByName.get(name) ?? lookupMobileCity(name);
              }
              if (!item || typeof item !== 'object') return null;
              const obj = item as Record<string, unknown>;
              const name = String(obj.name ?? obj.city ?? '').trim();
              if (!obj.code && name && origCityByName.has(name)) return origCityByName.get(name)!;
              return lookupMobileCity(name, obj.code, obj.provinceCode);
            })
            .filter((c): c is JourneyCity => Boolean(c))
        : [...merged.cities];
      if (!nextCities.length) nextCities = [...orig.cities];

      // 清理已补全天数的旧「未解析到具体活动」占位警告
      const cleanedWarnings = (merged.warnings ?? []).filter((w) => {
        const m = w.match(/第\s*(\d+)\s*天未解析到具体活动/);
        if (!m) return true;
        const dIdx = Number(m[1]) - 1;
        const day = merged.days[dIdx];
        return !day || isPlaceholderDay(day);
      });

      // 过滤掉已排入行程的「未去热门景点」
      const primaryCity = nextCities[0]?.name || orig.request.destination || '';
      const nextUnvisited = merged.unvisitedHighlights?.length
        ? normalizeMobileUnvisitedHighlights(merged.unvisitedHighlights, primaryCity, merged.days)
        : (orig.unvisitedHighlights?.length
            ? normalizeMobileUnvisitedHighlights(orig.unvisitedHighlights, primaryCity, merged.days)
            : undefined);

      return ensureUniquePlanIds(preserveExistingPhotos({
        ...merged,
        title: nextTitle,
        summary: nextSummary,
        cities: nextCities,
        warnings: cleanedWarnings,
        ...(nextUnvisited?.length ? { unvisitedHighlights: nextUnvisited } : {}),
      }, orig));
    };

    const applyPatchDaysList = (
      rawPatchDays: unknown[],
      orig: PlannerContent,
      meta: { title?: unknown; summary?: unknown; cities?: unknown },
    ): { content: PlannerContent; appliedDays: number } | null => {
      if (!rawPatchDays.length) return null;
      const normalizedPatch = normalizeMobilePlanContent(
        {
          title: meta.title ?? orig.title,
          summary: meta.summary ?? orig.summary,
          cities: meta.cities ?? orig.cities,
          days: rawPatchDays,
        },
        orig.request,
        { patchMode: true, allowEmptyDays: true },
      );
      const nextDays = [...orig.days];
      let appliedDays = 0;
      rawPatchDays.forEach((rawDay, idx) => {
        const normDay = normalizedPatch.days[idx];
        const rawObj = (rawDay && typeof rawDay === 'object' ? rawDay : {}) as Record<string, unknown>;
        const explicitEmpty =
          Boolean(rawObj.clear)
          || (Array.isArray(rawObj.activities) && rawObj.activities.length === 0);
        if (!normDay) return;
        if (!explicitEmpty && (!normDay.activities.length || isPlaceholderDay(normDay))) return;
        const matchIdx = matchPatchDayIndex(rawObj, idx, rawPatchDays.length, nextDays);
        if (matchIdx < 0) return;
        const prevDay = nextDays[matchIdx];
        const isLast = matchIdx === nextDays.length - 1;
        const hasExplicitLodging = Object.prototype.hasOwnProperty.call(rawObj, 'lodging') || Object.prototype.hasOwnProperty.call(rawObj, 'stayArea');
        const lockedPrev = prevDay.activities.filter((a) => a.locked);
        const mergedActs = explicitEmpty
          ? [...lockedPrev]
          : normDay.activities.map((a) => {
              const lockedMatch = lockedPrev.find((lp) => lp.id === a.id);
              return lockedMatch ? lockedMatch : a;
            });
        for (const lp of lockedPrev) {
          if (!mergedActs.some((a) => a.id === lp.id)) mergedActs.push(lp);
        }
        mergedActs.sort((a, b) => a.startTime.localeCompare(b.startTime));
        nextDays[matchIdx] = {
          ...normDay,
          date: prevDay.date,
          activities: mergedActs,
          lodging: isLast
            ? null
            : (hasExplicitLodging ? normDay.lodging : (rawObj.clear ? null : prevDay.lodging)),
        };
        appliedDays += 1;
      });
      if (!appliedDays) return null;
      return {
        content: syncDerivedPlanFields({ ...orig, days: nextDays }, orig, meta),
        appliedDays,
      };
    };

    const tryBuildRevisionFromParsed = (
      parsed: ChatRevisionJson,
      orig: PlannerContent,
    ): { summary: string; content: PlannerContent; daysChanged: boolean } | null => {
      // 1) 单卡片局部修改（scopeId）
      if (scopedActivity && scopedDayIdx >= 0 && parsed.activity && typeof parsed.activity === 'object') {
        const patchDayRaw = {
          date: orig.days[scopedDayIdx].date,
          title: orig.days[scopedDayIdx].title,
          weather: orig.days[scopedDayIdx].weather,
          activities: [{ ...parsed.activity, id: scopedActivity.id }],
          lodging: orig.days[scopedDayIdx].lodging,
        };
        const normalizedSingle = normalizeMobilePlanContent(
          { days: [patchDayRaw], cities: orig.cities },
          orig.request,
          { patchMode: true },
        );
        const patchedAct = normalizedSingle.days[0]?.activities[0];
        if (patchedAct) {
          const keepPhoto =
            scopedActivity.photo
            && (patchedAct.photoQuery || patchedAct.title) === (scopedActivity.photoQuery || scopedActivity.title)
            && patchedAct.city === scopedActivity.city
              ? scopedActivity.photo
              : null;
          const mergedAct: PlannerActivity = {
            ...patchedAct,
            id: scopedActivity.id,
            locked: scopedActivity.locked,
            photo: keepPhoto,
          };
          const mergedContent: PlannerContent = ensureUniquePlanIds({
            ...orig,
            days: orig.days.map((d, idx) =>
              idx === scopedDayIdx
                ? { ...d, activities: d.activities.map((a) => (a.id === scopedActivity.id ? mergedAct : a)) }
                : d,
            ),
          });
          return {
            summary: String(parsed.summary || `已按要求调整「${mergedAct.title}」`),
            content: mergedContent,
            daysChanged: daysHaveRealDiff(orig.days, mergedContent.days),
          };
        }
      }

      const meta = {
        title: parsed.planTitle ?? parsed.content?.title,
        summary: parsed.planSummary ?? parsed.content?.summary,
        cities: parsed.cities ?? parsed.content?.cities,
      };

      // 2) 按天局部增量修改（兼容 patchDays / updatedDays / revisedDays / content.patchDays）
      const rawPatchDays = Array.isArray(parsed.patchDays) && parsed.patchDays.length
        ? parsed.patchDays
        : Array.isArray(parsed.updatedDays) && parsed.updatedDays.length
          ? parsed.updatedDays
          : Array.isArray(parsed.revisedDays) && parsed.revisedDays.length
            ? parsed.revisedDays
            : (parsed.content && Array.isArray(parsed.content.patchDays) && parsed.content.patchDays.length
                ? (parsed.content.patchDays as unknown[])
                : null);
      if (rawPatchDays) {
        const applied = applyPatchDaysList(rawPatchDays, orig, meta);
        if (applied) {
          return {
            summary: String(parsed.summary || '已按要求调整行程'),
            content: applied.content,
            daysChanged: daysHaveRealDiff(orig.days, applied.content.days),
          };
        }
      }

      // 3) 整份行程或局部 days 数组（兼容 content / plan / itinerary / 根级 days / schedule）
      const fullRaw = (parsed.content && typeof parsed.content === 'object')
        ? parsed.content
        : (parsed.plan && typeof parsed.plan === 'object')
          ? parsed.plan
          : (parsed.itinerary && typeof parsed.itinerary === 'object')
            ? parsed.itinerary
            : (Array.isArray(parsed.days)
                ? (parsed as unknown as Record<string, unknown>)
                : (Array.isArray(parsed.schedule) ? { ...parsed, days: parsed.schedule } as Record<string, unknown> : null));
      if (fullRaw) {
        const rawDaysInput = Array.isArray(fullRaw.days) ? fullRaw.days : [];
        // 若 AI 在 content.days 或根级 days 里只给了部分天数（例如只给了 Day 5、Day 6），按 patchDays 精准合入对应日期，绝不错位覆盖 Day 1~2！
        if (rawDaysInput.length > 0 && rawDaysInput.length < orig.days.length) {
          const partial = applyPatchDaysList(rawDaysInput, orig, {
            title: fullRaw.title ?? meta.title,
            summary: fullRaw.summary ?? meta.summary,
            cities: fullRaw.cities ?? meta.cities,
          });
          if (partial) {
            return {
              summary: String(parsed.summary || '已按要求调整行程'),
              content: partial.content,
              daysChanged: daysHaveRealDiff(orig.days, partial.content.days),
            };
          }
        }
        if (rawDaysInput.length > 0) {
          const normalized = normalizeMobilePlanContent(fullRaw, orig.request, { allowEmptyDays: true });
          const mergedDays = normalized.days.map((day, idx) => {
            const srcRaw = rawDaysInput[idx] as Record<string, unknown> | undefined;
            const explicitEmpty = Boolean(srcRaw?.clear) || (Array.isArray(srcRaw?.activities) && srcRaw.activities.length === 0);
            if (explicitEmpty) {
              const lockedPrev = orig.days[idx]?.activities.filter((a) => a.locked) ?? [];
              return { ...day, activities: lockedPrev };
            }
            const srcActs = srcRaw && (
              Array.isArray(srcRaw.activities) ? srcRaw.activities
                : Array.isArray(srcRaw.items) ? srcRaw.items
                  : Array.isArray(srcRaw.schedule) ? srcRaw.schedule
                    : []
            );
            if ((!srcActs || !srcActs.length) && isPlaceholderDay(day) && orig.days[idx]) {
              return orig.days[idx];
            }
            return day;
          });
          const synced = syncDerivedPlanFields({ ...normalized, days: mergedDays }, orig, {
            title: fullRaw.title ?? meta.title,
            summary: fullRaw.summary ?? meta.summary,
            cities: fullRaw.cities ?? meta.cities,
          });
          return {
            summary: String(parsed.summary || '已按要求调整行程'),
            content: synced,
            daysChanged: daysHaveRealDiff(orig.days, synced.days),
          };
        }
      }

      return null;
    };

    const handleParsedChatJson = (rawText: string) => {
      const parsed = extractJsonObject<ChatRevisionJson>(rawText);
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
        throw new Error('JSON 根结构不是对象');
      }

      const actionLower = String(parsed.action || '').toLowerCase();
      const hasRevisionPayload = Boolean(
        parsed.activity
        || (Array.isArray(parsed.patchDays) && parsed.patchDays.length > 0)
        || (Array.isArray(parsed.updatedDays) && parsed.updatedDays.length > 0)
        || (Array.isArray(parsed.revisedDays) && parsed.revisedDays.length > 0)
        || (parsed.content && typeof parsed.content === 'object')
        || (parsed.plan && typeof parsed.plan === 'object')
        || (parsed.itinerary && typeof parsed.itinerary === 'object')
        || (Array.isArray(parsed.days) && parsed.days.length > 0)
        || (Array.isArray(parsed.schedule) && parsed.schedule.length > 0),
      );
      const isRevision =
        actionLower === 'revision'
        || actionLower === 'edit'
        || actionLower === 'update'
        || (forceEdit && hasRevisionPayload)
        || (!parsed.answer && !parsed.reply && hasRevisionPayload);

      const safeOrigContent = origContent
        ? (origContent.request ? origContent : { ...origContent, request: freshPlannerRequest() })
        : undefined;

      return { parsed, isRevision, safeOrigContent };
    };

    const res = await callMobileModel(sys, userMsg, { maxTokens: 10000, jsonMode: true, signal });
    let lastRawText = res.text;
    let lastErrReason = '';
    try {
      let parsedWrap: ReturnType<typeof handleParsedChatJson>;
      try {
        parsedWrap = handleParsedChatJson(lastRawText);
      } catch (parseErr) {
        lastErrReason = parseErr instanceof Error ? parseErr.message : 'JSON 解析失败';
        // 若首次回复 JSON 格式异常，自动静默纠偏重试一次（要求仅输出紧凑合法 JSON）
        onProgress('AI 回复格式纠偏重试中…');
        const formatRetryMsg = [
          userMsg,
          '',
          '【格式纠偏】你上一次回复不是合法 JSON，解析失败。请严格只输出单个合法紧凑 JSON 对象（不要任何 Markdown 代码块或前后说明），若修改行程请用 patchDays 仅输出有改动的那 1~2 天。',
        ].join('\n');
        const retryFmtRes = await callMobileModel(sys, formatRetryMsg, { maxTokens: 10000, jsonMode: true, signal });
        lastRawText = retryFmtRes.text;
        parsedWrap = handleParsedChatJson(lastRawText);
      }

      const { parsed, isRevision, safeOrigContent } = parsedWrap;

      if (isRevision && safeOrigContent) {
        let built = tryBuildRevisionFromParsed(parsed, safeOrigContent);

        // 防空改守卫：若 AI 声称已修改（action="revision"），但每日行程 days 实际未发生任何变化（常见于模型只回了 summary 没给 patchDays），自动追加一次定向重试！
        if ((!built || !built.daysChanged) && !scopedActivity) {
          onProgress('正在同步补全每日行程详情…');
          const placeholderDayNums = safeOrigContent.days
            .map((d, i) => (isPlaceholderDay(d) ? `第 ${i + 1} 天（${d.date}）` : ''))
            .filter(Boolean);
          const retryMsg = [
            userMsg,
            '',
            `【系统纠偏】你刚才返回的改动说明是“${String(parsed.summary || '').slice(0, 120)}”，但没有在 patchDays 中输出具体变更后的每日行程 activities，导致页面「每日行程」模块未更新！`,
            placeholderDayNums.length ? `当前仍为空占位的天数：${placeholderDayNums.join('、')}。` : '',
            '请立刻返回包含完整 patchDays（修改或补全时给出 dayIndex、date、title、真实 activities 及准确 unit 的 costs、lodging；若是清空某天留白则给出 dayIndex、date、title 与 activities: []）和同步 planSummary 的合法 JSON！',
          ].filter(Boolean).join('\n');
          try {
            const retryRes = await callMobileModel(sys, retryMsg, { maxTokens: 10000, jsonMode: true, signal });
            const retryParsed = extractJsonObject<ChatRevisionJson>(retryRes.text);
            const retryBuilt = tryBuildRevisionFromParsed(retryParsed, safeOrigContent);
            if (retryBuilt && retryBuilt.daysChanged) {
              built = retryBuilt;
            }
          } catch {
            // keep original check below
          }
        }

        if (built && built.daysChanged) {
          return {
            action: 'revision',
            summary: built.summary,
            content: built.content,
            baseVersion,
            scopeId,
          } as unknown as T;
        }

        throw new Error('AI 仅返回了文字说明，未生成可写入「每日行程」的具体日程，未应用到行程。请重试或直接指定具体某一天（如“补全第5天行程”）');
      }

      const cleanAnswer = String(parsed.answer ?? parsed.reply ?? parsed.summary ?? '').trim();
      if (cleanAnswer && !looksLikeRawJson(cleanAnswer)) {
        return { action: 'answer', answer: cleanAnswer, baseVersion, scopeId } as unknown as T;
      }
      if (looksLikeRawJson(lastRawText)) {
        throw new Error('AI 返回的修改内容被截断或格式异常（未匹配到有效日程字段），未应用到行程，请重试（建议按单天或单张卡片微调）');
      }
      return {
        action: 'answer',
        answer: lastRawText.trim() || '已完成回复',
        baseVersion,
        scopeId,
      } as unknown as T;
    } catch (err) {
      if (err instanceof Error && /未应用到行程/.test(err.message)) throw err;
      const reason = (err instanceof Error ? err.message : lastErrReason || '').slice(0, 80);
      if (looksLikeRawJson(lastRawText)) {
        throw new Error(
          `AI 返回的修改内容被截断或格式异常${reason ? `（${reason}）` : ''}，未应用到行程，请重试（建议按单天或单张卡片微调）`,
        );
      }
      return { action: 'answer', answer: lastRawText.trim() || '已完成回复', baseVersion, scopeId } as unknown as T;
    }
  }

  if (endpoint === 'recommendations') {
    onProgress('挑选目的地…');
    const sys = [
      '你是中文旅行推荐专家。请严格返回合法 JSON 对象，推荐 4 到 6 个目的地：',
      '{"recommendations":[{"title":"地点名称","destination":"城市或可规划目的地","reason":"推荐理由（50~100字）","season":"当季看点与气候","suggestedDays":"建议 3~4 天","access":"结合出发地的交通方式"}]}',
    ].join('\n');
    const res = await callMobileModel(sys, `出行条件：\n${JSON.stringify(payload.request ?? payload)}`, { maxTokens: 3000 });
    const raw = extractJsonObject<Record<string, unknown>>(res.text);
    const normalized = normalizeMobileRecommendations(raw);
    onProgress('搜索图片…');
    await Promise.all(
      normalized.recommendations.map(async (item) => {
        try {
          const found = await searchMobilePlacePhoto(item.destination, item.title);
          if (found) item.photo = found;
        } catch {
          // 单张搜图失败不影响推荐展示
        }
      }),
    );
    return normalized as unknown as T;
  }

  if (endpoint === 'duration') {
    onProgress('评估游玩天数…');
    const sys = '你是中文旅行规划师。请严格返回 JSON：{"options":[{"days":3,"title":"紧凑精华","reason":"时长理由和大致路线"},{"days":5,"title":"舒适深度","reason":"时长理由和大致路线"}]}，给出 2 到 3 种建议天数。';
    const res = await callMobileModel(sys, `出行条件：\n${JSON.stringify(payload.request ?? payload)}`, { maxTokens: 1500 });
    const raw = extractJsonObject<Record<string, unknown>>(res.text);
    return normalizeMobileDurations(raw) as unknown as T;
  }

  if (endpoint === 'tickets') {
    onProgress('查询预约规则…');
    const plan = payload.plan as AiTravelPlan | undefined;
    const days = Array.isArray(plan?.content?.days) ? plan.content.days : [];
    const sights = days.flatMap((day) =>
      (Array.isArray(day.activities) ? day.activities : [])
        .filter((item) => item.kind === 'sight' && !item.bookingId && !item.bookingTiming?.deferred)
        .map((item) => ({ activityId: item.id, title: item.title, city: item.city, travelDate: day.date })),
    );
    if (!sights.length) {
      return { signature: '', checkedAt: new Date().toISOString(), networkAvailable: false, items: [] } as unknown as T;
    }
    const sys = '你是旅行预约助手。请严格返回 JSON：{"items":[{"activityId":"原活动ID","bookingRequired":false,"saleDate":"","saleTime":"","difficulty":"易","platform":"官方公众号/小程序","note":"预约提示"}]}。注意：免费开放街区、公园、广场、桥梁、外观地标等无需抢票的景点务必设 bookingRequired:false；仅确需提前购票或限流预约的收费/热门场馆设 bookingRequired:true。';
    const res = await callMobileModel(sys, `景点列表：${JSON.stringify(sights)}`, { maxTokens: 2500 });
    const raw = extractJsonObject<Record<string, unknown>>(res.text);
    return normalizeMobileTickets(raw, plan) as unknown as T;
  }

  if (endpoint === 'packing') {
    onProgress('生成行前清单…');
    const plan = payload.plan as AiTravelPlan | undefined;
    const sys = '你是旅行行前顾问。请严格返回 JSON：{"items":[{"category":"documents|clothing|medicine|electronics|bookings|other","name":"具体物品","note":"简短原因（20字内）"}]}，给出 14~24 项实用清单。';
    const res = await callMobileModel(
      sys,
      `行程信息：${JSON.stringify({ title: plan?.content?.title, cities: plan?.content?.cities?.map((c) => c.name), request: plan?.content?.request })}`,
      { maxTokens: 2500 },
    );
    const raw = extractJsonObject<Record<string, unknown>>(res.text);
    return normalizeMobilePacking(raw) as unknown as T;
  }

  if (endpoint === 'transfers') {
    onProgress('计算交通方案…');
    const rawLegs = Array.isArray(payload.legs) ? (payload.legs as Array<Record<string, unknown>>) : [];
    const cleanLegs = rawLegs.filter((leg) => leg && typeof leg.key === 'string' && leg.key.trim()).slice(0, 40);
    if (!cleanLegs.length) return { legs: {} } as unknown as T;
    const selfDrive = isSelfDriveTransport(String(payload.transport ?? ''));
    const people = Number.isSafeInteger(payload.people) && Number(payload.people) > 0 ? Number(payload.people) : 2;
    const rule = selfDrive
      ? '自驾/租车模式：每条路段只返回 1 条 drive 方案，填 distanceKm 与 durationMinutes。示例：{"mode":"drive","recommended":true,"distanceKm":4.2,"durationMinutes":14}'
      : `公共交通/非自驾模式（同行 ${people} 人，偏好：${String(payload.transport ?? '公共交通')}）：每条路段给出 2~4 种实用方案（主推荐标 recommended:true）：
1. 步行（≤2km）：{"mode":"walk","distanceKm":0.85,"durationMinutes":12}
2. 地铁：具体线路 line、fromStation、toStation、transferNote（换乘/步行）、durationMinutes、costCents（整数分）、costUnit:"person"
3. 公交：具体几路公交 line、fromStation、toStation、transferNote、durationMinutes、costCents、costUnit:"person"
4. 打车：durationMinutes、distanceKm、costCents、costUnit:"vehicle"；较远路段（≥12km）附 carpoolCostCents 与 carpoolNote`;
    const sys = '你是熟悉中国城市交通的旅行规划师。请严格返回合法 JSON 对象：{"items":[{"key":"原key","transferOptions":[...]}]}。';
    const res = await callMobileModel(sys, `${rule}\n路段：${JSON.stringify(cleanLegs)}`, { maxTokens: 3500 });
    const raw = extractJsonObject<Record<string, unknown>>(res.text);
    return normalizeMobileTransfers(raw, new Set(cleanLegs.map((l) => String(l.key))), selfDrive) as unknown as T;
  }

  if (endpoint === 'unvisited') {
    onProgress('整理未去热门景点…');
    const plan = payload.plan as AiTravelPlan | undefined;
    const content = plan?.content;
    if (!content || !Array.isArray(content.days) || !content.days.length) {
      throw new Error('缺少有效行程内容');
    }
    const cities = (Array.isArray(content.cities) ? content.cities : [])
      .map((item) => item?.name)
      .filter(Boolean);
    const destination = cities.join('、') || content.request?.destination || '';
    const visited = content.days
      .flatMap((day) => (Array.isArray(day.activities) ? day.activities : []))
      .filter((act) => act?.kind === 'sight' || act?.kind === 'food')
      .map((act) => act.title)
      .filter(Boolean);
    const alternatives = (Array.isArray(content.alternatives) ? content.alternatives : [])
      .map((item) => item?.title)
      .filter(Boolean);
    const sys = '你是中文旅行规划师。请严格返回合法 JSON 对象：{"items":[{"title":"景点名","city":"所在城市","grade":"5A或4A或空串","feature":"12~20字核心特色","location":"所在区县或具体地址（方便高德地图搜索定位）"}]}。不要输出 Markdown 或其他多余文本。';
    const userMsg = `目的地：${destination}\n本次行程已安排的活动：${JSON.stringify(visited)}\n备用玩法已列出：${JSON.stringify(alternatives)}\n请列出 5~7 个该目的地非常热门、但本次行程尚未去到的代表性景点（不要与已安排活动重复，优先挑选 5A/4A 景区或知名地标），介绍保持极简。`;
    const res = await callMobileModel(sys, userMsg, { maxTokens: 1800 });
    const raw = extractJsonObject<Record<string, unknown>>(res.text);
    const rawItems = Array.isArray(raw.items) ? raw.items : raw.unvisitedHighlights;
    const items = normalizeMobileUnvisitedHighlights(rawItems, cities[0] || destination, content.days);
    return { items } as unknown as T;
  }

  if (endpoint === 'photo') {
    onProgress('搜索图片…');
    const title = String(payload.title ?? '').trim();
    const city = String(payload.city ?? '').trim();
    const location = String(payload.location ?? '').trim();
    const forceRefresh = Boolean(payload.forceRefresh);
    const excludeUrl = String(payload.excludeUrl ?? '').trim();
    const cacheKey = `${city}|${title}`;
    let photo = forceRefresh ? null : (mobilePhotoCache.get(cacheKey) ?? null);
    if (!photo) {
      photo = await searchMobilePlacePhoto(city, title, location, { forceRefresh, excludeUrl });
      if (photo) mobilePhotoCache.set(cacheKey, photo);
    }
    return {
      photo,
      queryLabel: [city, title].filter(Boolean).join(' '),
      ...(photo ? {} : { message: '暂未找到该地点公开实景图，可点击下方去小红书查看' }),
    } as unknown as T;
  }

  if (endpoint === 'map') {
    onProgress('定位景点中…');
    const places = Array.isArray(payload.places)
      ? (payload.places as Array<{ key?: string; name?: string; city?: string }>)
      : [];
    const tripCities = Array.isArray(payload.tripCities)
      ? (payload.tripCities as unknown[]).map((c) => String(c ?? '').trim()).filter(Boolean)
      : [];
    const tripDestination = String(payload.tripDestination ?? '').trim();
    const isRetry = Boolean(payload.retry);
    // 结合整份行程的途经城市/目的地解析省份边界，即使单点逐个查询也始终知道行程所在省份（如海南/海口）
    const detectedProvinces = new Map<string, { bounds: MobileGeoBounds; count: number }>();
    const addProvinceHint = (cityText: string, placeName = '') => {
      const b = resolveMobileProvinceBounds(cityText, placeName);
      if (b) {
        const cur = detectedProvinces.get(b.provinceCode);
        if (cur) cur.count += 1;
        else detectedProvinces.set(b.provinceCode, { bounds: b, count: 1 });
      }
    };
    for (const c of tripCities) addProvinceHint(c);
    if (tripDestination) addProvinceHint(tripDestination);
    for (const p of places) addProvinceHint(String(p?.city ?? ''), String(p?.name ?? ''));
    const tripFallbackBounds = detectedProvinces.size === 1
      ? [...detectedProvinces.values()][0].bounds
      : (detectedProvinces.size > 1
        ? [...detectedProvinces.values()].sort((a, b) => b.count - a.count)[0].bounds
        : null);

    // 2 路温和并发 + 内存缓存（点击重试时绕过旧缓存强制重查）
    const positions = await runWithConcurrency(places, 2, async (p) => {
      const key = String(p?.key ?? '');
      const name = String(p?.name ?? '').trim();
      const city = String(p?.city ?? '').trim() || tripCities[0] || '';
      const cacheKey = `${tripFallbackBounds?.provinceCode || ''}|${city}|${name}`;
      const cached = isRetry ? undefined : mobileGeoCache.get(cacheKey);
      if (cached && cached.status === 'located') {
        return { ...cached, key };
      }
      const res = await locateSingleMobilePlace({ key, name, city }, tripFallbackBounds);
      if (res.status === 'located') {
        mobileGeoCache.set(cacheKey, res);
        if (mobileGeoCache.size > 400) {
          const firstKey = mobileGeoCache.keys().next().value;
          if (firstKey) mobileGeoCache.delete(firstKey);
        }
      }
      return res;
    });

    // 跨点离群坐标校验：同省行程若极个别点偏离主聚集区超过 450km，判为误标并改为待标点，避免路线横跨外省
    const located = positions.filter((pos) => pos.status === 'located' && Number.isFinite(pos.latitude) && Number.isFinite(pos.longitude));
    if (tripFallbackBounds && located.length >= 2) {
      for (let i = 0; i < positions.length; i += 1) {
        const pos = positions[i];
        if (pos.status === 'located' && Number.isFinite(pos.latitude) && Number.isFinite(pos.longitude)) {
          if (!isWithinGeoBounds(pos.latitude!, pos.longitude!, tripFallbackBounds)) {
            positions[i] = {
              key: pos.key,
              status: 'unresolved',
              reason: `检索结果超出${tripFallbackBounds.provinceName}范围，已拦截防误标，可点击地图手动标点`,
            };
          }
        }
      }
    } else if (located.length >= 3 && detectedProvinces.size <= 1) {
      const lats = located.map((p) => p.latitude!).sort((a, b) => a - b);
      const lngs = located.map((p) => p.longitude!).sort((a, b) => a - b);
      const medLat = lats[Math.floor(lats.length / 2)];
      const medLng = lngs[Math.floor(lngs.length / 2)];
      for (let i = 0; i < positions.length; i += 1) {
        const pos = positions[i];
        if (pos.status === 'located' && Number.isFinite(pos.latitude) && Number.isFinite(pos.longitude)) {
          if (haversineKm(pos.latitude!, pos.longitude!, medLat, medLng) > 450) {
            positions[i] = {
              key: pos.key,
              status: 'unresolved',
              reason: '检索坐标明显偏离本次行程区域，已拦截防误标，可点击地图手动标点',
            };
          }
        }
      }
    }

    return {
      positions,
      notice: '',
      tileUrl: '',
    } as unknown as T;
  }

  if (endpoint === 'booking-lookup') {
    const kind = payload.kind === 'flight' ? 'flight' : 'train';
    const code = String(payload.code ?? '').trim().toUpperCase().replace(/\s+/g, '');
    if (!/^[A-Z0-9]{2,12}$/.test(code)) {
      throw new Error(kind === 'train' ? '请输入有效的车次号，例如 G128 或 D8712' : '请输入有效的航班号，例如 MU5801 或 CA1234');
    }
    const date = /^\d{4}-\d{2}-\d{2}$/.test(String(payload.date ?? '').trim()) ? String(payload.date).trim() : '';
    const fromLocation = String(payload.fromLocation ?? '').trim().slice(0, 60);
    const toLocation = String(payload.toLocation ?? '').trim().slice(0, 60);
    const planCtx = (payload.planContext && typeof payload.planContext === 'object' ? payload.planContext : {}) as Record<string, unknown>;
    const cities = Array.isArray(planCtx.cities) ? planCtx.cities.map((c) => String(c || '').trim()).filter(Boolean).slice(0, 8) : [];
    onProgress(kind === 'train' ? `正在参考查询 ${code} 车次常规时刻…` : `正在参考查询 ${code} 航班常规时刻…`);
    const sys = '你是精准的中国铁路与民航时刻助手。只返回合法 JSON 对象，不输出 Markdown 或多余说明；不确定时 found 填 false，绝不编造。';
    const userMsg = kind === 'train'
      ? `请根据你确知的中国铁路常规运行图信息，整理车次 ${code} 的常规起止站与参考时刻。出发站="${fromLocation}"，到达站="${toLocation}"，日期="${date}"，行程途经城市=${JSON.stringify(cities)}。返回 JSON：{"found":true或false,"fromLocation":"出发站全称","toLocation":"到达站全称","city":"到达城市名","startTime":"HH:mm或空","endTime":"HH:mm或空","amountYuan":null,"priceNote":"手机端暂未直连 12306，以下为 AI 常规时刻参考，请以实际订单为准","stops":[],"note":"车次说明"}`
      : `请根据你确知的民航常规执飞信息，整理航班 ${code} 的常规起降机场与参考时刻。出发地="${fromLocation}"，到达地="${toLocation}"，日期="${date}"。返回 JSON：{"found":true或false,"fromLocation":"起飞机场与航站楼","toLocation":"到达机场与航站楼","city":"到达城市名","startTime":"HH:mm或空","endTime":"HH:mm或空","amountYuan":null,"priceNote":"以下为 AI 常规时刻参考，请以航司实际订单为准","stops":[],"note":"航司与航线说明"}`;
    const res = await callMobileModel(sys, userMsg, { maxTokens: 900 });
    const raw = extractJsonObject<Record<string, unknown>>(res.text);
    if (raw.found === false) {
      throw new Error(`未能确认 ${code} 的常规时刻，请手动填写`);
    }
    const cleanTime = (v: unknown) => {
      const m = String(v ?? '').trim().match(/([01]?\d|2[0-3])[:：]([0-5]\d)/);
      return m ? `${m[1].padStart(2, '0')}:${m[2]}` : '';
    };
    const outFrom = String(raw.fromLocation ?? '').trim().slice(0, 80);
    const outTo = String(raw.toLocation ?? '').trim().slice(0, 80);
    const outStart = cleanTime(raw.startTime);
    const outEnd = cleanTime(raw.endTime);
    if (!outFrom && !outTo && !outStart && !outEnd) {
      throw new Error(`未能提取到 ${code} 的有效站点或时刻，请手动填写`);
    }
    return {
      code,
      kind,
      fromLocation: outFrom,
      toLocation: outTo,
      city: String(raw.city ?? '').trim().slice(0, 40),
      startTime: outStart,
      endTime: outEnd,
      amountYuan: null,
      priceNote: String(raw.priceNote ?? 'AI 常规时刻参考，请以实际订单为准').trim().slice(0, 100),
      stops: Array.isArray(raw.stops) ? raw.stops.map((s) => String(s ?? '').trim()).filter(Boolean).slice(0, 16) : [],
      note: String(raw.note ?? 'AI 常规参考（未联网核验）').trim().slice(0, 160),
    } as unknown as T;
  }

  throw new Error(`手机端暂不支持该接口（${endpoint}），如需离线 OCR / 小红书解析请连接电脑端服务。`);
}
