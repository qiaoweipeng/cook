// Service Worker
//
// 之前用 vite-plugin-pwa 默认的 generateSW（自动生成的 SW），
// 现在换成 injectManifest —— 因为要加 push / notificationclick 监听，
// 自动生成的 SW 没法往里插自定义代码。
//
// 职责：
//   1. 预缓存静态资源，保证离线能打开
//   2. 收到 push 事件 → 弹系统通知（通知中心里那条）
//   3. 点通知 → 打开 / 聚焦到对应页面
//
// 跨域的 Supabase API（/rest/v1/）一律放行，否则 GET 查询结果会被缓存住，
// 用户看到的永远是旧数据。唯一例外：对象存储里的图片（封面/食材图）走缓存优先，
// 因为它们是 egress 大头，且 URL 内容寻址（换图必换 URL）没有一致性问题。
// 哪些域名算「对象存储图片」统一在 lib/imageStorage/domains.ts 里维护，
// 换腾讯 COS / 阿里 OSS 时只改那一个文件。

import { isStorageImageRequest } from './lib/imageStorage/domains';

// 没有引 webworker lib —— 它跟项目 tsconfig 里的 DOM lib 会重复声明冲突。
// 这里只按需声明实际用到的那几个 API。
const sw = self as unknown as {
  location: Location;
  registration: ServiceWorkerRegistration;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  clients: any;
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  addEventListener: (type: string, cb: (e: any) => void) => void;
  skipWaiting: () => Promise<void>;
  __WB_MANIFEST?: { url: string; revision: string | null }[];
};

/**
 * vite-plugin-pwa 构建时把预缓存清单注入到这里。
 *
 * 注意 `self.__WB_MANIFEST` 这个写法**不能改成变量别名** ——
 * workbox 是在源码文本里搜这个字面量来定位注入点的，
 * 写成 sw.__WB_MANIFEST 就会报 "Unable to find a place to inject the manifest"。
 */
const manifest =
  (self as unknown as { __WB_MANIFEST?: { url: string; revision: string | null }[] })
    .__WB_MANIFEST ?? [];
const PRECACHE = 'cook-precache';
// 对象存储图片的独立缓存桶：activate 清旧缓存时要保留它
const IMG_CACHE = 'cook-img';

sw.addEventListener('install', (event) => {
  event.waitUntil(
    (async () => {
      try {
        const cache = await caches.open(PRECACHE);
        /*
          必须**逐个** add，不能用 cache.addAll。

          addAll 是「一个 404 就整体 reject」，一旦 reject，install 就失败、
          SW 永远停在 installing，永远不 activate ——
          后果是 navigator.serviceWorker.ready 永不返回，前端的订阅按钮就一直转圈。

          逐个 add 并 catch 掉单项失败，预缓存少一两个文件顶多是那张图离线时没有，
          不至于把整个 PWA 的离线能力和推送订阅一起搞挂。

          同样也不能用 Promise.all 并发 add：并发会占满浏览器到同一域名的连接数，
          首页正在下载的懒加载 chunk / 图片全部排队，弱网下表现为
          「页面迟迟不出来，等 SW 装完才一次性渲染」。串行下载让它只占一条连接。
        */
        for (const e of manifest) {
          await cache.add(e.url).catch(() => undefined);
        }
      } catch (e) {
        console.error('[sw] 预缓存失败', e);
      }
      // 无论缓存成没成功都要 skipWaiting，否则新 SW 永远不接管，下次进来还是老的
      await sw.skipWaiting();
    })()
  );
});

sw.addEventListener('activate', (event) => {
  event.waitUntil(
    (async () => {
      /*
        清理旧版本遗留的预缓存条目。

        install 时只是往 cook-precache 里 add 新文件，旧版本那些
        「assets/index-旧哈希.js」会一直留着；iOS 上的表现就是
        新版本明明装上了，打开还是旧界面。这里按本次清单做一次对账，
        只保留当前版本用到的文件。
      */
      if (manifest.length > 0) {
        const keep = new Set(
          manifest.map((e) => new URL(e.url, sw.location.href).pathname)
        );
        const cache = await caches.open(PRECACHE);
        const entries = await cache.keys();
        await Promise.all(
          entries
            .filter((req) => !keep.has(new URL(req.url).pathname))
            .map((req) => cache.delete(req))
        );
      }

      // 其余非本 SW 的缓存桶全部删掉，图片桶要保留
      const keys = await caches.keys();
      await Promise.all(
        keys.filter((k) => k !== PRECACHE && k !== IMG_CACHE).map((k) => caches.delete(k))
      );

      await sw.clients.claim();
    })()
  );
});

