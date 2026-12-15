/* Cache the app shell and national map after the first online visit. Province
 * maps are cached only when the user presses the explicit region-cache button.
 */
const SHELL_CACHE = 'travel-shell-v8';
const REGION_CACHE = 'travel-region-maps-v1';

self.addEventListener('install', (event) => {
  event.waitUntil((async () => {
    const cache = await caches.open(SHELL_CACHE);
    let html = '';
    try {
      const indexResponse = await fetch('./index.html', { cache: 'no-cache' });
      if (indexResponse.ok) {
        html = await indexResponse.clone().text();
        await cache.put('./index.html', indexResponse);
      }
    } catch {
      /* 弱网下允许跳过预缓存，避免阻塞 SW 安装 */
    }
    try {
      await cache.add('./maps/china.json');
    } catch {
      /* 忽略单文件预缓存失败 */
    }
    // The build writes every hashed chunk, including pages loaded on demand.
    // Development mode lacks precache.json, so use the initial page assets.
    let assetPaths = [];
    try {
      const manifestResponse = await fetch('./precache.json', { cache: 'no-cache' });
      if (!manifestResponse.ok) throw new Error('No precache manifest');
      assetPaths = await manifestResponse.json();
    } catch {
      assetPaths = [...html.matchAll(/(?:src|href)="([^"]*\/assets\/[^"]+)"/g)].map((match) => match[1]);
    }
    if (Array.isArray(assetPaths) && assetPaths.length > 0) {
      await Promise.allSettled(assetPaths.map((assetPath) => cache.add(assetPath)));
    }
  })());
  self.skipWaiting();
});

self.addEventListener('activate', (event) => {
  event.waitUntil(Promise.all([
    caches.keys().then((keys) => Promise.all(keys.filter((key) => key.startsWith('travel-shell-') && key !== SHELL_CACHE).map((key) => caches.delete(key)))),
    self.clients.claim(),
  ]));
});

function buildOfflineFallbackResponse() {
  return new Response(
    '<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>周游地图 · 网络连接波动</title><style>body{font-family:system-ui,-apple-system,sans-serif;display:flex;min-height:100vh;margin:0;align-items:center;justify-content:center;background:#faf7f2;color:#2c2520}main{max-width:420px;padding:28px;text-align:center}button{margin-top:16px;padding:10px 22px;border:0;border-radius:999px;background:#e26d5a;color:#fff;font-size:15px;cursor:pointer}</style></head><body><main><h2>网络连接暂时波动</h2><p>当前无法连接到周游地图服务器，请检查网络或稍后重试。</p><button onclick="location.reload()">重新加载</button></main></body></html>',
    {
      status: 503,
      headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' },
    },
  );
}

self.addEventListener('fetch', (event) => {
  const request = event.request;
  const url = new URL(request.url);
  // All API routes, release metadata, and edge download routes must always reach the network.
  if (
    url.pathname.startsWith('/api/') ||
    url.pathname.includes('/api/planner/') ||
    url.pathname.includes('/api/ai-proxy') ||
    url.pathname.includes('/api/releases') ||
    url.pathname.includes('/api/download') ||
    url.pathname.includes('/install/') ||
    url.pathname.endsWith('/releases.json') ||
    url.pathname.includes('/download')
  ) return;
  if (request.method !== 'GET' || url.origin !== self.location.origin) return;
  if (/\/maps\/\d{6}\.json$/.test(url.pathname)) {
    event.respondWith(caches.open(REGION_CACHE).then(async (cache) => (await cache.match(request, { ignoreVary: true })) || fetch(request)));
    return;
  }
  if (request.mode === 'navigate') {
    event.respondWith((async () => {
      try {
        const response = await fetch(request);
        if (response && response.ok && !response.redirected) {
          const copy = response.clone();
          void caches.open(SHELL_CACHE).then((cache) => cache.put(request, copy)).catch(() => {});
          return response;
        }
        if (response && response.redirected) {
          const body = await response.arrayBuffer();
          return new Response(body, {
            status: response.status,
            statusText: response.statusText,
            headers: response.headers,
          });
        }
        return response;
      } catch {
        const cached = (await caches.match(request))
          || (await caches.match('./index.html'))
          || (await caches.match('/index.html'))
          || (await caches.match('/'));
        return cached || buildOfflineFallbackResponse();
      }
    })());
    return;
  }
  // Vite's crossorigin module requests carry an Origin header that differs
  // from cache.add()'s request. Ignore Vary here so the precached JS and CSS
  // remain usable when the browser goes offline.
  event.respondWith(caches.match(request, { ignoreVary: true }).then(async (cached) => {
    if (cached) return cached;
    const response = await fetch(request);
    if (response.ok) {
      const copy = response.clone();
      void caches.open(SHELL_CACHE).then((cache) => cache.put(request, copy));
    }
    return response;
  }));
});
