import React, { useEffect, useRef, useState } from 'react';
import { androidPermissionBridgeClient } from '../../lib/agent/AndroidPermissionBridgeClient';

interface EmergencyPasscodeKeypadProps {
  pinLength: number;
  visible: boolean;
  onSubmit: (pin: string) => Promise<{ matched: boolean; message?: string }>;
  onCancel: () => void;
  onForgotPassword: () => void;
}

const KEY_ROWS: Array<Array<string>> = [
  ['1', '2', '3'],
  ['4', '5', '6'],
  ['7', '8', '9'],
  ['CANCEL', '0', 'DELETE'],
];

function BackspaceIcon() {
  return (
    <svg viewBox="0 0 24 24" width="24" height="24" fill="none" stroke="#075e97" strokeWidth="1.9" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M21 5H9L3 12L9 19H21Q22 19 22 18V6Q22 5 21 5Z" />
      <path d="M12 9L18 15" />
      <path d="M18 9L12 15" />
    </svg>
  );
}

/**
 * Pure flat 2D blue-and-white numeric keypad matching EmergencyPasscodeKeypadView.java.
 * Zero dark scrims, zero heavy shadows, zero gradients.
 */
export const EmergencyPasscodeKeypad: React.FC<EmergencyPasscodeKeypadProps> = ({
  pinLength,
  visible,
  onSubmit,
  onCancel,
  onForgotPassword,
}) => {
  const safeLen = Math.max(4, Math.min(6, pinLength || 4));
  const [digits, setDigits] = useState('');
  const [phase, setPhase] = useState<'idle' | 'checking' | 'error' | 'success'>('idle');
  const [errorText, setErrorText] = useState('');
  const [showForgot, setShowForgot] = useState(false);
  const [pressedKey, setPressedKey] = useState<string | null>(null);
  const [reboundKey, setReboundKey] = useState<string | null>(null);
  const [lastChangedIndex, setLastChangedIndex] = useState<{ idx: number; action: 'add' | 'del'; seq: number }>({
    idx: -1,
    action: 'add',
    seq: 0,
  });

  const timerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (timerRef.current !== null) window.clearTimeout(timerRef.current);
    };
  }, []);

  useEffect(() => {
    if (!visible) {
      setDigits('');
      setPhase('idle');
      setErrorText('');
      setShowForgot(false);
    }
  }, [visible]);

  const triggerVibrate = () => {
    if (androidPermissionBridgeClient.isNativeAndroid()) {
      void androidPermissionBridgeClient.vibrateDevice(32, { caller: 'user_ui' }).catch(() => {});
    } else if (typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') {
      navigator.vibrate(32);
    }
  };

  const handleRelease = (key: string) => {
    setPressedKey((prev) => (prev === key ? null : prev));
    setReboundKey(key);
    window.setTimeout(() => {
      setReboundKey((prev) => (prev === key ? null : prev));
    }, 110);
  };

  const handlePress = async (code: string) => {
    if (phase === 'checking' || phase === 'success' || phase === 'error') return;

    if (code === 'CANCEL') {
      onCancel();
      return;
    }

    if (code === 'DELETE') {
      if (digits.length === 0) return;
      const idx = digits.length - 1;
      setDigits((prev) => prev.slice(0, -1));
      setLastChangedIndex((s) => ({ idx, action: 'del', seq: s.seq + 1 }));
      return;
    }

    if (digits.length >= safeLen) return;
    if (errorText) setErrorText('');
    const nextIdx = digits.length;
    const next = digits + code;
    setDigits(next);
    setLastChangedIndex((s) => ({ idx: nextIdx, action: 'add', seq: s.seq + 1 }));

    if (next.length === safeLen) {
      setPhase('checking');
      timerRef.current = window.setTimeout(async () => {
        const res = await onSubmit(next);
        if (res.matched) {
          setPhase('success');
        } else {
          setPhase('error');
          setErrorText(res.message || '密码错误，请重新输入');
          setShowForgot(true);
          triggerVibrate();
          timerRef.current = window.setTimeout(() => {
            setDigits('');
            setPhase('idle');
          }, 420);
        }
      }, 90);
    }
  };

  return (
    <div
      className={`ek-wrap ${visible ? 'ek-visible' : 'ek-hidden'}`}
      aria-hidden={!visible}
    >
      <style>{`
        .ek-wrap {
          position: relative;
          width: 100%;
          display: flex;
          flex-direction: column;
          align-items: center;
          padding: 4px 16px max(12px, env(safe-area-inset-bottom));
          transition: transform 380ms cubic-bezier(0.22, 1.15, 0.36, 1), opacity 280ms ease-out;
          will-change: transform, opacity;
        }
        .ek-wrap.ek-visible {
          opacity: 1;
          transform: translateY(0);
          pointer-events: auto;
        }
        .ek-wrap.ek-hidden {
          opacity: 0;
          transform: translateY(32px);
          pointer-events: none;
        }
        .ek-title {
          font-size: 17px;
          font-weight: 600;
          color: #075e97;
          margin-bottom: 14px;
        }
        .ek-dots {
          display: flex;
          align-items: center;
          justify-content: center;
          gap: 16px;
          margin-bottom: 8px;
          min-height: 22px;
        }
        .ek-dot {
          width: 16px;
          height: 16px;
          border-radius: 999px;
          border: 1.8px solid #129adb;
          background: transparent;
          box-sizing: border-box;
          transition: background-color 110ms ease, border-color 110ms ease;
        }
        .ek-dot.filled {
          background: #129adb;
        }
        .ek-dot.error {
          background: #e56b6f;
          border-color: #e56b6f;
        }
        .ek-dot.bounce-add {
          animation: ek-dot-add 180ms cubic-bezier(0.22, 1.35, 0.36, 1);
        }
        .ek-dot.bounce-del {
          animation: ek-dot-del 160ms ease-out;
        }
        .ek-dots.shake {
          animation: ek-shake 350ms linear;
        }
        .ek-dots.pulse {
          animation: ek-pulse 180ms ease-out;
        }
        @keyframes ek-dot-add {
          0% { transform: scale(0.92); }
          50% { transform: scale(1.26); }
          100% { transform: scale(1); }
        }
        @keyframes ek-dot-del {
          0% { transform: scale(1); }
          45% { transform: scale(0.76); }
          100% { transform: scale(1); }
        }
        @keyframes ek-shake {
          0% { transform: translateX(0); }
          14% { transform: translateX(-8px); }
          29% { transform: translateX(8px); }
          43% { transform: translateX(-5px); }
          57% { transform: translateX(5px); }
          71% { transform: translateX(-2px); }
          86% { transform: translateX(2px); }
          100% { transform: translateX(0); }
        }
        @keyframes ek-pulse {
          0% { transform: scale(1); }
          55% { transform: scale(1.18); }
          100% { transform: scale(0.95); }
        }
        .ek-err {
          font-size: 13px;
          color: #e56b6f;
          min-height: 20px;
          line-height: 20px;
        }
        .ek-forgot {
          font-size: 12px;
          color: #129adb;
          background: transparent;
          border: none;
          padding: 2px 10px 6px;
          margin-bottom: 6px;
          cursor: pointer;
          min-height: 26px;
        }
        .ek-grid {
          display: flex;
          flex-direction: column;
          gap: clamp(8px, 1.5dvh, 14px);
          align-items: center;
        }
        .ek-row {
          display: flex;
          gap: 22px;
          justify-content: center;
          opacity: 0;
          transform: translateY(18px);
          transition: opacity 260ms ease-out, transform 300ms cubic-bezier(0.22, 1.2, 0.36, 1);
        }
        .ek-wrap.ek-visible .ek-row {
          opacity: 1;
          transform: translateY(0);
        }
        .ek-key {
          all: unset;
          box-sizing: border-box;
          width: clamp(54px, min(16vw, 8.2dvh), 64px);
          height: clamp(54px, min(16vw, 8.2dvh), 64px);
          border-radius: 999px;
          display: flex;
          align-items: center;
          justify-content: center;
          color: #075e97;
          cursor: pointer;
          user-select: none;
          -webkit-tap-highlight-color: transparent;
          transition: transform 80ms ease-out, background-color 80ms ease-out;
        }
        .ek-key.digit {
          font-size: 24px;
          font-weight: 500;
          background: rgba(164, 222, 255, 0.16);
          border: 1px solid #58bff5;
        }
        .ek-key.util {
          font-size: 15px;
          font-weight: 500;
          background: transparent;
          border: 1px solid transparent;
        }
        .ek-key.pressed.digit {
          background: rgba(124, 213, 255, 0.36);
          transform: scale(0.92);
        }
        .ek-key.pressed.util {
          background: rgba(164, 222, 255, 0.16);
          transform: scale(0.92);
        }
        .ek-key.rebound {
          transform: scale(1.03);
        }
        @media (prefers-reduced-motion: reduce) {
          .ek-wrap, .ek-row, .ek-key, .ek-dot, .ek-dots {
            transition: none !important;
            animation: none !important;
          }
        }
      `}</style>

      <div className="ek-title">请输入紧急解锁密码</div>

      <div
        className={`ek-dots ${phase === 'error' ? 'shake' : ''} ${phase === 'success' ? 'pulse' : ''}`}
        aria-label={`已输入 ${digits.length} / ${safeLen} 位密码`}
      >
        {Array.from({ length: safeLen }).map((_, idx) => {
          const filled = phase === 'error' || phase === 'success' || idx < digits.length;
          const isLast = lastChangedIndex.idx === idx;
          const bounceClass =
            phase === 'idle' && isLast
              ? lastChangedIndex.action === 'add'
                ? 'bounce-add'
                : 'bounce-del'
              : '';
          return (
            <span
              key={`${idx}-${isLast ? lastChangedIndex.seq : 0}`}
              className={`ek-dot ${filled ? 'filled' : ''} ${phase === 'error' ? 'error' : ''} ${bounceClass}`}
            />
          );
        })}
      </div>

      <div className="ek-err" role="alert">{errorText}</div>

      <button
        type="button"
        className="ek-forgot"
        style={{ visibility: showForgot && phase !== 'success' ? 'visible' : 'hidden' }}
        onClick={onForgotPassword}
      >
        忘记密码？
      </button>

      <div className="ek-grid">
        {KEY_ROWS.map((row, rowIdx) => (
          <div
            key={rowIdx}
            className="ek-row"
            style={{ transitionDelay: visible ? `${55 + rowIdx * 35}ms` : '0ms' }}
          >
            {row.map((code) => {
              const isDigit = code.length === 1;
              const isPressed = pressedKey === code;
              const isRebound = reboundKey === code && !isPressed;
              return (
                <button
                  key={code}
                  type="button"
                  aria-label={code === 'CANCEL' ? '取消' : code === 'DELETE' ? '删除' : code}
                  className={`ek-key ${isDigit ? 'digit' : 'util'} ${isPressed ? 'pressed' : ''} ${isRebound ? 'rebound' : ''}`}
                  onPointerDown={() => setPressedKey(code)}
                  onPointerUp={() => handleRelease(code)}
                  onPointerLeave={() => {
                    if (pressedKey === code) setPressedKey(null);
                  }}
                  onPointerCancel={() => setPressedKey(null)}
                  onClick={() => void handlePress(code)}
                >
                  {code === 'CANCEL' ? '取消' : code === 'DELETE' ? <BackspaceIcon /> : code}
                </button>
              );
            })}
          </div>
        ))}
      </div>
    </div>
  );
};
