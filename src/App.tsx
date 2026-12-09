import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { AdministrativeFeature, AppSnapshot, Badge, CityMark, DayEntry, Journey, JourneyPlace, LocalProfile, PageName, TravelMedia, TripPlan } from './types';
import { deleteItem, deleteMediaRecord, loadSnapshot, moveLegacyPlanToJourney, recordPlannerJournalVisit, saveItem, saveJourneyAndLinkCityRecords, saveMediaBatch, saveAiPlan as saveAiPlanRecord, saveAiPlanPhoto, publishAiPlan, saveAiPlanWithBookingLedger, upsertAiPlanFromCloud } from './db';
import type { AiTravelPlan, PlannerPhoto, PlannerPreferences } from './planner-types';
import { prefetchNationalMap, provinceCodeForCity } from './map-data';
import { findDueAutoVisits, markAutoVisitsProcessed } from './planner-auto-visit';
import { describeStorageError } from './utils';
import { applyThemeMode, useThemeMode, type ThemeMode } from './theme';
import { readLanguage, syncDocumentLanguage, useI18n } from './i18n';
import {
  cancelAppUpdateDownload,
  checkForAppUpdate,
  getAutoUpdateEnabled,
  installAppUpdate,
  isNativeAppPlatform,
  markAutoHotUpdateAttempted,
  shouldAttemptAutoHotUpdate,
  type AppUpdateInfo,
  type AppUpdateProgress,
} from './app-updater';
import {
  CLOUD_AUTH_EVENT,
  cloudApi,
  getCachedCloudUser,
  getCloudToken,
  type CloudNotification,
  type CloudSelfUser,
  type IntimacyBond,
} from './cloud-api';
import {
  NOTIFICATION_PREFS_EVENT,
  fireSystemNotification,
  playNotificationChime,
  readFiredTicketReminderKeys,
  readNotificationPrefs,
  readSeenNotificationIds,
  shouldNotifyForType,
  writeFiredTicketReminderKeys,
  writeSeenNotificationIds,
  type NotificationPrefs,
} from './notification-prefs';
import {
  countAllUpcomingUrgentTickets,
  mergeTicketPlanItems,
  resolveTicketReminderSchedule,
} from './planner-ticket-display';
import {
  checkCloudSyncNeeded,
  extractZhouyouActionFromUrl,
  extractZhouyouShareCode,
  getPendingCloudChangeCount,
  hasPendingCloudChanges,
  markAllCloudStoresDirty,
  markCloudRecordDeleted,
  markCloudRecordDirty,
  markCloudStoreDirty,
  resetCloudSyncCursor,
  syncSinglePlannerPhotoToCloud,
  syncWithCloud,
} from './cloud-sync';
import {
  isEmbeddedTour,
  isWebTourMode,
  openDownloadFromTour,
  openFullscreenTour,
  tourRestrictionCopy,
  type TourRestrictedFeature,
} from './web-tour';
import MapView from './components/MapView';
import AuthModal from './components/AuthModal';
import ShareReceiveModal from './components/ShareReceiveModal';
import OnboardingGuide, { hasCompletedOnboarding } from './components/OnboardingGuide';

const DEMO_ACTIVE_KEY = 'zhouyou-demo-active';
const AUTH_DISMISSED_KEY = 'zhouyou-auth-dismissed';
import { TravelCover, TravelIcon } from './components/TravelArt';
import { CuteSticker, TravelAvatar } from './components/CuteArt';

// The map is the first screen. Media parsing, ZIP backup and secondary pages
// arrive only when the user opens their respective sections.
const DetailView = lazy(() => import('./components/DetailView'));
const PlanView = lazy(() => import('./components/PlannerWorkspace'));
const CompanionsView = lazy(() => import('./components/CompanionsView'));
const AchievementsView = lazy(() => import('./components/AchievementsView'));
const ProfileView = lazy(() => import('./components/ProfileView'));

const EMPTY_SNAPSHOT: AppSnapshot = { marks: [], entries: [], plans: [], media: [], badges: [], profile: [], trips: [], places: [], aiPlans: [], plannerPreferences: [] };
const THEME_ORDER: ThemeMode[] = ['system', 'light', 'dark'];

/** 顶栏主题切换：跟随系统 → 浅色 → 深色 循环。 */
function ThemeSwitch() {
  const mode = useThemeMode();
  const { t } = useI18n();
  const themeLabels: Record<ThemeMode, { icon: string; label: string }> = {
    system: { icon: '◐', label: t('跟随系统', 'System') },
    light: { icon: '☀', label: t('浅色', 'Light') },
    dark: { icon: '☾', label: t('深色', 'Dark') },
  };
  const next = THEME_ORDER[(THEME_ORDER.indexOf(mode) + 1) % THEME_ORDER.length];
  return (
    <button
      type="button"
      className="theme-switch"
      title={t(
        `当前：${themeLabels[mode].label}，点击切换为${themeLabels[next].label}`,
        `Current: ${themeLabels[mode].label}. Click to switch to ${themeLabels[next].label}`,
      )}
      aria-label={t(`主题：${themeLabels[mode].label}`, `Theme: ${themeLabels[mode].label}`)}
      onClick={() => applyThemeMode(next)}
    >
      <span className="theme-switch-icon" aria-hidden="true">{themeLabels[mode].icon}</span>
      <span className="theme-switch-label">{themeLabels[mode].label}</span>
    </button>
  );
}

interface PendingCity {
  code: string;
  name: string;
  provinceCode: string;
}

