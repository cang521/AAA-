import React, { useEffect, useRef, useState } from 'react';
import {
  ArrowLeft,
  RefreshCw,
  Server,
  Bell,
  TimerReset,
  ShieldCheck,
  Activity,
  CheckCircle2,
  XCircle,
  Vibrate,
} from 'lucide-react';
import type { AiCharacter } from '../../../types';
import {
  collectTestingSnapshot,
  runApiLogConcurrencyTest,
  runBackendHealthTest,
  runNativeNotificationTest,
  runNativeProactiveTest,
  runVibrationTest,
} from '../../../lib/testing/diagnosticsClient';
import {
  getSelectedTestCharacterId,
  listTestableCharacters,
  setSelectedTestCharacterId,
} from '../../../lib/testing/testContext';
import { collectSelfCheckTasks, getRegisteredTestModule } from '../../../lib/testing/testRegistry';
import { createSelfCheckController, runSelfCheckSuite } from '../../../lib/testing/testRunner';
import { loadTestReports } from '../../../lib/testing/testReportStore';
import type { SelfCheckProgress } from '../../../lib/testing/testTypes';
import { TestHome } from './TestHome';
import { TestHistory } from './TestHistory';
import { ProactiveTest } from './ProactiveTest';
import { LifeStateTest } from './LifeStateTest';
import { DndTest } from './DndTest';
import { FollowUpTest } from './FollowUpTest';
import { DormancyTest } from './DormancyTest';
import { MemoryTest } from './MemoryTest';
import { TimeTest } from './TimeTest';
import { IdentityTest } from './IdentityTest';
import { MessageModeTest } from './MessageModeTest';
import { AppUsageTest } from './AppUsageTest';
import { TheaterMemoryTest } from './TheaterMemoryTest';
import { TheaterTransitionTest } from './TheaterTransitionTest';
import { ProactiveOverhaulTest } from './ProactiveOverhaulTest';

interface TestingAppProps {
  onBack: () => void;
}

type ResultTone = 'idle' | 'working' | 'success' | 'error';

function detectIsDarkTheme(): boolean {
  if (typeof document === 'undefined') return false;
  return (
    document.documentElement.classList.contains('theme-dark') ||
    document.documentElement.getAttribute('data-theme') === 'dark'
  );
}

