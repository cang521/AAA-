import React, { useEffect, useRef, useState } from 'react';
import { MessageCircle, Home, ShieldAlert, Unlock } from 'lucide-react';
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
const QUICK_RESTORE_DURATION_MS = 250;

function formatMmSs(ms: number): string {
  const totalSec = Math.max(0, Math.floor(ms / 1000));
  const mins = Math.floor(totalSec / 60);
  const secs = totalSec % 60;
  return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
}

function easeOutCubic(x: number): number {
  const t = Math.max(0, Math.min(1, x));
  return 1 - Math.pow(1 - t, 3);
}

function easeInOutQuad(x: number): number {
  const t = Math.max(0, Math.min(1, x));
  return t < 0.5 ? 2 * t * t : 1 - Math.pow(-2 * t + 2, 2) / 2;
}

function overshootInterp(x: number, tension = 2.0): number {
  const t = Math.max(0, Math.min(1, x)) - 1;
  return t * t * ((tension + 1) * t + tension) + 1;
}

interface LockFrameState {
  bgAlpha: number;
  shackleOpenFraction: number;
  lockScale: number;
  lockAlpha: number;
  dipOffsetPx: number;
  glowFraction: number;
  halo1Progress: number;
  halo1Alpha: number;
  halo2Progress: number;
  halo2Alpha: number;
  contentReveal: number;
  lockSettleFraction: number;
  phaseLabel: string;
}

interface VectorPadlockSvgProps {
  frame: LockFrameState;
  isUnlockMode: boolean;
}

const VectorPadlockSvg: React.FC<VectorPadlockSvgProps> = ({ frame, isUnlockMode }) => {
  const angleDeg = -18 * frame.shackleOpenFraction;
  const liftY = -20 * frame.shackleOpenFraction;
  const scaleFactor = 1 - 0.34 * frame.lockSettleFraction;
  const halo1R = 44 + 62 * frame.halo1Progress;
  const halo2R = 44 + 78 * frame.halo2Progress;

  const shackleColor = isUnlockMode ? '#10B981' : '#38BDF8';
  const accentColor = isUnlockMode ? '#34D399' : '#0284C7';

  return (
    <div
      className="relative flex items-center justify-center transition-none select-none pointer-events-none"
      style={{
        height: `${Math.round(196 - 88 * frame.lockSettleFraction)}px`,
      }}
    >
      <svg
        viewBox="0 0 220 220"
        className="w-[196px] h-[196px] overflow-visible"
        style={{
          transform: `translateY(${frame.dipOffsetPx.toFixed(2)}px) scale(${(
            frame.lockScale * scaleFactor
          ).toFixed(4)})`,
          opacity: frame.lockAlpha,
        }}
        aria-hidden="true"
      >
        <defs>
          <linearGradient id="appLockBodyGradLight" x1="0%" y1="0%" x2="0%" y2="100%">
            <stop offset="0%" stopColor="#FFFFFF" />
            <stop offset="55%" stopColor="#EFF7FF" />
            <stop offset="100%" stopColor="#D7ECFA" />
          </linearGradient>
          <linearGradient id="appLockShackleGrad" x1="0%" y1="0%" x2="100%" y2="100%">
            <stop offset="0%" stopColor={shackleColor} />
            <stop offset="100%" stopColor={accentColor} />
          </linearGradient>
          <radialGradient id="appLockKeyholeGlow" cx="50%" cy="50%" r="50%">
            <stop offset="0%" stopColor={shackleColor} stopOpacity={0.8 * frame.glowFraction} />
            <stop offset="60%" stopColor={shackleColor} stopOpacity={0.28 * frame.glowFraction} />
            <stop offset="100%" stopColor={shackleColor} stopOpacity="0" />
          </radialGradient>
        </defs>

        {/* Concentric expansion halos */}
        {frame.halo1Alpha > 0.01 && (
          <circle
            cx="110"
            cy="132"
            r={halo1R}
            fill="none"
            stroke={shackleColor}
            strokeWidth="2.6"
            strokeOpacity={frame.halo1Alpha}
          />
        )}
        {frame.halo2Alpha > 0.01 && (
          <circle
            cx="110"
            cy="132"
            r={halo2R}
            fill="none"
            stroke={accentColor}
            strokeWidth="1.8"
            strokeOpacity={frame.halo2Alpha}
          />
        )}

        {/* Inverted-U Shackle (rotates & lifts around left base anchor 86,108; seats cleanly at 0px gap) */}
        <g
          transform={`translate(0, ${liftY.toFixed(2)}) rotate(${angleDeg.toFixed(2)}, 86, 108)`}
        >
          <path
            d="M 86 108 L 86 78 A 24 24 0 0 1 134 78 L 134 108"
            fill="none"
            stroke="url(#appLockShackleGrad)"
            strokeWidth="10"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
          <path
            d="M 89 96 L 89 78 A 21 21 0 0 1 118 59"
            fill="none"
            stroke="#FFFFFF"
            strokeOpacity="0.45"
            strokeWidth="2.5"
            strokeLinecap="round"
          />
        </g>

        {/* Lock Body */}
        <rect
          x="69"
          y="104"
          width="82"
          height="70"
          rx="16"
          fill="url(#appLockBodyGradLight)"
          stroke="#9CD5F6"
          strokeWidth="2"
        />

        {/* Top bevel highlight on lock body */}
        <path
          d="M 83 107 L 137 107"
          stroke="#FFFFFF"
          strokeWidth="2"
          strokeLinecap="round"
          strokeOpacity="0.85"
        />

        {/* Keyhole Glow */}
        {frame.glowFraction > 0.02 && (
          <circle cx="110" cy="138" r="24" fill="url(#appLockKeyholeGlow)" />
        )}

        {/* Vector Keyhole (circle + tapered slot) */}
        <circle cx="110" cy="133" r="6.5" fill={isUnlockMode ? '#047857' : '#0F3D5E'} />
        <path
          d="M 106.5 137 L 113.5 137 L 115.2 153 C 115.3 154.2 114.4 155 113.2 155 L 106.8 155 C 105.6 155 104.7 154.2 104.8 153 Z"
          fill={isUnlockMode ? '#047857' : '#0F3D5E'}
        />
      </svg>
    </div>
  );
};