export default function App() {
  const { lang, t } = useI18n();
  const [snapshot, setSnapshot] = useState<AppSnapshot>(EMPTY_SNAPSHOT);
  const [ready, setReady] = useState(false);
  const [page, setPage] = useState<PageName>('map');
  const [profileResetToken, setProfileResetToken] = useState(0);
  const [plannerOpened, setPlannerOpened] = useState(false);
  const [activeProvinceCode, setActiveProvinceCode] = useState<string | null>(null);
  const [selectedCityCode, setSelectedCityCode] = useState<string | null>(null);
  const [actionCity, setActionCity] = useState<PendingCity | null>(null);
  const [targetEntryId, setTargetEntryId] = useState<string | null>(null);
  const [targetPlaceId, setTargetPlaceId] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [plannerProvince, setPlannerProvince] = useState<{ name: string; token: number } | null>(null);
  const [scenicProvinceTarget, setScenicProvinceTarget] = useState<{ code: string; token: number } | null>(null);
  const [tourRestriction, setTourRestriction] = useState<TourRestrictedFeature | null>(null);
  const tourMode = useMemo(() => isWebTourMode(), []);
  const embeddedTour = useMemo(() => isEmbeddedTour(), []);
  const [availableUpdate, setAvailableUpdate] = useState<AppUpdateInfo | null>(null);
  const [ignoredUpdateVersion, setIgnoredUpdateVersion] = useState<string>(() => {
    try { return localStorage.getItem('zhouyou-ignored-update-version') || ''; } catch { return ''; }
  });
  const ignoredUpdateVersionRef = useRef(ignoredUpdateVersion);
  ignoredUpdateVersionRef.current = ignoredUpdateVersion;
  const [autoUpdatingVersion, setAutoUpdatingVersion] = useState<string>('');
  const [autoUpdateProgress, setAutoUpdateProgress] = useState<AppUpdateProgress | null>(null);
  const autoUpdateRunningRef = useRef(false);
  const autoUpdateSessionAttemptedRef = useRef<Set<string>>(new Set());
  const [updateFocusToken, setUpdateFocusToken] = useState(0);
  const [updateCheckToken, setUpdateCheckToken] = useState(0);

  const ignoreAvailableUpdate = useCallback(() => {
    if (!availableUpdate?.latestVersion) return;
    const ver = availableUpdate.latestVersion;
    setIgnoredUpdateVersion(ver);
    try { localStorage.setItem('zhouyou-ignored-update-version', ver); } catch { /* ignore */ }
  }, [availableUpdate]);

  const cancelAutoUpdate = useCallback(async () => {
    await cancelAppUpdateDownload();
    autoUpdateRunningRef.current = false;
    setAutoUpdatingVersion('');
    setAutoUpdateProgress(null);
  }, []);

  // 云端账号、同步、同行旅伴小红点与分享口令状态
  const [cloudUser, setCloudUser] = useState<CloudSelfUser | null>(() => (getCloudToken() ? getCachedCloudUser() : null));
  const [syncingCloud, setSyncingCloud] = useState(false);
  const [syncPendingCount, setSyncPendingCount] = useState<number>(() => getPendingCloudChangeCount());
  const [lastSyncError, setLastSyncError] = useState<string>('');
  const [authModalOpen, setAuthModalOpen] = useState(false);
  const [authModalMode, setAuthModalMode] = useState<'login' | 'register'>('login');
  const [onboardingOpen, setOnboardingOpen] = useState(false);
  const onboardingAutoShownRef = useRef(false);
  const [unreadCount, setUnreadCount] = useState(0);
  const [intimacyBonds, setIntimacyBonds] = useState<IntimacyBond[]>([]);
  const [pendingShareCode, setPendingShareCode] = useState<string | null>(null);
  const [targetPlanId, setTargetPlanId] = useState<string | null>(null);
  const [notifPrefs, setNotifPrefs] = useState<NotificationPrefs>(() => readNotificationPrefs());
  const [activePopup, setActivePopup] = useState<Pick<CloudNotification, 'id' | 'title' | 'body' | 'type' | 'targetRef'> | null>(null);
  const popupTimerRef = useRef<number | null>(null);
  const syncTimerRef = useRef<number | null>(null);
  const seenClipboardCodesRef = useRef<Set<string>>(new Set());

  useEffect(() => {
    syncDocumentLanguage(lang);
  }, [lang]);

  const navItems: Array<{ id: PageName; label: string; icon: string }> = [
    { id: 'map', label: t('地图足迹', 'Footprints'), icon: '◎' },
    { id: 'plan', label: t('行程规划', 'Planner'), icon: '▦' },
    { id: 'companions', label: t('同行旅伴', 'Companions'), icon: '◈' },
    { id: 'detail', label: t('旅行手账', 'Journal'), icon: '▤' },
    { id: 'profile', label: t('个人中心', 'Profile'), icon: '◉' },
  ];

  const showNotice = useCallback((message: string) => setNotice(message), []);
  const showError = useCallback((message: string) => {
    const prefix = readLanguage() === 'en' ? 'Action failed: ' : '操作未完成：';
    setNotice(`${prefix}${message}`);
  }, []);
  const openPage = useCallback((nextPage: PageName) => {
    if (nextPage === 'plan') setPlannerOpened(true);
    if (nextPage === 'detail') {
      setTargetEntryId(null);
      setTargetPlaceId(null);
    }
    if (nextPage === 'profile') {
      setProfileResetToken((token) => token + 1);
    }
    setPage(nextPage);
  }, []);

  useEffect(() => {
    let active = true;
    // 与 IndexedDB 读取并行预拉全国地图，缩短首屏地图呈现耗时。
    prefetchNationalMap();
    try { localStorage.removeItem(DEMO_ACTIVE_KEY); } catch { /* ignore */ }
    loadSnapshot().then(async (data) => {
      if (!active) return;
      const isEmpty = data.marks.length === 0 && data.trips.length === 0 && data.aiPlans.length === 0;
      if (tourMode && isEmpty) {
        try {
          const { loadDemoWorkspace } = await import('./demo-seed');
          const seeded = await loadDemoWorkspace();
          if (!active) return;
          setSnapshot(seeded);
          setReady(true);
          return;
        } catch { /* 回退到空白态 */ }
      }
      setSnapshot(data);
      setReady(true);
    }).catch((error: unknown) => {
      if (!active) return;
      showError(describeStorageError(error));
      setReady(true);
    });
    return () => { active = false; };
  }, [showError]);

  useEffect(() => {
    if (!notice) return;
    const timeout = window.setTimeout(() => setNotice(null), 6000);
    return () => window.clearTimeout(timeout);
  }, [notice]);

  useEffect(() => {
    window.scrollTo(0, 0);
  }, [page]);

  const openUpdateSection = useCallback((triggerCheck = false) => {
    setPage('profile');
    setUpdateFocusToken((token) => token + 1);
    if (triggerCheck) setUpdateCheckToken((token) => token + 1);
  }, []);

  // 原生手机 App 与桌面端启动后静默检查更新，并在切回前台/联网恢复/每 10 分钟自动复查；
  // 检测到可极速热更新的新版本且自动更新开启时，直接静默下载并自动应用刷新；底层整包更新或失败时回退为顶部弹窗提示。
  useEffect(() => {
    if (!isNativeAppPlatform()) return;
    let disposed = false;
    let inFlight = false;
    let lastCheckedAt = 0;
    const controller = new AbortController();

    const triggerAutoHotUpdate = (info: AppUpdateInfo) => {
      if (disposed || autoUpdateRunningRef.current) return;
      if (info.updateMode !== 'hot' || !info.hotUpdate) return;
      if (!getAutoUpdateEnabled()) return;
      if (info.latestVersion === ignoredUpdateVersionRef.current) return;
      if (autoUpdateSessionAttemptedRef.current.has(info.latestVersion)) return;
      if (!shouldAttemptAutoHotUpdate(info.latestVersion)) return;

      autoUpdateRunningRef.current = true;
      autoUpdateSessionAttemptedRef.current.add(info.latestVersion);
      markAutoHotUpdateAttempted(info.latestVersion);
      setAutoUpdatingVersion(info.latestVersion);
      setAutoUpdateProgress({
        state: 'downloading',
        percent: 0,
        receivedBytes: 0,
        totalBytes: info.hotUpdate.size || 0,
      });

      void installAppUpdate(info, (next) => {
        if (!disposed) setAutoUpdateProgress(next);
      })
        .then((res) => {
          if (disposed) return;
          if (res.ok && res.mode === 'hot') {
            setAutoUpdateProgress({
              state: 'installing',
              percent: 100,
              receivedBytes: info.hotUpdate?.size || 0,
              totalBytes: info.hotUpdate?.size || 0,
            });
            // 原生层（Electron / Android）会在约 250ms 后自动重载到新版本
            return;
          }
          autoUpdateRunningRef.current = false;
          setAutoUpdatingVersion('');
          setAutoUpdateProgress(null);
        })
        .catch(() => {
          if (disposed) return;
          autoUpdateRunningRef.current = false;
          setAutoUpdatingVersion('');
          setAutoUpdateProgress(null);
        });
    };

    const runCheck = (force = false) => {
      if (disposed || inFlight || autoUpdateRunningRef.current) return;
      if (typeof navigator !== 'undefined' && navigator.onLine === false) return;
      const now = Date.now();
      if (!force && now - lastCheckedAt < 3 * 60 * 1000) return;
      lastCheckedAt = now;
      inFlight = true;
      void checkForAppUpdate(controller.signal)
        .then((result) => {
          if (disposed || controller.signal.aborted) return;
          if (result.hasUpdate) {
            setAvailableUpdate(result);
            triggerAutoHotUpdate(result);
          } else {
            setAvailableUpdate(null);
          }
        })
        .catch(() => undefined)
        .finally(() => {
          inFlight = false;
        });
    };

    const timer = window.setTimeout(() => runCheck(true), 1500);
    const interval = window.setInterval(() => {
      if (document.visibilityState === 'visible') runCheck(false);
    }, 10 * 60 * 1000);
    const onWake = () => {
      if (document.visibilityState === 'visible') runCheck(false);
    };
    const onOnline = () => runCheck(true);

    document.addEventListener('visibilitychange', onWake);
    window.addEventListener('focus', onWake);
    window.addEventListener('online', onOnline);
    return () => {
      disposed = true;
      window.clearTimeout(timer);
      window.clearInterval(interval);
      document.removeEventListener('visibilitychange', onWake);
      window.removeEventListener('focus', onWake);
      window.removeEventListener('online', onOnline);
      controller.abort();
    };
  }, []);

  // 响应 Electron 顶部菜单「帮助 → 检查更新」。
  useEffect(() => {
    const unsubscribe = window.zhouyouDesktop?.onCheckUpdateRequest?.(() => {
      openUpdateSection(true);
    });
    return () => unsubscribe?.();
  }, [openUpdateSection]);

  // 网页版极轻量匿名访客上报（无 Cookie、不存明文 IP，仅用于统计网页游客与搜索/推文引流转化）
  useEffect(() => {
    if (typeof window === 'undefined') return;
    if (window.zhouyouDesktop || window.location.protocol === 'capacitor:' || window.location.protocol === 'file:') return;
    const host = window.location.hostname.toLowerCase();
    if (host === 'localhost' || host === '127.0.0.1') return;
    const sentKey = 'zy-visit-beacon-sent';
    try {
      if (sessionStorage.getItem(sentKey)) return;
      sessionStorage.setItem(sentKey, '1');
    } catch { /* ignore */ }
    const timer = window.setTimeout(() => {
      const payload = JSON.stringify({
        path: `${window.location.pathname}${window.location.search}`.slice(0, 120),
        referrer: document.referrer || '',
        isDemo: new URLSearchParams(window.location.search).get('demo') === '1',
        isLoggedIn: Boolean(getCloudToken()),
        nickname: cloudUser?.nickname || '',
      });
      try {
        if (navigator.sendBeacon) {
          navigator.sendBeacon('/api/visit', new Blob([payload], { type: 'application/json' }));
        } else {
          void fetch('/api/visit', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: payload, keepalive: true });
        }
      } catch { /* ignore */ }
    }, 1500);
    return () => window.clearTimeout(timer);
  }, [cloudUser?.nickname]);

  const requestClientForTour = useCallback((feature: TourRestrictedFeature) => {
    setTourRestriction(feature);
  }, []);

  const reload = useCallback(async () => setSnapshot(await loadSnapshot()), []);

  const runCloudSync = useCallback(async (silent = false, forceFull = false) => {
    if (!getCloudToken()) return;
    setSyncingCloud(true);
    try {
      const res = await syncWithCloud(forceFull);
      setSnapshot(res.snapshot);
      setLastSyncError('');
      setSyncPendingCount(getPendingCloudChangeCount());
      if (!silent) {
        const parts: string[] = [];
        if (res.pulledPlans || res.pulledRecords) parts.push(`拉取 ${res.pulledPlans} 份攻略 / ${res.pulledRecords} 条记录`);
        if (res.pushedPlans || res.pushedRecords) parts.push(`上传 ${res.pushedPlans} 份攻略 / ${res.pushedRecords} 条记录`);
        if (res.syncedPhotos) parts.push(`同步 ${res.syncedPhotos} 张行程照片`);
        showNotice(parts.length ? `☁️ 云同步完成（${parts.join('，')}）` : '☁️ 云端已是最新状态');
      }
      if (res.conflicts.length > 0) {
        const first = res.conflicts[0];
        if (first.backupTitle) {
          showNotice(`⚠️ ${first.reason}。已自动拉取云端最新版，你的未提交修改已安全另存为「${first.backupTitle}」`);
        } else if (first.planId && !first.reason.includes('已跳过')) {
          showNotice(`提示：${first.reason}，已自动拉取最新版本`);
        } else {
          showNotice(`提示：${first.reason}`);
        }
      }
    } catch (err) {
      const msg = err instanceof Error ? err.message : '云同步失败';
      setLastSyncError(msg);
      setSyncPendingCount(getPendingCloudChangeCount());
      if (!silent) showError(msg);
    } finally {
      setSyncingCloud(false);
    }
  }, [showError, showNotice]);

  const scheduleCloudSync = useCallback(() => {
    setSyncPendingCount(getPendingCloudChangeCount());
    if (!getCloudToken()) return;
    if (syncTimerRef.current) window.clearTimeout(syncTimerRef.current);
    syncTimerRef.current = window.setTimeout(() => {
      syncTimerRef.current = null;
      void runCloudSync(true, false);
    }, 450);
  }, [runCloudSync]);

  // 多端准实时同步：6 秒轻量版本号探测 + 本机待传脏队列自动补传 + 切后台/关页前冲刷 + 切回前台/断网恢复立即同步
  useEffect(() => {
    if (!cloudUser) return;
    let disposed = false;
    let lastProbeAt = 0;
    let probing = false;

    const probeAndSync = async (forceCheck = false) => {
      if (disposed || probing || !getCloudToken()) return;
      if (typeof navigator !== 'undefined' && navigator.onLine === false) return;
      const now = Date.now();
      const hasDirty = hasPendingCloudChanges();
      if (!forceCheck && !hasDirty && now - lastProbeAt < 3000) return;
      lastProbeAt = now;
      probing = true;
      try {
        const needed = hasDirty || await checkCloudSyncNeeded();
        if (!disposed && needed) {
          await runCloudSync(true, false);
        }
      } catch {
        // 离线或弱网时静默跳过，等待下次唤醒自动重传
      } finally {
        probing = false;
      }
    };

    const interval = window.setInterval(() => {
      if (document.visibilityState === 'visible') {
        void probeAndSync(false);
      }
    }, 6000);

    const flushPendingBeforeHide = () => {
      if (!getCloudToken()) return;
      if (syncTimerRef.current) {
        window.clearTimeout(syncTimerRef.current);
        syncTimerRef.current = null;
        void runCloudSync(true, false);
      } else if (hasPendingCloudChanges()) {
        void runCloudSync(true, false);
      }
    };

    const onVisibility = () => {
      if (document.visibilityState === 'visible') {
        void probeAndSync(true);
      } else {
        flushPendingBeforeHide();
      }
    };
    const onFocus = () => {
      if (document.visibilityState === 'visible') {
        void probeAndSync(false);
      }
    };
    const onOnline = () => {
      void probeAndSync(true);
    };

    document.addEventListener('visibilitychange', onVisibility);
    window.addEventListener('focus', onFocus);
    window.addEventListener('online', onOnline);
    window.addEventListener('pagehide', flushPendingBeforeHide);
    return () => {
      disposed = true;
      window.clearInterval(interval);
      document.removeEventListener('visibilitychange', onVisibility);
      window.removeEventListener('focus', onFocus);
      window.removeEventListener('online', onOnline);
      window.removeEventListener('pagehide', flushPendingBeforeHide);
    };
  }, [cloudUser, runCloudSync]);

  useEffect(() => {
    const onPrefsChange = () => setNotifPrefs(readNotificationPrefs());
    window.addEventListener(NOTIFICATION_PREFS_EVENT, onPrefsChange);
    return () => window.removeEventListener(NOTIFICATION_PREFS_EVENT, onPrefsChange);
  }, []);

  const handleNotificationAction = useCallback((item: Pick<CloudNotification, 'targetRef'>) => {
    setActivePopup(null);
    const shareCode = typeof item.targetRef?.shareCode === 'string' ? item.targetRef.shareCode : '';
    const planId = typeof item.targetRef?.planId === 'string' ? item.targetRef.planId : '';
    if (shareCode) {
      setPendingShareCode(shareCode);
      return;
    }
    if (planId) {
      setTargetPlanId(planId);
      openPage('plan');
      return;
    }
    openPage('companions');
  }, [openPage]);

  const triggerNotificationPopup = useCallback((
    item: Pick<CloudNotification, 'id' | 'title' | 'body' | 'type' | 'targetRef'>,
    forcePreview = false,
  ) => {
    const prefs = readNotificationPrefs();
    if (!forcePreview && !shouldNotifyForType(prefs, item.type)) return;
    if (forcePreview || prefs.inAppBanner) {
      setActivePopup(item);
      if (popupTimerRef.current) window.clearTimeout(popupTimerRef.current);
      popupTimerRef.current = window.setTimeout(() => {
        setActivePopup(null);
        popupTimerRef.current = null;
      }, 5500);
    }
    if (prefs.sound) {
      playNotificationChime();
    }
    if (prefs.systemPopup && (forcePreview || document.visibilityState === 'hidden' || item.type === 'ticket_reminder')) {
      fireSystemNotification(
        item.title,
        item.body,
        () => handleNotificationAction(item),
        item.type === 'ticket_reminder' ? `zhouyou-ticket-${item.id}` : `zhouyou-social-${item.id}`,
      );
    }
  }, [handleNotificationAction]);

  const socialRefreshInFlightRef = useRef(false);
  const refreshSocialBadges = useCallback(async () => {
    if (!getCloudToken() || socialRefreshInFlightRef.current) return;
    if (typeof navigator !== 'undefined' && navigator.onLine === false) return;
    socialRefreshInFlightRef.current = true;
    try {
      const [ov, ntfRes] = await Promise.all([
        cloudApi.getSocialOverview(),
        cloudApi.getNotifications(),
      ]);
      setUnreadCount(ov.unreadCount);
      setIntimacyBonds(ov.intimacyBonds);
      const prefs = readNotificationPrefs();
      const seen = readSeenNotificationIds();
      const freshUnread = (ntfRes.notifications || []).filter((n) => !n.readAt && !seen.has(n.id));
      if (freshUnread.length > 0) {
        // 先按用户偏好分流：被屏蔽类型直接记已见，允许类型绝不因首条被屏蔽而整批吞掉
        const eligible: CloudNotification[] = [];
        for (const n of freshUnread) {
          seen.add(n.id);
          if (shouldNotifyForType(prefs, n.type)) {
            eligible.push(n);
          }
        }
        writeSeenNotificationIds(seen);
        if (eligible.length === 1) {
          triggerNotificationPopup(eligible[0], false);
        } else if (eligible.length > 1) {
          const latest = eligible[0];
          triggerNotificationPopup({
            ...latest,
            title: `${latest.title}（等 ${eligible.length} 条新通知）`,
            body: `${latest.body || '收到多条旅伴与行程新动态'} · 点击前往通知中心查看全部`,
          }, false);
        }
      }
    } catch { /* ignore offline */ } finally {
      socialRefreshInFlightRef.current = false;
    }
  }, [triggerNotificationPopup]);

  // 登录后仅在前台且联网时每 12 秒静默轮询一次新消息，避免切后台后持续双请求耗电
  useEffect(() => {
    if (!cloudUser || !notifPrefs.enabled) return;
    const interval = window.setInterval(() => {
      if (document.visibilityState === 'visible' && (typeof navigator === 'undefined' || navigator.onLine !== false)) {
        void refreshSocialBadges();
      }
    }, 12000);
    return () => window.clearInterval(interval);
  }, [cloudUser, notifPrefs.enabled, refreshSocialBadges]);

  const [urgentTicketCount, setUrgentTicketCount] = useState(0);

  // 本地抢票红点刷新：仅对已开启通知且进入提前提醒窗口（默认 20 分钟内）的条目展示红点
  useEffect(() => {
    const refreshUrgency = () => {
      setUrgentTicketCount(countAllUpcomingUrgentTickets(snapshot.aiPlans));
    };
    refreshUrgency();
    const urgencyTimer = window.setInterval(refreshUrgency, 30000);
    const onVisible = () => {
      if (document.visibilityState === 'visible') refreshUrgency();
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      window.clearInterval(urgencyTimer);
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [snapshot.aiPlans]);

  // 本地抢票倒计时提醒调度（触发通知弹窗）
  useEffect(() => {
    if (!notifPrefs.enabled || !notifPrefs.types.ticketReminders) return;
    const checkTicketReminders = () => {
      const now = Date.now();
      const fired = readFiredTicketReminderKeys();
      let changed = false;
      const duePopups: Array<Pick<CloudNotification, 'id' | 'title' | 'body' | 'type' | 'targetRef'>> = [];
      for (const plan of snapshot.aiPlans) {
        const reminders = plan.ticketReminders;
        if (!reminders) continue;
        const items = mergeTicketPlanItems(plan);
        for (const item of items) {
          const setting = reminders[item.activityId];
          if (!setting?.enabled) continue;
          const schedule = resolveTicketReminderSchedule(item, setting);
          if (schedule.triggerMs == null || schedule.saleMs == null) continue;
          const key = `${plan.id}:${item.activityId}:${schedule.triggerMs}`;
          if (fired.has(key)) continue;
          const playDateEndMs = item.travelDate ? Date.parse(`${item.travelDate}T23:59:59`) : (schedule.saleMs + 24 * 3600_000);
          if (now >= schedule.triggerMs && now <= schedule.saleMs + 30 * 60_000) {
            fired.add(key);
            changed = true;
            const remainMin = Math.max(0, Math.round((schedule.saleMs - now) / 60_000));
            const title = remainMin > 0
              ? `⏰ 抢票提醒：${item.title} 还有 ${remainMin} 分钟开售`
              : `⏰ 抢票时间到：${item.title}`;
            const body = `开售时间：${schedule.dateStr} ${schedule.timeStr}${item.platform ? ` · ${item.platform}` : ''}（行程：${plan.content.title}）`;
            duePopups.push({
              id: `ticket-${key}`,
              type: 'ticket_reminder',
              title,
              body,
              targetRef: { planId: plan.id },
            });
          } else if (now > schedule.saleMs + 30 * 60_000 && Number.isFinite(playDateEndMs) && now <= playDateEndMs) {
            // 超过开售 30 分钟但在出行游玩日前重新打开应用：温和补发一次已开售/查余票提示，避免静默错过
            fired.add(key);
            changed = true;
            duePopups.push({
              id: `ticket-missed-${key}`,
              type: 'ticket_reminder',
              title: `⚠️ 已开售：${item.title}`,
              body: `原定 ${schedule.dateStr} ${schedule.timeStr} 开售（已错过开售前提醒），建议尽快查看余票或候补（行程：${plan.content.title}）`,
              targetRef: { planId: plan.id },
            });
          }
        }
      }
      if (changed) writeFiredTicketReminderKeys(fired);
      if (duePopups.length === 1) {
        triggerNotificationPopup(duePopups[0], false);
      } else if (duePopups.length > 1) {
        const first = duePopups[0];
        triggerNotificationPopup({
          ...first,
          title: `${first.title}（另有 ${duePopups.length - 1} 项抢票提醒）`,
          body: `${first.body} · 点击前往行程查看全部抢票状态`,
        }, false);
      }
    };
    checkTicketReminders();
    const interval = window.setInterval(checkTicketReminders, 20000);
    const onWake = () => {
      if (document.visibilityState === 'visible') checkTicketReminders();
    };
    document.addEventListener('visibilitychange', onWake);
    return () => {
      window.clearInterval(interval);
      document.removeEventListener('visibilitychange', onWake);
    };
  }, [snapshot.aiPlans, notifPrefs.enabled, notifPrefs.types.ticketReminders, triggerNotificationPopup]);

  const openAuthModal = useCallback((mode: 'login' | 'register' = 'login') => {
    setAuthModalMode(mode);
    setAuthModalOpen(true);
  }, []);

  // 监听跨组件登录态变化
  useEffect(() => {
    const onAuthEvent = () => {
      const token = getCloudToken();
      setCloudUser(token ? getCachedCloudUser() : null);
      if (!token) {
        resetCloudSyncCursor();
        setUnreadCount(0);
        setIntimacyBonds([]);
      }
    };
    window.addEventListener(CLOUD_AUTH_EVENT, onAuthEvent);
    return () => window.removeEventListener(CLOUD_AUTH_EVENT, onAuthEvent);
  }, []);

  // 首次启动：若已登录自动静默云同步；未登录时不强制弹出登录框，让新手指引与自由体验优先
  useEffect(() => {
    if (!ready) return;
    if (getCloudToken()) {
      void runCloudSync(true);
      void refreshSocialBadges();
    }
  }, [ready, runCloudSync, refreshSocialBadges]);

  const startOnboarding = useCallback(() => {
    setActiveProvinceCode(null);
    setPage('map');
    setOnboardingOpen(true);
  }, []);

  // 首次使用自动弹出交互式新手指引（可随时跳过；等登录弹窗关闭后再弹出，避免遮挡）
  useEffect(() => {
    if (!ready || embeddedTour || authModalOpen || onboardingAutoShownRef.current) return;
    if (hasCompletedOnboarding()) {
      onboardingAutoShownRef.current = true;
      return;
    }
    const timer = window.setTimeout(() => {
      onboardingAutoShownRef.current = true;
      setOnboardingOpen(true);
    }, 450);
    return () => window.clearTimeout(timer);
  }, [ready, embeddedTour, authModalOpen]);

  // 处理网页 URL 参数与自定义协议深链（?share=CODE / ?addFriend=ZY-XXXX / ?joinGroup=CODE）
  const handleIncomingUrl = useCallback((urlStr: string) => {
    const parsed = extractZhouyouActionFromUrl(urlStr);
    if (parsed.shareCode) {
      setPendingShareCode(parsed.shareCode);
      return;
    }
    if (parsed.friendCode) {
      if (!getCloudToken()) {
        showNotice(`请先登录后自动添加好友 ${parsed.friendCode}`);
        openAuthModal('login');
        return;
      }
      void cloudApi.requestFriend({ friendCode: parsed.friendCode })
        .then((res) => { showNotice(res.message); setPage('companions'); })
        .catch((err) => showError(err instanceof Error ? err.message : '添加好友失败'));
      return;
    }
    if (parsed.groupCode) {
      if (!getCloudToken()) {
        showNotice(`请先登录后自动加入行程群 ${parsed.groupCode}`);
        openAuthModal('login');
        return;
      }
      void cloudApi.joinGroupByCode(parsed.groupCode)
        .then((res) => { showNotice(`已加入行程群「${res.group.name}」`); setPage('companions'); void runCloudSync(true); })
        .catch((err) => showError(err instanceof Error ? err.message : '加入行程群失败'));
    }
  }, [openAuthModal, runCloudSync, showError, showNotice]);

  useEffect(() => {
    if (!ready) return;
    handleIncomingUrl(window.location.href);
    const params = new URLSearchParams(window.location.search);
    if (params.has('share') || params.has('addFriend') || params.has('joinGroup')) {
      params.delete('share');
      params.delete('addFriend');
      params.delete('joinGroup');
      const nextUrl = `${window.location.pathname}${params.toString() ? `?${params.toString()}` : ''}${window.location.hash}`;
      window.history.replaceState({}, '', nextUrl);
    }
  }, [ready, handleIncomingUrl]);

  // 监听桌面端 Electron zhouyou:// 深链与切回前台时自动检测周游口令 & 刷新云同步
  useEffect(() => {
    const desktopApi = window.zhouyouDesktop as unknown as { onDeepLink?: (cb: (url: string) => void) => () => void } | undefined;
    const unsubDeepLink = desktopApi?.onDeepLink?.((url) => handleIncomingUrl(url));

    const checkClipboardToken = async () => {
      try {
        if (!navigator.clipboard?.readText) return;
        if (navigator.permissions?.query) {
          const perm = await navigator.permissions.query({ name: 'clipboard-read' as PermissionName });
          if (perm.state !== 'granted') return;
        }
        const text = await navigator.clipboard.readText();
        const code = extractZhouyouShareCode(text);
        if (code && !seenClipboardCodesRef.current.has(code)) {
          seenClipboardCodesRef.current.add(code);
          setPendingShareCode(code);
        }
      } catch { /* ignore */ }
    };

    const onVisible = () => {
      if (document.visibilityState !== 'visible') return;
      void checkClipboardToken();
      if (getCloudToken()) {
        void refreshSocialBadges();
      }
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      unsubDeepLink?.();
      document.removeEventListener('visibilitychange', onVisible);
    };
  }, [handleIncomingUrl, refreshSocialBadges]);

  const saveAiPlan = useCallback(async (plan: AiTravelPlan, expectedVersion: number | null) => {
    await saveAiPlanRecord(plan, expectedVersion);
    markCloudRecordDirty('aiPlans', plan.id);
    await reload();
    scheduleCloudSync();
  }, [reload, scheduleCloudSync]);
  const deleteAiPlan = useCallback(async (planId: string) => {
    await deleteItem('aiPlans', planId);
    markCloudRecordDeleted('aiPlans', planId);
    await reload();
    scheduleCloudSync();
  }, [reload, scheduleCloudSync]);
  const saveAiPhoto = useCallback(async (planId: string, activityId: string, photo: PlannerPhoto) => {
    if (tourMode) {
      requestClientForTour('photo');
      return;
    }
    await saveAiPlanPhoto(planId, activityId, photo);
    markCloudRecordDirty('aiPlans', planId);
    await reload();
    if (photo.assetId) {
      void syncSinglePlannerPhotoToCloud(photo.assetId);
    }
    scheduleCloudSync();
  }, [reload, requestClientForTour, scheduleCloudSync, tourMode]);
  const publishPlan = useCallback(async (plan: AiTravelPlan, initialFinance?: TripPlan) => {
    const updated = await publishAiPlan(plan, initialFinance);
    markCloudRecordDirty('aiPlans', updated.id);
    markCloudStoreDirty('trips');
    markCloudStoreDirty('marks');
    markCloudStoreDirty('plans');
    await reload();
    scheduleCloudSync();
    return updated;
  }, [reload, scheduleCloudSync]);
  const saveAiPlanWithLedger = useCallback(async (
    plan: AiTravelPlan,
    expectedVersion: number,
    ledgerUpdate: { kind: 'update'; sheet: TripPlan } | { kind: 'publish'; initialFinance: TripPlan } | null,
  ) => {
    const updated = await saveAiPlanWithBookingLedger(plan, expectedVersion, ledgerUpdate);
    markCloudRecordDirty('aiPlans', updated.id);
    if (ledgerUpdate?.kind === 'publish') {
      markCloudStoreDirty('trips');
      markCloudStoreDirty('marks');
      markCloudStoreDirty('plans');
    } else if (ledgerUpdate?.kind === 'update') {
      markCloudRecordDirty('plans', ledgerUpdate.sheet.id);
    }
    await reload();
    scheduleCloudSync();
    return updated;
  }, [reload, scheduleCloudSync]);
  const saveJournalVisit = useCallback(async (...args: Parameters<typeof recordPlannerJournalVisit>) => {
    const result = await recordPlannerJournalVisit(...args);
    markCloudStoreDirty('trips');
    markCloudStoreDirty('marks');
    markCloudStoreDirty('places');
    markCloudStoreDirty('entries');
    await reload();
    scheduleCloudSync();
    return result;
  }, [reload, scheduleCloudSync]);
  const openJournalPlace = useCallback((placeId: string) => {
    setSelectedCityCode(null);
    setTargetEntryId(null);
    setTargetPlaceId(placeId);
    setPage('detail');
  }, []);
  const savePlannerPreferences = useCallback(async (preferences: PlannerPreferences) => {
    await saveItem('plannerPreferences', preferences);
    markCloudRecordDirty('plannerPreferences', preferences.id);
    await reload();
    scheduleCloudSync();
  }, [reload, scheduleCloudSync]);
  const recommendProvince = useCallback((name: string) => {
    setPlannerProvince({ name, token: Date.now() }); openPage('plan');
  }, [openPage]);
  const openScenicAtlasForProvince = useCallback((provinceCode: string) => {
    setScenicProvinceTarget({ code: provinceCode, token: Date.now() });
    setPage('achievements');
  }, []);

  const lastGuestJournalNoticeRef = useRef(0);
  const remindGuestJournalLocalOnly = useCallback(() => {
    if (getCloudToken()) return;
    const now = Date.now();
    if (now - lastGuestJournalNoticeRef.current < 1500) return;
    lastGuestJournalNoticeRef.current = now;
    showNotice(readLanguage() === 'en'
      ? 'Saved locally to Journal · Sign in to sync across devices.'
      : '已保存到本机手账 · 当前未登录无法多端同步，登录后可云端同步。');
  }, [showNotice]);

  const saveMark = useCallback(async (mark: CityMark) => {
    try {
      await saveItem('marks', mark);
      markCloudRecordDirty('marks', mark.id);
      await reload();
      scheduleCloudSync();
    } catch (error) { showError(describeStorageError(error)); throw error; }
  }, [reload, scheduleCloudSync, showError]);
  const saveEntry = useCallback(async (entry: DayEntry) => {
    try {
      await saveItem('entries', entry);
      markCloudRecordDirty('entries', entry.id);
      await reload();
      scheduleCloudSync();
      remindGuestJournalLocalOnly();
    } catch (error) { showError(describeStorageError(error)); throw error; }
  }, [reload, remindGuestJournalLocalOnly, scheduleCloudSync, showError]);
  const saveMedia = useCallback(async (media: TravelMedia, blob: Blob) => {
    if (tourMode) {
      requestClientForTour(media.kind === 'audio' ? 'voice' : 'photo');
      return;
    }
    try {
      await saveMediaBatch([{ media, blob }]);
      await reload();
      remindGuestJournalLocalOnly();
    }
    catch (error) { showError(describeStorageError(error)); throw error; }
  }, [reload, remindGuestJournalLocalOnly, requestClientForTour, showError, tourMode]);
  const saveMediaGroup = useCallback(async (items: Array<{ media: TravelMedia; blob: Blob; liveVideoBlob?: Blob | null }>, entries: DayEntry[]) => {
    if (tourMode) {
      requestClientForTour('photo');
      return;
    }
    try {
      await saveMediaBatch(items, entries);
      if (entries.length > 0) {
        entries.forEach((entry) => markCloudRecordDirty('entries', entry.id));
      }
      await reload();
      if (entries.length > 0) scheduleCloudSync();
      remindGuestJournalLocalOnly();
    }
    catch (error) { showError(describeStorageError(error)); throw error; }
  }, [reload, remindGuestJournalLocalOnly, requestClientForTour, scheduleCloudSync, showError, tourMode]);
  const updateMedia = useCallback(async (media: TravelMedia) => {
    try { await saveItem('media', media); await reload(); }
    catch (error) { showError(describeStorageError(error)); throw error; }
  }, [reload, showError]);
  const deleteMedia = useCallback(async (id: string) => {
    try {
      await deleteMediaRecord(id);
      await reload();
      showNotice(readLanguage() === 'en' ? 'Media deleted.' : '媒体已删除。');
    } catch (error) { showError(describeStorageError(error)); }
  }, [reload, showError, showNotice]);
  const saveTrip = useCallback(async (trip: Journey) => {
    try {
      const linked = await saveJourneyAndLinkCityRecords(trip);
      markCloudStoreDirty('trips');
      markCloudStoreDirty('marks');
      markCloudStoreDirty('places');
      markCloudStoreDirty('entries');
      await reload();
      scheduleCloudSync();
      remindGuestJournalLocalOnly();
      return linked;
    } catch (error) { showError(describeStorageError(error)); throw error; }
  }, [reload, remindGuestJournalLocalOnly, scheduleCloudSync, showError]);
  const savePlace = useCallback(async (place: JourneyPlace) => {
    try {
      await saveItem('places', place);
      markCloudRecordDirty('places', place.id);
      await reload();
      scheduleCloudSync();
      remindGuestJournalLocalOnly();
    } catch (error) { showError(describeStorageError(error)); throw error; }
  }, [reload, remindGuestJournalLocalOnly, scheduleCloudSync, showError]);
  const savePlan = useCallback(async (plan: TripPlan) => {
    try {
      await saveItem('plans', plan);
      markCloudRecordDirty('plans', plan.id);
      await reload();
      scheduleCloudSync();
    } catch (error) { showError(describeStorageError(error)); throw error; }
  }, [reload, scheduleCloudSync, showError]);
  const movePlan = useCallback(async (legacyId: string, plan: TripPlan) => {
    try {
      await moveLegacyPlanToJourney(legacyId, plan);
      markCloudStoreDirty('plans');
      markCloudRecordDeleted('plans', legacyId);
      await reload();
      scheduleCloudSync();
    } catch (error) { showError(describeStorageError(error)); throw error; }
  }, [reload, scheduleCloudSync, showError]);
  const saveBadge = useCallback(async (badge: Badge) => {
    try {
      await saveItem('badges', badge);
      markCloudRecordDirty('badges', badge.id);
      await reload();
      scheduleCloudSync();
    } catch (error) { showError(describeStorageError(error)); throw error; }
  }, [reload, scheduleCloudSync, showError]);
  const saveProfile = useCallback(async (profile: LocalProfile) => {
    try {
      await saveItem('profile', profile);
      markCloudRecordDirty('profile', profile.id);
      await reload();
      scheduleCloudSync();
    } catch (error) { showError(describeStorageError(error)); throw error; }
  }, [reload, scheduleCloudSync, showError]);

  // Only confirmed visits light the map. Keep legacy planned data and future
  // journey budgets intact, but never count them as a completed city visit.
  const effectiveMarks = useMemo(() => {
    const byCode = new Map(snapshot.marks.map((mark) => {
      const id = String(mark.id);
      const provinceCode = mark.provinceCode ? String(mark.provinceCode) : provinceCodeForCity(id);
      return [id, { ...mark, id, provinceCode }];
    }));
    for (const trip of snapshot.trips) for (const city of trip.cities) {
      const code = String(city.code);
      const old = byCode.get(code);
      const visited = Boolean(old?.visited || trip.status !== 'planned');
      byCode.set(code, {
        id: code, name: city.name, provinceCode: city.provinceCode ? String(city.provinceCode) : provinceCodeForCity(code),
        visited,
        planned: visited ? false : Boolean(old?.planned || trip.status === 'planned'),
        updatedAt: old?.updatedAt ?? trip.createdAt,
      });
    }
    return [...byCode.values()].map((mark) => ({ ...mark, planned: mark.visited ? false : Boolean(mark.planned) }));
  }, [snapshot.marks, snapshot.trips]);
  const selectedCity = effectiveMarks.find((mark) => mark.id === selectedCityCode) ?? null;

  // 行程到期自动点亮地图城市 & 景点过点自动收入旅行手账
  const autoVisitRunningRef = useRef(false);
  useEffect(() => {
    if (!ready || tourMode || snapshot.aiPlans.length === 0) return;
    let disposed = false;

    const runAutoVisitSync = async () => {
      if (disposed || autoVisitRunningRef.current) return;
      const { dueCities, dueSights } = findDueAutoVisits(snapshot.aiPlans, effectiveMarks, new Date());
      if (!dueCities.length && !dueSights.length) return;
      autoVisitRunningRef.current = true;
      const doneCityKeys: string[] = [];
      const doneSightKeys: string[] = [];
      let litCities = 0;
      let addedSights = 0;
      try {
        for (const item of dueCities) {
          try {
            await saveItem('marks', item.mark);
            markCloudRecordDirty('marks', item.mark.id);
            doneCityKeys.push(item.key);
            litCities += 1;
          } catch { /* ignore individual save failure */ }
        }
        for (const item of dueSights) {
          try {
            await recordPlannerJournalVisit(item.planId, item.activity.id, item.activityKey, item.cityCode, { auto: true });
            doneSightKeys.push(item.key);
            addedSights += 1;
          } catch {
            // 若行程已变更或找不到对应城市，标记已跳过避免重复触发
            doneSightKeys.push(item.key);
          }
        }
        if (doneCityKeys.length || doneSightKeys.length) {
          markAutoVisitsProcessed(doneCityKeys, doneSightKeys);
        }
        if (!disposed && (litCities > 0 || addedSights > 0)) {
          if (addedSights > 0) {
            markCloudStoreDirty('trips');
            markCloudStoreDirty('marks');
            markCloudStoreDirty('places');
            markCloudStoreDirty('aiPlans');
          }
          await reload();
          scheduleCloudSync();
          const parts: string[] = [];
          if (litCities > 0) parts.push(`已自动点亮 ${litCities} 座到期城市`);
          if (addedSights > 0) parts.push(`已自动将 ${addedSights} 处过点景点加入手账`);
          if (parts.length) showNotice(`${parts.join('，')}，随时可去添加照片回忆。`);
        }
      } finally {
        autoVisitRunningRef.current = false;
      }
    };

    void runAutoVisitSync();
    const timer = window.setInterval(() => void runAutoVisitSync(), 60_000);
    const onWake = () => { if (!document.hidden) void runAutoVisitSync(); };
    window.addEventListener('focus', onWake);
    document.addEventListener('visibilitychange', onWake);
    return () => {
      disposed = true;
      window.clearInterval(timer);
      window.removeEventListener('focus', onWake);
      document.removeEventListener('visibilitychange', onWake);
    };
  }, [ready, tourMode, snapshot.aiPlans, effectiveMarks, reload, scheduleCloudSync, showNotice]);

  const selectCity = useCallback((feature: AdministrativeFeature, province: AdministrativeFeature) => {
    const code = String(feature.properties.adcode);
    const name = feature.properties.name;
    const provinceCode = String(province.properties.adcode) || provinceCodeForCity(code);
    const existing = effectiveMarks.find((mark) => mark.id === code);
    if (existing?.visited || existing?.planned) {
      setActionCity({ code, name, provinceCode });
      return;
    }
    const mark: CityMark = {
      id: code, name, provinceCode,
      visited: true, planned: false, updatedAt: new Date().toISOString(),
    };
    void saveMark(mark).then(() => {
      setSelectedCityCode(mark.id);
      if (!getCloudToken()) {
        showNotice(readLanguage() === 'en'
          ? `${mark.name} lit up! Not signed in — cannot save to cloud. Sign in to save & sync across devices.`
          : `已点亮「${mark.name}」· 当前未登录无法云端保存，登录后可多端同步保存。`);
      } else {
        showNotice(readLanguage() === 'en'
          ? `${mark.name} marked as visited. Tap again to open Journal or unmark.`
          : `${mark.name}已点亮为已去过，再次点击可进入旅行手账或取消点亮。`);
      }
    }).catch(() => { /* saveMark reports the storage error. */ });
  }, [effectiveMarks, saveMark, showNotice]);

  const togglePlannedCity = useCallback((feature: AdministrativeFeature, province: AdministrativeFeature) => {
    const code = String(feature.properties.adcode);
    const name = feature.properties.name;
    const provinceCode = String(province.properties.adcode) || provinceCodeForCity(code);
    const existing = effectiveMarks.find((mark) => mark.id === code);
    if (existing?.visited) return;
    const nextPlanned = !existing?.planned;
    const mark: CityMark = {
      id: code, name, provinceCode,
      visited: false, planned: nextPlanned, updatedAt: new Date().toISOString(),
    };
    void saveMark(mark).then(() => {
      showNotice(nextPlanned
        ? t(`已将「${name}」加入想去清单 ⭐`, `${name} added to wishlist ⭐`)
        : t(`已取消「${name}」的想去标记。`, `Removed ${name} from wishlist.`));
    }).catch(() => {});
  }, [effectiveMarks, saveMark, showNotice, t]);

  const actionCityMark = useMemo(
    () => (actionCity ? effectiveMarks.find((mark) => mark.id === actionCity.code) ?? null : null),
    [actionCity, effectiveMarks],
  );

  const actionCityLockedByTrip = useMemo(() => (
    actionCity ? snapshot.trips.some((trip) => trip.status !== 'planned' && trip.cities.some((item) => item.code === actionCity.code)) : false
  ), [actionCity, snapshot.trips]);

  async function visitActionCity(): Promise<void> {
    if (!actionCity) return;
    const mark: CityMark = {
      id: actionCity.code, name: actionCity.name,
      provinceCode: actionCity.provinceCode || provinceCodeForCity(actionCity.code),
      visited: true, planned: false, updatedAt: new Date().toISOString(),
    };
    try {
      await saveMark(mark);
      setSelectedCityCode(mark.id);
      setActionCity(null);
      showNotice(t(`${mark.name}已点亮为已去过。`, `${mark.name} marked as visited.`));
    } catch {}
  }

  async function markActionCityPlanned(planned: boolean): Promise<void> {
    if (!actionCity || actionCityLockedByTrip) return;
    const mark: CityMark = {
      id: actionCity.code, name: actionCity.name,
      provinceCode: actionCity.provinceCode || provinceCodeForCity(actionCity.code),
      visited: false, planned, updatedAt: new Date().toISOString(),
    };
    try {
      await saveMark(mark);
      setActionCity(null);
      showNotice(planned
        ? t(`已将「${mark.name}」设为想去 ⭐`, `${mark.name} marked as want to visit ⭐`)
        : t(`已取消「${mark.name}」的想去标记。`, `Removed ${mark.name} from wishlist.`));
    } catch {}
  }

  function openActionCityJournal(): void {
    if (!actionCity) return;
    setSelectedCityCode(actionCity.code);
    setTargetEntryId(null);
    setTargetPlaceId(null);
    setActionCity(null);
    setPage('detail');
  }

  async function unvisitActionCity(): Promise<void> {
    if (!actionCity || actionCityLockedByTrip) return;
    const mark: CityMark = {
      id: actionCity.code, name: actionCity.name,
      provinceCode: actionCity.provinceCode || provinceCodeForCity(actionCity.code),
      visited: false, planned: false, updatedAt: new Date().toISOString(),
    };
    try {
      await saveMark(mark);
      if (selectedCityCode === mark.id) setSelectedCityCode(null);
      setActionCity(null);
      showNotice(t(`${mark.name}已取消点亮。`, `${mark.name} unmarked.`));
    } catch { /* saveMark reports the storage error and keeps the dialog open. */ }
  }

  async function updateSelectedMark(visited: boolean): Promise<void> {
    if (!selectedCity) return;
    await saveMark({ ...selectedCity, visited, planned: false, updatedAt: new Date().toISOString() });
    showNotice(t('城市状态已更新。', 'City status updated.'));
  }

  function openEntry(entry: DayEntry): void {
    setSelectedCityCode(entry.cityCode);
    setTargetEntryId(entry.id);
    setTargetPlaceId(null);
    setPage('detail');
  }

  const activeProfile = snapshot.profile[0];
  const currentPageLabel = navItems.find((item) => item.id === page)?.label ?? '';
  const avatarNickname = activeProfile?.nickname && activeProfile.nickname !== '旅行者'
    ? activeProfile.nickname
    : t('旅行者', 'Traveler');

  const isNativeClient = useMemo(() => {
    if (typeof window === 'undefined') return false;
    const win = window as unknown as {
      zhouyouDesktop?: { isDesktop?: boolean };
      Capacitor?: { isNativePlatform?: () => boolean };
    };
    return Boolean(win.zhouyouDesktop?.isDesktop || win.Capacitor?.isNativePlatform?.());
  }, []);

  return <div className={`app-shell${page === 'map' ? ' is-map-page' : ''}`}>
    <aside className="sidebar">
      <div className="brand">
        {/* 复用导航中的折叠地图图标，沿用品牌贴纸随主题切换的配色。 */}
        <div className="brand-symbol"><TravelIcon name="map" /></div>
        <div><strong>{t('周游地图', 'Zhouyou Map')}</strong><span>{t('自己的旅行小册子', 'Your travel booklet')}</span></div>
      </div>
      <nav aria-label={t('主导航', 'Main navigation')}>
        {navItems.map((item) => (
          <button
            key={item.id}
            className={`nav-item nav-${item.id} ${page === item.id ? 'active' : ''}`}
            aria-current={page === item.id ? 'page' : undefined}
            onClick={() => openPage(item.id)}
          >
            <span className="nav-icon">
              <TravelIcon name={item.id} />
              {item.id === 'plan' && urgentTicketCount > 0 && (
                <i className="nav-update-dot" aria-label={t(`有 ${urgentTicketCount} 项即将开抢`, `${urgentTicketCount} tickets opening soon`)} />
              )}
              {item.id === 'profile' && availableUpdate && (
                <i className="nav-update-dot" aria-label={t('有新版本可更新', 'Update available')} />
              )}
              {item.id === 'companions' && unreadCount > 0 && (
                <i className="nav-update-dot" aria-label={t(`有 ${unreadCount} 条未读旅伴消息`, `${unreadCount} unread notifications`)} />
              )}
            </span>
            {item.label}
          </button>
        ))}
      </nav>
      {/* 明信片和路线贴纸共用一块装饰区域，侧栏变高时一起移动。 */}
      <div className="sidebar-art cute-deco" aria-hidden="true">
        <div className="sidebar-postcard-frame"><TravelCover label="" /></div>
        <div className="sidebar-doodle">
          <svg className="sidebar-doodle-trail" viewBox="0 0 180 70" fill="none">
            <path d="M12 53C36 26 67 23 98 39C125 53 148 43 164 21" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeDasharray="3.5 4.5" opacity="0.45" />
            <path d="m159 19 10-4-4 10-2-4z" fill="var(--warm-green)" opacity="0.85" />
            <circle cx="32" cy="22" r="2.2" fill="#f7b267" opacity="0.7" />
            <circle cx="95" cy="22" r="1.8" fill="#7dc9b8" opacity="0.75" />
          </svg>
          <CuteSticker kind="cloud" className="sidebar-doodle-item is-cloud" />
          <CuteSticker kind="sparkle" className="sidebar-doodle-item is-sparkle" />
          <CuteSticker kind="suitcase" className="sidebar-doodle-item is-suitcase" />
          <CuteSticker kind="compass" className="sidebar-doodle-item is-compass" />
          <CuteSticker kind="stamp" className="sidebar-doodle-item is-postmark" />
          <TravelAvatar avatarId="balloon" nickname="" className="sidebar-doodle-item is-balloon" />
        </div>
      </div>
      <div className="sidebar-footer"><span className="footer-dot" />{t('本机保存 · 离线地图', 'Saved locally · Offline maps')}</div>
    </aside>
    <div className="main-shell">
      <header className="topbar">
        <div className="topbar-title">
          <button
            type="button"
            className="topbar-mobile-brand"
            onClick={() => openPage('map')}
            aria-label={t('周游地图，返回地图足迹', 'Zhouyou Map, back to Footprint Map')}
          >
            <span className="brand-symbol topbar-brand-symbol" aria-hidden="true"><TravelIcon name="map" /></span>
            <span className="topbar-brand-text"><b>{t('周游地图', 'Zhouyou Map')}</b><small>{currentPageLabel}</small></span>
          </button>
          <strong className="topbar-page-title">{currentPageLabel}</strong>
          <span>{t('把走过的路，留在地图上', 'Keep every road you have walked on the map')}</span>
        </div>
        <div className="topbar-right">
          {!isNativeClient && !tourMode && (
            <a
              className="topbar-ext-btn is-app"
              href="https://zhouyou.online/download.html"
              target="_blank"
              rel="noopener noreferrer"
              aria-label={t('获取 App', 'Get App')}
              title={t('前往官网下载电脑端 / 手机端 App', 'Download Desktop & Mobile App')}
            >
              <svg viewBox="0 0 24 24" width="15" height="15" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
                <path d="M12 3v12" />
                <path d="m7 10 5 5 5-5" />
                <path d="M5 20h14" />
              </svg>
              <span className="topbar-ext-label">{t('获取 App', 'Get App')}</span>
            </a>
          )}
          <a
            className="topbar-ext-btn is-github"
            href="https://github.com/Eldonwyd/zhouyou-app"
            target="_blank"
            rel="noopener noreferrer"
            aria-label="GitHub"
            title={t('访问 GitHub 开源仓库', 'Visit GitHub Repository')}
          >
            <svg viewBox="0 0 24 24" width="16" height="16" fill="currentColor" aria-hidden="true">
              <path d="M12 2C6.477 2 2 6.484 2 12.017c0 4.425 2.865 8.18 6.839 9.504.5.092.682-.217.682-.483 0-.237-.008-.868-.013-1.703-2.782.605-3.369-1.343-3.369-1.343-.454-1.158-1.11-1.466-1.11-1.466-.908-.62.069-.608.069-.608 1.003.07 1.53 1.032 1.53 1.032.892 1.53 2.341 1.088 2.91.832.092-.647.35-1.088.636-1.338-2.22-.253-4.555-1.113-4.555-4.951 0-1.093.39-1.988 1.029-2.688-.103-.253-.446-1.272.098-2.65 0 0 .84-.27 2.75 1.026A9.564 9.564 0 0 1 12 6.844a9.59 9.59 0 0 1 2.504.337c1.909-1.296 2.747-1.027 2.747-1.027.546 1.379.202 2.398.1 2.651.64.7 1.028 1.595 1.028 2.688 0 3.848-2.339 4.695-4.566 4.943.359.309.678.92.678 1.855 0 1.338-.012 2.419-.012 2.747 0 .268.18.58.688.482A10.02 10.02 0 0 0 22 12.017C22 6.484 17.522 2 12 2Z" />
            </svg>
            <span className="topbar-ext-label">GitHub</span>
          </a>
          <ThemeSwitch />
          {tourMode ? (
            <button
              type="button"
              className="local-pill tour-pill-btn"
              onClick={() => openDownloadFromTour('download')}
              title={t('在线漫游体验版 · 点击下载完整客户端', 'Online Web Tour · Download Full Client')}
            >
              {t('在线体验 · 下载客户端', 'Web Tour · Download')}
            </button>
          ) : cloudUser ? (
            <button
              type="button"
              className="local-pill cloud-pill-btn"
              disabled={syncingCloud}
              onClick={() => void runCloudSync(false, true)}
              title={lastSyncError
                ? `上次同步失败：${lastSyncError}（点击重试）`
                : syncPendingCount > 0
                  ? `有 ${syncPendingCount} 项本地变更待上传云端（点击立即同步）`
                  : t('点击立即同步云端攻略与足迹', 'Click to sync cloud plans & footprints')}
            >
              {syncingCloud
                ? t('☁️ 同步中…', '☁️ Syncing…')
                : lastSyncError
                  ? `⚠️ 重试同步`
                  : syncPendingCount > 0
                    ? `☁️ 待同步(${syncPendingCount})`
                    : `☁️ ${cloudUser.nickname}`}
            </button>
          ) : (
            <button
              type="button"
              className="local-pill cloud-pill-btn is-guest-login"
              onClick={() => openAuthModal('login')}
              title={t('登录或注册：多端同步保存、解锁每日免费 AI 额度与好友功能', 'Sign in to sync across devices, unlock daily free AI quota & companions')}
            >
              {t('登录', 'Sign In')}
            </button>
          )}
          {cloudUser && (
            <button
              type="button"
              className="topbar-avatar-btn"
              aria-label={avatarNickname}
              title={t('打开个人中心', 'Open Personal Center')}
              onClick={() => openPage('profile')}
            >
              <TravelAvatar avatarId={activeProfile?.avatar || cloudUser?.avatar} nickname={avatarNickname} className="avatar" />
            </button>
          )}
        </div>
      </header>
      {ready && tourMode && !embeddedTour && (
        <div className="tour-mode-bar" role="status">
          <span className="tour-mode-bar-copy">
            <strong>{t('🧭 网页漫游体验中', '🧭 Online Web Tour')}</strong>
            <span>{t('可自由点亮全国地图、切换 5 套皮肤与浏览示例手账/路书 · AI 规划与照片存储请下载客户端', 'Light up China cities, switch themes & browse sample journal/roadbook · AI & photo storage are client-only')}</span>
          </span>
          <div className="tour-mode-bar-actions">
            {embeddedTour && (
              <button type="button" className="secondary" onClick={openFullscreenTour}>
                {t('↗ 全屏体验', '↗ Fullscreen')}
              </button>
            )}
            <button type="button" className="primary" onClick={() => openDownloadFromTour('download')}>
              {t('📥 下载完整客户端', '📥 Download Client')}
            </button>
          </div>
        </div>
      )}
      {ready && autoUpdatingVersion && autoUpdateProgress ? (
        <div className="app-update-top-bar" role="status" aria-live="polite">
          <span>
            {autoUpdateProgress.state === 'installing'
              ? t(
                  `✨ 已自动更新到最新版 v${autoUpdatingVersion}，正在刷新界面…`,
                  `✨ Auto-updated to v${autoUpdatingVersion}, reloading…`,
                )
              : t(
                  `✨ 正在自动更新到最新版 v${autoUpdatingVersion}${autoUpdateProgress.percent > 0 ? `（${autoUpdateProgress.percent}%）` : '…'}`,
                  `✨ Auto-updating to v${autoUpdatingVersion}${autoUpdateProgress.percent > 0 ? ` (${autoUpdateProgress.percent}%)` : '…'}`,
                )}
          </span>
          {autoUpdateProgress.state !== 'installing' && (
            <div className="app-update-top-actions">
              <button type="button" className="text-button" onClick={() => void cancelAutoUpdate()}>
                {t('取消', 'Cancel')}
              </button>
            </div>
          )}
        </div>
      ) : ready && availableUpdate?.hasUpdate && availableUpdate.latestVersion !== ignoredUpdateVersion && (
        <div className="app-update-top-bar" role="status">
          <span>
            {t(
              `✨ 发现新版本 v${availableUpdate.latestVersion}（当前 v${availableUpdate.currentVersion}）`,
              `✨ New version v${availableUpdate.latestVersion} available (current v${availableUpdate.currentVersion})`,
            )}
          </span>
          <div className="app-update-top-actions">
            <button type="button" className="primary" onClick={() => openUpdateSection(false)}>
              {t('立即更新', 'Update Now')}
            </button>
            <button type="button" className="text-button" onClick={ignoreAvailableUpdate}>
              {t('忽略', 'Ignore')}
            </button>
          </div>
        </div>
      )}
      <main>{!ready ? <div className="empty-state">{t('正在读取本机旅行数据…', 'Loading local travel data…')}</div> : <>
        {/* 保持规划组件挂载，让 AI 请求和小红书解析在浏览其他页面时继续。 */}
        {plannerOpened && <div hidden={page !== 'plan'}>
          <Suspense fallback={<div className="empty-state">{t('正在打开页面…', 'Opening page…')}</div>}>
            <PlanView visible={page === 'plan'} onReturnToPlanner={() => openPage('plan')} city={selectedCity} marks={effectiveMarks} trips={snapshot.trips} plans={snapshot.plans} onSave={savePlan} onMoveLegacy={movePlan} onCreateJourney={() => openPage('detail')} onError={showError} onNotice={showNotice} aiPlans={snapshot.aiPlans} preferences={snapshot.plannerPreferences[0]} provinceIntent={plannerProvince} onSaveAi={saveAiPlan} onDeleteAi={deleteAiPlan} onSaveAiPhoto={saveAiPhoto} onPublishAi={publishPlan} onSaveAiWithLedger={saveAiPlanWithLedger} onSavePreferences={savePlannerPreferences} onSaveJournalVisit={saveJournalVisit} onOpenJournalPlace={openJournalPlace} webTourMode={tourMode} onRequireClient={requestClientForTour} cloudUser={cloudUser} targetPlanId={targetPlanId} onOpenAuth={() => openAuthModal('login')} onSyncNow={() => runCloudSync(true)} />
          </Suspense>
        </div>}
        {/* 保持足迹地图挂载，从其他页面切回地图时秒开无重载。 */}
        <div className="map-page-host" hidden={page !== 'map'}>
          <MapView visible={page === 'map'} marks={effectiveMarks} aiPlans={snapshot.aiPlans} places={snapshot.places} entries={snapshot.entries} activeProvinceCode={activeProvinceCode} setActiveProvinceCode={setActiveProvinceCode} onSelectCity={selectCity} onTogglePlannedCity={togglePlannedCity} onError={showError} onRecommendProvince={recommendProvince} onOpenScenicProvince={openScenicAtlasForProvince} />
        </div>
        <Suspense fallback={<div className="empty-state">{t('正在打开页面…', 'Opening page…')}</div>}>
          {page === 'companions' && (
            <CompanionsView
              cloudUser={cloudUser}
              myMarks={effectiveMarks}
              aiPlans={snapshot.aiPlans}
              onOpenAuth={(m) => openAuthModal(m)}
              onOpenPlan={(planId) => {
                setTargetPlanId(planId);
                openPage('plan');
              }}
              onPlanTogether={(destinationsText) => {
                if (destinationsText.trim()) {
                  setPlannerProvince({ name: destinationsText.trim(), token: Date.now() });
                }
                openPage('plan');
              }}
              onOpenShareCode={(code) => setPendingShareCode(code)}
              onSaveShareToMyPlans={async (code) => {
                try {
                  const res = await cloudApi.acceptShare(code);
                  await saveAiPlanRecord(res.plan, null);
                  await reload();
                  showNotice(
                    res.mode === 'collab'
                      ? `已加入协作并保存「${res.plan.content.title}」到「行程规划 · 我的行程」`
                      : `已保存「${res.plan.content.title}」到「行程规划 · 我的行程」`,
                  );
                } catch (err) {
                  showError(err instanceof Error ? err.message : '保存到我的行程失败');
                  throw err;
                }
              }}
              onUnreadChange={setUnreadCount}
              onIntimacyLoaded={setIntimacyBonds}
              onSyncNow={() => runCloudSync(true)}
              onNotice={showNotice}
              onError={showError}
            />
          )}
          {page === 'detail' && <DetailView city={selectedCity} marks={effectiveMarks} entries={snapshot.entries} media={snapshot.media} trips={snapshot.trips} aiPlans={snapshot.aiPlans} places={snapshot.places} targetEntryId={targetEntryId} targetPlaceId={targetPlaceId} onOpenMap={() => openPage('map')} onSaveEntry={saveEntry} onSaveMedia={saveMedia} onSaveMediaGroup={saveMediaGroup} onUpdateMedia={updateMedia} onDeleteMedia={deleteMedia} onSaveTrip={saveTrip} onSavePlace={savePlace} onSaveCityMark={saveMark} onUpdateMark={updateSelectedMark} onError={showError} onNotice={showNotice} webTourMode={tourMode} onRequireClient={requestClientForTour} />}
          {page === 'achievements' && <AchievementsView marks={effectiveMarks} entries={snapshot.entries} trips={snapshot.trips} media={snapshot.media} badges={snapshot.badges} aiPlans={snapshot.aiPlans} places={snapshot.places} focusProvinceCode={scenicProvinceTarget?.code ?? null} focusProvinceToken={scenicProvinceTarget?.token ?? 0} intimacyBonds={intimacyBonds} onSaveBadge={saveBadge} onOpenEntry={openEntry} onError={showError} onNotice={showNotice} webTourMode={tourMode} onRequireClient={requestClientForTour} />}
          {page === 'profile' && (
            <ProfileView
              snapshot={snapshot}
              effectiveMarks={effectiveMarks}
              intimacyBonds={intimacyBonds}
              activeProvinceCode={activeProvinceCode}
              resetSettingsToken={profileResetToken}
              availableUpdate={availableUpdate}
              updateFocusToken={updateFocusToken}
              updateCheckToken={updateCheckToken}
              cloudUser={cloudUser}
              syncingCloud={syncingCloud}
              onOpenAuth={(m) => openAuthModal(m)}
              onSyncNow={() => runCloudSync(false, true)}
              onCloudUserUpdated={(u) => setCloudUser(u)}
              onUpdateFound={setAvailableUpdate}
              onSaveProfile={saveProfile}
              onSaveBadge={saveBadge}
              onOpenEntry={openEntry}
              onTestNotification={() => triggerNotificationPopup({
                id: `test-${Date.now()}`,
                title: t('小鹿同学邀请你同游共编攻略', 'Travel Buddy invited you to collaborate'),
                body: t('云南大理+丽江 5 天慢游 · 点击立即查看', 'Yunnan 5-day slow trip · Tap to view'),
                type: 'share',
                targetRef: {},
              }, true)}
              onStartOnboarding={startOnboarding}
              webTourMode={tourMode}
              onRequireClient={requestClientForTour}
              onImported={(data) => {
                // 恢复备份会替换行程数据，清除上一份数据上打开的规划会话，并标记云同步上传。
                setPlannerOpened(false);
                setSnapshot(data);
                setSelectedCityCode(null);
                setPage('map');
                markAllCloudStoresDirty();
                scheduleCloudSync();
              }}
              onError={showError}
              onNotice={showNotice}
            />
          )}
        </Suspense>
      </>}</main>
    </div>
    {actionCity && (
      <div className="dialog-backdrop" role="presentation" onMouseDown={(event) => { if (event.target === event.currentTarget) setActionCity(null); }}>
        <div className="dialog city-action-dialog" role="dialog" aria-modal="true" aria-labelledby="city-dialog-title">
          <span className="city-dialog-pill">
            {actionCityMark?.visited ? t('已点亮足迹', 'Visited City') : t('⭐ 想去的城市', '⭐ Wishlist City')}
          </span>
          <h2 id="city-dialog-title">{actionCity.name}</h2>
          <p>
            {actionCityMark?.visited
              ? (actionCityLockedByTrip
                ? t('这座城市已关联到已保存的旅行，可进入旅行手账查看或编辑。', 'This city is linked to a saved trip. Open Travel Journal to view or edit it.')
                : t('这座城市已点亮，可进入旅行手账记录回忆、改为想去，或取消点亮状态。', 'This city is marked as visited. Open Travel Journal, move to wishlist, or unmark it.'))
              : t('这座城市已加入你的想去清单，好友对比足迹时会自动匹配共同想去的目的地。', 'This city is in your wishlist and will auto-match with friends in Footprint Compare.')}
          </p>
          <div className="dialog-actions">
            {actionCityMark?.visited ? (
              <>
                <button className="primary" onClick={openActionCityJournal}>{t('进入旅行手账', 'Open Journal')}</button>
                {!actionCityLockedByTrip && (
                  <button className="secondary" onClick={() => void markActionCityPlanned(true)}>
                    {t('⭐ 改为想去', '⭐ Move to Wishlist')}
                  </button>
                )}
                <button
                  className="secondary"
                  disabled={actionCityLockedByTrip}
                  title={actionCityLockedByTrip ? t('该城市已包含在已保存的旅行中，请在旅行手账中调整', 'Included in a saved trip. Adjust it in Travel Journal.') : undefined}
                  onClick={() => void unvisitActionCity()}
                >
                  {t('取消点亮', 'Unmark')}
                </button>
              </>
            ) : (
              <>
                <button className="primary" onClick={() => void visitActionCity()}>{t('点亮为已去过', 'Mark as Visited')}</button>
                <button className="secondary" onClick={() => void markActionCityPlanned(false)}>{t('取消想去', 'Remove Wishlist')}</button>
              </>
            )}
            <button className="text-button" onClick={() => setActionCity(null)}>{t('取消', 'Cancel')}</button>
          </div>
        </div>
      </div>
    )}
    {tourRestriction && (() => {
      const copy = tourRestrictionCopy(tourRestriction);
      return (
        <div className="dialog-backdrop" role="presentation" onMouseDown={(event) => { if (event.target === event.currentTarget) setTourRestriction(null); }}>
          <div className="dialog tour-upgrade-dialog" role="dialog" aria-modal="true" aria-labelledby="tour-upgrade-title">
            <span className="city-dialog-pill">
              {tourRestriction === 'ai'
                ? t('✨ 客户端专属 · AI 引擎', '✨ Client Only · AI Engine')
                : t('✨ 客户端专属 · 本地相册归档', '✨ Client Only · Local Media Vault')}
            </span>
            <h2 id="tour-upgrade-title">{copy.title}</h2>
            <p>{copy.body}</p>
            <div className="dialog-actions">
              <button
                type="button"
                className="primary"
                onClick={() => {
                  setTourRestriction(null);
                  openDownloadFromTour(tourRestriction === 'ai' ? 'desktop' : 'download');
                }}
              >
                {tourRestriction === 'ai'
                  ? t('💻 获取桌面版 / 客户端解锁 AI', '💻 Download Client to Unlock AI')
                  : t('📥 获取客户端 / PWA 保存原图', '📥 Download Client / PWA')}
              </button>
              <button type="button" className="secondary" onClick={() => setTourRestriction(null)}>
                {t('继续在线漫游体验', 'Continue Web Tour')}
              </button>
            </div>
          </div>
        </div>
      );
    })()}
    <AuthModal
      open={authModalOpen}
      initialMode={authModalMode}
      defaultNickname={activeProfile?.nickname || ''}
      defaultAvatar={activeProfile?.avatar || 'bear'}
      onSuccess={(user, isNew) => {
        setCloudUser(user);
        setAuthModalOpen(false);
        try { sessionStorage.setItem(AUTH_DISMISSED_KEY, '1'); } catch { /* ignore */ }
        showNotice(isNew ? `欢迎加入周游地图，${user.nickname}！正在合并同步本机数据…` : `欢迎回来，${user.nickname}！正在同步云端数据…`);
        void runCloudSync(false, true);
        void refreshSocialBadges();
      }}
      onDismiss={() => {
        setAuthModalOpen(false);
        try { sessionStorage.setItem(AUTH_DISMISSED_KEY, '1'); } catch { /* ignore */ }
      }}
    />
    <ShareReceiveModal
      shareCode={pendingShareCode}
      loggedIn={Boolean(cloudUser)}
      onRequireLogin={() => openAuthModal('login')}
      onAccepted={async (plan, mode) => {
        await upsertAiPlanFromCloud(plan);
        markCloudRecordDirty('aiPlans', plan.id);
        await reload();
        setTargetPlanId(plan.id);
        openPage('plan');
        showNotice(mode === 'collab' ? '已加入行程群并保存到「行程规划 · 我的行程」' : '攻略已保存到「行程规划 · 我的行程」');
        void runCloudSync(true);
      }}
      onClose={() => setPendingShareCode(null)}
    />
    <OnboardingGuide
      open={onboardingOpen}
      currentPage={page}
      onNavigatePage={openPage}
      onClose={() => setOnboardingOpen(false)}
    />
    {activePopup && (
      <div className="inapp-notif-banner" role="alert" aria-live="polite">
        <button
          type="button"
          className="inapp-notif-main"
          onClick={() => handleNotificationAction(activePopup)}
        >
          <span className="inapp-notif-icon" aria-hidden="true">🔔</span>
          <span className="inapp-notif-copy">
            <strong>{activePopup.title}</strong>
            {activePopup.body && <small>{activePopup.body}</small>}
          </span>
          <span className="inapp-notif-cta">{t('查看', 'View')}</span>
        </button>
        <button
          type="button"
          className="inapp-notif-close"
          aria-label={t('关闭通知', 'Dismiss notification')}
          onClick={() => setActivePopup(null)}
        >
          ×
        </button>
      </div>
    )}
    {notice && (
      <div className="toast" role="status">
        {notice}
        <button onClick={() => setNotice(null)} aria-label={t('关闭提示', 'Dismiss notice')}>×</button>
      </div>
    )}
  </div>;
}