sw.addEventListener('fetch', (event: any) => {
  const req: Request = event.request;
  if (req.method !== 'GET') return;

  const url = new URL(req.url);

  /*
    对象存储里的图片（菜品封面 / 食材图）：缓存优先，回源后写缓存。

    这是 egress 的绝对大头 —— 菜单卡片墙 / 详情页 / 管理表格每次渲染
    都重拉同一批图，一个月能把 Supabase 免费流量跑爆。封面 URL 带唯一文件名
    （内容寻址，换图必然换 URL），所以缓存永远不过期也没有一致性问题。
    只匹配 domains.ts 里登记的图片域名，/rest/v1/ 等 API 依然不拦。
  */
  if (isStorageImageRequest(url)) {
    event.respondWith(
      caches.match(req).then(
        (hit) =>
          hit ??
          // 不用 fetch(req)：img 标签发的是 no-cors 请求，拿回 opaque 响应没法
          // 判断成败。对象存储需要配好 CORS（换平台清单里有这一步），
          // 重新拉一次能拿到干净响应再缓存。
          fetch(req.url).then((res) => {
            if (res.ok) {
              const copy = res.clone();
              void caches.open(IMG_CACHE).then((c) => c.put(req, copy));
            }
            return res;
          })
      )
    );
    return;
  }

  // 其余跨域请求（Supabase API 等）不拦，只管自己域名下的静态资源
  if (url.origin !== sw.location.origin) return;

  // 导航请求：网络优先，断网时回退 index.html，这样离线也能进 App
  if (req.mode === 'navigate') {
    event.respondWith(
      fetch(req).catch(() => caches.match('/index.html').then((r) => r ?? Response.error()))
    );
    return;
  }

  event.respondWith(
    caches.match(req).then(
      (hit) =>
        hit ??
        fetch(req).then((res) => {
          // 顺手把新资源塞进缓存，下次离线也能用
          if (res.ok && res.type === 'basic') {
            const copy = res.clone();
            void caches.open(PRECACHE).then((c) => c.put(req, copy));
          }
          return res;
        })
    )
  );
});

// ---------------------------------------------------------------------------
// 推送
//
// ⚠️ iOS PWA 推送有几个已知限制（苹果文档和实测一致）：
//
//   1. 锁屏能看到 APNs alert 预览是 iOS 原生行为，和 SW 无关；解锁后这条预览会被 iOS 清除
//      —— 只有 SW push 事件触发 showNotification 弹出的通知才会进入通知中心
//
//   2. iOS 上 SW push 事件不一定每次都能触发：如果解锁后 Safari 进程还没恢复、
//      或者 App 正处于前台，iOS 可能跳过 SW 的 push 事件直接丢弃
//
//   3. iOS PWA 推送解锁后不会像原生 App 那样"自动留在通知中心"——
//      用户要么点一下横幅、要么 iOS 设置里允许"横幅 + 通知中心"同时显示
//      （设置 → Safari → 高级 → 网站数据 → 允许通知 → 横幅 + 通知中心）
//
// ---------------------------------------------------------------------------

interface PushPayload {
  title?: string;
  body?: string;
  url?: string;
}

sw.addEventListener('push', (event: any) => {
  let data: PushPayload = {};
  try {
    if (event.data) data = event.data.json() as PushPayload;
  } catch {
    data = { body: event.data?.text?.() ?? '' };
  }

  const title = data.title || '我是大厨';
  const body = data.body || '';
  const targetUrl = data.url || '/';

  event.waitUntil(
    sw.registration
      .showNotification(title, {
        body,
        icon: '/icon/192*192.png',
        badge: '/icon/192*192.png',
        // iOS 上 requireInteraction 不一定生效，但桌面端能让通知不自动消失
        requireInteraction: true,
        // 同一家庭的通知合并，避免堆一堆。新通知会替换旧的（iOS 默认行为）
        tag: `push-${targetUrl}`,
        // 震动反馈（Android 有效，iOS 忽略）
        vibrate: [200, 100, 200],
        // 点了通知要跳去哪，塞进 data 带到 notificationclick
        data: { url: targetUrl },
        // 关闭通知时也触发 notificationclose，方便以后记日志
      } as NotificationOptions)
      .catch((e) => {
        // showNotification 在 iOS 上可能静默失败（比如权限被用户撤销了）
        // catch 一下避免 SW 因为 unhandled rejection 被标记为 broken
        console.warn('[sw] showNotification failed:', e);
      })
  );
});

sw.addEventListener('notificationclick', (event: any) => {
  event.notification.close();
  const target: string = event.notification.data?.url || '/';

  event.waitUntil(
    sw.clients.matchAll({ type: 'window', includeUncontrolled: true }).then((list: any[]) => {
      for (const c of list) {
        if ('focus' in c) {
          void c.navigate(target);
          return c.focus();
        }
      }
      return sw.clients.openWindow(target);
    })
  );
});

// iOS 上用户"清掉"通知（左滑删除）也会触发，留着方便以后扩展
sw.addEventListener('notificationclose', (event: any) => {
  void event; // 暂时不处理，留个钩子
});
