import React, { useEffect, useRef, useState } from 'react';
import { MessageCircle, Home, LockOpen } from 'lucide-react';
import { appLockManager, BreakPreviewState } from '../../lib/agent/AppLockManager';
import { androidPermissionBridgeClient } from '../../lib/agent/AndroidPermissionBridgeClient';
import {
  getEmergencyPasscodeStatus,
  recoverEmergencyPasscodeWithDeviceAuth,
  verifyEmergencyPasscode,
} from '../../lib/agent/emergencyPasscode';
import { EmergencyPasscodeKeypad } from './EmergencyPasscodeKeypad';

interface SceneBreakPreviewProps {
  previewState: BreakPreviewState;
  onGoToChat: (aiId: string) => void;
  onGoHome: () => void;
}

const DURATION = 1280;
const cloud = 'M0 55 Q1 39 22 38 Q26 21 46 26 C48 -20 112 -21 121 19 Q156 10 162 35 C209 27 210 88 136 72 Q123 84 107 76 Q77 89 58 73 Q14 88 0 55Z';

function Orbit({ front, angle }: { front: boolean; angle: number }) {
  const v = (Math.sin(angle) >= 0) === front ? angle : angle + Math.PI;
  return <g transform="translate(427 348) rotate(-19)">
    <path d={front ? 'M380 0A380 145 0 0 1 -380 0' : 'M380 0A380 145 0 0 0 -380 0'}
      fill="none" stroke="#58bff5" strokeWidth="2"/>
    <path transform={`translate(${380*Math.cos(v)} ${145*Math.sin(v)}) rotate(${19+9*Math.sin(2*v)}) scale(${1+.1*Math.sin(v)})`}
      d="M0 -29L10 -10 31 -6 16 9 19 30 0 20 -20 30 -16 9 -31 -6 -10 -10Z"
      stroke="#109ad9" strokeWidth="5" fill="#7cd5ff"/>
  </g>;
}

// Match the native Canvas timeline. The sphere occludes only the rear half of the orbit.
function LockArt({ ms, open }: { ms: number; open: boolean }) {
  const p = ms / DURATION;
  const angle = -.46 + Math.PI * p*p*(3-2*p);
  const hit = open ? 10 : 12;
  const t = ms/40, j = t-hit, u = t/hit;
  const spring = j<=0 || j>=20 ? 0 : Math.sin(Math.PI*j/5)*Math.exp(-j*.14)*(1-j/20);
  const a = j<0 ? u*u*(open ? 2-u : 1) : 1+(open ? .16 : .11)*spring;
  const q = (open ? -.056 : .085)*spring;
  return <svg viewBox="0 -55 854 739" aria-hidden="true" strokeLinejoin="round" strokeLinecap="round"
    style={{width:'min(94%, 41dvh, 390px)',flexShrink:0,pointerEvents:'none'}}>
    <Orbit front={false} angle={angle}/>
    <circle cx="427" cy="348" r="285" fill="#d5f1ff"/>
    <g fill="white" stroke="#129adb" strokeWidth="4">
      <g transform="translate(60 136)"><path d={cloud} className="break-cloud"/></g>
      <g transform="translate(594 485)"><path d={cloud} className="break-cloud" style={{animationDelay:'-2.44s'}}/></g>
    </g>
    <Orbit front angle={angle}/>
    <g transform={`translate(427 ${458+85*q}) scale(${1+.85*q} ${1-q}) translate(-427 -458)`}>
      <g fill="white" stroke="#086fad" strokeWidth="5">
        <path transform={`translate(0 ${-82*(open?a:1-a)})`} d="M299 440V234A128 128 0 0 1 555 234V314H505V234A78 78 0 0 0 349 234V440Z"/>
        <rect x="238" y="303" width="378" height="310" rx="68"/>
        <rect x="263" y="328" width="328" height="260" rx="43" stroke="#54c3ff" strokeWidth="3" strokeDasharray="11 11"/>
      </g>
      <path d="M412 455a27 27 0 1 1 30 0L449 495Q450 505 440 505H414Q404 505 405 495Z" fill="#076cad"/>
      <g fill="#65ceff" stroke="#0698dd" strokeWidth="3">
        {[[311,362],[311,542],[543,362],[543,542]].map(([x,y])=>
          <path key={x+'-'+y} transform={`translate(${x} ${y})`} d="M0 -22L6 -6 22 0 6 6 0 22 -6 6 -22 0 -6 -6Z"/>)}
        {[-52,0,52].map(r=><path key={r} transform={`translate(427 580) rotate(${r})`} d="M0 -5Q-17 -40 0 -40Q17 -40 0 -5Z"/>)}
      </g>
    </g>
  </svg>;
}

