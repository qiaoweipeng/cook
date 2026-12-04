import { useEffect, useLayoutEffect, useRef, lazy, Suspense } from 'react';
import { Routes, Route, Navigate, useLocation, useNavigate, useNavigationType } from 'react-router-dom';
import { App as AntApp, Spin } from 'antd';
import AppLayout from './components/AppLayout';
import PwaUpdate from './components/PwaUpdate';
import LandscapeGuard from './components/LandscapeGuard';
import Login from './pages/Login';
import { useAuthStore, useIsAdmin } from './store/useAuthStore';
import { useDishStore } from './store/useDishStore';
import { useIngredientStore } from './store/useIngredientStore';
import { useShoppingStore } from './store/useShoppingStore';
import { useWeeklyStore } from './store/useWeeklyStore';
import { useFamilyStore } from './store/useFamilyStore';
import { resetUserScopedStores, switchUserScopedStores } from './store/userScope';
import { ensureAdminRow, getUserDisabledFlag, ADMIN_UID } from './lib/userAdmin';
import { isCloudEnabled } from './lib/supabase';
import { loadSession } from './lib/userAuth';
import { logLogin } from './lib/clientInfo';
import { clearScrollRestore, getPageScroll, markScrollRestore, savePageScroll } from './lib/pageScroll';
import { isPcDevice } from './utils/device';

// 页面按需加载：首屏只需要当前这一页，避免把管理后台的 @ant-design/pro、xlsx
// 等重依赖全塞进首包（首包越大，弱网下越容易卡在开屏转圈）。
const Menu = lazy(() => import('./pages/Menu'));
const DishDetail = lazy(() => import('./pages/DishDetail'));
const Ingredients = lazy(() => import('./pages/Ingredients'));
const MenuPlan = lazy(() => import('./pages/MenuPlan'));
const Profile = lazy(() => import('./pages/Profile'));
const Shopping = lazy(() => import('./pages/Shopping'));
const Search = lazy(() => import('./pages/Search'));
const Favorites = lazy(() => import('./pages/Favorites'));
const AdminUsers = lazy(() => import('./pages/Admin/Users'));
const AdminSystem = lazy(() => import('./pages/Admin/System'));
const AdminHome = lazy(() => import('./pages/Admin/Home'));

// 管理后台布局用 ProLayout（@ant-design/pro-components），体积不小。
// 动态导入让普通用户永远不下载这部分代码，只有管理员进入后台时才加载。
const AdminLayout = lazy(() => import('./components/AdminLayout'));

/**
 * 管理员 + 手机/Pad：强制拦截，不渲染任何后台界面。
 * 弹一个不能关掉的提示（点遮罩、按 ESC、点右上角 × 都不行），
 * 确认后退出登录并回到登录页 —— 只有 PC 端才能进管理后台。
 */
