/**
 * RealtimeExecutionStatusCapsule.tsx
 * Ice-blue capsule status bar for real-time tool execution in the chat view.
 * Features dynamic SVG icons with smooth animations matching section VII specifications.
 */

import React from 'react';
import { ToolExecutionStatus } from '../../lib/agent/ToolRegistry';

interface RealtimeExecutionStatusCapsuleProps {
  toolName?: string;
  toolId?: string;
  status: ToolExecutionStatus;
  statusText?: string;
}

export const RealtimeExecutionStatusCapsule: React.FC<RealtimeExecutionStatusCapsuleProps> = ({
  toolId,
  toolName = '执行任务',
  status,
  statusText,
}) => {
  if (status === 'idle') return null;

  const renderIcon = () => {
    switch (toolId) {
      case 'history_search':
        return (
          <svg className="w-4 h-4 text-[#008FD3] animate-pulse" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
            <circle cx="11" cy="11" r="8" />
            <path d="m21 21-4.35-4.35" />
            <path d="M7 11h4" />
          </svg>
        );
      case 'memory_recall':
        return (
          <svg className="w-4 h-4 text-[#008FD3] animate-spin" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
            <path d="M12 2v4m0 12v4M4.93 4.93l2.83 2.83m8.48 8.48l2.83 2.83M2 12h4m12 0h4M4.93 19.07l2.83-2.83m8.48-8.48l2.83-2.83" />
          </svg>
        );
      case 'screen_view':
        return (
          <svg className="w-4 h-4 text-[#008FD3] animate-bounce" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
            <rect width="20" height="14" x="2" y="5" rx="2" />
            <circle cx="12" cy="12" r="3" />
          </svg>
        );
      case 'app_lock':
        return (
          <svg className="w-4 h-4 text-rose-500" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
            <rect width="18" height="11" x="3" y="11" rx="2" ry="2" />
            <path d="M7 11V7a5 5 0 0 1 10 0v4" />
          </svg>
        );
      case 'app_unlock':
        return (
          <svg className="w-4 h-4 text-[#008FD3]" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
            <rect width="18" height="11" x="3" y="11" rx="2" ry="2" />
            <path d="M7 11V7a5 5 0 0 1 9.9-1" />
          </svg>
        );
      default:
        return status === 'success' ? (
          <svg className="w-4 h-4 text-emerald-500" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
            <path d="M20 6 9 17l-5-5" />
          </svg>
        ) : (
          <svg className="w-4 h-4 text-[#008FD3] animate-spin" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
            <path d="M21 12a9 9 0 1 1-6.219-8.56" />
          </svg>
        );
    }
  };

  const displayText = statusText || (status === 'success' ? `${toolName} 执行成功` : status === 'failed' ? `${toolName} 执行失败` : `正在执行 ${toolName}……`);

  return (
    <div className="flex items-center justify-center my-2">
      <div className="inline-flex items-center gap-2 px-3.5 py-1.5 rounded-full bg-[#F0FAFF] border border-[#CDE8F5] shadow-xs text-xs text-[#285574] backdrop-blur-xs animate-in fade-in duration-200">
        <div className="shrink-0">{renderIcon()}</div>
        <span className="font-medium tracking-tight truncate max-w-[260px]">{displayText}</span>
      </div>
    </div>
  );
};