export const SceneBreakPreview: React.FC<SceneBreakPreviewProps> = props =>
  <BreakPage key={props.previewState.lock.lockId+props.previewState.mode} {...props}/>;

function BreakPage({previewState:{lock,mode},onGoHome,onGoToChat}: SceneBreakPreviewProps) {
  const open = mode === 'unlocking';
  const timed = lock.timedTest && !open;
  const [ms,setMs] = useState(0);
  const [seconds,setSeconds] = useState(() => Math.max(0,Math.ceil((lock.lockEndTime-Date.now())/1000)));
  const [keypadOpen, setKeypadOpen] = useState(false);
  const [passcodeLength, setPasscodeLength] = useState(4);
  const [unlockPending, setUnlockPending] = useState(false);
  const [recoveryNotice, setRecoveryNotice] = useState('');
  const [showWebResetConfirm, setShowWebResetConfirm] = useState(false);
  const [lockShiftY, setLockShiftY] = useState(0);

  const unlockTimerRef = useRef<number | null>(null);
  const headerRef = useRef<HTMLElement | null>(null);
  const lockStageRef = useRef<HTMLDivElement | null>(null);
  const dismiss = () => appLockManager.dismissVisualTestLock(lock.lockId);

  useEffect(() => {
    return () => {
      if (unlockTimerRef.current !== null) window.clearTimeout(unlockTimerRef.current);
    };
  }, []);

  useEffect(()=>{
    const start = performance.now();
    let frame = 0, tapped = false;
    const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    const draw = (now:number) => {
      const elapsed = reduced ? DURATION : Math.min(DURATION,Math.max(0,now-start));
      setMs(elapsed);
      if (!tapped && elapsed >= (open ? 400 : 480)) {
        tapped = true;
        if (androidPermissionBridgeClient.isNativeAndroid()) {
          void androidPermissionBridgeClient.vibrateDevice(28,{caller:'user_ui'}).catch(()=>{});
        } else navigator.vibrate?.(28);
      }
      if (elapsed < DURATION) frame=requestAnimationFrame(draw);
    };
    frame=requestAnimationFrame(draw);
    const timeout = timed ? undefined : setTimeout(dismiss,DURATION+360);
    return ()=>{ cancelAnimationFrame(frame); clearTimeout(timeout); };
  },[lock.lockId,open,timed]);

  useEffect(()=>{
    if (!timed) return;
    const tick = () => {
      const left = Math.max(0,Math.ceil((lock.lockEndTime-Date.now())/1000));
      setSeconds(left);
      if (!left) {
        setKeypadOpen(false);
        setShowWebResetConfirm(false);
        appLockManager.finishTimedPreview(lock.lockId);
      }
    };
    tick();
    const timer=setInterval(tick,250);
    return ()=>clearInterval(timer);
  },[timed,lock.lockId,lock.lockEndTime]);

  const handleEmergencyUnlockClick = async () => {
    const status = await getEmergencyPasscodeStatus();
    if (!status.enabled) {
      dismiss();
      return;
    }
    const stageEl = lockStageRef.current;
    const headerEl = headerRef.current;
    if (stageEl && headerEl) {
      const stageRect = stageEl.getBoundingClientRect();
      const headerRect = headerEl.getBoundingClientRect();
      const scaledH = stageRect.height * 0.72;
      const currentCenter = stageRect.top + stageRect.height / 2;
      const targetCenter = headerRect.bottom + 10 + scaledH / 2;
      setLockShiftY(targetCenter - currentCenter);
    } else {
      setLockShiftY(-64);
    }
    setPasscodeLength(status.length);
    setRecoveryNotice('');
    setKeypadOpen(true);
  };

  const triggerRestoreThenRealUnlock = () => {
    if (unlockPending) return;
    setUnlockPending(true);
    setKeypadOpen(false);
    setShowWebResetConfirm(false);
    const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    unlockTimerRef.current = window.setTimeout(() => {
      appLockManager.finishTimedPreview(lock.lockId);
    }, reduced ? 0 : 380);
  };

  const handlePasscodeSubmit = async (pin: string) => {
    const res = await verifyEmergencyPasscode(pin);
    if (res.matched) {
      // Wait briefly for the success dot pulse, then slide keypad away, restore lock, and play exact 1.28s unlock animation.
      unlockTimerRef.current = window.setTimeout(() => {
        triggerRestoreThenRealUnlock();
      }, 170);
      return { matched: true };
    }
    return { matched: false, message: res.message || '密码错误，请重新输入' };
  };

  const handleForgotPassword = async () => {
    if (!androidPermissionBridgeClient.isNativeAndroid()) {
      setShowWebResetConfirm(true);
      return;
    }
    const res = await recoverEmergencyPasscodeWithDeviceAuth();
    if (res.success) {
      triggerRestoreThenRealUnlock();
    } else if (!res.cancelled) {
      setRecoveryNotice(res.message);
    }
  };

  const confirmWebReset = async () => {
    const res = await recoverEmergencyPasscodeWithDeviceAuth();
    if (res.success) {
      triggerRestoreThenRealUnlock();
    }
  };

  const pad = (n:number)=>String(n).padStart(2,'0');
  const stageShrunk = keypadOpen;
  return <div role="dialog" aria-label="限时锁定" className={`scene-break ${stageShrunk ? 'sb-keypad-open' : ''}`}>
    <style>{`
      .scene-break {position:fixed;inset:0;z-index:95;display:flex;flex-direction:column;text-align:center;
        color:#075e97;background:white;padding: max(12px,env(safe-area-inset-top)) 12px max(18px,env(safe-area-inset-bottom));overflow:hidden}
      .scene-break .sb-main {position:relative;flex:1;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:8px;min-height:0}
      .scene-break header {font-size:clamp(17px,5vw,22px);padding:7px 16px;background:#a4deff22;border-radius:28px;overflow-wrap:anywhere;max-width:100%;text-underline-offset:5px;z-index:3;flex-shrink:0}
      .scene-break .sb-lock-stage {display:flex;justify-content:center;align-items:center;width:100%;transform-origin:center center;transition:transform 440ms cubic-bezier(0.22, 1.15, 0.36, 1);will-change:transform}
      .scene-break.sb-keypad-open .sb-lock-stage {transform:translateY(var(--sb-shift-y, -64px)) scale(0.72)}
      .scene-break .sb-info {transition:opacity 240ms ease-out, transform 260ms ease-out}
      .scene-break.sb-keypad-open .sb-info {opacity:0;transform:translateY(14px);pointer-events:none}
      .scene-break .sb-actions {position:relative;z-index:2;transition:opacity 240ms ease-out, transform 260ms ease-out;flex-shrink:0}
      .scene-break.sb-keypad-open .sb-actions {opacity:0;transform:translateY(22px);pointer-events:none;position:absolute;left:12px;right:12px;bottom:max(18px,env(safe-area-inset-bottom))}
      .scene-break .sb-keypad-layer {position:absolute;left:0;right:0;bottom:0;z-index:4;display:flex;justify-content:center;pointer-events:none}
      .scene-break.sb-keypad-open .sb-keypad-layer {pointer-events:auto}
      .scene-break .sb-actions button {position:relative;margin:10px auto 0;display:flex;gap:10px;align-items:center;justify-content:center;
        width:min(100%,clamp(205px,61vw,260px));min-height:48px;border-radius:30px;border:1px solid #22a9ed;font-size:17px;cursor:pointer}
      .scene-break .sb-actions button::after {content:'';position:absolute;inset:4px;border-radius:28px;border:1px dashed #51c0f7;pointer-events:none}
      .scene-break .sb-actions button:first-child {color:white;background:#129adb}
      .scene-break .sb-actions button:first-child::after {border-color:white}
      .scene-break .sb-actions button:last-child {background:#d9f3ff}
      .scene-break .sb-actions button:active {transform:scale(.97)}
      .scene-break .sb-reset-bar {margin-top:6px;padding:10px 14px;border-radius:16px;background:#f3faff;border:1px solid #9dd8f5;font-size:12px;color:#075e97;display:flex;flex-direction:column;gap:8px;max-width:300px}
      .scene-break .sb-reset-btns {display:flex;gap:8px;justify-content:center}
      .scene-break .sb-reset-btns button {padding:6px 14px;border-radius:999px;border:1px solid #58bff5;background:white;color:#075e97;font-size:12px;cursor:pointer}
      .scene-break .sb-reset-btns button.confirm {background:#129adb;color:white;border-color:#129adb}
      @keyframes break-drift {from{transform:translate(-24px,-6px)} to{transform:translate(24px,6px)}}
      @media(prefers-reduced-motion:no-preference){.break-cloud {animation:break-drift 2.44s ease-in-out infinite alternate}}
      @media(prefers-reduced-motion:reduce){.scene-break .sb-lock-stage,.scene-break .sb-info,.scene-break .sb-actions{transition:none !important}}
    `}</style>
    <div className="sb-main">
      {timed && <header ref={headerRef}><u>{lock.targetAppName}</u>已被 <u>{lock.aiName}</u> 锁定</header>}
      <div
        ref={lockStageRef}
        className="sb-lock-stage"
        style={{ '--sb-shift-y': `${lockShiftY}px` } as React.CSSProperties}
      >
        <LockArt ms={ms} open={open}/>
      </div>
      <div className="sb-info">
        <div role="status" style={{fontSize:31,fontWeight:600,minHeight:'1.5em'}}>
          {ms >= (open?400:480) && (open?'已解锁':'已上锁')}
        </div>
        {timed && <>
          <div style={{marginTop:12}}>一分钟测试 · 剩余时间</div>
          <div style={{fontSize:39,fontStyle:'italic',fontVariantNumeric:'tabular-nums',color:'#148ac6'}}>{pad(Math.floor(seconds/60))}:{pad(seconds%60)}</div>
        </>}
      </div>

      {timed && (
        <div className="sb-keypad-layer">
          <div style={{ width: '100%', display: 'flex', flexDirection: 'column', alignItems: 'center' }}>
            {recoveryNotice && (
              <div style={{ fontSize: 12, color: '#e56b6f', marginBottom: 4 }}>{recoveryNotice}</div>
            )}
            {showWebResetConfirm && (
              <div className="sb-reset-bar" style={{ pointerEvents: 'auto' }}>
                <div>Web 预览环境无系统锁屏验证，是否重置密码保护并解除本次锁定？</div>
                <div className="sb-reset-btns">
                  <button type="button" onClick={() => setShowWebResetConfirm(false)}>取消</button>
                  <button type="button" className="confirm" onClick={() => void confirmWebReset()}>确认重置</button>
                </div>
              </div>
            )}
            <EmergencyPasscodeKeypad
              pinLength={passcodeLength}
              visible={keypadOpen}
              onSubmit={handlePasscodeSubmit}
              onCancel={() => {
                setShowWebResetConfirm(false);
                setRecoveryNotice('');
                setKeypadOpen(false);
              }}
              onForgotPassword={() => void handleForgotPassword()}
            />
          </div>
        </div>
      )}
    </div>
    {timed && <div className="sb-actions">
      <button type="button" onClick={()=>{dismiss();onGoToChat(lock.aiId);}}><MessageCircle size={21}/>前往聊天</button>
      <button type="button" onClick={()=>{dismiss();onGoHome();}}><Home size={21}/>回到主屏幕</button>
      <button type="button" onClick={() => void handleEmergencyUnlockClick()}><LockOpen size={21}/>紧急解锁</button>
    </div>}
  </div>;
}