function AdminNonPcBlocked() {
  const { modal } = AntApp.useApp();
  const signOut = useAuthStore((s) => s.signOut);
  const navigate = useNavigate();

  useEffect(() => {
    modal.error({
      title: '请使用 PC 端登录',
      content: '管理后台仅支持 PC 端访问，请用电脑打开。当前账号将被退出登录。',
      okText: '退出登录',
      closable: false,
      maskClosable: false,
      keyboard: false,
      onOk: async () => {
        await signOut();
        resetUserScopedStores();
        navigate('/login', { replace: true });
      },
    });
    // 只在挂载时弹一次：modal 是稳定引用，不需要进依赖
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return null;
}

/**
 * 按角色分流 PC 端布局：
 * - 管理员 + 手机/Pad → 直接拦截（后台只适配 PC，按设备 UA 判定，不看宽度）
 * - 管理员 + PC       → AdminLayout（ProLayout，左侧菜单的后台形态）
 * - 普通用户          → AppLayout（顶部横菜单 + 移动端 TabBar，完全不变）
 * 两者共用同一批路由，页面组件不需要知道自己在哪个布局里。
 */
function RoleLayout() {
  const isAdmin = useIsAdmin();
  if (isAdmin && !isPcDevice()) return <AdminNonPcBlocked />;
  if (!isAdmin) return <AppLayout />;
  return (
    <Suspense fallback={<div style={{ padding: 96, textAlign: 'center' }}><Spin /></div>}>
      <AdminLayout />
    </Suspense>
  );
}

/** 首页跳转：管理员进「起始页」，普通用户进「菜单」 */
function IndexRedirect() {
  const isAdmin = useIsAdmin();
  return <Navigate to={isAdmin ? '/admin/home' : '/menu'} replace />;
}

/** 首页骨架：页面 chunk 还没下载完时先占住版面，比居中转圈更接近最终形态 */
function HomeSkeleton() {
  return (
    <div style={{ padding: '16px 12px' }}>
      <div style={{ height: 56, borderRadius: 12, background: '#EFE9E0', marginBottom: 16 }} />
      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(2, 1fr)', gap: 12 }}>
        {Array.from({ length: 6 }).map((_, i) => (
          <div key={i} style={{ borderRadius: 12, overflow: 'hidden', background: '#fff' }}>
            <div style={{ paddingTop: '66%', background: '#F2EDE5' }} />
            <div style={{ padding: 10 }}>
              <div style={{ height: 12, width: '62%', borderRadius: 6, background: '#EFE9E0' }} />
            </div>
          </div>
        ))}
      </div>
    </div>
  );
}

/** 内容区级懒加载占位：只覆盖页面内容，不闪顶部导航 / TabBar */
function PageSuspense({
  children,
  fallback,
}: {
  children: React.ReactNode;
  fallback?: React.ReactNode;
}) {
  return (
    <Suspense
      fallback={
        fallback ?? (
          <div style={{ padding: 96, textAlign: 'center' }}>
            <Spin />
          </div>
        )
      }
    >
      {children}
    </Suspense>
  );
}

/** 路由守卫：开了 CloudBase 但没登录时跳 /login */
function RequireAuth({ children }: { children: React.ReactNode }) {
  const cloud = isCloudEnabled();
  const user = useAuthStore((s) => s.user);
  const booting = useAuthStore((s) => s.booting);
  const location = useLocation();

  if (booting) {
    return null;
  }
  if (cloud && !user) {
    return <Navigate to="/login" state={{ from: location }} replace />;
  }
  return <>{children}</>;
}

/**
 * 强制下线监听：已登录的普通用户，每 20 秒（+窗口重新聚焦时）查一次自己是否被停用。
 * 被停用 → 清会话强制登出，并弹窗提示「账号已被停用」。
 */
function useDisabledWatcher() {
  const { modal } = AntApp.useApp();
  const navigate = useNavigate();
  const uid = useAuthStore((s) => s.user?.uid);

  useEffect(() => {
    if (!uid || uid === ADMIN_UID || !isCloudEnabled()) return;
    let stopped = false;

    const check = async () => {
      try {
        // 只取 disabled 一列：全列查询每轮会带回 base64 头像，白白烧 egress
        const disabled = await getUserDisabledFlag(uid);
        if (stopped || !disabled) return;
        // 清会话 + 清各 store 的用户态
        useAuthStore.getState().setUser(null);
        resetUserScopedStores();
        modal.warning({
          title: '账号已被停用',
          content: '你的账号已被管理员停用，无法继续使用。如有疑问请联系管理员。',
          okText: '知道了',
          onOk: () => navigate('/login', { replace: true }),
        });
      } catch {
        // 网络失败等忽略，下一轮再查
      }
    };

    void check();
    const timer = setInterval(check, 20000);
    const onFocus = () => void check();
    window.addEventListener('focus', onFocus);
    return () => {
      stopped = true;
      clearInterval(timer);
      window.removeEventListener('focus', onFocus);
    };
  }, [uid]);
}

/*
  路由切换时的滚动位置处理。

  React Router v6 默认不帮你恢复滚动位置（也不滚到顶部），
  所以这里自己记：滚动时把每个页面的 scrollY 存进内存，
  跳转时再决定「回到顶部」还是「恢复原位置」。

  - 从详情页返回列表页（如 /menu/xxx → /menu）、以及浏览器前进/后退（POP）→ 恢复原位置；
    否则用户翻了很多屏点进详情，回来直接掉到顶部，体验很差。
  - 其他跳转（切 Tab、点卡片进入）→ 滚到顶部。

  注意：用 pathname 而不是完整 location —— 同一个菜品详情页 hash/query 变了不应该动滚动。
*/
function ScrollToTop() {
  const { pathname } = useLocation();
  const navigationType = useNavigationType();
  const prevPathRef = useRef(pathname);
  // 监听器里永远写「当前」路径：换页瞬间浏览器会因页面变矮自动修正滚动位置并抛一次
  // scroll 事件，如果用旧闭包里的 pathname，就会把上一条很长列表的正确位置覆盖成 0。
  const pathnameRef = useRef(pathname);
  pathnameRef.current = pathname;
  // 导航后强制归零产生的那次 scroll 事件不是用户滚动，不能拿它覆盖已存的位置，
  // 否则「返回列表」记录的目标值会被自己写成 0。
  const ignoreSaveUntilRef = useRef(0);

  // 关掉浏览器自带的恢复，避免它和下面的手动恢复打架（刷新时也统一回到顶部）
  useEffect(() => {
    if ('scrollRestoration' in history) history.scrollRestoration = 'manual';
  }, []);

  // 滚动时持续记录当前页面的位置（rAF 节流，避免高频写）
  useEffect(() => {
    let ticking = false;
    const onScroll = () => {
      if (ticking) return;
      ticking = true;
      requestAnimationFrame(() => {
        if (performance.now() < ignoreSaveUntilRef.current) {
          ticking = false;
          return;
        }
        savePageScroll(pathnameRef.current, window.scrollY);
        ticking = false;
      });
    };
    window.addEventListener('scroll', onScroll, { passive: true });
    return () => window.removeEventListener('scroll', onScroll);
  }, []);

  // 用 useLayoutEffect：在浏览器绘制前定位，避免先看到顶部再跳到原处的闪动
  useLayoutEffect(() => {
    const prev = prevPathRef.current;
    prevPathRef.current = pathname;
    if (prev === pathname) return;

    // 父列表 → 子详情是进入；反过来（prev 是当前路径的子路由）就是返回
    const isBackToList = prev.startsWith(`${pathname}/`);
    const shouldRestore = isBackToList || navigationType === 'POP';
    const y = shouldRestore ? getPageScroll(pathname) ?? 0 : 0;

    // 返回类导航：目标位置交给目标页面自己还原（列表页要边补渲染边滚，
    // 这里盲目滚会被截断，表现就是停在底部 loading 上）。
    if (shouldRestore) {
      if (y > 0) {
        markScrollRestore(pathname, y);
      } else {
        clearScrollRestore();
      }
    } else {
      clearScrollRestore();
    }

    /*
      不论哪种导航，都先把窗口拉回顶端。
      - 普通跳转本来就要回顶；
      - 返回类导航也必须回顶：否则新页面会继承上一页的滚动值 ——
        上一页高、这一页矮时浏览器还会把值夹到半截（比如 10px），
        表现就是「页面顶边跑到 0 上面去」，顶部标题/搜索框被裁掉。
      目标页拿到 mark 后会自己再滚到目标位置，这里先归零不会影响它。
    */
    ignoreSaveUntilRef.current = performance.now() + 300;
    window.scrollTo(0, 0);
    /*
      iOS 有个常见现象：首帧布局完成后才把上一页的滚动位置「补」回来，
      导致窗口停在几十像素处 —— 页面顶部标题/搜索框正好被裁掉一条，
      手往下拉能看到、松手又弹回去。
      非还原导航再补一帧归零；还原导航交给目标页面自己定位，不能在这里抢。
    */
    if (!shouldRestore) {
      requestAnimationFrame(() => {
        if (window.scrollY > 0 && window.scrollY < 200) {
          ignoreSaveUntilRef.current = performance.now() + 200;
          window.scrollTo(0, 0);
        }
      });
    }
  }, [pathname, navigationType]);

  return null;
}

export default function App() {
  const userUid = useAuthStore((s) => s.user?.uid);
  useDisabledWatcher();

  // 首帧已经提交到 DOM，淡出并移除 index.html 里的开屏骨架。
  // 必须在 effect 里做（而不是 render 之后立刻删）：那时 React 还没把内容写进 DOM，
  // 提前删会重新露出空白。
  useEffect(() => {
    const splash = document.getElementById('boot-splash');
    if (!splash) return;
    splash.classList.add('is-hidden');
    const timer = window.setTimeout(() => splash.remove(), 400);
    return () => window.clearTimeout(timer);
  }, []);

  // 登录用户变了（换账号）→ 先清空上一个人的采购清单/菜单/家庭数据，再按新用户重拉。
  // 登出路径自己在 AppLayout / Profile 里 reset，这里只管「换成一个新的 uid」。
  const prevUidRef = useRef<string | null | undefined>(undefined);
  useEffect(() => {
    const prev = prevUidRef.current;
    const cur = userUid ?? null;
    prevUidRef.current = cur;
    // 首次挂载、以及「还没有登录用户」的阶段都交给下面的启动逻辑，避免重复拉一次
    if (prev === undefined || prev === null || cur === null) return;
    if (prev === cur) return;
    void switchUserScopedStores();
  }, [userUid]);

  // 登录成功（含刷新恢复会话）→ 记一条登录日志；每个浏览器会话只记一次
  useEffect(() => {
    if (userUid) {
      const u = useAuthStore.getState().user;
      logLogin(userUid, u?.nickName ?? userUid).catch(() => { });
    }
  }, [userUid]);

  // 启动时：同步恢复登录态并直接进入页面（菜品等数据有 IndexedDB 缓存可先显示），
  // 云端数据在后台拉取，到达后自动刷新界面
  useEffect(() => {
    if (isCloudEnabled()) {
      // 从 localStorage 恢复登录态（自建账号体系，同步读取，无网络等待）
      useAuthStore.getState().setUser(loadSession());
    } else {
      useAuthStore.getState().setUser(null);
    }

    // 后台加载数据（各 store 的 load 内部会先等 IndexedDB 缓存恢复，避免旧缓存覆盖云端新数据）
    void (async () => {
      if (isCloudEnabled()) {
        // 确保 users 表里有超级管理员那一行（用于存头像）
        ensureAdminRow().catch(() => { });
        // 重新拉一次头像（管理员刚改过头像会反映到顶栏）
        useAuthStore.getState().refreshAvatar().catch(() => { });
      }

      // 拉云端数据（cloud 已自动判断，没配置时会直接 return）
      await Promise.all([
        useDishStore.getState().load().catch(() => { }),
        useIngredientStore.getState().load().catch(() => { }),
      ]);
      if (useAuthStore.getState().user) {
        // family 必须先单独加载完才能加载 weekly：weekly 恢复「上次看的模式」时
        // 要走 setMode('family')，而它开头就要读 family.id —— 并行的话这里拿到的还是
        // null，会静默放弃、退回「个人」，表现就是刷新后模式丢了。
        await useFamilyStore.getState().load().catch(() => { });
        await Promise.all([
          useShoppingStore.getState().load().catch(() => { }),
          useWeeklyStore.getState().load().catch(() => { }),
        ]);
      }
    })();
  }, []);

  return (
    <>
      {/* 路由切换时滚到顶部 */}
      <ScrollToTop />
      {/* 检测到新版本时顶部弹提示（PWA） */}
      <PwaUpdate />
      {/* 手机横屏时盖全屏遮罩提示转回竖屏（PWA 锁竖屏之外的浏览器场景兜底） */}
      <LandscapeGuard />
      <Routes>
        <Route path="/login" element={<Login />} />
        <Route
          element={
            <RequireAuth>
              <RoleLayout />
            </RequireAuth>
          }
        >
          <Route path="/" element={<IndexRedirect />} />
          <Route path="/menu" element={<PageSuspense fallback={<HomeSkeleton />}><Menu /></PageSuspense>} />
          <Route path="/menu/:id" element={<PageSuspense><DishDetail /></PageSuspense>} />
          <Route path="/search" element={<PageSuspense><Search /></PageSuspense>} />
          <Route path="/favorites" element={<PageSuspense><Favorites /></PageSuspense>} />
          <Route path="/ingredients" element={<PageSuspense><Ingredients /></PageSuspense>} />
          <Route path="/menu-plan" element={<PageSuspense><MenuPlan /></PageSuspense>} />
          <Route path="/profile" element={<PageSuspense><Profile /></PageSuspense>} />
          <Route path="/shopping" element={<PageSuspense><Shopping /></PageSuspense>} />
          <Route path="/admin/home" element={<PageSuspense><AdminHome /></PageSuspense>} />
          <Route path="/admin/users" element={<PageSuspense><AdminUsers /></PageSuspense>} />
          <Route path="/admin/system" element={<PageSuspense><AdminSystem /></PageSuspense>} />
          <Route path="*" element={<Navigate to="/" replace />} />
        </Route>
      </Routes>
    </>
  );
}
