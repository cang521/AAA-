import React from 'react';
import {
  OfflineMessageSegment,
  parseLegacyTextToSegments,
} from '../../../lib/offline/offlineSegments';

/**
 * 复用线下模式的括号分段解析器 `parseLegacyTextToSegments`，
 * 同时兼容旧版小剧场消息中单独存储的 `legacyAction`（默认展示在正文之前）。
 */
export function parseTheaterMessageSegments(
  text: string,
  legacyAction?: string
): OfflineMessageSegment[] {
  const cleanText = typeof text === 'string' ? text : '';
  const cleanLegacyAction = typeof legacyAction === 'string' ? legacyAction.trim() : '';

  if (cleanLegacyAction && !cleanText.includes(cleanLegacyAction)) {
    const inner = cleanLegacyAction.replace(/^[（\(]+|[）\)]+$/g, '').trim();
    const combined = inner
      ? cleanText.trim()
        ? `（${inner}）\n${cleanText}`
        : `（${inner}）`
      : cleanText;
    return parseLegacyTextToSegments(combined);
  }

  return parseLegacyTextToSegments(cleanText);
}

interface TheaterFormattedTextProps {
  text: string;
  legacyAction?: string;
  className?: string;
  compact?: boolean;
}

/**
 * 统一的小剧场气泡 / 输入预览文本渲染器：
 * - 括号及括号内文字（动作、神态、环境、旁白）：中性灰 #5F7182（深色模式 zinc-400）
 * - 括号外台词：正常文本色 #1F3A52（深色模式 zinc-100）
 */
export const TheaterFormattedText: React.FC<TheaterFormattedTextProps> = ({
  text,
  legacyAction,
  className = '',
  compact = false,
}) => {
  const segments = parseTheaterMessageSegments(text, legacyAction);

  if (segments.length === 0) {
    return (
      <div className={`whitespace-pre-wrap break-words leading-relaxed text-[#1F3A52] dark:text-zinc-100 ${className}`}>
        {text}
      </div>
    );
  }

  return (
    <div className={`${compact ? 'space-y-1' : 'space-y-1.5'} text-left ${className}`}>
      {segments.map((seg, idx) =>
        seg.type === 'action' ? (
          <p
            key={idx}
            className="text-[#5F7182] dark:text-zinc-400 leading-relaxed whitespace-pre-wrap break-words"
          >
            {seg.text}
          </p>
        ) : (
          <p
            key={idx}
            className="text-[#1F3A52] dark:text-zinc-100 font-medium leading-relaxed whitespace-pre-wrap break-words"
          >
            {seg.text}
          </p>
        )
      )}
    </div>
  );
};
