import React, { useEffect, useState } from 'react';
import { KeyRound, ShieldCheck } from 'lucide-react';
import { ElasticToggle, PressableButton } from '../../ui/interaction';
import {
  EmergencyPasscodeStatus,
  changeEmergencyPasscode,
  disableEmergencyPasscode,
  getEmergencyPasscodeStatus,
  isValidEmergencyPin,
  recoverEmergencyPasscodeWithDeviceAuth,
  setEmergencyPasscode,
  subscribeEmergencyPasscodeStatus,
} from '../../../lib/agent/emergencyPasscode';

type FlowMode = 'idle' | 'setup' | 'change' | 'disable' | 'forgot_web_confirm';

interface EmergencyPasscodeSectionProps {
  onToast: (msg: string) => void;
}

export const EmergencyPasscodeSection: React.FC<EmergencyPasscodeSectionProps> = ({ onToast }) => {
  const [status, setStatus] = useState<EmergencyPasscodeStatus>({
    enabled: false,
    length: 4,
    updatedAt: 0,
    isNativeAndroid: false,
    deviceCredentialAvailable: false,
  });
  const [flow, setFlow] = useState<FlowMode>('idle');
  const [oldPin, setOldPin] = useState('');
  const [newPin, setNewPin] = useState('');
  const [confirmPin, setConfirmPin] = useState('');
  const [errorMsg, setErrorMsg] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    const unsub = subscribeEmergencyPasscodeStatus(setStatus);
    void getEmergencyPasscodeStatus().then(setStatus);
    return unsub;
  }, []);

  const resetForm = () => {
    setOldPin('');
    setNewPin('');
    setConfirmPin('');
    setErrorMsg('');
    setFlow('idle');
  };

  const normalizeDigits = (raw: string) => raw.replace(/\D+/g, '').slice(0, 6);

  const handleToggle = (checked: boolean) => {
    setErrorMsg('');
    setOldPin('');
    setNewPin('');
    setConfirmPin('');
    if (checked) {
      if (!status.enabled) setFlow('setup');
    } else {
      if (status.enabled) setFlow('disable');
    }
  };

  const handleSetupSubmit = async () => {
    if (!isValidEmergencyPin(newPin)) {
      setErrorMsg('请输入4～6位数字密码');
      return;
    }
    if (newPin !== confirmPin) {
      setErrorMsg('两次输入的密码不一致');
      return;
    }
    setBusy(true);
    try {
      const res = await setEmergencyPasscode(newPin);
      if (res.success) {
        resetForm();
        onToast(res.message);
      } else {
        setErrorMsg(res.message);
      }
    } finally {
      setBusy(false);
    }
  };

  const handleChangeSubmit = async () => {
    if (!isValidEmergencyPin(oldPin)) {
      setErrorMsg('请输入当前原密码（4～6位数字）');
      return;
    }
    if (!isValidEmergencyPin(newPin)) {
      setErrorMsg('新密码须为4～6位数字');
      return;
    }
    if (newPin !== confirmPin) {
      setErrorMsg('两次输入的新密码不一致');
      return;
    }
    setBusy(true);
    try {
      const res = await changeEmergencyPasscode(oldPin, newPin);
      if (res.success) {
        resetForm();
        onToast(res.message);
      } else {
        setErrorMsg(res.message);
      }
    } finally {
      setBusy(false);
    }
  };

  const handleDisableSubmit = async () => {
    if (!isValidEmergencyPin(oldPin)) {
      setErrorMsg('请输入原密码以关闭密码保护');
      return;
    }
    setBusy(true);
    try {
      const res = await disableEmergencyPasscode(oldPin);
      if (res.success) {
        resetForm();
        onToast(res.message);
      } else {
        setErrorMsg(res.message);
      }
    } finally {
      setBusy(false);
    }
  };

  const handleForgotClick = async () => {
    setErrorMsg('');
    if (!status.isNativeAndroid) {
      setFlow('forgot_web_confirm');
      return;
    }
    setBusy(true);
    try {
      const res = await recoverEmergencyPasscodeWithDeviceAuth();
      if (res.success) {
        resetForm();
        onToast(res.message);
      } else if (!res.cancelled) {
        setErrorMsg(res.message);
      }
    } finally {
      setBusy(false);
    }
  };

  const handleWebResetConfirm = async () => {
    setBusy(true);
    try {
      const res = await recoverEmergencyPasscodeWithDeviceAuth();
      if (res.success) {
        resetForm();
        onToast(res.message);
      } else {
        setErrorMsg(res.message);
      }
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="pt-2.5 mt-1 border-t border-[#D9EAF7] dark:border-zinc-800 space-y-2.5">
      <div className="flex items-center justify-between gap-2">
        <div className="flex items-start gap-2">
          <KeyRound className="w-4 h-4 text-[#59B6E8] dark:text-sky-400 mt-0.5 shrink-0" />
          <div>
            <div className="font-bold text-xs">紧急解锁密码保护</div>
            <div className="text-[10px] text-[#5B6B7C] dark:text-zinc-400">
              {status.enabled
                ? `已开启（${status.length}位数字 · 仅本地加密哈希校验，不发给 AI）`
                : '默认关闭。开启后点击「紧急解锁」需验证密码，到期自动解锁不受影响'}
            </div>
          </div>
        </div>
        <ElasticToggle
          checked={status.enabled || flow === 'setup'}
          onChange={handleToggle}
          accent="sky"
          size="sm"
          ariaLabel="紧急解锁密码保护"
        />
      </div>

      {status.enabled && flow === 'idle' && (
        <div className="flex flex-wrap gap-1.5">
          <button
            type="button"
            onClick={() => {
              setErrorMsg('');
              setFlow('change');
            }}
            className="px-2.5 py-1.5 rounded-xl bg-[#F3FAFF] hover:bg-[#E4F4FF] dark:bg-zinc-800 border border-[#9DD8F5] dark:border-zinc-700 text-[#075E97] dark:text-sky-300 text-[11px] font-medium cursor-pointer"
          >
            修改密码
          </button>
          <button
            type="button"
            onClick={() => {
              setErrorMsg('');
              setFlow('disable');
            }}
            className="px-2.5 py-1.5 rounded-xl bg-[#F3FAFF] hover:bg-[#E4F4FF] dark:bg-zinc-800 border border-[#D9EAF7] dark:border-zinc-700 text-[#5B6B7C] dark:text-zinc-300 text-[11px] font-medium cursor-pointer"
          >
            关闭密码保护
          </button>
          <button
            type="button"
            disabled={busy}
            onClick={() => void handleForgotClick()}
            className="px-2.5 py-1.5 rounded-xl bg-white hover:bg-[#F3FAFF] dark:bg-zinc-900 border border-[#D9EAF7] dark:border-zinc-700 text-[#129ADB] dark:text-sky-400 text-[11px] font-medium cursor-pointer"
          >
            忘记密码恢复
          </button>
        </div>
      )}

      {flow === 'setup' && (
        <div className="p-2.5 rounded-xl bg-[#F7FBFF] dark:bg-zinc-950 border border-[#9DD8F5] dark:border-zinc-800 space-y-2">
          <div className="text-[11px] font-bold text-[#075E97] dark:text-sky-300">
            设置 4～6 位数字密码（需重复确认）
          </div>
          <div className="grid grid-cols-2 gap-2">
            <input
              type="password"
              inputMode="numeric"
              autoComplete="new-password"
              maxLength={6}
              value={newPin}
              onChange={(e) => setNewPin(normalizeDigits(e.target.value))}
              placeholder="输入4～6位数字"
              className="w-full px-2.5 py-1.5 rounded-xl bg-white dark:bg-zinc-900 border border-[#D9EAF7] dark:border-zinc-700 text-xs font-mono tracking-widest"
            />
            <input
              type="password"
              inputMode="numeric"
              autoComplete="new-password"
              maxLength={6}
              value={confirmPin}
              onChange={(e) => setConfirmPin(normalizeDigits(e.target.value))}
              placeholder="再次输入确认"
              className="w-full px-2.5 py-1.5 rounded-xl bg-white dark:bg-zinc-900 border border-[#D9EAF7] dark:border-zinc-700 text-xs font-mono tracking-widest"
            />
          </div>
          {errorMsg && <div className="text-[11px] text-[#E56B6F]">{errorMsg}</div>}
          <div className="flex gap-2">
            <PressableButton
              onClick={() => void handleSetupSubmit()}
              disabled={busy}
              className="flex-1 py-1.5 rounded-xl bg-[#129ADB] text-white font-bold text-[11px] cursor-pointer"
            >
              {busy ? '保存中...' : '确认开启'}
            </PressableButton>
            <button
              type="button"
              onClick={resetForm}
              className="px-3 py-1.5 rounded-xl bg-white dark:bg-zinc-800 border border-[#D9EAF7] dark:border-zinc-700 text-[11px] cursor-pointer"
            >
              取消
            </button>
          </div>
        </div>
      )}

      {flow === 'change' && (
        <div className="p-2.5 rounded-xl bg-[#F7FBFF] dark:bg-zinc-950 border border-[#9DD8F5] dark:border-zinc-800 space-y-2">
          <div className="text-[11px] font-bold text-[#075E97] dark:text-sky-300">
            修改紧急解锁密码（需先验证原密码）
          </div>
          <input
            type="password"
            inputMode="numeric"
            autoComplete="current-password"
            maxLength={6}
            value={oldPin}
            onChange={(e) => setOldPin(normalizeDigits(e.target.value))}
            placeholder="请输入当前原密码"
            className="w-full px-2.5 py-1.5 rounded-xl bg-white dark:bg-zinc-900 border border-[#D9EAF7] dark:border-zinc-700 text-xs font-mono tracking-widest"
          />
          <div className="grid grid-cols-2 gap-2">
            <input
              type="password"
              inputMode="numeric"
              autoComplete="new-password"
              maxLength={6}
              value={newPin}
              onChange={(e) => setNewPin(normalizeDigits(e.target.value))}
              placeholder="新密码（4～6位）"
              className="w-full px-2.5 py-1.5 rounded-xl bg-white dark:bg-zinc-900 border border-[#D9EAF7] dark:border-zinc-700 text-xs font-mono tracking-widest"
            />
            <input
              type="password"
              inputMode="numeric"
              autoComplete="new-password"
              maxLength={6}
              value={confirmPin}
              onChange={(e) => setConfirmPin(normalizeDigits(e.target.value))}
              placeholder="确认新密码"
              className="w-full px-2.5 py-1.5 rounded-xl bg-white dark:bg-zinc-900 border border-[#D9EAF7] dark:border-zinc-700 text-xs font-mono tracking-widest"
            />
          </div>
          {errorMsg && <div className="text-[11px] text-[#E56B6F]">{errorMsg}</div>}
          <div className="flex gap-2">
            <PressableButton
              onClick={() => void handleChangeSubmit()}
              disabled={busy}
              className="flex-1 py-1.5 rounded-xl bg-[#129ADB] text-white font-bold text-[11px] cursor-pointer"
            >
              {busy ? '更新中...' : '保存新密码'}
            </PressableButton>
            <button
              type="button"
              onClick={resetForm}
              className="px-3 py-1.5 rounded-xl bg-white dark:bg-zinc-800 border border-[#D9EAF7] dark:border-zinc-700 text-[11px] cursor-pointer"
            >
              取消
            </button>
          </div>
        </div>
      )}

      {flow === 'disable' && (
        <div className="p-2.5 rounded-xl bg-[#F7FBFF] dark:bg-zinc-950 border border-[#9DD8F5] dark:border-zinc-800 space-y-2">
          <div className="text-[11px] font-bold text-[#075E97] dark:text-sky-300">
            关闭密码保护（需验证原密码）
          </div>
          <input
            type="password"
            inputMode="numeric"
            autoComplete="current-password"
            maxLength={6}
            value={oldPin}
            onChange={(e) => setOldPin(normalizeDigits(e.target.value))}
            placeholder="请输入当前原密码"
            className="w-full px-2.5 py-1.5 rounded-xl bg-white dark:bg-zinc-900 border border-[#D9EAF7] dark:border-zinc-700 text-xs font-mono tracking-widest"
          />
          {errorMsg && <div className="text-[11px] text-[#E56B6F]">{errorMsg}</div>}
          <div className="flex gap-2">
            <PressableButton
              onClick={() => void handleDisableSubmit()}
              disabled={busy}
              className="flex-1 py-1.5 rounded-xl bg-[#129ADB] text-white font-bold text-[11px] cursor-pointer"
            >
              {busy ? '验证中...' : '确认关闭'}
            </PressableButton>
            <button
              type="button"
              onClick={resetForm}
              className="px-3 py-1.5 rounded-xl bg-white dark:bg-zinc-800 border border-[#D9EAF7] dark:border-zinc-700 text-[11px] cursor-pointer"
            >
              取消
            </button>
          </div>
        </div>
      )}

      {flow === 'forgot_web_confirm' && (
        <div className="p-2.5 rounded-xl bg-[#F7FBFF] dark:bg-zinc-950 border border-[#9DD8F5] dark:border-zinc-800 space-y-2 text-[11px]">
          <div className="flex items-start gap-1.5 text-[#075E97] dark:text-sky-300">
            <ShieldCheck className="w-4 h-4 shrink-0 mt-0.5" />
            <span>
              当前为 Web 预览环境，无法调起 Android 设备锁屏/生物识别验证。确认后仅会清除浏览器本地预览密码。
            </span>
          </div>
          {errorMsg && <div className="text-[#E56B6F]">{errorMsg}</div>}
          <div className="flex gap-2">
            <PressableButton
              onClick={() => void handleWebResetConfirm()}
              disabled={busy}
              className="flex-1 py-1.5 rounded-xl bg-[#129ADB] text-white font-bold text-[11px] cursor-pointer"
            >
              {busy ? '重置中...' : '确认重置'}
            </PressableButton>
            <button
              type="button"
              onClick={resetForm}
              className="px-3 py-1.5 rounded-xl bg-white dark:bg-zinc-800 border border-[#D9EAF7] dark:border-zinc-700 text-[11px] cursor-pointer"
            >
              取消
            </button>
          </div>
        </div>
      )}

      {errorMsg && flow === 'idle' && (
        <div className="text-[11px] text-[#E56B6F]">{errorMsg}</div>
      )}
    </div>
  );
};
