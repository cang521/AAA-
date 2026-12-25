import React, { useState } from 'react';
import { MessageSquareText } from 'lucide-react';
import type { AiCharacter } from '../../../types';
import {
  MESSAGE_PAYLOAD_PRESETS,
  runMessageModeTest,
  type MessageModePreviewResult,
} from '../../../lib/testing/messageModeTestRunner';
import { TestReportView } from './TestReport';

interface MessageModeTestProps {
  character: AiCharacter;
  isDark: boolean;
}

export const MessageModeTest: React.FC<MessageModeTestProps> = ({ character, isDark }) => {
  const [running, setRunning] = useState(false);
  const [preview, setPreview] = useState<MessageModePreviewResult | null>(null);
  const [lastId, setLastId] = useState('three_distinct');

  const cardCls = isDark
    ? 'bg-slate-800/90 border-slate-700 text-slate-100'
    : 'bg-white border-sky-100 text-slate-800';
  const btnCls = isDark
    ? 'bg-slate-900 border-slate-700 text-sky-100'
    : 'bg-sky-50 border-sky-200 text-sky-900';

  const run = async (id: string) => {
    setLastId(id);
    setRunning(true);
    try {
      setPreview(await runMessageModeTest(character, id));
    } finally {
      setRunning(false);
    }
  };

  return (
    <div className="space-y-3">
      <section className={`rounded-2xl border p-3.5 shadow-sm space-y-2.5 ${cardCls}`}>
        <h2 className="text-sm font-bold flex items-center gap-1.5">
          <MessageSquareText className="w-4 h-4 text-sky-500" />
          消息发送方式测试（模拟诊断）
        </h2>
        <p className={isDark ? 'text-[11px] text-slate-300' : 'text-[11px] text-slate-600'}>
          预览整体发送与分段发送在聊天气泡中的真实拆分/合并结果。
        </p>
        <div className="grid grid-cols-2 gap-2">
          {MESSAGE_PAYLOAD_PRESETS.map((p) => (
            <button
              key={p.id}
              disabled={running}
              onClick={() => void run(p.id)}
              className={`text-left rounded-xl border px-2.5 py-2 text-[11px] font-semibold disabled:opacity-50 ${btnCls}`}
            >
              {p.label}
            </button>
          ))}
        </div>
      </section>

      {preview && (
        <section className={`rounded-2xl border p-3 space-y-3 text-xs ${cardCls}`}>
          <div>
            <div className="font-bold mb-1.5">整体发送预览（{preview.wholeBubbles.length} 条气泡）</div>
            <div className="space-y-1.5">
              {preview.wholeBubbles.map((b, i) => (
                <div
                  key={i}
                  className={`rounded-2xl rounded-tl-sm px-3 py-2 whitespace-pre-wrap ${
                    isDark ? 'bg-slate-700 text-slate-100' : 'bg-sky-50 text-slate-800 border border-sky-100'
                  }`}
                >
                  {b}
                </div>
              ))}
            </div>
          </div>

          <div>
            <div className="font-bold mb-1.5">分段发送预览（{preview.splitBubbles.length} 条气泡）</div>
            <div className="space-y-1.5">
              {preview.splitBubbles.map((b, i) => (
                <div
                  key={i}
                  className={`rounded-2xl rounded-tl-sm px-3 py-2 whitespace-pre-wrap ${
                    isDark ? 'bg-emerald-900/50 text-emerald-100' : 'bg-emerald-50 text-emerald-900 border border-emerald-100'
                  }`}
                >
                  {b}
                </div>
              ))}
            </div>
          </div>
        </section>
      )}

      <TestReportView
        report={preview?.report || null}
        isDark={isDark}
        onRetry={() => void run(lastId)}
      />
    </div>
  );
};
