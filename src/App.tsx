import React, { useState, useEffect, useCallback, useMemo, useRef } from 'react';
import { App as CapacitorApp } from '@capacitor/app';
import { Capacitor } from '@capacitor/core';
import { androidPermissionBridgeClient } from './lib/agent/AndroidPermissionBridgeClient';
import {
  AppIconConfig,
  WidgetConfig,
  AiCharacter,
  ChatMessage,
  MomentPost,
  UserProfile,
  MenstrualData,
  AiControls,
  AiPermissions,
  ApiLog,
  Memo,
  WorldBook,
} from './types';
import {
  loadIcons,
  saveIcons,
  loadWidgets,
  saveWidgets,
  loadLauncherPagesCount,
  saveLauncherPagesCount,
  loadCharacters,
  saveCharacters,
  loadMessages,
  saveMessages,
  loadMoments,
  saveMoments,
  loadUserProfile,
  saveUserProfile,
  loadMenstrualData,
  saveMenstrualData,
  loadAiControls,
  saveAiControls,
  loadPermissions,
  savePermissions,
  loadApiLogs,
  saveApiLogs,
  loadMemos,
  saveMemos,
  loadSettings,
  saveSettings,
  loadWorldBooks,
  saveWorldBooks,
  DEFAULT_DESKTOP_WALLPAPER,
  DEFAULT_LOCK_WALLPAPER,
} from './lib/storage';
import { subscribeCharactersChange } from './lib/characterPersistence';

import { PhoneContainer } from './components/PhoneContainer';
import { LockScreen } from './components/LockScreen';
import { lockSecurityService } from './lib/lockScreenSecurity';
import { LauncherHome } from './components/LauncherHome';

import { WeChatApp } from './components/apps/WeChatApp';
import { MenstrualApp } from './components/apps/MenstrualApp';
import { SettingsApp } from './components/apps/SettingsApp';
import { BeautificationApp } from './components/apps/BeautificationApp';
import { ConnectivityApp } from './components/apps/ConnectivityApp';
import { AiPermissionsApp } from './components/apps/AiPermissionsApp';
import { AiActivityLogsApp } from './components/apps/AiActivityLogsApp';
import { ApiMonitorApp } from './components/apps/ApiMonitorApp';
import { MemoApp } from './components/apps/MemoApp';
import { WorldBookApp } from './components/apps/WorldBookApp';
import { GameCenterApp } from './components/apps/GameCenterApp';
import { WeatherApp } from './components/apps/WeatherApp';
import { OfflineModeHome } from './components/offline/OfflineModeHome';
import { TheaterApp } from './components/apps/theater/TheaterApp';
import { TestingApp } from './components/apps/testing/TestingApp';
import { CLOUD_MILK_DESKTOP_WALLPAPER, CLOUD_MILK_LOCK_WALLPAPER } from './lib/themeWallpapers';
import { initAllAiMemoryVaults } from './lib/aiMemoryVaultDb';
import { checkAndRunScheduledArchives, startContinuousArchiveProtection } from './lib/chatArchiveDb';
import { InPhoneAskDialog } from './components/agent/InPhoneAskDialog';
import { InPhoneNotificationBanner } from './components/agent/InPhoneNotificationBanner';
import { AppLockOverlayModal } from './components/agent/AppLockOverlayModal';
import { agentOrchestrator } from './lib/agent/AgentOrchestrator';
import { scheduledWakeupStore } from './lib/agent/ScheduledWakeupStore';
import { appLockManager, OverlayViewState } from './lib/agent/AppLockManager';
import { proactiveScheduler } from './lib/proactive/ProactiveScheduler';
import { proactiveEngine } from './lib/proactive/proactiveEngine';
import { aiReplyTaskManager } from './lib/aiReply/AiReplyTaskManager';
import { groupReplyTaskManager } from './lib/group/GroupReplyTaskManager';
import { initCrossChannelRecovery } from './lib/crossChannel/crossChannelExecutor';
import { setupLocalBackend } from './lib/localBackend';
import { AgentAskPrompt, InPhoneNotification } from './lib/agent/types';
import { getApiConfigForEngine, syncVisionConfigToNative } from './lib/apiConfigStore';
import { clearAllChatMessages, getAllChatMessages } from './lib/chatDb';
import { seedSafetyMirror } from './lib/chatSafetyBackup';
import { autoPaginateLayout } from './lib/layoutPaginator';
import { backfillAllCharactersNotificationAvatars } from './lib/notificationAvatar';
import { loadWeChatTheme, subscribeWeChatTheme } from './components/apps/wechat/theme/wechatThemeStore';
import { WeChatThemeId } from './components/apps/wechat/theme/types';
import { applySystemBarAppearance, resolveSystemBarAppearance } from './lib/systemBarAppearance';
import { persistApiLog } from './lib/apiLogger';
import { permissionManager } from './lib/agent/PermissionManager';

export type SecurityBootStatus = 'LOADING_SECURITY' | 'LOCKED' | 'UNLOCKED';

