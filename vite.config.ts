import { defineConfig } from 'vite';
import react from '@vitejs/plugin-react';
import { VitePWA } from 'vite-plugin-pwa';
import path from 'node:path';
import { execSync } from 'node:child_process';

/**
 * 构建时把当前 git 提交号写进前端，方便确认线上跑的是哪一次提交。
 * 有些构建环境（如不带 .git 的打包机）取不到，这时退回 unknown，不让构建失败。
 */
function readGitCommit(): { hash: string; time: string } {
  try {
    const hash = execSync('git rev-parse --short HEAD', {
      stdio: ['ignore', 'pipe', 'ignore'],
    })
      .toString()
      .trim();
    const time = execSync('git log -1 --format=%cd --date=iso', {
      stdio: ['ignore', 'pipe', 'ignore'],
    })
      .toString()
      .trim();
    return { hash, time: time.slice(0, 16) }; // 只要 YYYY-MM-DD HH:mm
  } catch {
    return { hash: 'unknown', time: '' };
  }
}

const git = readGitCommit();
const buildTime = new Date().toISOString();

export default defineConfig({
  // 注入版本信息常量（类型声明见 src/vite-env.d.ts）
  define: {
    __APP_COMMIT__: JSON.stringify(git.hash),
    __APP_COMMIT_TIME__: JSON.stringify(git.time),
    __APP_BUILD_TIME__: JSON.stringify(buildTime),
  },
  plugins: [
    react(),
    VitePWA({
      registerType: 'autoUpdate',
      // 关掉自动注入，改由 src/components/PwaUpdate 手动注册，这样才能拿到「有新版本」的回调
      injectRegister: null,
      includeAssets: ['icon/192*192.png', 'icon/512*512.png'],
      manifest: {
        name: '我是大厨',
        short_name: '我是大厨',
        description: '菜单、每周菜单、食材库、采购清单一站式管理',
        theme_color: '#ffffff',
        background_color: '#FAF7F2',
        display: 'standalone',
        orientation: 'portrait',
        icons: [
          {
            src: 'icon/192*192.png',
            sizes: '192x192',
            type: 'image/png',
          },
          {
            src: 'icon/512*512.png',
            sizes: '512x512',
            type: 'image/png',
          },
          {
            src: 'icon/1024*1024.png',
            sizes: '1024x1024',
            type: 'image/png',
            purpose: 'any maskable',
          },
        ],
      },
      // 改成 injectManifest：SW 由我们自己写（src/sw.ts）。
      // 原因是要在 SW 里加 push / notificationclick 监听 ——
      // 默认的 generateSW 是自动生成的，没法往里插自定义代码。
      strategies: 'injectManifest',
      srcDir: 'src',
      filename: 'sw.ts',
      injectManifest: {
        // 只预缓存「小且必用」的资源（html/css/图标）。
        // JS 不再进预缓存清单：sw 的 fetch 处理已经会在首次访问时把成功的 JS 顺手缓存，
        // 而预缓存 28 个文件近 4MB 会在新版本发布后和页面本身抢带宽，
        // 弱网下就是「一直转圈打不开」的直接原因。
        //
        // 大图标（512/1024）必须排除：它们是给「添加到主屏幕」时系统用的，
        // 离线启动根本不需要。加起来 600KB，一旦进预缓存，
        // SW 首次安装就会和首页的懒加载 chunk / 图片抢带宽，
        // 表现就是「首页要等半天，等提示『已可离线使用』才全部出来」。
        globPatterns: ['**/*.{css,html,ico,svg,webmanifest}'],
        // 主 bundle 已超 2MB（antd 全家桶），workbox 默认单文件预缓存上限 2 MiB 会直接让构建失败。
        // 内网/家用场景首次加载慢一点可接受，先把上限放宽到 4 MiB；
        // 以后真要优化，应该走代码分割（manualChunks/动态导入）而不是继续放宽这里。
        maximumFileSizeToCacheInBytes: 4 * 1024 * 1024,
      },
    }),
  ],
  resolve: {
    alias: {
      '@': path.resolve(__dirname, './src'),
    },
  },
  server: {
    port: 5173,
    // 固定只用 5173，被占用就直接报错而不是自动漂移到 5174/5175。
    // 原因：COS CORS 只允许 localhost:5173，端口一变图片就缓存失败。
    strictPort: true,
    host: true,
  },
});
