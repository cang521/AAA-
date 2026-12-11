import React, { useState, useEffect } from 'react';
import { Lock, Unlock, MessageCircle, Home, ShieldAlert } from 'lucide-react';
import { appTimeLimitStore } from '../../lib/agent/AppTimeLimitStore';
import { appLockManager, OverlayViewState } from '../../lib/agent/AppLockManager';
import { androidPermissionBridgeClient } from '../../lib/agent/AndroidPermissionBridgeClient';
import { PressableButton } from '../ui/interaction';
import { StableTextInput } from '../common/StableTextInput';

interface AppLockOverlayModalProps {
  overlayState: OverlayViewState;
  onGoToChat: (aiId: string) => void;
  onGoHome: () => void;
}

const ANIMATION_DURATION_MS = 4000;

function formatMmSs(ms: number): string {
  const totalSec = Math.max(0, Math.floor(ms / 1000));
  const mins = Math.floor(totalSec / 60);
  const secs = totalSec % 60;
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

export const AppLockOverlayModal: React.FC<AppLockOverlayModalProps> = ({
  overlayState,
  onGoToChat,
  onGoHome,
}) => {
  const { lock, mode, unlockReason } = overlayState;
  const [remainingMs, setRemainingMs] = useState<number>(() => Math.max(0, lock.lockEndTime - Date.now()));
  const [phaseProgress, setPhaseProgress] = useState<number>(lock.introPlayed ? 100 : 0);
  const [showIntroBanner, setShowIntroBanner] = useState<boolean>(!lock.introPlayed && mode === 'active');
  const [showEmergencyBox, setShowEmergencyBox] = useState(false);
  const [pinInput, setPinInput] = useState('');
  const [pinError, setPinError] = useState('');

  // 1-second real countdown synced against epoch lockEndTime
  useEffect(() => {
    const update = () => {
      const rem = Math.max(0, lock.lockEndTime - Date.now());
      setRemainingMs(rem);
      if (rem <= 0 && mode === 'active') {
        void appLockManager.handleLockExpiredOrEarlyUnlock(lock.lockId, '定时锁定时间已到，正在恢复访问...');
      }
    };
    update();
    const timer = setInterval(update, 1000);
    return () => clearInterval(timer);
  }, [lock.lockId, lock.lockEndTime, mode]);

  // ~4 second Intro Animation on first lock entry (skipped if introPlayed === true)
  useEffect(() => {
    if (mode !== 'active') return;
    if (lock.introPlayed) {
      setShowIntroBanner(false);
      setPhaseProgress(100);
      return;
    }

    appTimeLimitStore.markLockIntroPlayed(lock.lockId);
    setShowIntroBanner(true);
    setPhaseProgress(0);

    const startedAt = performance.now();
    let rafId = 0;

    const step = (now: number) => {
      const elapsed = now - startedAt;
      const pct = Math.min(100, (elapsed / ANIMATION_DURATION_MS) * 100);
      setPhaseProgress(pct);
      if (elapsed < ANIMATION_DURATION_MS) {
        rafId = requestAnimationFrame(step);
      } else {
        setTimeout(() => setShowIntroBanner(false), 260);
      }
    };
    rafId = requestAnimationFrame(step);
    return () => cancelAnimationFrame(rafId);
  }, [lock.lockId, lock.introPlayed, mode]);

  // ~4 second Unlock Animation when unlocking / expiring
  useEffect(() => {
    if (mode !== 'unlocking') return;
    setShowIntroBanner(true);
    setPhaseProgress(0);
    const startedAt = performance.now();
    let rafId = 0;

    const step = (now: number) => {
      const elapsed = now - startedAt;
      const pct = Math.min(100, (elapsed / ANIMATION_DURATION_MS) * 100);
      setPhaseProgress(pct);
      if (elapsed < ANIMATION_DURATION_MS) {
        rafId = requestAnimationFrame(step);
      }
    };
    rafId = requestAnimationFrame(step);
    return () => cancelAnimationFrame(rafId);
  }, [mode, lock.lockId]);

  const handleEmergencySubmit = () => {
    const expected = (lock.emergencyPin || '').trim();
    if (expected && pinInput.trim() !== expected) {
      setPinError('紧急退出 PIN 不正确');
      return;
    }
    setPinError('');
    void appLockManager.handleLockExpiredOrEarlyUnlock(lock.lockId, '已通过紧急退出解除锁定，正在恢复...');
  };

  const isUnlocking = mode === 'unlocking';

  return (
    <div
      className={`fixed inset-0 z-[95] flex items-center justify-center p-5 transition-opacity duration-500 ${
        isUnlocking && phaseProgress > 80 ? 'opacity-0' : 'opacity-100'
      } bg-slate-950/80 backdrop-blur-md`}
    >
      <div
        className={`w-full max-w-[330px] rounded-[28px] bg-white dark:bg-[#141923] border border-[#D9EAF7] dark:border-zinc-800 p-5 shadow-2xl text-center space-y-3.5 transition-all duration-700 ${
          !isUnlocking && showIntroBanner && phaseProgress < 18
            ? 'scale-90 opacity-85'
            : isUnlocking && phaseProgress > 78
            ? 'scale-105'
            : 'scale-100 opacity-100'
        }`}
      >
        {/* Top Badge with subtle 4s halo pulse during intro/unlock */}
        <div className="flex justify-center">
          <div
            className={`inline-flex items-center gap-1.5 px-3 py-1 rounded-full text-[11px] font-bold border transition-all duration-500 ${
              isUnlocking
                ? 'bg-emerald-50 text-emerald-700 border-emerald-200 dark:bg-emerald-500/20 dark:text-emerald-300 dark:border-emerald-500/30 animate-pulse'
                : showIntroBanner
                ? 'bg-[#EAF7FF] text-[#0369A1] border-[#9DD8F5] dark:bg-indigo-500/25 dark:text-indigo-200 dark:border-indigo-500/40 animate-pulse'
                : 'bg-[#EAF7FF] text-[#0369A1] border-[#9DD8F5] dark:bg-zinc-800 dark:text-indigo-300 dark:border-zinc-700'
            }`}
          >
            {isUnlocking ? <Unlock className="w-3.5 h-3.5" /> : <Lock className="w-3.5 h-3.5" />}
            <span>{isUnlocking ? '🔓 锁定已解除' : '🔒 应用限时锁定中'}</span>
          </div>
        </div>

        {/* Exact Required Header */}
        <h3 className="text-[17px] font-bold text-[#1E293B] dark:text-zinc-100 leading-snug">
          {lock.targetAppName} 被 {lock.aiName} 锁定
        </h3>

        {/* Exact Required Countdown Pill */}
        <div className="inline-flex items-center justify-center px-3.5 py-1.5 rounded-2xl bg-[#FEF3C7] dark:bg-amber-500/15 border border-[#FDE68A] dark:border-amber-500/30 text-[#B45309] dark:text-amber-300 font-mono text-sm font-bold">
          {isUnlocking ? '🔓 剩余时间 00:00' : `🔒 剩余时间 ${formatMmSs(remainingMs)}`}
        </div>

        {/* Exact Required Admin Line */}
        <p className="text-xs text-[#5B6B7C] dark:text-zinc-400 font-medium">
          管理员：{lock.aiName}
        </p>

        {/* Dynamic AI Lock Reason */}
        <div className="p-3.5 rounded-2xl bg-[#F7FBFF] dark:bg-zinc-900/90 border border-[#D9EAF7] dark:border-zinc-800 text-xs text-[#334155] dark:text-zinc-200 leading-relaxed text-left">
          {lock.reason}
        </div>

        {/* ~4s Intro / Unlock Animation Progress */}
        {showIntroBanner && (
          <div className="space-y-1.5 pt-0.5">
            <p className="text-[11px] text-[#0284C7] dark:text-indigo-300 font-medium">
              {isUnlocking
                ? unlockReason || '定时锁定已到期，正在恢复应用访问...'
                : phaseProgress < 40
                ? '正在启动限时专注锁屏保护...'
                : phaseProgress < 80
                ? '已接管当前应用访问权限，先歇息一下吧'
                : '限时锁定已就绪'}
            </p>
            <div className="w-full h-1.5 rounded-full bg-[#EAF7FF] dark:bg-zinc-800 overflow-hidden">
              <div
                className={`h-full rounded-full transition-none ${
                  isUnlocking ? 'bg-emerald-500' : 'bg-[#59B6E8] dark:bg-indigo-500'
                }`}
                style={{ width: `${Math.round(phaseProgress)}%` }}
              />
            </div>
          </div>
        )}

        {/* ONLY 2 Main Action Buttons: 「前往聊天」 & 「返回主屏幕」 */}
        <div className="grid grid-cols-2 gap-2.5 pt-1">
          <PressableButton
            onClick={() => {
              appLockManager.dismissInAppOverlayWithoutUnlock();
              onGoToChat(lock.aiId);
            }}
            withRipple
            rippleTone="light"
            className="py-2.5 px-3 rounded-2xl bg-[#59B6E8] hover:bg-[#40A4DC] dark:bg-indigo-600 dark:hover:bg-indigo-500 text-white text-xs font-bold flex items-center justify-center gap-1.5 shadow-sm cursor-pointer"
          >
            <MessageCircle className="w-3.5 h-3.5" />
            <span>前往聊天</span>
          </PressableButton>

          <PressableButton
            onClick={() => {
              appLockManager.dismissInAppOverlayWithoutUnlock();
              onGoHome();
              if (androidPermissionBridgeClient.isNativeAndroid()) {
                void androidPermissionBridgeClient.goToAndroidHomeScreen();
              }
            }}
            className="py-2.5 px-3 rounded-2xl bg-[#F1F5F9] hover:bg-[#E2E8F0] dark:bg-zinc-800 dark:hover:bg-zinc-700 text-[#334155] dark:text-zinc-200 text-xs font-bold flex items-center justify-center gap-1.5 cursor-pointer"
          >
            <Home className="w-3.5 h-3.5" />
            <span>返回主屏幕</span>
          </PressableButton>
        </div>

        {/* Discreet Optional Emergency Exit */}
        {lock.emergencyExitEnabled && !isUnlocking && (
          <div className="pt-1">
            {!showEmergencyBox ? (
              <button
                onClick={() => setShowEmergencyBox(true)}
                className="text-[11px] text-[#94A3B8] hover:text-[#64748B] dark:text-zinc-500 dark:hover:text-zinc-300 underline cursor-pointer"
              >
                紧急情况退出
              </button>
            ) : (
              <div className="p-2.5 rounded-2xl bg-rose-50 dark:bg-rose-950/30 border border-rose-200 dark:border-rose-500/30 space-y-2 text-left">
                <div className="flex items-center gap-1.5 text-[11px] font-bold text-rose-700 dark:text-rose-300">
                  <ShieldAlert className="w-3.5 h-3.5" />
                  <span>紧急解除本次锁定</span>
                </div>
                {lock.emergencyPin && lock.emergencyPin.trim().length > 0 && (
                  <StableTextInput
                    value={pinInput}
                    onValueChange={setPinInput}
                    placeholder="输入紧急退出 PIN"
                    className="w-full px-2.5 py-1.5 rounded-xl bg-white dark:bg-zinc-900 border border-rose-200 dark:border-zinc-700 text-xs"
                  />
                )}
                {pinError && <p className="text-[10px] text-rose-600 font-bold">{pinError}</p>}
                <div className="flex gap-2">
                  <button
                    onClick={handleEmergencySubmit}
                    className="flex-1 py-1.5 rounded-xl bg-rose-500 hover:bg-rose-600 text-white text-[11px] font-bold cursor-pointer"
                  >
                    确认紧急解锁
                  </button>
                  <button
                    onClick={() => {
                      setShowEmergencyBox(false);
                      setPinError('');
                    }}
                    className="px-3 py-1.5 rounded-xl bg-white dark:bg-zinc-800 text-zinc-600 dark:text-zinc-300 text-[11px] border border-zinc-200 dark:border-zinc-700 cursor-pointer"
                  >
                    取消
                  </button>
                </div>
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
};
