/**
 * 无状态、安全受控的 AI 边缘转发代理（Cloudflare Pages Function）。
 * 用途：帮助手机/桌面 PWA 网页版绕过浏览器 CORS 限制，调用官方订阅 OAuth、额度查询、模型推理接口，
 * 以及用户自定义第三方 OpenAI / Anthropic 兼容 AI 接口。
 * 安全约束：
 * - 官方白名单 Host 允许常规 GET/POST 转发；
 * - 自定义第三方 AI 接口仅允许来自本项目域名的请求，且必须满足：标准 HTTPS、公网域名（禁止内网/本地/IP）、
 *   标准 AI API 路径（/chat/completions、/completions、/responses、/messages、/embeddings、/models）、
 *   携带鉴权头（Authorization / x-api-key）且禁止自动跟随重定向，杜绝 SSRF 与开放代理滥用；
 * - 完全无状态，不记录日志、不缓存、不保存用户的任何 Token、自定义域名或对话内容。
 */

import { trackDailyMetric } from '../../cloud-lib/admin-telemetry.js';

const ALLOWED_HOSTS = new Set([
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

const ALLOWED_METHODS = new Set(['GET', 'POST']);

const ALLOWED_REQ_HEADERS = new Set([
  'authorization',
  'content-type',
  'accept',
  'x-api-key',
  'anthropic-version',
  'anthropic-beta',
  'chatgpt-account-id',
  'originator',
  'user-agent',
]);

function resolveAllowedOrigin(request) {
  const origin = request.headers.get('Origin') || '';
  if (!origin) return '*';
  try {
    const parsed = new URL(origin);
    const host = parsed.hostname.toLowerCase();
    if (
      host === 'zhouyou.online'
      || host === 'www.zhouyou.online'
      || host.endsWith('.zhouyou.online')
      || host === 'eldonwyd.github.io'
      || host.endsWith('.pages.dev')
      || host === 'localhost'
      || host === '127.0.0.1'
    ) {
      return origin;
    }
  } catch {
    // invalid origin
  }
  return '';
}

function corsHeaders(request) {
  const allowedOrigin = resolveAllowedOrigin(request);
  const headers = {
    'Cache-Control': 'no-store, no-cache, must-revalidate',
    'X-Content-Type-Options': 'nosniff',
    Vary: 'Origin',
  };
  if (allowedOrigin) {
    headers['Access-Control-Allow-Origin'] = allowedOrigin;
    headers['Access-Control-Allow-Methods'] = 'GET, POST, OPTIONS';
    headers['Access-Control-Allow-Headers'] = 'Content-Type, Accept';
    headers['Access-Control-Max-Age'] = '86400';
  }
  return headers;
}

function jsonResponse(request, status, payload) {
  return new Response(JSON.stringify(payload), {
    status,
    headers: {
      ...corsHeaders(request),
      'Content-Type': 'application/json; charset=utf-8',
    },
  });
}

export async function onRequestOptions(context) {
  const allowed = resolveAllowedOrigin(context.request);
  if (!allowed) {
    return new Response(null, { status: 403 });
  }
  return new Response(null, {
    status: 204,
    headers: corsHeaders(context.request),
  });
}

export async function onRequestGet(context) {
  return jsonResponse(context.request, 200, {
    ok: true,
    service: 'zhouyou-ai-proxy',
    hosts: [...ALLOWED_HOSTS],
  });
}

const BLOCKED_HOST_SUFFIXES = ['.localhost', '.local', '.internal', '.lan', '.arpa', '.home', '.corp', '.intranet'];
const IPV4_REGEX = /^(?:\d{1,3}\.){3}\d{1,3}$/;
const CUSTOM_AI_POST_PATH_REGEX = /\/(?:chat\/completions|completions|responses|messages|embeddings)\/?$/i;
const CUSTOM_AI_GET_PATH_REGEX = /\/models\/?$/i;

export function isPublicAiHostname(hostname) {
  const host = String(hostname || '').trim().toLowerCase().replace(/\.$/, '');
  if (!host || host.length > 253) return false;
  if (!host.includes('.')) return false;
  if (host === 'localhost') return false;
  if (host.includes(':') || host.startsWith('[') || IPV4_REGEX.test(host)) return false;
  if (BLOCKED_HOST_SUFFIXES.some((suffix) => host.endsWith(suffix))) return false;
  if (!/^[a-z0-9.-]+$/.test(host)) return false;
  const labels = host.split('.');
  if (labels.some((label) => !label || label.startsWith('-') || label.endsWith('-'))) return false;
  const tld = labels[labels.length - 1];
  if (tld.length < 2 || /^\d+$/.test(tld)) return false;
  return true;
}

export function isAllowedCustomAiPath(pathname, method) {
  const path = String(pathname || '');
  if (method === 'POST') return CUSTOM_AI_POST_PATH_REGEX.test(path);
  if (method === 'GET') return CUSTOM_AI_GET_PATH_REGEX.test(path);
  return false;
}

function hasTrustedAppOrigin(request) {
  const origin = request.headers.get('Origin') || '';
  if (origin) return Boolean(resolveAllowedOrigin(request));
  const referer = request.headers.get('Referer') || '';
  if (referer) {
    try {
      const refOrigin = new URL(referer).origin;
      const fakeReq = { headers: new Headers({ Origin: refOrigin }) };
      return Boolean(resolveAllowedOrigin(fakeReq));
    } catch {
      return false;
    }
  }
  return request.headers.get('Sec-Fetch-Site') === 'same-origin';
}

export async function onRequestPost(context) {
  const { request } = context;
  const origin = request.headers.get('Origin') || '';
  if (origin && !resolveAllowedOrigin(request)) {
    return jsonResponse(request, 403, { error: 'Origin not allowed' });
  }

  let payload;
  try {
    payload = await request.json();
  } catch {
    return jsonResponse(request, 400, { error: 'Invalid JSON request body' });
  }

  const rawUrl = typeof payload?.url === 'string' ? payload.url.trim() : '';
  const method = typeof payload?.method === 'string' ? payload.method.toUpperCase() : 'GET';
  if (!rawUrl || !ALLOWED_METHODS.has(method)) {
    return jsonResponse(request, 400, { error: 'Missing url or unsupported HTTP method' });
  }

  let parsedUrl;
  try {
    parsedUrl = new URL(rawUrl);
  } catch {
    return jsonResponse(request, 400, { error: 'Malformed target URL' });
  }

  if (parsedUrl.protocol !== 'https:' || parsedUrl.port || parsedUrl.username || parsedUrl.password) {
    return jsonResponse(request, 403, { error: 'Only standard HTTPS targets are allowed' });
  }

  const targetHost = parsedUrl.hostname.toLowerCase();
  const isAllowlistedHost = ALLOWED_HOSTS.has(targetHost);

  const forwardHeaders = new Headers();
  if (payload?.headers && typeof payload.headers === 'object') {
    for (const [k, v] of Object.entries(payload.headers)) {
      const lower = String(k).toLowerCase();
      if (ALLOWED_REQ_HEADERS.has(lower) && typeof v === 'string' && v.length <= 8192) {
        forwardHeaders.set(k, v);
      }
    }
  }
  if (!forwardHeaders.has('User-Agent')) {
    forwardHeaders.set('User-Agent', 'Zhouyou-Map/1.0');
  }

  if (!isAllowlistedHost) {
    if (!hasTrustedAppOrigin(request)) {
      return jsonResponse(request, 403, { error: 'Custom AI proxy requires trusted app origin' });
    }
    if (!isPublicAiHostname(targetHost)) {
      return jsonResponse(request, 403, { error: `Host not allowed for custom AI proxy: ${parsedUrl.hostname}` });
    }
    if (!isAllowedCustomAiPath(parsedUrl.pathname, method)) {
      return jsonResponse(request, 403, { error: `Path not allowed for custom AI proxy: ${parsedUrl.pathname}` });
    }
    if (!forwardHeaders.has('authorization') && !forwardHeaders.has('x-api-key')) {
      return jsonResponse(request, 403, { error: 'Custom AI proxy requires Authorization or x-api-key header' });
    }
  }

  const body = method === 'POST' && typeof payload?.body === 'string' ? payload.body : undefined;
  const timeoutMs = Math.min(120_000, Math.max(5_000, Number(payload?.timeoutMs) || 90_000));

  const startedAt = Date.now();
  const metricHost = isAllowlistedHost ? targetHost : 'custom-ai';
  try {
    const upstream = await fetch(parsedUrl.toString(), {
      method,
      headers: forwardHeaders,
      body,
      redirect: isAllowlistedHost ? 'follow' : 'manual',
      signal: AbortSignal.timeout(timeoutMs),
    });
    const responseBody = await upstream.text();
    const contentType = upstream.headers.get('content-type') || '';
    const latencyMs = Date.now() - startedAt;
    const statusBucket = upstream.ok ? '2xx' : upstream.status === 429 ? '429' : upstream.status >= 500 ? '5xx' : '4xx';
    trackDailyMetric(context, 'ai_proxy_host', metricHost, 1, latencyMs);
    trackDailyMetric(context, 'ai_proxy_status', statusBucket, 1, 0);
    return jsonResponse(request, 200, {
      status: upstream.status,
      body: responseBody,
      headers: contentType ? { 'content-type': contentType } : {},
    });
  } catch (err) {
    const latencyMs = Date.now() - startedAt;
    trackDailyMetric(context, 'ai_proxy_host', metricHost, 1, latencyMs);
    trackDailyMetric(context, 'ai_proxy_status', 'network_error', 1, 0);
    const message = err instanceof Error ? err.message : 'Upstream fetch failed';
    return jsonResponse(request, 502, { error: message });
  }
}