export const AppLockOverlayModal: React.FC<AppLockOverlayModalProps> = ({
  overlayState,
  onGoToChat,
  onGoHome,
}) => {
  const { lock, mode, unlockReason } = overlayState;
  const isUnlocking = mode === 'unlocking';

  const [remainingMs, setRemainingMs] = useState<number>(() => Math.max(0, lock.lockEndTime - Date.now()));
  const [showEmergencyBox, setShowEmergencyBox] = useState(false);
  const [pinInput, setPinInput] = useState('');
  const [pinError, setPinError] = useState('');
  const hapticFiredRef = useRef(false);

  const [frame, setFrame] = useState<LockFrameState>(() => {
    if (mode === 'active' && lock.introPlayed) {
      return {
        bgAlpha: 0,
        shackleOpenFraction: 0,
        lockScale: 1,
        lockAlpha: 1,
        dipOffsetPx: 0,
        glowFraction: 0.72,
        halo1Progress: 0,
        halo1Alpha: 0,
        halo2Progress: 0,
        halo2Alpha: 0,
        contentReveal: 1,
        lockSettleFraction: 1,
        phaseLabel: '应用限时锁定已生效',
      };
    }
    return {
      bgAlpha: isUnlocking ? 1 : 0,
      shackleOpenFraction: isUnlocking ? 0 : 1,
      lockScale: isUnlocking ? 1 : 0.78,
      lockAlpha: isUnlocking ? 1 : 0,
      dipOffsetPx: 0,
      glowFraction: isUnlocking ? 0.72 : 0,
      halo1Progress: 0,
      halo1Alpha: 0,
      halo2Progress: 0,
      halo2Alpha: 0,
      contentReveal: isUnlocking ? 1 : 0,
      lockSettleFraction: isUnlocking ? 1 : 0,
      phaseLabel: isUnlocking ? '正在验证解锁...' : '正在开启专注防护...',
    };
  });

  // Real countdown synced to lockEndTime
  useEffect(() => {
    const update = () => {
      const rem = Math.max(0, lock.lockEndTime - Date.now());
      setRemainingMs(rem);
      if (rem <= 0 && mode === 'active') {
        void appLockManager.handleLockExpiredOrEarlyUnlock(
          lock.lockId,
          lock.isVisualTest ? '视觉测试预览已自动结束' : '定时锁定时间已到，正在恢复访问...'
        );
      }
    };
    update();
    const timer = setInterval(update, 1000);
    return () => clearInterval(timer);
  }, [lock.lockId, lock.lockEndTime, lock.isVisualTest, mode]);

  // Trigger single short vibration cleanly
  const fireSingleHaptic = () => {
    if (hapticFiredRef.current) return;
    hapticFiredRef.current = true;
    try {
      if (androidPermissionBridgeClient.isNativeAndroid()) {
        void androidPermissionBridgeClient.vibrateDevice(32);
      } else if (typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') {
        navigator.vibrate(32);
      }
    } catch {
      // ignore haptic failure
    }
  };

  // Active Mode Timeline: either ~4000ms first-entry shackle lock animation OR ~250ms quick restore
  useEffect(() => {
    if (mode !== 'active') return;
    hapticFiredRef.current = false;
    let rafId = 0;
    let cancelled = false;

    if (lock.introPlayed) {
      const startTs = performance.now();
      const stepQuick = (now: number) => {
        if (cancelled) return;
        const p = easeOutCubic((now - startTs) / QUICK_RESTORE_DURATION_MS);
        setFrame({
          bgAlpha: p,
          shackleOpenFraction: 0,
          lockScale: 1,
          lockAlpha: 1,
          dipOffsetPx: 0,
          glowFraction: 0.72,
          halo1Progress: 0,
          halo1Alpha: 0,
          halo2Progress: 0,
          halo2Alpha: 0,
          contentReveal: 1,
          lockSettleFraction: 1,
          phaseLabel: '应用限时锁定已生效',
        });
        if (now - startTs < QUICK_RESTORE_DURATION_MS) {
          rafId = requestAnimationFrame(stepQuick);
        }
      };
      rafId = requestAnimationFrame(stepQuick);
      return () => {
        cancelled = true;
        cancelAnimationFrame(rafId);
      };
    }

    const startTs = performance.now();
    const stepIntro = (now: number) => {
      if (cancelled) return;
      const t = now - startTs;

      if (t <= 600) {
        const p = easeOutCubic(t / 600);
        setFrame({
          bgAlpha: p,
          shackleOpenFraction: 1,
          lockScale: 0.78 + 0.22 * p,
          lockAlpha: p,
          dipOffsetPx: 0,
          glowFraction: 0,
          halo1Progress: 0,
          halo1Alpha: 0,
          halo2Progress: 0,
          halo2Alpha: 0,
          contentReveal: 0,
          lockSettleFraction: 0,
          phaseLabel: '正在开启专注防护...',
        });
      } else if (t <= 1800) {
        const p = easeInOutQuad((t - 600) / 1200);
        setFrame({
          bgAlpha: 1,
          shackleOpenFraction: 1 - p,
          lockScale: 1,
          lockAlpha: 1,
          dipOffsetPx: 0,
          glowFraction: 0,
          halo1Progress: 0,
          halo1Alpha: 0,
          halo2Progress: 0,
          halo2Alpha: 0,
          contentReveal: 0,
          lockSettleFraction: 0,
          phaseLabel: '锁扣正在闭合...',
        });
      } else if (t <= 2300) {
        const p = (t - 1800) / 500;
        fireSingleHaptic();
        const scale =
          p < 0.28
            ? 1 - 0.06 * (p / 0.28)
            : 0.94 + 0.06 * overshootInterp((p - 0.28) / 0.72, 2.2);
        const h2 = Math.max(0, (p - 0.18) / 0.82);
        setFrame({
          bgAlpha: 1,
          shackleOpenFraction: 0,
          lockScale: scale,
          lockAlpha: 1,
          dipOffsetPx: 0,
          glowFraction: Math.min(1, p * 1.4),
          halo1Progress: p,
          halo1Alpha: (1 - p) * 0.75,
          halo2Progress: h2,
          halo2Alpha: p > 0.18 ? (1 - h2) * 0.55 : 0,
          contentReveal: 0,
          lockSettleFraction: 0,
          phaseLabel: '锁扣已扣紧',
        });
      } else if (t <= 3000) {
        const p = (t - 2300) / 700;
        setFrame({
          bgAlpha: 1,
          shackleOpenFraction: 0,
          lockScale: 1,
          lockAlpha: 1,
          dipOffsetPx: 0,
          glowFraction: 0.85 + 0.15 * Math.sin(p * Math.PI),
          halo1Progress: 0,
          halo1Alpha: 0,
          halo2Progress: 0,
          halo2Alpha: 0,
          contentReveal: 0,
          lockSettleFraction: 0,
          phaseLabel: '已锁定',
        });
      } else if (t < ANIMATION_DURATION_MS) {
        const p = easeOutCubic((t - 3000) / 1000);
        setFrame({
          bgAlpha: 1,
          shackleOpenFraction: 0,
          lockScale: 1,
          lockAlpha: 1,
          dipOffsetPx: 0,
          glowFraction: 0.72,
          halo1Progress: 0,
          halo1Alpha: 0,
          halo2Progress: 0,
          halo2Alpha: 0,
          contentReveal: p,
          lockSettleFraction: p,
          phaseLabel: '应用限时锁定已生效',
        });
      } else {
        setFrame({
          bgAlpha: 1,
          shackleOpenFraction: 0,
          lockScale: 1,
          lockAlpha: 1,
          dipOffsetPx: 0,
          glowFraction: 0.72,
          halo1Progress: 0,
          halo1Alpha: 0,
          halo2Progress: 0,
          halo2Alpha: 0,
          contentReveal: 1,
          lockSettleFraction: 1,
          phaseLabel: '应用限时锁定已生效',
        });
        // Persist introPlayed ONLY when the full animation completes without cancellation
        if (!lock.isVisualTest) {
          appTimeLimitStore.markLockIntroPlayed(lock.lockId);
        }
        return;
      }

      rafId = requestAnimationFrame(stepIntro);
    };

    rafId = requestAnimationFrame(stepIntro);
    return () => {
      cancelled = true;
      cancelAnimationFrame(rafId);
    };
  }, [lock.lockId, lock.introPlayed, lock.isVisualTest, mode]);

  // Unlock Sequence (~4000ms)
  useEffect(() => {
    if (mode !== 'unlocking') return;
    hapticFiredRef.current = false;
    let rafId = 0;
    let cancelled = false;
    const startTs = performance.now();

    const stepUnlock = (now: number) => {
      if (cancelled) return;
      const t = now - startTs;

      if (t <= 700) {
        const p = easeOutCubic(t / 700);
        setFrame({
          bgAlpha: 1,
          shackleOpenFraction: 0,
          lockScale: 1,
          lockAlpha: 1,
          dipOffsetPx: 0,
          glowFraction: 0.72,
          halo1Progress: 0,
          halo1Alpha: 0,
          halo2Progress: 0,
          halo2Alpha: 0,
          contentReveal: 1 - p,
          lockSettleFraction: 1 - p,
          phaseLabel: '正在验证解锁...',
        });
      } else if (t <= 1800) {
        const p = (t - 700) / 1100;
        const dip = Math.sin(p * Math.PI);
        setFrame({
          bgAlpha: 1,
          shackleOpenFraction: 0,
          lockScale: 1 - 0.04 * dip,
          lockAlpha: 1,
          dipOffsetPx: 4 * dip,
          glowFraction: 0.78,
          halo1Progress: 0,
          halo1Alpha: 0,
          halo2Progress: 0,
          halo2Alpha: 0,
          contentReveal: 0,
          lockSettleFraction: 0,
          phaseLabel: '正在松开机械锁扣...',
        });
      } else if (t <= 2400) {
        const p = (t - 1800) / 600;
        fireSingleHaptic();
        const h2 = Math.max(0, (p - 0.15) / 0.85);
        setFrame({
          bgAlpha: 1,
          shackleOpenFraction: overshootInterp(p, 2.0),
          lockScale: 1,
          lockAlpha: 1,
          dipOffsetPx: 0,
          glowFraction: Math.max(0.2, 1 - 0.6 * p),
          halo1Progress: p,
          halo1Alpha: (1 - p) * 0.8,
          halo2Progress: h2,
          halo2Alpha: p > 0.15 ? (1 - h2) * 0.55 : 0,
          contentReveal: 0,
          lockSettleFraction: 0,
          phaseLabel: '锁扣已弹开',
        });
      } else if (t <= 3200) {
        setFrame({
          bgAlpha: 1,
          shackleOpenFraction: 1,
          lockScale: 1,
          lockAlpha: 1,
          dipOffsetPx: 0,
          glowFraction: 0.2,
          halo1Progress: 0,
          halo1Alpha: 0,
          halo2Progress: 0,
          halo2Alpha: 0,
          contentReveal: 0,
          lockSettleFraction: 0,
          phaseLabel: unlockReason || '锁定已解除',
        });
      } else if (t < ANIMATION_DURATION_MS) {
        const p = easeOutCubic((t - 3200) / 800);
        setFrame({
          bgAlpha: 1 - p,
          shackleOpenFraction: 1,
          lockScale: 1 + 0.05 * p,
          lockAlpha: 1 - p,
          dipOffsetPx: 0,
          glowFraction: 0.15 * (1 - p),
          halo1Progress: 0,
          halo1Alpha: 0,
          halo2Progress: 0,
          halo2Alpha: 0,
          contentReveal: 0,
          lockSettleFraction: 0,
          phaseLabel: '正在恢复使用',
        });
      } else {
        setFrame((prev) => ({
          ...prev,
          bgAlpha: 0,
          lockAlpha: 0,
        }));
        return;
      }

      rafId = requestAnimationFrame(stepUnlock);
    };

    rafId = requestAnimationFrame(stepUnlock);
    return () => {
      cancelled = true;
      cancelAnimationFrame(rafId);
    };
  }, [mode, lock.lockId, unlockReason]);

  const handleEmergencySubmit = () => {
    const expected = (lock.emergencyPin || '').trim();
    if (expected && pinInput.trim() !== expected) {
      setPinError('紧急退出 PIN 不正确');
      return;
    }
    setPinError('');
    void appLockManager.handleLockExpiredOrEarlyUnlock(lock.lockId, '已通过紧急退出解除锁定，正在恢复...');
  };

  return (
    <div
      onClick={(e) => e.stopPropagation()}
      onPointerDown={(e) => e.stopPropagation()}
      style={{ opacity: frame.bgAlpha }}
      className="fixed inset-0 z-[95] flex flex-col justify-between overflow-y-auto px-6 pt-10 pb-8 select-none bg-gradient-to-b from-[#E6F4FF] via-[#F5FAFF] to-white dark:from-[#070B14] dark:via-[#0D1424] dark:to-[#111827] text-[#1E293B] dark:text-zinc-100"
    >
      {/* Top Status & AI Manager Chip */}
      <div className="flex flex-col items-center gap-2 shrink-0">
        <div
          className={`inline-flex items-center gap-2 px-3.5 py-1.5 rounded-full text-xs font-bold border shadow-2xs ${
            isUnlocking
              ? 'bg-emerald-50 text-emerald-700 border-emerald-200 dark:bg-emerald-500/20 dark:text-emerald-300 dark:border-emerald-500/30'
              : 'bg-white text-[#0369A1] border-[#C7E5F8] dark:bg-[#162238] dark:text-sky-300 dark:border-[#2A3D5E]'
          }`}
        >
          {lock.aiAvatar && (
            <img
              src={lock.aiAvatar}
              alt=""
              className="w-4 h-4 rounded-full object-cover shrink-0"
            />
          )}
          <span>{isUnlocking ? '应用锁解除中' : '应用限时锁定中'}</span>
        </div>

        {lock.isVisualTest && (
          <span className="text-[11px] font-medium px-2.5 py-0.5 rounded-full bg-amber-100 text-amber-800 dark:bg-amber-500/20 dark:text-amber-300">
            全屏锁层与动画视觉测试
          </span>
        )}
      </div>

      {/* Center Vector Padlock Hero & Settled Content */}
      <div className="flex-1 flex flex-col items-center justify-center w-full max-w-[380px] mx-auto my-2">
        <VectorPadlockSvg frame={frame} isUnlockMode={isUnlocking} />

        <p
          className={`mt-2 text-xs font-bold tracking-wide text-center ${
            isUnlocking
              ? 'text-emerald-600 dark:text-emerald-300'
              : 'text-[#0284C7] dark:text-sky-300'
          }`}
        >
          {frame.phaseLabel}
        </p>

        {/* Fade-in lock details after shackle settles (~3000-4000ms) or immediately on quick restore */}
        <div
          style={{ opacity: frame.contentReveal }}
          className={`w-full mt-5 space-y-4 text-center ${
            frame.contentReveal < 0.05 ? 'pointer-events-none' : ''
          }`}
        >
          <h2 className="text-[22px] font-extrabold tracking-tight leading-snug text-[#0F172A] dark:text-white">
            {lock.targetAppName} 被 {lock.aiName} 锁定
          </h2>

          <div className="inline-flex items-center justify-center px-5 py-2.5 rounded-2xl bg-[#FEF3C7] dark:bg-amber-500/15 border border-[#FCD34D] dark:border-amber-500/35 text-[#B45309] dark:text-amber-300 font-mono tabular-nums text-[22px] font-extrabold tracking-wider">
            {isUnlocking ? '剩余时间 00:00' : `剩余时间 ${formatMmSs(remainingMs)}`}
          </div>

          <p className="text-[13px] font-semibold text-[#64748B] dark:text-zinc-400">
            管理员：{lock.aiName}
          </p>

          <div className="p-4 rounded-2xl bg-white/95 dark:bg-[#141D2F] border border-[#D9EAF7] dark:border-[#243451] text-[13.5px] leading-relaxed text-[#334155] dark:text-zinc-200 text-left shadow-sm">
            {lock.reason}
          </div>
        </div>
      </div>

      {/* Bottom Action Bar (Only 2 main actions + discreet emergency exit or test unlock) */}
      <div
        style={{ opacity: frame.contentReveal }}
        className={`w-full max-w-[380px] mx-auto space-y-3 shrink-0 ${
          frame.contentReveal < 0.05 ? 'pointer-events-none' : ''
        }`}
      >
        <div className="grid grid-cols-2 gap-3">
          <PressableButton
            onClick={() => {
              if (lock.isVisualTest) {
                void appLockManager.handleLockExpiredOrEarlyUnlock(lock.lockId, '视觉测试已结束');
              } else {
                appLockManager.dismissInAppOverlayWithoutUnlock();
              }
              onGoToChat(lock.aiId);
            }}
            withRipple
            rippleTone="light"
            className="py-3.5 px-4 rounded-2xl bg-[#0EA5E9] hover:bg-[#0284C7] dark:bg-sky-500 dark:hover:bg-sky-400 text-white text-[14px] font-bold flex items-center justify-center gap-2 shadow-sm cursor-pointer"
          >
            <MessageCircle className="w-4 h-4" />
            <span>前往聊天</span>
          </PressableButton>

          <PressableButton
            onClick={() => {
              if (lock.isVisualTest) {
                void appLockManager.handleLockExpiredOrEarlyUnlock(lock.lockId, '视觉测试已结束');
              } else {
                appLockManager.dismissInAppOverlayWithoutUnlock();
              }
              onGoHome();
              if (androidPermissionBridgeClient.isNativeAndroid()) {
                void androidPermissionBridgeClient.goToAndroidHomeScreen();
              }
            }}
            className="py-3.5 px-4 rounded-2xl bg-[#E2E8F0] hover:bg-[#CBD5E1] dark:bg-zinc-800 dark:hover:bg-zinc-700 text-[#334155] dark:text-zinc-200 text-[14px] font-bold flex items-center justify-center gap-2 cursor-pointer"
          >
            <Home className="w-4 h-4" />
            <span>返回主屏幕</span>
          </PressableButton>
        </div>

        {lock.isVisualTest && !isUnlocking && (
          <div className="flex justify-center">
            <button
              onClick={() =>
                void appLockManager.handleLockExpiredOrEarlyUnlock(
                  lock.lockId,
                  '视觉测试：正在演示 4 秒解锁动画...'
                )
              }
              className="inline-flex items-center gap-1.5 text-xs font-bold text-emerald-700 dark:text-emerald-300 underline cursor-pointer"
            >
              <Unlock className="w-3.5 h-3.5" />
              <span>播放解锁动画并结束测试</span>
            </button>
          </div>
        )}

        {!lock.isVisualTest && lock.emergencyExitEnabled && !isUnlocking && (
          <div className="pt-1 text-center">
            {!showEmergencyBox ? (
              <button
                onClick={() => setShowEmergencyBox(true)}
                className="text-xs text-[#94A3B8] hover:text-[#64748B] dark:text-zinc-500 dark:hover:text-zinc-300 underline cursor-pointer"
              >
                紧急情况退出
              </button>
            ) : (
              <div className="p-3 rounded-2xl bg-rose-50 dark:bg-rose-950/35 border border-rose-200 dark:border-rose-500/35 space-y-2 text-left">
                <div className="flex items-center gap-1.5 text-xs font-bold text-rose-700 dark:text-rose-300">
                  <ShieldAlert className="w-4 h-4" />
                  <span>紧急解除本次锁定</span>
                </div>
                {lock.emergencyPin && lock.emergencyPin.trim().length > 0 && (
                  <StableTextInput
                    value={pinInput}
                    onValueChange={setPinInput}
                    placeholder="输入紧急退出 PIN"
                    className="w-full px-3 py-2 rounded-xl bg-white dark:bg-zinc-900 border border-rose-200 dark:border-zinc-700 text-xs"
                  />
                )}
                {pinError && <p className="text-[11px] text-rose-600 font-bold">{pinError}</p>}
                <div className="flex gap-2">
                  <button
                    onClick={handleEmergencySubmit}
                    className="flex-1 py-2 rounded-xl bg-rose-500 hover:bg-rose-600 text-white text-xs font-bold cursor-pointer"
                  >
                    确认紧急解锁
                  </button>
                  <button
                    onClick={() => {
                      setShowEmergencyBox(false);
                      setPinError('');
                    }}
                    className="px-4 py-2 rounded-xl bg-white dark:bg-zinc-800 text-zinc-600 dark:text-zinc-300 text-xs border border-zinc-200 dark:border-zinc-700 cursor-pointer"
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
