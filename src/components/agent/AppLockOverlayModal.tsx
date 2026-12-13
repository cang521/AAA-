import React, { useEffect, useRef, useState } from 'react';
import { MessageCircle, Home, ShieldAlert } from 'lucide-react';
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
const TEST_SETTLE_HOLD_MS = 2200;
const TEST_FADEOUT_MS = 300;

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
  shackleLiftFraction: number;
  shackleRotateFraction: number;
  lockScale: number;
  lockAlpha: number;
  glowFraction: number;
  halo1Progress: number;
  halo1Alpha: number;
  halo2Progress: number;
  halo2Alpha: number;
  contentReveal: number;
  overlayAnimAlpha: number;
  overlayAnimScale: number;
  statusText: string;
  statusAlpha: number;
  showAnimOverlay: boolean;
}

const SmallVectorPadlockIcon: React.FC = () => (
  <svg viewBox="0 0 220 220" className="w-4 h-4 shrink-0 overflow-visible" aria-hidden="true">
    <defs>
      <linearGradient id="smallLockRedGrad" x1="0%" y1="0%" x2="0%" y2="100%">
        <stop offset="0%" stopColor="#EF6464" />
        <stop offset="100%" stopColor="#D94F4F" />
      </linearGradient>
    </defs>
    <path
      d="M 86 138 L 86 70 A 24 24 0 0 1 134 70 L 134 112"
      fill="none"
      stroke="url(#smallLockRedGrad)"
      strokeWidth="15"
      strokeLinecap="round"
      strokeLinejoin="round"
    />
    <rect
      x="64"
      y="104"
      width="92"
      height="74"
      rx="18"
      fill="url(#smallLockRedGrad)"
      stroke="#C23F3F"
      strokeWidth="4"
    />
    <circle cx="110" cy="134" r="9" fill="#5C1717" />
    <path d="M 105.5 137 L 114.5 137 L 116.5 158 L 103.5 158 Z" fill="#5C1717" />
  </svg>
);

interface VectorPadlockSvgProps {
  frame: LockFrameState;
  isUnlockMode: boolean;
}