export function App() {
  // Security Boot State Machine: LOADING_SECURITY -> LOCKED -> UNLOCKED
  const [securityStatus, setSecurityStatus] = useState<SecurityBootStatus>('LOADING_SECURITY');
  const [pendingNavigation, setPendingNavigation] = useState<{ appId: string; characterId?: string } | null>(null);

  const securityStatusRef = useRef<SecurityBootStatus>('LOADING_SECURITY');
  securityStatusRef.current = securityStatus;

  // Settings & Beautification state
  const [settings, setSettingsState] = useState(loadSettings());
  const [pagesCount, setPagesCountState] = useState<number>(loadLauncherPagesCount());
  const [icons, setIconsState] = useState<AppIconConfig[]>(loadIcons());
  const [widgets, setWidgetsState] = useState<WidgetConfig[]>(loadWidgets());

  // App Data states
  const [characters, setCharactersState] = useState<AiCharacter[]>(loadCharacters());
  const [messages, setMessagesState] = useState<ChatMessage[]>(loadMessages());
  const [moments, setMomentsState] = useState<MomentPost[]>(loadMoments());
  const [userProfile, setUserProfileState] = useState<UserProfile>(loadUserProfile());
  const [menstrualData, setMenstrualDataState] = useState<MenstrualData>(loadMenstrualData());
  const [aiControls, setAiControlsState] = useState<AiControls>(loadAiControls());
  const [permissions, setPermissionsState] = useState<AiPermissions>(loadPermissions());
  const [apiLogs, setApiLogsState] = useState<ApiLog[]>(loadApiLogs());
  const [memos, setMemosState] = useState<Memo[]>(loadMemos());
  const [worldBooks, setWorldBooksState] = useState<WorldBook[]>(loadWorldBooks());

  // Active sub-app & WeChat theme state (used to sync Android status bar & safe-area color)
  const [activeAppId, setActiveAppId] = useState<string | null>(null);
  const [pendingWechatChatId, setPendingWechatChatId] = useState<string | null>(null);
  const [wechatTheme, setWechatTheme] = useState<WeChatThemeId>(() => loadWeChatTheme());

  const activeAppIdRef = useRef<string | null>(activeAppId);
  activeAppIdRef.current = activeAppId;

  // Startup Security State Machine Resolution
  useEffect(() => {
    let isMounted = true;
    const initSecurity = async () => {
      try {
        await lockSecurityService.ensureInitialized();
        if (isMounted) {
          if (lockSecurityService.shouldBeLocked()) {
            setSecurityStatus('LOCKED');
          } else {
            setSecurityStatus('UNLOCKED');
          }
        }
      } catch (err) {
        console.warn('[Security] init error:', err);
        if (isMounted) {
          setSecurityStatus(lockSecurityService.shouldBeLocked() ? 'LOCKED' : 'UNLOCKED');
        }
      }
    };
    initSecurity();
    return () => {
      isMounted = false;
    };
  }, []);

  // Global Lifecycle Listener: Background tracking & 5-minute auto-relock
  useEffect(() => {
    let appStateHandle: { remove: () => Promise<void> } | null = null;
    let isCancelled = false;

    // Web visibility change (browser preview & tab switching)
    const handleVisibilityChange = () => {
      if (document.visibilityState === 'hidden') {
        lockSecurityService.recordBackground();
      } else if (document.visibilityState === 'visible') {
        if (lockSecurityService.checkResumeShouldLock()) {
          setSecurityStatus('LOCKED');
        }
      }
    };
    document.addEventListener('visibilitychange', handleVisibilityChange);

    // Capacitor App state change (native Android app background/foreground)
    if (Capacitor.isPluginAvailable('App')) {
      CapacitorApp.addListener('appStateChange', (state: { isActive: boolean }) => {
        if (!state.isActive) {
          lockSecurityService.recordBackground();
        } else {
          if (lockSecurityService.checkResumeShouldLock()) {
            setSecurityStatus('LOCKED');
          }
        }
      })
        .then((handle) => {
          if (isCancelled) {
            handle.remove().catch(() => {});
          } else {
            appStateHandle = handle;
          }
        })
        .catch(() => {});
    }

    return () => {
      isCancelled = true;
      document.removeEventListener('visibilitychange', handleVisibilityChange);
      if (appStateHandle) {
        appStateHandle.remove().catch(() => {});
      }
    };
  }, []);

  // Android Native Back Button Interception: strictly block when locked
  useEffect(() => {
    let backHandle: { remove: () => Promise<void> } | null = null;
    let isCancelled = false;

    if (Capacitor.isPluginAvailable('App')) {
      CapacitorApp.addListener('backButton', () => {
        if (securityStatusRef.current === 'LOCKED' || securityStatusRef.current === 'LOADING_SECURITY') {
          // Lock screen intercepts back button; prohibit exiting lock screen to desktop
          return;
        }
        if (activeAppIdRef.current) {
          setActiveAppId(null);
        }
      })
        .then((handle) => {
          if (isCancelled) {
            handle.remove().catch(() => {});
          } else {
            backHandle = handle;
          }
        })
        .catch(() => {});
    }

    return () => {
      isCancelled = true;
      if (backHandle) {
        backHandle.remove().catch(() => {});
      }
    };
  }, []);

  const handleUnlockSuccess = useCallback(() => {
    lockSecurityService.markUnlocked();
    setSecurityStatus('UNLOCKED');

    setPendingNavigation((staged) => {
      if (staged) {
        if (staged.appId === 'wechat' && staged.characterId) {
          setActiveAppId('wechat');
          setPendingWechatChatId(staged.characterId);
        } else if (staged.appId) {
          setActiveAppId(staged.appId);
        }
      }
      return null;
    });
  }, []);

  const handleManualLock = useCallback(() => {
    lockSecurityService.lockManually();
    setSecurityStatus('LOCKED');
  }, []);

  useEffect(() => {
    setWechatTheme(loadWeChatTheme());
    return subscribeWeChatTheme((nextTheme) => {
      setWechatTheme(nextTheme);
    });
  }, []);

  // Phase 2: Agent Orchestration states
  const [activeAskPrompt, setActiveAskPrompt] = useState<AgentAskPrompt | null>(null);
  const [activeNotification, setActiveNotification] = useState<InPhoneNotification | null>(null);
  const [activeAppLockOverlay, setActiveAppLockOverlay] = useState<OverlayViewState | null>(null);
  const [screenViewBanner, setScreenViewBanner] = useState<{
    aiName: string;
    avatarDataUrl?: string;
    noticeText: string;
  } | null>(null);

  const navigateToWechatChat = useCallback((aiId: string) => {
    const targetId = (aiId || '').trim();
    if (!targetId) return;

    if (securityStatusRef.current === 'LOCKED' || securityStatusRef.current === 'LOADING_SECURITY') {
      // Locked state: stage destination, strictly forbid bypassing lock screen
      setPendingNavigation({ appId: 'wechat', characterId: targetId });
    } else {
      setActiveAppId('wechat');
      setPendingWechatChatId(targetId);
    }
  }, []);

  // Consume Android notification tap action on cold start, warm resume, or Web banner click
  useEffect(() => {
    let isCancelled = false;
    let appListenerHandle: { remove: () => Promise<void> } | null = null;

    const checkPendingNotificationAction = async () => {
      try {
        const pending = await androidPermissionBridgeClient.consumePendingNotificationAction();
        if (!isCancelled && pending.hasPendingAction && pending.aiId) {
          navigateToWechatChat(pending.aiId);
        }
      } catch (e) {
        console.warn('[App] consumePendingNotificationAction warning:', e);
      }
    };

    checkPendingNotificationAction();

    const handleAndroidTap = () => {
      checkPendingNotificationAction();
    };
    window.addEventListener('android_notification_tapped', handleAndroidTap);

    const handleOpenAiChat = (e: Event) => {
      const detail = (e as CustomEvent<{ aiId?: string; charId?: string }>).detail;
      const targetId = detail?.aiId || detail?.charId;
      if (targetId) {
        navigateToWechatChat(targetId);
      }
    };
    window.addEventListener('open_ai_chat', handleOpenAiChat);

    const handleAiNavigateApp = (e: Event) => {
      const appId = String((e as CustomEvent<{ appId?: string }>).detail?.appId || '').trim();
      if (!appId) return;
      if (appId === '__home__') {
        setActiveAppId(null);
        return;
      }
      if (securityStatusRef.current === 'LOCKED' || securityStatusRef.current === 'LOADING_SECURITY') {
        setPendingNavigation({ appId });
      } else {
        setActiveAppId(appId);
      }
    };
    window.addEventListener('ai_navigate_app', handleAiNavigateApp);

    if (Capacitor.isPluginAvailable('App')) {
      CapacitorApp.addListener('appStateChange', (state: { isActive: boolean }) => {
        if (state.isActive) {
          checkPendingNotificationAction();
          void androidPermissionBridgeClient
            .consumeNativeScreenViewLogs()
            .then((logs) => {
              if (logs.length > 0) permissionManager.importNativeScreenViewLogs(logs);
            })
            .catch(() => {});
        }
      })
        .then((handle) => {
          if (isCancelled) {
            handle.remove().catch(() => {});
          } else {
            appListenerHandle = handle;
          }
        })
        .catch(() => {});
    }

    return () => {
      isCancelled = true;
      window.removeEventListener('android_notification_tapped', handleAndroidTap);
      window.removeEventListener('open_ai_chat', handleOpenAiChat);
      window.removeEventListener('ai_navigate_app', handleAiNavigateApp);
      if (appListenerHandle) {
        appListenerHandle.remove().catch(() => {});
      }
    };
  }, [navigateToWechatChat]);

  // Subscribe to Agent Orchestrator & Start Background Proactive Scheduler
  useEffect(() => {
    proactiveScheduler.start();
    const stopWakeupLoop = scheduledWakeupStore.startSchedulerLoop();
    const stopAppLockMonitor = appLockManager.startMonitoring();
    const unsubLockOverlay = appLockManager.subscribeOverlay((ov) => {
      setActiveAppLockOverlay(ov);
    });

    const handleScheduledBgCare = () => {
      void proactiveEngine.checkAndTriggerProactiveMessages().catch((err) => {
        console.warn('[App] scheduled_wakeup_background_care check warning:', err);
      });
    };
    window.addEventListener('scheduled_wakeup_background_care', handleScheduledBgCare);

    const unsubAsk = agentOrchestrator.subscribeAskPrompt((prompt) => {
      setActiveAskPrompt(prompt);
    });

    const unsubNotif = agentOrchestrator.subscribeNotification((notif) => {
      setActiveNotification(notif);
    });

    const handleProactiveMsg = () => {
      setMessagesState(loadMessages());
      setCharactersState(loadCharacters());
    };
    window.addEventListener('ai_proactive_message_received', handleProactiveMsg);

    const handleApiLogsChanged = () => {
      setApiLogsState(loadApiLogs());
    };
    window.addEventListener('api_logs_changed', handleApiLogsChanged);

    const unsubChars = subscribeCharactersChange((nextChars) => {
      setCharactersState(nextChars);
    });

    return () => {
      stopWakeupLoop();
      stopAppLockMonitor();
      unsubLockOverlay();
      window.removeEventListener('scheduled_wakeup_background_care', handleScheduledBgCare);
      unsubAsk();
      unsubNotif();
      unsubChars();
      window.removeEventListener('ai_proactive_message_received', handleProactiveMsg);
      window.removeEventListener('api_logs_changed', handleApiLogsChanged);
    };
  }, []);

  // Automatically initialize local backend lifecycle & AI reply task managers on startup
  useEffect(() => {
    setupLocalBackend();
    aiReplyTaskManager.init().catch((err) => console.warn('aiReplyTaskManager init warning:', err));
    groupReplyTaskManager.init();
    initCrossChannelRecovery();
    void syncVisionConfigToNative();
    void permissionManager.syncScreenViewStateToNative();
    void androidPermissionBridgeClient
      .consumeNativeScreenViewLogs()
      .then((logs) => {
        if (logs.length > 0) permissionManager.importNativeScreenViewLogs(logs);
      })
      .catch(() => {});

    let bannerTimer: ReturnType<typeof setTimeout> | null = null;
    const handleWebScreenViewNotice = (e: Event) => {
      const detail = (e as CustomEvent<{
        aiName?: string;
        avatarDataUrl?: string;
        noticeText?: string;
        durationMs?: number;
      }>).detail;
      if (!detail?.noticeText) return;
      setScreenViewBanner({
        aiName: detail.aiName || 'AI好友',
        avatarDataUrl: detail.avatarDataUrl,
        noticeText: detail.noticeText,
      });
      if (bannerTimer) clearTimeout(bannerTimer);
      bannerTimer = setTimeout(() => {
        setScreenViewBanner(null);
      }, detail.durationMs || 4000);
    };
    window.addEventListener('ai_screen_view_notice_banner', handleWebScreenViewNotice);
    return () => {
      window.removeEventListener('ai_screen_view_notice_banner', handleWebScreenViewNotice);
      if (bannerTimer) clearTimeout(bannerTimer);
    };
  }, []);

  // Automatically ensure independent local memory vaults exist for each AI character
  useEffect(() => {
    if (characters && characters.length > 0) {
      initAllAiMemoryVaults(characters).catch((e) => {
        console.warn('Auto initialize AI memory vaults warning:', e);
      });
    }
  }, [characters]);

  // Non-blocking startup backfill for dedicated 192x192 notificationAvatar thumbnails
  useEffect(() => {
    let cancelled = false;
    backfillAllCharactersNotificationAvatars()
      .then((changed) => {
        if (changed && !cancelled) {
          setCharactersState(loadCharacters());
        }
      })
      .catch((e) => {
        console.warn('[App] notificationAvatar startup backfill warning:', e);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  // Auto-paginate desktop layout on startup to prevent vertical scrolling overflow
  useEffect(() => {
    const paginated = autoPaginateLayout(widgets, icons, pagesCount);
    if (paginated.hasChanged) {
      setWidgetsState(paginated.widgets);
      saveWidgets(paginated.widgets);
      setIconsState(paginated.icons);
      saveIcons(paginated.icons);
      setPagesCountState(paginated.pagesCount);
      saveLauncherPagesCount(paginated.pagesCount);
    }
  }, []);

  // State Updaters with localStorage Persistence
  const updatePagesCount = (newCount: number) => {
    const valid = Math.max(1, newCount);
    setPagesCountState(valid);
    saveLauncherPagesCount(valid);
  };

  const updateIcons = (newIcons: AppIconConfig[]) => {
    setIconsState(newIcons);
    saveIcons(newIcons);
  };

  const updateWidgets = (newWidgets: WidgetConfig[]) => {
    setWidgetsState(newWidgets);
    saveWidgets(newWidgets);
  };

  const updateCharacters = (newChars: AiCharacter[]) => {
    const verified = saveCharacters(newChars);
    setCharactersState(verified);
  };

  const updateMessages = (newMsgs: ChatMessage[]) => {
    setMessagesState(newMsgs);
    saveMessages(newMsgs);
  };

  const updateMoments = (newMoments: MomentPost[]) => {
    setMomentsState(newMoments);
    saveMoments(newMoments);
  };

  const updateUserProfile = (newProfile: UserProfile) => {
    setUserProfileState(newProfile);
    saveUserProfile(newProfile);
  };

  const updateMenstrualData = (newData: MenstrualData) => {
    setMenstrualDataState(newData);
    saveMenstrualData(newData);
  };

  const updateAiControls = (newControls: AiControls) => {
    setAiControlsState(newControls);
    saveAiControls(newControls);
  };

  const updatePermissions = (newPerms: AiPermissions) => {
    setPermissionsState(newPerms);
    savePermissions(newPerms);
  };

  const addApiLog = (log: ApiLog) => {
    persistApiLog(log);
    setApiLogsState(loadApiLogs());
  };

  const clearApiLogs = () => {
    setApiLogsState([]);
    saveApiLogs([]);
  };

  const updateMemos = (newMemos: Memo[]) => {
    setMemosState(newMemos);
    saveMemos(newMemos);
  };

  const updateWorldBooks = (newBooks: WorldBook[]) => {
    setWorldBooksState(newBooks);
    saveWorldBooks(newBooks);
  };

  const saveMemo = (title: string, content: string) => {
    const newMemo: Memo = {
      id: 'memo_' + Date.now(),
      title,
      content,
      updatedAt: Date.now(),
    };
    updateMemos([newMemo, ...memos]);
  };

  // Export / Import JSON Data
  const handleExportData = () => {
    const fullData = {
      settings,
      icons,
      widgets,
      characters,
      userProfile,
      menstrualData,
      aiControls,
      permissions,
      memos,
      worldBooks,
    };
    const jsonStr = JSON.stringify(fullData, null, 2);
    const blob = new Blob([jsonStr], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `mobile_ai_backup_${Date.now()}.json`;
    a.click();
    URL.revokeObjectURL(url);
  };

  const refreshAllData = () => {
    setSettingsState(loadSettings());
    setPagesCountState(loadLauncherPagesCount());
    setIconsState(loadIcons());
    setWidgetsState(loadWidgets());
    setCharactersState(loadCharacters());
    setMessagesState(loadMessages());
    setMomentsState(loadMoments());
    setUserProfileState(loadUserProfile());
    setMenstrualDataState(loadMenstrualData());
    setAiControlsState(loadAiControls());
    setPermissionsState(loadPermissions());
    setApiLogsState(loadApiLogs());
    setMemosState(loadMemos());
    setWorldBooksState(loadWorldBooks());
  };

  const handleImportData = (jsonStr: string) => {
    try {
      const parsed = JSON.parse(jsonStr);
      if (parsed.settings) {
        setSettingsState(parsed.settings);
        saveSettings(parsed.settings);
      }
      if (parsed.icons) updateIcons(parsed.icons);
      if (parsed.characters) updateCharacters(parsed.characters);
      if (parsed.userProfile) updateUserProfile(parsed.userProfile);
      if (parsed.menstrualData) updateMenstrualData(parsed.menstrualData);
      if (parsed.aiControls) updateAiControls(parsed.aiControls);
      if (parsed.permissions) updatePermissions(parsed.permissions);
      if (parsed.memos) updateMemos(parsed.memos);
      if (parsed.worldBooks) updateWorldBooks(parsed.worldBooks);

      refreshAllData();
      alert('数据导入成功！页面已实时更新。');
    } catch (e) {
      alert('解析导入数据失败，请确认文件是否为正确的 JSON 格式。');
    }
  };

  // Inject custom CSS into DOM head with safety filter against screen hiding
  useEffect(() => {
    let styleEl = document.getElementById('user-custom-css');
    if (!styleEl) {
      styleEl = document.createElement('style');
      styleEl.id = 'user-custom-css';
      document.head.appendChild(styleEl);
    }
    const safeCss = (settings?.customCss || '').replace(
      /(html|body|#root|\.phone-screen)\s*\{[^}]*display\s*:\s*none[^}]*\}/gi,
      ''
    );
    styleEl.innerHTML = safeCss;
  }, [settings?.customCss]);

  // Scheduled background archive trigger
  useEffect(() => {
    if (characters && characters.length > 0) {
      const charIds = characters.map((c) => c.id);
      checkAndRunScheduledArchives(charIds);

      const handleFocus = () => checkAndRunScheduledArchives(charIds);
      const handleVisibility = () => {
        if (document.visibilityState === 'visible') {
          checkAndRunScheduledArchives(charIds);
        }
      };

      window.addEventListener('focus', handleFocus);
      document.addEventListener('visibilitychange', handleVisibility);

      return () => {
        window.removeEventListener('focus', handleFocus);
        document.removeEventListener('visibilitychange', handleVisibility);
      };
    }
  }, [characters]);

  // Every newly committed message is mirrored into the searchable archive
  // while automatic archiving is enabled; periodic checks remain as audits.
  useEffect(() => startContinuousArchiveProtection(), []);

  // One-time migration of every record that already existed before the
  // write-through safety layer was introduced. New records are mirrored by
  // chatDb at commit time.
  useEffect(() => {
    const seedKey = 'phone_chat_safety_seeded_v1';
    if (localStorage.getItem(seedKey) === 'done') return;
    void getAllChatMessages()
      .then((records) => seedSafetyMirror(records))
      .then(() => localStorage.setItem(seedKey, 'done'))
      .catch((error) => console.error('[App] Initial chat safety seed failed:', error));
  }, []);

  // Listen for system theme media query changes for 'system' mode
  const [systemPrefersDark, setSystemPrefersDark] = useState<boolean>(() => {
    if (typeof window !== 'undefined' && window.matchMedia) {
      return window.matchMedia('(prefers-color-scheme: dark)').matches;
    }
    return false;
  });

  useEffect(() => {
    if (typeof window === 'undefined' || !window.matchMedia) return;
    const mediaQuery = window.matchMedia('(prefers-color-scheme: dark)');
    const handleChange = (e: MediaQueryListEvent) => {
      setSystemPrefersDark(e.matches);
    };
    mediaQuery.addEventListener('change', handleChange);
    return () => mediaQuery.removeEventListener('change', handleChange);
  }, []);

  const currentEngineConfig = getApiConfigForEngine();

  const activeTheme = settings.theme || 'light';
  const effectiveTheme: 'light' | 'dark' =
    activeTheme === 'system'
      ? systemPrefersDark
        ? 'dark'
        : 'light'
      : activeTheme === 'dark'
      ? 'dark'
      : 'light';

  // Synchronize document root attribute for global modal and body styling
  useEffect(() => {
    if (typeof document !== 'undefined') {
      document.documentElement.setAttribute('data-theme', effectiveTheme);
      if (effectiveTheme === 'light') {
        document.documentElement.classList.add('theme-light', 'theme-cloud-milk');
        document.documentElement.classList.remove('theme-dark');
      } else {
        document.documentElement.classList.add('theme-dark');
        document.documentElement.classList.remove('theme-light', 'theme-cloud-milk');
      }
    }
  }, [effectiveTheme]);

  const systemBarAppearance = useMemo(
    () =>
      resolveSystemBarAppearance({
        effectiveTheme,
        activeAppId,
        isLocked: securityStatus === 'LOCKED',
        wechatTheme,
      }),
    [effectiveTheme, activeAppId, securityStatus, wechatTheme]
  );

  useEffect(() => {
    void applySystemBarAppearance(systemBarAppearance);
  }, [systemBarAppearance]);

  const activeWallpaperSource = settings.wallpaperSource || 'default';

  let activeDesktopWallpaper = settings.desktopWallpaper || DEFAULT_DESKTOP_WALLPAPER;
  let activeLockWallpaper = settings.lockWallpaper || DEFAULT_LOCK_WALLPAPER;

  if (activeWallpaperSource === 'theme' && effectiveTheme === 'light') {
    activeDesktopWallpaper = CLOUD_MILK_DESKTOP_WALLPAPER;
    activeLockWallpaper = CLOUD_MILK_LOCK_WALLPAPER;
  } else if (activeWallpaperSource === 'custom') {
    if (settings.customDesktopWallpaper) {
      activeDesktopWallpaper = settings.customDesktopWallpaper;
    }
    if (settings.customLockWallpaper) {
      activeLockWallpaper = settings.customLockWallpaper;
    }
  }

  return (
    <div className={`w-full h-screen flex items-center justify-center select-none overflow-hidden transition-colors duration-200 ${
      effectiveTheme === 'light' ? 'bg-[#FFFFFF]' : 'bg-zinc-950'
    }`}>
      <PhoneContainer
        onLockClick={handleManualLock}
        customCss={settings?.customCss}
        theme={effectiveTheme}
      >
        {/* GLOBAL SECURITY GATEWAY */}
        {securityStatus === 'LOADING_SECURITY' ? (
          <div className="w-full h-full flex items-center justify-center">
            <div className="w-7 h-7 border-2 border-sky-400 border-t-transparent rounded-full animate-spin" />
          </div>
        ) : securityStatus === 'LOCKED' ? (
          /* GLOBAL INDEPENDENT LOCK SCREEN */
          <LockScreen
            wallpaperUrl={activeLockWallpaper}
            wallpaper={activeLockWallpaper}
            theme={effectiveTheme}
            onUnlock={handleUnlockSuccess}
          />
        ) : activeAppId ? (
          /* SUB-APP ACTIVE VIEW LAYER */
          <div
            style={{
              backgroundColor: systemBarAppearance.statusBarBackground,
              backgroundImage:
                systemBarAppearance.statusBarBackground !== systemBarAppearance.navigationBarBackground
                  ? `linear-gradient(180deg, ${systemBarAppearance.statusBarBackground} 0%, ${systemBarAppearance.statusBarBackground} 50%, ${systemBarAppearance.navigationBarBackground} 50%, ${systemBarAppearance.navigationBarBackground} 100%)`
                  : undefined,
            }}
            className="w-full h-full relative flex flex-col pt-safe pb-safe pl-safe pr-safe transition-colors duration-200"
          >
            {activeAppId === 'wechat' && (
              <WeChatApp
                onBackToLauncher={() => setActiveAppId(null)}
                characters={characters}
                messages={messages}
                moments={moments}
                userProfile={userProfile}
                menstrualData={menstrualData}
                memos={memos}
                permissions={permissions}
                apiConfig={currentEngineConfig}
                worldBooks={worldBooks}
                pendingChatId={pendingWechatChatId}
                onConsumePendingChatId={() => setPendingWechatChatId(null)}
                onUpdateCharacters={updateCharacters}
                onUpdateMessages={updateMessages}
                onUpdateMoments={updateMoments}
                onUpdateUserProfile={updateUserProfile}
                onAddApiLog={addApiLog}
                onDataChanged={refreshAllData}
              />
            )}

            {activeAppId === 'worldbook' && (
              <WorldBookApp
                onBackToLauncher={() => setActiveAppId(null)}
                worldBooks={worldBooks}
                characters={characters}
                apiConfig={currentEngineConfig}
                onUpdateWorldBooks={updateWorldBooks}
                onAddApiLog={addApiLog}
              />
            )}

            {activeAppId === 'gamecenter' && (
              <GameCenterApp
                onBackToLauncher={() => setActiveAppId(null)}
                characters={characters}
                apiConfig={currentEngineConfig}
                onAddApiLog={addApiLog}
              />
            )}

            {activeAppId === 'menstrual' && (
              <MenstrualApp
                onBackToLauncher={() => setActiveAppId(null)}
                menstrualData={menstrualData}
                onUpdateMenstrualData={updateMenstrualData}
              />
            )}

            {activeAppId === 'settings' && (
              <SettingsApp
                onBackToLauncher={() => setActiveAppId(null)}
                aiControls={aiControls}
                onSaveAiControls={updateAiControls}
                onClearChats={async () => {
                  await clearAllChatMessages();
                  updateMessages([]);
                }}
                onExportData={handleExportData}
                onImportData={handleImportData}
                onAddApiLog={addApiLog}
                onDataChanged={refreshAllData}
                characters={characters}
              />
            )}

            {activeAppId === 'beautification' && (
              <BeautificationApp
                onBackToLauncher={() => setActiveAppId(null)}
                onLockPhone={handleManualLock}
                desktopWallpaper={activeDesktopWallpaper}
                lockWallpaper={activeLockWallpaper}
                customCss={settings.customCss}
                pinCode={settings.pinCode}
                isPinEnabled={settings.isPinEnabled}
                currentTheme={settings.theme || 'default'}
                wallpaperSource={settings.wallpaperSource || 'default'}
                customDesktopWallpaper={settings.customDesktopWallpaper}
                customLockWallpaper={settings.customLockWallpaper}
                icons={icons}
                apiConfig={currentEngineConfig}
                onUpdateTheme={(themeId) => {
                  const updated = { ...settings, theme: themeId };
                  setSettingsState(updated);
                  saveSettings(updated);
                }}
                onUpdateWallpaperSource={(source) => {
                  const updated = { ...settings, wallpaperSource: source };
                  setSettingsState(updated);
                  saveSettings(updated);
                }}
                onUpdateDesktopWallpaper={(url) => {
                  const updated = {
                    ...settings,
                    desktopWallpaper: url,
                    customDesktopWallpaper: url,
                    wallpaperSource: 'custom' as const,
                  };
                  setSettingsState(updated);
                  saveSettings(updated);
                }}
                onUpdateLockWallpaper={(url) => {
                  const updated = {
                    ...settings,
                    lockWallpaper: url,
                    customLockWallpaper: url,
                    wallpaperSource: 'custom' as const,
                  };
                  setSettingsState(updated);
                  saveSettings(updated);
                }}
                onUpdateCustomCss={(css) => {
                  const updated = { ...settings, customCss: css };
                  setSettingsState(updated);
                  saveSettings(updated);
                }}
                onUpdatePinCode={(pin) => {
                  const updated = { ...settings, pinCode: pin };
                  setSettingsState(updated);
                  saveSettings(updated);
                }}
                onUpdatePinEnabled={(enabled) => {
                  const updated = { ...settings, isPinEnabled: enabled };
                  setSettingsState(updated);
                  saveSettings(updated);
                }}
                onUpdateIcons={updateIcons}
                onAddApiLog={addApiLog}
              />
            )}

            {activeAppId === 'connectivity' && (
              <ConnectivityApp
                onBackToLauncher={() => setActiveAppId(null)}
                permissions={permissions}
                onUpdatePermissions={updatePermissions}
                apiConfig={currentEngineConfig}
                onSaveMemo={saveMemo}
                onAddApiLog={addApiLog}
              />
            )}

            {activeAppId === 'permissions' && (
              <AiPermissionsApp
                onBackToLauncher={() => setActiveAppId(null)}
                onOpenActivityLogs={() => setActiveAppId('ai_activity_logs')}
              />
            )}

            {activeAppId === 'ai_activity_logs' && (
              <AiActivityLogsApp
                onBackToLauncher={() => setActiveAppId(null)}
                onOpenPermissions={() => setActiveAppId('permissions')}
              />
            )}

            {activeAppId === 'apimonitor' && (
              <ApiMonitorApp
                onBackToLauncher={() => setActiveAppId(null)}
                apiLogs={apiLogs}
                onClearLogs={clearApiLogs}
              />
            )}

            {activeAppId === 'memo' && (
              <MemoApp
                onBackToLauncher={() => setActiveAppId(null)}
                memos={memos}
                onSaveMemo={saveMemo}
                onDeleteMemo={(id) => updateMemos(memos.filter((m) => m.id !== id))}
                onUpdateMemos={updateMemos}
              />
            )}

            {activeAppId === 'weather' && (
              <WeatherApp
                onBackToLauncher={() => setActiveAppId(null)}
                characters={characters}
                userProfile={userProfile}
                permissions={permissions}
                memos={memos}
                onNavigateToPermissions={() => setActiveAppId('permissions')}
              />
            )}

            {activeAppId === 'offline' && (
              <OfflineModeHome
                characters={characters}
                userProfile={userProfile}
                apiConfig={currentEngineConfig}
                onUpdateCharacters={updateCharacters}
                onBack={() => setActiveAppId(null)}
              />
            )}

            {activeAppId === 'theater' && (
              <TheaterApp
                onBack={() => setActiveAppId(null)}
                userNickname={userProfile.name}
              />
            )}

            {activeAppId === 'testing' && (
              <TestingApp onBack={() => setActiveAppId(null)} />
            )}

            {/* Fallback for unhandled or custom app IDs */}
            {![
              'wechat',
              'offline',
              'weather',
              'worldbook',
              'gamecenter',
              'menstrual',
              'settings',
              'beautification',
              'connectivity',
              'permissions',
              'ai_activity_logs',
              'apimonitor',
              'memo',
              'theater',
              'testing',
            ].includes(activeAppId) && (
              <div className="w-full h-full flex flex-col items-center justify-center p-6 text-center text-white bg-zinc-900">
                <p className="text-sm font-semibold mb-2">应用加载完成</p>
                <p className="text-xs text-zinc-400 mb-4">应用 ID ({activeAppId}) 已自动链接</p>
                <button
                  onClick={() => setActiveAppId(null)}
                  className="px-4 py-2 rounded-xl bg-emerald-500 hover:bg-emerald-600 text-xs font-bold text-white shadow-md transition"
                >
                  ⬅ 返回桌面
                </button>
              </div>
            )}
          </div>
        ) : (
          /* LAUNCHER HOME SCREEN LAYER */
          <LauncherHome
            icons={icons}
            widgets={widgets}
            pagesCount={pagesCount}
            onUpdatePagesCount={updatePagesCount}
            wallpaperUrl={activeDesktopWallpaper}
            wallpaper={activeDesktopWallpaper}
            menstrualData={menstrualData}
            memos={memos}
            onUpdateIcons={updateIcons}
            onUpdateWidgets={updateWidgets}
            onOpenApp={(appId) => setActiveAppId(appId)}
            onLaunchApp={(appId) => setActiveAppId(appId)}
            onAddMemo={saveMemo}
            onSaveMemo={saveMemo}
            onDeleteMemo={(id) => updateMemos(memos.filter((m) => m.id !== id))}
          />
        )}

        {/* In-Phone Heads-up Notification Banner */}
        {activeNotification && (
          <InPhoneNotificationBanner
            notification={activeNotification}
            onOpenWechat={(characterId) => {
              if (securityStatusRef.current === 'LOCKED' || securityStatusRef.current === 'LOADING_SECURITY') {
                setPendingNavigation({ appId: 'wechat', characterId });
              } else {
                setActiveAppId('wechat');
                if (characterId) {
                  setPendingWechatChatId(characterId);
                }
              }
            }}
            onDismiss={() => agentOrchestrator.dismissNotification()}
          />
        )}

        {/* In-Phone Native Style ASK Handshake Dialog */}
        {activeAskPrompt && (
          <InPhoneAskDialog prompt={activeAskPrompt} />
        )}

        {/* In-Phone Web Preview Screen-View Notice Pill */}
        {screenViewBanner && (
          <div className="pointer-events-none absolute top-11 left-1/2 -translate-x-1/2 z-[95] px-3 py-1.5 rounded-full bg-zinc-900/90 text-white shadow-lg border border-white/15 flex items-center gap-2 backdrop-blur-md">
            {screenViewBanner.avatarDataUrl ? (
              <img
                src={screenViewBanner.avatarDataUrl}
                alt=""
                className="w-4 h-4 rounded-full object-cover shrink-0"
              />
            ) : (
              <span className="w-2 h-2 rounded-full bg-sky-400 animate-pulse shrink-0" />
            )}
            <span className="text-[11px] font-medium whitespace-nowrap">
              {screenViewBanner.noticeText}
            </span>
          </div>
        )}

        {/* Timed App Lock Overlay Modal (separate from floating_bubble) */}
        {activeAppLockOverlay && (
          <AppLockOverlayModal
            overlayState={activeAppLockOverlay}
            onGoToChat={(aiId) => navigateToWechatChat(aiId)}
            onGoHome={() => setActiveAppId(null)}
          />
        )}
      </PhoneContainer>
    </div>
  );
}

export default App;