export const TestingApp: React.FC<TestingAppProps> = ({ onBack }) => {
  const [section, setSection] = useState<string>('home');
  const [isDark, setIsDark] = useState<boolean>(detectIsDarkTheme);
  const [snapshot, setSnapshot] = useState<any>(null);
  const [result, setResult] = useState('尚未执行测试');
  const [tone, setTone] = useState<ResultTone>('idle');

  const [characters, setCharacters] = useState<AiCharacter[]>([]);
  const [selectedCharId, setSelectedCharId] = useState<string>('');
  const [reportCount, setReportCount] = useState<number>(0);
  const [selfCheck, setSelfCheck] = useState<SelfCheckProgress | null>(null);
  const selfCheckCtrlRef = useRef<ReturnType<typeof createSelfCheckController> | null>(null);

  const refresh = async () => {
    setTone('working');
    setIsDark(detectIsDarkTheme());
    const nextChars = listTestableCharacters();
    setCharacters(nextChars);
    setSelectedCharId((prev) => {
      const stored = prev || getSelectedTestCharacterId() || '';
      if (stored && nextChars.some((c) => c.id === stored)) return stored;
      return nextChars[0]?.id || '';
    });
    setReportCount(loadTestReports().length);
    const next = await collectTestingSnapshot();
    setSnapshot(next);
    setResult('状态已刷新');
    setTone('success');
  };

  useEffect(() => {
    void refresh();
    return () => {
      selfCheckCtrlRef.current?.cancel();
    };
  }, []);

  const handleSelectChar = (id: string) => {
    setSelectedCharId(id);
    setSelectedTestCharacterId(id);
  };

  const runLegacy = async (fn: () => Promise<string>) => {
    setTone('working');
    setResult('正在执行真实测试…');
    try {
      const text = await fn();
      setResult(text);
      setTone(/失败|无法|未提交/.test(text) ? 'error' : 'success');
      window.setTimeout(() => {
        void refresh();
      }, 1800);
    } catch (error: any) {
      setResult(error?.message || '测试执行失败');
      setTone('error');
    }
  };

  const activeCharacter =
    characters.find((c) => c.id === selectedCharId) || characters[0] || null;

  const handleStartSelfCheck = async () => {
    if (!activeCharacter) return;
    selfCheckCtrlRef.current?.cancel();
    const ctrl = createSelfCheckController();
    selfCheckCtrlRef.current = ctrl;
    const tasks = await collectSelfCheckTasks(activeCharacter);
    await runSelfCheckSuite(tasks, ctrl, (progress) => {
      setSelfCheck(progress);
      if (!progress.running) {
        setReportCount(loadTestReports().length);
      }
    });
  };

  const handleBack = () => {
    if (section === 'home') {
      onBack();
    } else {
      setSection('home');
      setReportCount(loadTestReports().length);
    }
  };

  const native = snapshot?.native;
  const worker = snapshot?.worker;
  const backend = snapshot?.backend;

  // All 7 original status monitoring items preserved verbatim
  const cards = [
    { label: '运行环境', value: snapshot?.isNative ? 'Android APK' : '网页预览', ok: Boolean(snapshot?.isNative) },
    { label: '每小时后台任务', value: native?.workerState || worker?.state || '未知', ok: Boolean(native?.workerRegistered || worker?.registered) },
    { label: '后台状态快照', value: native?.snapshotReady ? '已同步' : '未同步', ok: Boolean(native?.snapshotReady) },
    { label: '系统通知', value: native?.notificationsEnabled ? '已允许' : '未允许', ok: Boolean(native?.notificationsEnabled) },
    { label: '电池后台限制', value: native?.batteryUnrestricted ? '不受限制' : '可能受限', ok: Boolean(native?.batteryUnrestricted) },
    { label: '内置聊天后端', value: backend?.status || '未知', ok: backend?.status === 'ready' },
    { label: 'API监控记录', value: `${snapshot?.apiLogCount || 0} 条`, ok: true },
  ];

  const headerTitle = (() => {
    if (section === 'home') return '测试';
    if (section === 'basic') return '基础运行诊断';
    if (section === 'history') return '测试报告与历史';
    return getRegisteredTestModule(section)?.title || '测试';
  })();

  const basicSummary = `${snapshot?.isNative ? 'Android APK' : '网页预览'} · 后端：${backend?.status || '未知'} · API记录 ${snapshot?.apiLogCount || 0} 条`;

  const renderSection = () => {
    if (section === 'home') {
      return (
        <TestHome
          characters={characters}
          selectedCharId={selectedCharId}
          onSelectChar={handleSelectChar}
          onOpenSection={(id) => {
            setReportCount(loadTestReports().length);
            setSection(id);
          }}
          selfCheck={selfCheck}
          onStartSelfCheck={() => void handleStartSelfCheck()}
          onPauseSelfCheck={() => selfCheckCtrlRef.current?.pause()}
          onResumeSelfCheck={() => selfCheckCtrlRef.current?.resume()}
          onCancelSelfCheck={() => selfCheckCtrlRef.current?.cancel()}
          reportCount={reportCount}
          basicSummary={basicSummary}
          isDark={isDark}
        />
      );
    }

    if (section === 'history') {
      return (
        <TestHistory
          isDark={isDark}
          onRetryModule={(modId) => setSection(modId)}
        />
      );
    }

    if (section === 'basic') {
      const cardCls = isDark
        ? 'bg-slate-800/90 border-slate-700 text-slate-100'
        : 'bg-white border-sky-100 text-slate-800';
      return (
        <div className="space-y-4">
          <section className="grid grid-cols-2 gap-2">
            {cards.map((card) => (
              <div key={card.label} className={`rounded-2xl border p-3 shadow-sm ${cardCls}`}>
                <div className={`flex items-center gap-1.5 text-[11px] ${isDark ? 'text-slate-300' : 'text-slate-600'}`}>
                  {card.ok ? (
                    <CheckCircle2 className="w-3.5 h-3.5 text-emerald-500" />
                  ) : (
                    <XCircle className="w-3.5 h-3.5 text-rose-400" />
                  )}
                  {card.label}
                </div>
                <div className="mt-1.5 text-xs font-semibold break-all">{card.value}</div>
              </div>
            ))}
          </section>

          <section className={`rounded-2xl border p-3 space-y-2 shadow-sm ${cardCls}`}>
            <h2 className={`text-sm font-bold ${isDark ? 'text-sky-200' : 'text-sky-900'}`}>真实功能测试</h2>
            <button onClick={() => void runLegacy(runNativeProactiveTest)} className={isDark ? 'test-action-btn-dark' : 'test-action-btn'}>
              <TimerReset className="w-4 h-4" /><span>立即执行一次安卓后台巡检</span>
            </button>
            <button onClick={() => void runLegacy(runBackendHealthTest)} className={isDark ? 'test-action-btn-dark' : 'test-action-btn'}>
              <Server className="w-4 h-4" /><span>启动并检查聊天后端</span>
            </button>
            <button onClick={() => void runLegacy(runNativeNotificationTest)} className={isDark ? 'test-action-btn-dark' : 'test-action-btn'}>
              <Bell className="w-4 h-4" /><span>发送真实系统通知</span>
            </button>
            <button onClick={() => void runLegacy(runVibrationTest)} className={isDark ? 'test-action-btn-dark' : 'test-action-btn'}>
              <Vibrate className="w-4 h-4" /><span>执行真实设备振动</span>
            </button>
            <button onClick={() => void runLegacy(runApiLogConcurrencyTest)} className={isDark ? 'test-action-btn-dark' : 'test-action-btn'}>
              <Activity className="w-4 h-4" /><span>API监控连续3条完整性测试</span>
            </button>
          </section>

          <section
            className={`rounded-2xl p-3 border text-xs leading-relaxed ${
              tone === 'error'
                ? isDark
                  ? 'bg-rose-950/60 border-rose-700 text-rose-200'
                  : 'bg-rose-50 border-rose-200 text-rose-800'
                : tone === 'success'
                ? isDark
                  ? 'bg-emerald-950/60 border-emerald-700 text-emerald-200'
                  : 'bg-emerald-50 border-emerald-200 text-emerald-800'
                : isDark
                ? 'bg-sky-950/60 border-sky-700 text-sky-200'
                : 'bg-sky-50 border-sky-200 text-sky-800'
            }`}
          >
            <div className="font-bold mb-1 flex items-center gap-1.5">
              <ShieldCheck className="w-4 h-4" />
              测试结果
            </div>
            {result}
          </section>

          <section className={`rounded-2xl border p-3 text-[11px] leading-relaxed ${cardCls} ${isDark ? 'text-slate-300' : 'text-slate-600'}`}>
            <div><b>上次后台检查：</b>{native?.lastInspectionAt ? new Date(native.lastInspectionAt).toLocaleString() : '尚无记录'}</div>
            <div className="mt-1"><b>结果：</b>{native?.lastInspectionSummary || worker?.lastInspectionSummary || '等待首次检查'}</div>
            {native?.pauseReason && <div className="mt-1"><b>免打扰：</b>{native.pauseReason}</div>}
            {backend?.failureReason && <div className="mt-1 text-rose-500"><b>后端错误：</b>{backend.failureReason}</div>}
          </section>

          {snapshot?.permissions && (
            <section className={`rounded-2xl border p-3 shadow-sm ${cardCls}`}>
              <h2 className={`text-sm font-bold mb-2 ${isDark ? 'text-sky-200' : 'text-sky-900'}`}>安卓权限实测</h2>
              <div className="grid grid-cols-2 gap-1.5">
                {Object.entries(snapshot.permissions).map(([key, value]) => (
                  <div
                    key={key}
                    className={`flex items-center justify-between gap-2 rounded-xl px-2 py-1.5 text-[10px] ${
                      isDark ? 'bg-slate-900' : 'bg-slate-50'
                    }`}
                  >
                    <span className={`truncate ${isDark ? 'text-slate-300' : 'text-slate-600'}`}>{key}</span>
                    <span className={value === 'GRANTED' ? 'text-emerald-500 font-bold' : 'text-rose-500 font-semibold'}>
                      {String(value)}
                    </span>
                  </div>
                ))}
              </div>
            </section>
          )}
        </div>
      );
    }

    if (!activeCharacter) {
      return (
        <div
          className={`rounded-2xl border p-4 text-xs ${
            isDark ? 'bg-slate-800 border-slate-700 text-slate-200' : 'bg-white border-sky-100 text-slate-700'
          }`}
        >
          请先在微信中创建一个 AI 角色后再执行此模块测试。
        </div>
      );
    }

    switch (section) {
      case 'proactive':
        return <ProactiveTest character={activeCharacter} isDark={isDark} />;
      case 'life_state':
        return <LifeStateTest character={activeCharacter} isDark={isDark} />;
      case 'dnd':
        return <DndTest character={activeCharacter} isDark={isDark} />;
      case 'followup':
        return <FollowUpTest character={activeCharacter} isDark={isDark} />;
      case 'dormancy':
        return <DormancyTest character={activeCharacter} isDark={isDark} />;
      case 'memory':
        return <MemoryTest character={activeCharacter} isDark={isDark} />;
      case 'time':
        return <TimeTest character={activeCharacter} isDark={isDark} />;
      case 'identity':
        return <IdentityTest character={activeCharacter} isDark={isDark} />;
      case 'message_mode':
        return <MessageModeTest character={activeCharacter} isDark={isDark} />;
      case 'app_usage':
        return <AppUsageTest character={activeCharacter} isDark={isDark} />;
      case 'theater_memory':
        return <TheaterMemoryTest character={activeCharacter} isDark={isDark} />;
      case 'theater_transition':
        return <TheaterTransitionTest character={activeCharacter} isDark={isDark} />;
      case 'proactive_overhaul':
        return <ProactiveOverhaulTest character={activeCharacter} isDark={isDark} />;
      default:
        return null;
    }
  };

  return (
    <div
      className={`w-full h-full flex flex-col overflow-hidden ${
        isDark ? 'bg-slate-950 text-slate-100' : 'bg-[#f5faff] text-slate-800'
      }`}
    >
      <header
        className={`h-14 px-4 flex items-center justify-between border-b shrink-0 ${
          isDark ? 'bg-slate-900 border-slate-800' : 'bg-white border-sky-100'
        }`}
      >
        <button
          onClick={handleBack}
          className={`w-9 h-9 rounded-xl flex items-center justify-center ${
            isDark ? 'bg-slate-800 text-sky-300' : 'bg-sky-50 text-sky-700'
          }`}
          aria-label="返回"
        >
          <ArrowLeft className="w-5 h-5" />
        </button>
        <div className="text-center min-w-0 px-2">
          <h1 className="font-bold text-base truncate">{headerTitle}</h1>
          <p className={`text-[10px] truncate ${isDark ? 'text-slate-300' : 'text-slate-600'}`}>
            {section === 'home' ? '集中式独立诊断中心，不混入正式APP' : '点击左上角返回测试首页'}
          </p>
        </div>
        <button
          onClick={() => void refresh()}
          className="w-9 h-9 rounded-xl bg-sky-500 text-white flex items-center justify-center shrink-0"
          aria-label="刷新"
        >
          <RefreshCw className="w-4 h-4" />
        </button>
      </header>

      <main className="flex-1 overflow-y-auto p-4">{renderSection()}</main>

      <style>{`
        .test-action-btn{width:100%;display:flex;align-items:center;gap:.55rem;padding:.75rem;border-radius:1rem;background:#eff8ff;border:1px solid #bae6fd;color:#075985;font-size:.75rem;font-weight:600}
        .test-action-btn:active{transform:scale(.985);background:#e0f2fe}
        .test-action-btn-dark{width:100%;display:flex;align-items:center;gap:.55rem;padding:.75rem;border-radius:1rem;background:#0f172a;border:1px solid #334155;color:#bae6fd;font-size:.75rem;font-weight:600}
        .test-action-btn-dark:active{transform:scale(.985);background:#1e293b}
      `}</style>
    </div>
  );
};
