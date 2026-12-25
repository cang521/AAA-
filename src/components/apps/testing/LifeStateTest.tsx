import React, { useState } from 'react';
import { HeartPulse } from 'lucide-react';
import type { AiCharacter } from '../../../types';
import {
  LIFE_STATE_PRESETS,
  runLifeStateTestScenario,
  type LifeStateCustomInput,
} from '../../../lib/testing/lifeStateTestRunner';
import type { TestReport } from '../../../lib/testing/testTypes';
import { TestReportView } from './TestReport';

interface LifeStateTestProps {
  character: AiCharacter;
  isDark: boolean;
}

export const LifeStateTest: React.FC<LifeStateTestProps> = ({ character, isDark }) => {
  const [running, setRunning] = useState(false);
  const [report, setReport] = useState<TestReport | null>(null);
  const [lockHours, setLockHours] = useState('7');
  const [unlockMins, setUnlockMins] = useState('8');
  const [hourOfDay, setHourOfDay] = useState('8');
  const [appCategory, setAppCategory] = useState<LifeStateCustomInput['appCategory']>('video');
  const [appDuration, setAppDuration] = useState('45');
  const [prevCategory, setPrevCategory] = useState<LifeStateCustomInput['previousAppCategory']>('none');
  const [lastPreset, setLastPreset] = useState<LifeStateCustomInput>(LIFE_STATE_PRESETS[4]);

  const cardCls = isDark
    ? 'bg-slate-800/90 border-slate-700 text-slate-100'
    : 'bg-white border-sky-100 text-slate-800';
  const btnCls = isDark
    ? 'bg-slate-900 border-slate-700 text-sky-100'
    : 'bg-sky-50 border-sky-200 text-sky-900';
  const inputCls = isDark
    ? 'bg-slate-900 border-slate-600 text-slate-100'
    : 'bg-white border-sky-200 text-slate-800';

  const runScenario = async (input: LifeStateCustomInput) => {
    setLastPreset(input);
    setRunning(true);
    try {
      setReport(await runLifeStateTestScenario(character, input));
    } finally {
      setRunning(false);
    }
  };

  const runCustom = () => {
    const uMins = Math.max(0, Number(unlockMins) || 0);
    const aDur = Math.max(0, Number(appDuration) || 0);
    void runScenario({
      id: 'custom_device_state',
      label: '自定义设备状态感知测试',
      lockHours: Math.max(0, Number(lockHours) || 0),
      unlockMinutes: uMins,
      hourOfDay: Math.max(0, Math.min(23, Number(hourOfDay) || 8)),
      screenOn: true,
      unlocked: uMins > 0,
      continuousActiveMinutes: Math.max(uMins, aDur),
      appCategory,
      appDurationMinutes: aDur,
      previousAppCategory: prevCategory,
      previousSessionMinutes: prevCategory !== 'none' ? 60 : 0,
      hasAiSleepPause: false,
    });
  };

  return (
    <div className="space-y-3">
      <section className={`rounded-2xl border p-3.5 shadow-sm space-y-2.5 ${cardCls}`}>
        <h2 className="text-sm font-bold flex items-center gap-1.5">
          <HeartPulse className="w-4 h-4 text-sky-500" />
          生活状态感知测试（模拟诊断）
        </h2>
        <p className={isDark ? 'text-[11px] text-slate-300' : 'text-[11px] text-slate-600'}>
          不改变系统时间或真实应用使用记录，严格遵守应用感知权限边界。
        </p>

        <div className="grid grid-cols-2 gap-2">
          {LIFE_STATE_PRESETS.map((p) => (
            <button
              key={p.id}
              disabled={running}
              onClick={() => void runScenario(p)}
              className={`rounded-xl border px-2.5 py-2 text-[11px] font-semibold text-left disabled:opacity-50 ${btnCls}`}
            >
              {p.label}
            </button>
          ))}
        </div>

        <div className={`pt-2 border-t space-y-2 ${isDark ? 'border-slate-700' : 'border-sky-100'}`}>
          <div className="text-xs font-bold">自定义设备状态</div>
          <div className="grid grid-cols-3 gap-2 text-[11px]">
            <label className="space-y-1">
              <span>锁屏(小时)</span>
              <input type="number" value={lockHours} onChange={(e) => setLockHours(e.target.value)} className={`w-full rounded-xl border px-2 py-1.5 ${inputCls}`} />
            </label>
            <label className="space-y-1">
              <span>解锁(分钟)</span>
              <input type="number" value={unlockMins} onChange={(e) => setUnlockMins(e.target.value)} className={`w-full rounded-xl border px-2 py-1.5 ${inputCls}`} />
            </label>
            <label className="space-y-1">
              <span>当前小时</span>
              <input type="number" min={0} max={23} value={hourOfDay} onChange={(e) => setHourOfDay(e.target.value)} className={`w-full rounded-xl border px-2 py-1.5 ${inputCls}`} />
            </label>
            <label className="space-y-1">
              <span>当前应用类别</span>
              <select value={appCategory} onChange={(e) => setAppCategory(e.target.value as any)} className={`w-full rounded-xl border px-2 py-1.5 ${inputCls}`}>
                <option value="none">无</option>
                <option value="video">短视频</option>
                <option value="game">游戏</option>
                <option value="social">社交</option>
                <option value="work">工作学习</option>
                <option value="other">其他</option>
              </select>
            </label>
            <label className="space-y-1">
              <span>使用(分钟)</span>
              <input type="number" value={appDuration} onChange={(e) => setAppDuration(e.target.value)} className={`w-full rounded-xl border px-2 py-1.5 ${inputCls}`} />
            </label>
            <label className="space-y-1">
              <span>上一类别</span>
              <select value={prevCategory} onChange={(e) => setPrevCategory(e.target.value as any)} className={`w-full rounded-xl border px-2 py-1.5 ${inputCls}`}>
                <option value="none">无</option>
                <option value="game">游戏</option>
                <option value="video">短视频</option>
                <option value="social">社交</option>
                <option value="work">工作学习</option>
              </select>
            </label>
          </div>
          <button disabled={running} onClick={runCustom} className="w-full py-2 rounded-xl bg-sky-500 text-white text-xs font-bold disabled:opacity-50">
            运行自定义设备状态测试
          </button>
        </div>
      </section>

      <TestReportView report={report} isDark={isDark} onRetry={() => void runScenario(lastPreset)} />
    </div>
  );
};
