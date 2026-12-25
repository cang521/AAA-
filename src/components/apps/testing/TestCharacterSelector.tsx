import React from 'react';
import { ChevronDown, UserCheck } from 'lucide-react';
import type { AiCharacter } from '../../../types';
import { resolveCharacterIdentityMode } from '../../../lib/characterIdentity';
import { resolveCharacterTimeConfig } from '../../../lib/characterTimePerception';
import { resolveCharacterReplyMode } from '../../../lib/wechatMultiBubble';

interface TestCharacterSelectorProps {
  characters: AiCharacter[];
  selectedId: string;
  onSelect: (characterId: string) => void;
  isDark: boolean;
}

export const TestCharacterSelector: React.FC<TestCharacterSelectorProps> = ({
  characters,
  selectedId,
  onSelect,
  isDark,
}) => {
  const active = characters.find((c) => c.id === selectedId) || characters[0];

  const cardCls = isDark
    ? 'bg-slate-800/90 border-slate-700 text-slate-100'
    : 'bg-white border-sky-100 text-slate-800';
  const subCls = isDark ? 'text-slate-300' : 'text-slate-600';
  const selectCls = isDark
    ? 'bg-slate-900 border-slate-600 text-slate-100'
    : 'bg-sky-50 border-sky-200 text-sky-900';

  if (characters.length === 0) {
    return (
      <div className={`rounded-2xl border p-3 text-xs ${cardCls}`}>
        尚未检测到任何 AI 角色，请先在微信中创建一个角色后再执行针对性测试。
      </div>
    );
  }

  const identityMode = active ? resolveCharacterIdentityMode(active) : 'native_ai';
  const timeMode = active ? resolveCharacterTimeConfig(active).timeMode : 'realtime';
  const replyMode = active ? resolveCharacterReplyMode(active) : 'split';
  const range = active?.maxSearchableMessages ?? 100;

  return (
    <section className={`rounded-2xl border p-3 shadow-sm ${cardCls}`}>
      <div className="flex items-center justify-between gap-2 mb-2">
        <div className="flex items-center gap-2 min-w-0">
          {active?.avatar ? (
            <img
              src={active.avatar}
              alt={active.name}
              className="w-9 h-9 rounded-full object-cover border border-sky-200 shrink-0"
            />
          ) : (
            <div className="w-9 h-9 rounded-full bg-sky-100 text-sky-700 flex items-center justify-center font-bold text-sm shrink-0">
              {(active?.name || 'AI').slice(0, 1)}
            </div>
          )}
          <div className="min-w-0">
            <div className="flex items-center gap-1 text-xs font-bold truncate">
              <UserCheck className="w-3.5 h-3.5 text-sky-500 shrink-0" />
              <span className="truncate">{active?.name}</span>
            </div>
            <p className={`text-[11px] truncate ${subCls}`}>
              只读快照 · 切换测试目标不会修改正式角色设置
            </p>
          </div>
        </div>

        <div className="relative shrink-0">
          <select
            aria-label="选择测试角色"
            value={active?.id || ''}
            onChange={(e) => onSelect(e.target.value)}
            className={`appearance-none rounded-xl border pl-2.5 pr-7 py-1.5 text-xs font-semibold outline-none ${selectCls}`}
          >
            {characters.map((c) => (
              <option key={c.id} value={c.id}>
                {c.name}
              </option>
            ))}
          </select>
          <ChevronDown className="w-3.5 h-3.5 pointer-events-none absolute right-2 top-1/2 -translate-y-1/2 opacity-70" />
        </div>
      </div>

      <div className={`flex flex-wrap gap-1.5 text-[11px] ${subCls}`}>
        <span className={isDark ? 'px-2 py-0.5 rounded-lg bg-slate-700 text-sky-200' : 'px-2 py-0.5 rounded-lg bg-sky-50 text-sky-800'}>
          身份：{identityMode === 'native_ai' ? '原生AI' : '角色扮演'}
        </span>
        <span className={isDark ? 'px-2 py-0.5 rounded-lg bg-slate-700 text-sky-200' : 'px-2 py-0.5 rounded-lg bg-sky-50 text-sky-800'}>
          时间：{timeMode === 'realtime' ? '自主感知' : timeMode === 'custom' ? '自定义虚拟' : '已关闭'}
        </span>
        <span className={isDark ? 'px-2 py-0.5 rounded-lg bg-slate-700 text-sky-200' : 'px-2 py-0.5 rounded-lg bg-sky-50 text-sky-800'}>
          回复：{replyMode === 'whole' ? '整体' : '分段'}
        </span>
        <span className={isDark ? 'px-2 py-0.5 rounded-lg bg-slate-700 text-sky-200' : 'px-2 py-0.5 rounded-lg bg-sky-50 text-sky-800'}>
          检索范围：{range}条
        </span>
      </div>
    </section>
  );
};