const VectorPadlockSvg: React.FC<VectorPadlockSvgProps> = ({ frame, isUnlockMode }) => {
  const openDeg = -25 * frame.shackleRotateFraction;
  const liftY = -15 * frame.shackleLiftFraction;
  const halo1R = 46 + 56 * frame.halo1Progress;
  const halo2R = 42 + 72 * frame.halo2Progress;

  const lightColor = isUnlockMode ? '#4DAFE8' : '#EF6464';
  const primaryColor = isUnlockMode ? '#45A9E8' : '#E85D5D';
  const deepColor = isUnlockMode ? '#399BD6' : '#D94F4F';
  const strokeColor = isUnlockMode ? '#2A7EB3' : '#C23F3F';
  const keyholeColor = isUnlockMode ? '#113E61' : '#5C1717';
  const glowCoreColor = isUnlockMode ? '#E0F2FE' : '#FFE4E6';

  const bodyGradId = isUnlockMode ? 'appLockBodyGradBlue' : 'appLockBodyGradRed';
  const shackleGradId = isUnlockMode ? 'appLockShackleGradBlue' : 'appLockShackleGradRed';
  const glowGradId = isUnlockMode ? 'appLockGlowBlue' : 'appLockGlowRed';

  return (
    <svg
      viewBox="0 0 220 220"
      className="w-[216px] h-[216px] overflow-visible select-none pointer-events-none"
      aria-hidden="true"
    >
      <defs>
        <linearGradient id={bodyGradId} x1="0%" y1="0%" x2="0%" y2="100%">
          <stop offset="0%" stopColor={lightColor} />
          <stop offset="100%" stopColor={deepColor} />
        </linearGradient>
        <linearGradient id={shackleGradId} x1="0%" y1="0%" x2="100%" y2="100%">
          <stop offset="0%" stopColor={lightColor} />
          <stop offset="100%" stopColor={deepColor} />
        </linearGradient>
        <radialGradient id={glowGradId} cx="50%" cy="50%" r="50%">
          <stop offset="0%" stopColor={glowCoreColor} stopOpacity={0.9 * frame.glowFraction} />
          <stop offset="55%" stopColor={lightColor} stopOpacity={0.45 * frame.glowFraction} />
          <stop offset="100%" stopColor={lightColor} stopOpacity="0" />
        </radialGradient>
      </defs>

      {/* Concentric halo rings */}
      {frame.halo1Alpha > 0.01 && frame.lockAlpha > 0.01 && (
        <circle
          cx="110"
          cy="138"
          r={halo1R}
          fill="none"
          stroke={lightColor}
          strokeWidth={Math.max(1.8, 3.2 * (1 - frame.halo1Progress * 0.45))}
          strokeOpacity={frame.halo1Alpha * frame.lockAlpha}
        />
      )}
      {frame.halo2Alpha > 0.01 && frame.lockAlpha > 0.01 && (
        <circle
          cx="110"
          cy="138"
          r={halo2R}
          fill="none"
          stroke={primaryColor}
          strokeWidth={Math.max(1.4, 2.2 * (1 - frame.halo2Progress * 0.45))}
          strokeOpacity={frame.halo2Alpha * frame.lockAlpha}
        />
      )}

      {/* Padlock assembly scaled cleanly around center (110, 124) */}
      <g
        transform={`translate(110, 124) scale(${frame.lockScale.toFixed(4)}) translate(-110, -124)`}
        opacity={frame.lockAlpha}
      >
        {/* Inverted-U Shackle pivoted at top-left slot (86, 104); drawn behind bodyTop */}
        <g transform={`rotate(${openDeg.toFixed(2)}, 86, 104) translate(0, ${liftY.toFixed(2)})`}>
          <path
            d="M 86 138 L 86 70 A 24 24 0 0 1 134 70 L 134 112"
            fill="none"
            stroke={`url(#${shackleGradId})`}
            strokeWidth="11"
            strokeLinecap="round"
            strokeLinejoin="round"
          />
          <path
            d="M 86 112 L 86 70 A 24 24 0 0 1 118 47.5"
            fill="none"
            stroke="#FFFFFF"
            strokeOpacity="0.42"
            strokeWidth="2.8"
            strokeLinecap="round"
          />
        </g>

        {/* Soft Drop Shadow */}
        <rect
          x="65"
          y="108"
          width="90"
          height="74"
          rx="16"
          fill={deepColor}
          opacity="0.18"
        />

        {/* Unified Lock Body (width 92 > height 74) */}
        <rect
          x="64"
          y="104"
          width="92"
          height="74"
          rx="16"
          fill={`url(#${bodyGradId})`}
          stroke={strokeColor}
          strokeWidth="1.8"
        />

        {/* Top Inner Bevel Highlight */}
        <path
          d="M 80 106.5 L 140 106.5"
          stroke="#FFFFFF"
          strokeWidth="2"
          strokeLinecap="round"
          strokeOpacity="0.38"
        />

        {/* Machined Top Slot Collars */}
        <rect x="79.5" y="104.2" width="13" height="3.4" rx="1.7" fill={strokeColor} opacity="0.6" />
        <rect x="127.5" y="104.2" width="13" height="3.4" rx="1.7" fill={strokeColor} opacity="0.6" />

        {/* Keyhole Glow */}
        {frame.glowFraction > 0.02 && (
          <circle cx="110" cy="140" r="24" fill={`url(#${glowGradId})`} />
        )}

        {/* Vector Keyhole */}
        <circle
          cx="110"
          cy="134"
          r="8"
          fill={frame.glowFraction > 0.55 ? glowCoreColor : keyholeColor}
        />
        <path
          d="M 105.8 137 L 114.2 137 L 116.2 156.5 C 116.3 157.4 115.5 158 114.5 158 L 105.5 158 C 104.5 158 103.7 157.4 103.8 156.5 Z"
          fill={frame.glowFraction > 0.55 ? glowCoreColor : keyholeColor}
        />
      </g>
    </svg>
  );
};

export const AppLockOverlayModal: React.FC<AppLockOverlayModalProps> = ({
  overlayState,
  onGoToChat,
  onGoHome,
}) => {
  const { lock, mode } = overlayState;
  const isUnlocking = mode === 'unlocking';

  const [remainingMs, setRemainingMs] = useState<number>(() => Math.max(0, lock.lockEndTime - Date.now()));
  const [showEmergencyBox, setShowEmergencyBox] = useState(false);
  const [pinInput, setPinInput] = useState('');
  const [pinError, setPinError] = useState('');
  const hapticFiredRef = useRef(false);
  const completedIntroLockIdRef = useRef<string | null>(null);

  const [frame, setFrame] = useState<LockFrameState>(() => {
    if (mode === 'active' && lock.introPlayed) {
      return {
        bgAlpha: 0,
        shackleLiftFraction: 0,
        shackleRotateFraction: 0,
        lockScale: 1,
        lockAlpha: 1,
        glowFraction: 0.25,
        halo1Progress: 0,
        halo1Alpha: 0,
        halo2Progress: 0,
        halo2Alpha: 0,
        contentReveal: 1,
        overlayAnimAlpha: 0,
        overlayAnimScale: 0.66,
        statusText: '',
        statusAlpha: 0,
        showAnimOverlay: false,
      };
    }
    return {
      bgAlpha: isUnlocking ? 1 : 0,
      shackleLiftFraction: isUnlocking ? 0 : 1,
      shackleRotateFraction: isUnlocking ? 0 : 1,
      lockScale: isUnlocking ? 0.9 : 0.84,
      lockAlpha: 0,
      glowFraction: isUnlocking ? 0.2 : 0,
      halo1Progress: 0,
      halo1Alpha: 0,
      halo2Progress: 0,
      halo2Alpha: 0,
      contentReveal: isUnlocking ? 1 : 0,
      overlayAnimAlpha: 1,
      overlayAnimScale: 1,
      statusText: '',
      statusAlpha: 0,
      showAnimOverlay: true,
    };
  });

  // Real countdown synced to lockEndTime
  useEffect(() => {
    const update = () => {
      const rem = Math.max(0, lock.lockEndTime - Date.now());
      setRemainingMs(rem);
      if (rem <= 0 && mode === 'active' && !lock.isVisualTest) {
        void appLockManager.handleLockExpiredOrEarlyUnlock(lock.lockId, '');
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
        void androidPermissionBridgeClient.vibrateDevice(28, { caller: 'user_ui' });
      } else if (typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') {
        navigator.vibrate(28);
      }
    } catch {
      // ignore haptic failure
    }
  };

  // Active Mode Timeline: ~4000ms lock intro OR ~250ms quick restore
  useEffect(() => {
    if (mode !== 'active') return;
    hapticFiredRef.current = false;
    let rafId = 0;
    let testAutoTimer: ReturnType<typeof setTimeout> | null = null;
    let cancelled = false;

    const alreadySettled = lock.introPlayed || completedIntroLockIdRef.current === lock.lockId;
    if (alreadySettled) {
      const startTs = performance.now();
      const stepQuick = (now: number) => {
        if (cancelled) return;
        const p = easeOutCubic((now - startTs) / QUICK_RESTORE_DURATION_MS);
        setFrame({
          bgAlpha: p,
          shackleLiftFraction: 0,
          shackleRotateFraction: 0,
          lockScale: 1,
          lockAlpha: 1,
          glowFraction: 0.25,
          halo1Progress: 0,
          halo1Alpha: 0,
          halo2Progress: 0,
          halo2Alpha: 0,
          contentReveal: 1,
          overlayAnimAlpha: 0,
          overlayAnimScale: 0.66,
          statusText: '',
          statusAlpha: 0,
          showAnimOverlay: false,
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
        // 0-600ms: Padlock fades in & scales gently to normal size with shackle open (red)
        const p = easeOutCubic(t / 600);
        const bgP = easeOutCubic(Math.min(1, t / 360));
        setFrame({
          bgAlpha: bgP,
          shackleLiftFraction: 1,
          shackleRotateFraction: 1,
          lockScale: 0.84 + 0.16 * p,
          lockAlpha: p,
          glowFraction: 0,
          halo1Progress: 0,
          halo1Alpha: 0,
          halo2Progress: 0,
          halo2Alpha: 0,
          contentReveal: 0,
          overlayAnimAlpha: 1,
          overlayAnimScale: 1,
          statusText: '',
          statusAlpha: 0,
          showAnimOverlay: true,
        });
      } else if (t <= 1800) {
        // 600-1800ms: Open shackle swings smoothly toward lock body & lowers to align with slots
        const p = easeInOutQuad((t - 600) / 1200);
        setFrame({
          bgAlpha: 1,
          shackleLiftFraction: 1 - 0.45 * p,
          shackleRotateFraction: 1 - p,
          lockScale: 1,
          lockAlpha: 1,
          glowFraction: 0,
          halo1Progress: 0,
          halo1Alpha: 0,
          halo2Progress: 0,
          halo2Alpha: 0,
          contentReveal: 0,
          overlayAnimAlpha: 1,
          overlayAnimScale: 1,
          statusText: '',
          statusAlpha: 0,
          showAnimOverlay: true,
        });
      } else if (t <= 2300) {
        // 1800-2300ms: Shackle snaps into slots + subtle compression/rebound + single short haptic
        const p = (t - 1800) / 500;
        const seatP = Math.min(1, p / 0.3);
        fireSingleHaptic();
        const scale =
          p < 0.32
            ? 1 - 0.055 * (p / 0.32)
            : 0.945 + 0.055 * overshootInterp((p - 0.32) / 0.68, 2.1);
        setFrame({
          bgAlpha: 1,
          shackleLiftFraction: 0.55 * (1 - easeOutCubic(seatP)),
          shackleRotateFraction: 0,
          lockScale: scale,
          lockAlpha: 1,
          glowFraction: Math.min(0.65, p * 0.9),
          halo1Progress: 0,
          halo1Alpha: 0,
          halo2Progress: 0,
          halo2Alpha: 0,
          contentReveal: 0,
          overlayAnimAlpha: 1,
          overlayAnimScale: 1,
          statusText: '',
          statusAlpha: 0,
          showAnimOverlay: true,
        });
      } else if (t <= 3200) {
        // 2300-3200ms: Red ripple/halo + keyhole lights up + red text "已上锁"
        const p = (t - 2300) / 900;
        const h2 = Math.max(0, (p - 0.22) / 0.78);
        setFrame({
          bgAlpha: 1,
          shackleLiftFraction: 0,
          shackleRotateFraction: 0,
          lockScale: 1,
          lockAlpha: 1,
          glowFraction: 0.65 + 0.35 * Math.sin(p * Math.PI),
          halo1Progress: p,
          halo1Alpha: (1 - p) * 0.72,
          halo2Progress: h2,
          halo2Alpha: p > 0.22 ? (1 - h2) * 0.48 : 0,
          contentReveal: 0,
          overlayAnimAlpha: 1,
          overlayAnimScale: 1,
          statusText: '已上锁',
          statusAlpha: Math.min(1, p * 2.8),
          showAnimOverlay: true,
        });
      } else if (t < ANIMATION_DURATION_MS) {
        // 3200-4000ms: Large central lock shrinks/fades while real lock screen content reveals
        const p = easeOutCubic((t - 3200) / 800);
        setFrame({
          bgAlpha: 1,
          shackleLiftFraction: 0,
          shackleRotateFraction: 0,
          lockScale: 1,
          lockAlpha: 1,
          glowFraction: 0.55 * (1 - p),
          halo1Progress: 0,
          halo1Alpha: 0,
          halo2Progress: 0,
          halo2Alpha: 0,
          contentReveal: p,
          overlayAnimAlpha: 1 - p,
          overlayAnimScale: 1 - 0.34 * p,
          statusText: '已上锁',
          statusAlpha: 1 - p,
          showAnimOverlay: true,
        });
      } else {
        completedIntroLockIdRef.current = lock.lockId;
        setFrame({
          bgAlpha: 1,
          shackleLiftFraction: 0,
          shackleRotateFraction: 0,
          lockScale: 1,
          lockAlpha: 1,
          glowFraction: 0.25,
          halo1Progress: 0,
          halo1Alpha: 0,
          halo2Progress: 0,
          halo2Alpha: 0,
          contentReveal: 1,
          overlayAnimAlpha: 0,
          overlayAnimScale: 0.66,
          statusText: '已上锁',
          statusAlpha: 0,
          showAnimOverlay: false,
        });
        if (!lock.isVisualTest) {
          appTimeLimitStore.markLockIntroPlayed(lock.lockId);
        } else {
          // Auto-exit preview after showing the settled real lock screen briefly
          testAutoTimer = setTimeout(() => {
            if (cancelled) return;
            const fadeStart = performance.now();
            const stepExit = (nowExit: number) => {
              if (cancelled) return;
              const fp = easeOutCubic((nowExit - fadeStart) / TEST_FADEOUT_MS);
              setFrame((prev) => ({ ...prev, bgAlpha: 1 - fp }));
              if (nowExit - fadeStart < TEST_FADEOUT_MS) {
                rafId = requestAnimationFrame(stepExit);
              } else {
                appLockManager.dismissVisualTestLock(lock.lockId);
              }
            };
            rafId = requestAnimationFrame(stepExit);
          }, TEST_SETTLE_HOLD_MS);
        }
        return;
      }

      rafId = requestAnimationFrame(stepIntro);
    };

    rafId = requestAnimationFrame(stepIntro);
    return () => {
      cancelled = true;
      cancelAnimationFrame(rafId);
      if (testAutoTimer) clearTimeout(testAutoTimer);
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

      if (t <= 600) {
        // 0-600ms: Complete CLOSED blue padlock appears in center while lock screen details fade out
        const p = easeOutCubic(t / 600);
        const contentFade = 1 - easeOutCubic(Math.min(1, t / 480));
        setFrame({
          bgAlpha: 1,
          shackleLiftFraction: 0,
          shackleRotateFraction: 0,
          lockScale: 0.9 + 0.1 * p,
          lockAlpha: p,
          glowFraction: 0.2,
          halo1Progress: 0,
          halo1Alpha: 0,
          halo2Progress: 0,
          halo2Alpha: 0,
          contentReveal: contentFade,
          overlayAnimAlpha: 1,
          overlayAnimScale: 1,
          statusText: '',
          statusAlpha: 0,
          showAnimOverlay: true,
        });
      } else if (t <= 1700) {
        // 600-1700ms: Shackle pops slightly up first (600-950ms), then rotates smoothly outward (950-1700ms)
        const liftFrac =
          t <= 950 ? easeOutCubic((t - 600) / 350) : 1;
        const rotFrac =
          t <= 950 ? 0 : overshootInterp(easeInOutQuad((t - 950) / 750), 1.6);
        setFrame({
          bgAlpha: 1,
          shackleLiftFraction: liftFrac,
          shackleRotateFraction: rotFrac,
          lockScale: 1,
          lockAlpha: 1,
          glowFraction: 0.25,
          halo1Progress: 0,
          halo1Alpha: 0,
          halo2Progress: 0,
          halo2Alpha: 0,
          contentReveal: 0,
          overlayAnimAlpha: 1,
          overlayAnimScale: 1,
          statusText: '',
          statusAlpha: 0,
          showAnimOverlay: true,
        });
      } else if (t <= 2400) {
        // 1700-2400ms: Blue glow spreads from keyhole + single short haptic + blue text "已解锁"
        const p = (t - 1700) / 700;
        fireSingleHaptic();
        const h2 = Math.max(0, (p - 0.18) / 0.82);
        setFrame({
          bgAlpha: 1,
          shackleLiftFraction: 1,
          shackleRotateFraction: 1,
          lockScale: 1,
          lockAlpha: 1,
          glowFraction: 0.35 + 0.65 * Math.sin(Math.min(1, p) * Math.PI * 0.75),
          halo1Progress: p,
          halo1Alpha: (1 - p) * 0.78,
          halo2Progress: h2,
          halo2Alpha: p > 0.18 ? (1 - h2) * 0.52 : 0,
          contentReveal: 0,
          overlayAnimAlpha: 1,
          overlayAnimScale: 1,
          statusText: '已解锁',
          statusAlpha: Math.min(1, p * 3),
          showAnimOverlay: true,
        });
      } else if (t <= 3400) {
        // 2400-3400ms: Open padlock & lock overlay fade out smoothly together
        const p = easeOutCubic((t - 2400) / 1000);
        setFrame({
          bgAlpha: 1 - p,
          shackleLiftFraction: 1,
          shackleRotateFraction: 1,
          lockScale: 1 + 0.04 * p,
          lockAlpha: 1 - p,
          glowFraction: 0.5 * (1 - p),
          halo1Progress: 0,
          halo1Alpha: 0,
          halo2Progress: 0,
          halo2Alpha: 0,
          contentReveal: 0,
          overlayAnimAlpha: 1 - p,
          overlayAnimScale: 1,
          statusText: '已解锁',
          statusAlpha: 1 - p,
          showAnimOverlay: true,
        });
      } else {
        // 3400-4000ms: Completely vanished cleanly before removal
        setFrame({
          bgAlpha: 0,
          shackleLiftFraction: 1,
          shackleRotateFraction: 1,
          lockScale: 1.04,
          lockAlpha: 0,
          glowFraction: 0,
          halo1Progress: 0,
          halo1Alpha: 0,
          halo2Progress: 0,
          halo2Alpha: 0,
          contentReveal: 0,
          overlayAnimAlpha: 0,
          overlayAnimScale: 1,
          statusText: '已解锁',
          statusAlpha: 0,
          showAnimOverlay: false,
        });
        return;
      }

      rafId = requestAnimationFrame(stepUnlock);
    };

    rafId = requestAnimationFrame(stepUnlock);
    return () => {
      cancelled = true;
      cancelAnimationFrame(rafId);
    };
  }, [mode, lock.lockId]);

  const handleEmergencySubmit = () => {
    const expected = (lock.emergencyPin || '').trim();
    if (expected && pinInput.trim() !== expected) {
      setPinError('紧急退出 PIN 不正确');
      return;
    }
    setPinError('');
    void appLockManager.handleLockExpiredOrEarlyUnlock(lock.lockId, '');
  };

  return (
    <div
      onClick={(e) => e.stopPropagation()}
      onPointerDown={(e) => e.stopPropagation()}
      style={{ opacity: frame.bgAlpha }}
      className="fixed inset-0 z-[95] select-none bg-gradient-to-b from-[#F4F7FB] via-[#F9FBFD] to-white dark:from-[#0B1120] dark:via-[#0F172A] dark:to-[#111827] text-[#1E293B] dark:text-zinc-100"
    >
      {/* Layer 1: Real Full-Screen Lock Content */}
      <div
        style={{ opacity: frame.contentReveal }}
        className={`w-full h-full flex flex-col justify-between overflow-y-auto px-6 pt-10 pb-8 ${
          frame.contentReveal < 0.05 ? 'pointer-events-none' : ''
        }`}
      >
        {/* Top Status Pill: Small Red Vector Padlock + "已上锁" */}
        <div className="flex flex-col items-center shrink-0">
          <div className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-full text-xs font-bold border shadow-2xs bg-[#FFF5F5] text-[#D94F4F] border-[#F5C2C2] dark:bg-[#241216] dark:text-[#EF6464] dark:border-[#5C262A]">
            <SmallVectorPadlockIcon />
            <span>已上锁</span>
          </div>
        </div>

        {/* Center Balanced Lock Details */}
        <div className="flex-1 flex flex-col items-center justify-center w-full max-w-[380px] mx-auto my-4 text-center space-y-4">
          <h2 className="text-[22px] font-extrabold tracking-tight leading-snug text-[#0F172A] dark:text-white">
            {lock.targetAppName} 被 {lock.aiName} 锁定
          </h2>

          <div className="inline-flex items-center justify-center px-5 py-2.5 rounded-2xl bg-[#FEF3C7] dark:bg-amber-500/15 border border-[#FCD34D] dark:border-amber-500/35 text-[#B45309] dark:text-amber-300 font-mono tabular-nums text-[22px] font-extrabold tracking-wider">
            {isUnlocking ? '剩余时间 00:00' : `剩余时间 ${formatMmSs(remainingMs)}`}
          </div>

          <div className="inline-flex items-center justify-center gap-2 text-[13.5px] font-bold text-[#475569] dark:text-zinc-300">
            {lock.aiAvatar && (
              <img
                src={lock.aiAvatar}
                alt=""
                className="w-5 h-5 rounded-full object-cover shrink-0"
              />
            )}
            <span>管理员：{lock.aiName}</span>
          </div>

          <div className="w-full p-4 rounded-2xl bg-white dark:bg-[#141E33] border border-[#DCE6F2] dark:border-[#233252] text-[14px] leading-relaxed text-[#334155] dark:text-zinc-200 text-left shadow-sm">
            {lock.reason}
          </div>
        </div>

        {/* Bottom Action Bar */}
        <div className="w-full max-w-[380px] mx-auto space-y-3 shrink-0">
          <div className="grid grid-cols-2 gap-3">
            <PressableButton
              onClick={() => {
                if (lock.isVisualTest) {
                  appLockManager.dismissVisualTestLock(lock.lockId);
                } else {
                  appLockManager.dismissInAppOverlayWithoutUnlock();
                }
                onGoToChat(lock.aiId);
              }}
              withRipple
              rippleTone="light"
              className="py-3.5 px-4 rounded-2xl bg-[#399BD6] hover:bg-[#2A87C2] dark:bg-[#2563EB] dark:hover:bg-[#1D4ED8] text-white text-[14px] font-bold flex items-center justify-center gap-2 shadow-sm cursor-pointer"
            >
              <MessageCircle className="w-4 h-4" />
              <span>前往聊天</span>
            </PressableButton>

            <PressableButton
              onClick={() => {
                if (lock.isVisualTest) {
                  appLockManager.dismissVisualTestLock(lock.lockId);
                  return;
                }
                appLockManager.dismissInAppOverlayWithoutUnlock();
                onGoHome();
                if (androidPermissionBridgeClient.isNativeAndroid()) {
                  void androidPermissionBridgeClient.goToAndroidHomeScreen({ caller: 'user_ui' });
                }
              }}
              className="py-3.5 px-4 rounded-2xl bg-white hover:bg-[#F1F5F9] border border-[#CBD5E1] dark:border-[#334155] dark:bg-[#1E293B] dark:hover:bg-zinc-700 text-[#334155] dark:text-zinc-200 text-[14px] font-bold flex items-center justify-center gap-2 cursor-pointer"
            >
              <Home className="w-4 h-4" />
              <span>返回主屏幕</span>
            </PressableButton>
          </div>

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
                <div className="p-3 rounded-2xl bg-[#FFF5F5] dark:bg-rose-950/35 border border-[#F5C2C2] dark:border-rose-500/35 space-y-2 text-left">
                  <div className="flex items-center gap-1.5 text-xs font-bold text-[#D94F4F] dark:text-[#EF6464]">
                    <ShieldAlert className="w-4 h-4" />
                    <span>紧急解除本次锁定</span>
                  </div>
                  {lock.emergencyPin && lock.emergencyPin.trim().length > 0 && (
                    <StableTextInput
                      value={pinInput}
                      onValueChange={setPinInput}
                      placeholder="输入紧急退出 PIN"
                      className="w-full px-3 py-2 rounded-xl bg-white dark:bg-zinc-900 border border-[#F5C2C2] dark:border-zinc-700 text-xs"
                    />
                  )}
                  {pinError && <p className="text-[11px] text-[#D94F4F] font-bold">{pinError}</p>}
                  <div className="flex gap-2">
                    <button
                      onClick={handleEmergencySubmit}
                      className="flex-1 py-2 rounded-xl bg-[#E85D5D] hover:bg-[#D94F4F] text-white text-xs font-bold cursor-pointer"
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

      {/* Layer 2: Centered Vector Animation Overlay */}
      {frame.showAnimOverlay && (
        <div
          style={{
            opacity: frame.overlayAnimAlpha,
            transform: `scale(${frame.overlayAnimScale.toFixed(4)})`,
          }}
          className="fixed inset-0 flex flex-col items-center justify-center pointer-events-none"
        >
          <VectorPadlockSvg frame={frame} isUnlockMode={isUnlocking} />
          <p
            style={{ opacity: frame.statusAlpha }}
            className={`mt-2.5 text-[19px] font-extrabold tracking-wide text-center min-h-[28px] ${
              isUnlocking
                ? 'text-[#399BD6] dark:text-[#4DAFE8]'
                : 'text-[#D94F4F] dark:text-[#EF6464]'
            }`}
          >
            {frame.statusText}
          </p>
        </div>
      )}
    </div>
  );
};
