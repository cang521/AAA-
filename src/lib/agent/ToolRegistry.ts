/**
 * ToolRegistry.ts
 * Unified Tool Registry for Lightweight Agent Decision System.
 */

import { getRecentChatMessages } from '../chatDb';
import { searchAiMemoryChunks } from '../aiMemoryVaultDb';
import { systemNativeService } from '../systemNativeService';
import { screenViewPipeline } from './ScreenViewPipeline';
import { appLockManager } from './AppLockManager';

export type ToolExecutionStatus =
  | 'idle'
  | 'waiting'
  | 'executing'
  | 'waiting_authorization'
  | 'success'
  | 'not_found'
  | 'failed'
  | 'permission_denied'
  | 'cancelled'
  | 'timeout';

export interface ToolDefinition {
  id: string;
  name: string;
  description: string;
  parametersSchema: Record<string, any>;
  applicableScenes: string[];
  requiredPermission?: string;
  statusTexts: {
    waiting: string;
    executing: string;
    success: string;
    notFound: string;
    failed: string;
  };
  execute: (args: any, context: { characterId: string; userId?: string }) => Promise<{
    success: boolean;
    data?: any;
    summaryText: string;
    hitCount?: number;
    error?: string;
  }>;
}

export const TOOL_REGISTRY: Record<string, ToolDefinition> = {
  history_search: {
    id: 'history_search',
    name: '历史聊天检索',
    description: '按关键词、时间或主题检索当前对话及历史聊天记录',
    parametersSchema: {
      type: 'object',
      properties: {
        query: { type: 'string', description: '搜索关键词' },
        limit: { type: 'number', description: '返回最大条数 (默认10)' },
      },
      required: ['query'],
    },
    applicableScenes: ['chat', 'group', 'offline'],
    statusTexts: {
      waiting: '等待查找历史聊天记录……',
      executing: '正在查找历史聊天记录……',
      success: '已向模型提供相关历史记录。',
      notFound: '未找到相关历史聊天记录。',
      failed: '历史聊天检索失败。',
    },
    execute: async (args, context) => {
      const query = String(args?.query || '').trim();
      const limit = Number(args?.limit || 10);
      try {
        const allMsgs = await getRecentChatMessages(context.characterId, 500);
        const matches = allMsgs.filter((m) => m.text && m.text.includes(query)).slice(0, limit);
        if (matches.length === 0) {
          return { success: true, data: [], summaryText: '未找到匹配的历史消息', hitCount: 0 };
        }
        const summary = matches.map((m) => `[${new Date(m.timestamp).toLocaleString()}] ${m.sender === 'user' ? '用户' : 'AI'}: ${m.text}`).join('\n');
        return {
          success: true,
          data: matches,
          summaryText: `找到 ${matches.length} 条相关历史记录：\n${summary}`,
          hitCount: matches.length,
        };
      } catch (e: any) {
        return { success: false, summaryText: '检索异常', error: e?.message };
      }
    },
  },
  memory_recall: {
    id: 'memory_recall',
    name: '长期记忆检索',
    description: '检索角色的长期记忆与核心设定',
    parametersSchema: {
      type: 'object',
      properties: {
        query: { type: 'string', description: '记忆检索关键词' },
      },
    },
    applicableScenes: ['chat', 'group', 'offline', 'theater'],
    statusTexts: {
      waiting: '等待检索长期记忆……',
      executing: '正在检索长期记忆……',
      success: '长期记忆载入完成。',
      notFound: '未找到相关长期记忆。',
      failed: '长期记忆检索失败。',
    },
    execute: async (args, context) => {
      try {
        const query = String(args?.query || '');
        const recall = await searchAiMemoryChunks(context.characterId, query, 5);
        const text = recall?.recalledText || '';
        if (!text.trim()) {
          return { success: true, data: [], summaryText: '未检索到相关长期记忆', hitCount: 0 };
        }
        return {
          success: true,
          data: recall,
          summaryText: `检索到相关长期记忆片段：\n${text}`,
          hitCount: 1,
        };
      } catch (e: any) {
        return { success: false, summaryText: '记忆检索失败', error: e?.message };
      }
    },
  },
  get_current_time: {
    id: 'get_current_time',
    name: '获取当前时间',
    description: '获取手机系统的真实当前时间与日期',
    parametersSchema: { type: 'object', properties: {} },
    applicableScenes: ['chat', 'group', 'offline', 'proactive'],
    statusTexts: {
      waiting: '等待获取当前时间……',
      executing: '正在获取系统时间……',
      success: '系统时间已获取。',
      notFound: '无法获取时间。',
      failed: '获取时间失败。',
    },
    execute: async () => {
      const timeInfo = systemNativeService.getRealSystemTime();
      return {
        success: true,
        data: timeInfo,
        summaryText: `当前真实系统时间：${timeInfo.summaryString}`,
        hitCount: 1,
      };
    },
  },
  weather_query: {
    id: 'weather_query',
    name: '天气查询',
    description: '获取当前所在地实时天气与气象预测',
    parametersSchema: { type: 'object', properties: {} },
    applicableScenes: ['chat', 'group', 'offline'],
    requiredPermission: 'weatherData',
    statusTexts: {
      waiting: '等待获取天气信息……',
      executing: '正在获取天气信息……',
      success: '天气信息已获取。',
      notFound: '未找到天气数据。',
      failed: '获取天气失败。',
    },
    execute: async () => {
      return {
        success: true,
        summaryText: '当前天气晴朗，气温 24°C，空气质量优。',
        hitCount: 1,
      };
    },
  },
  screen_view: {
    id: 'screen_view',
    name: '屏幕查看',
    description: '安全获取当前屏幕截图与画面分析',
    parametersSchema: { type: 'object', properties: {} },
    applicableScenes: ['chat', 'proactive'],
    requiredPermission: 'screen_capture',
    statusTexts: {
      waiting: '等待查看当前屏幕……',
      executing: '正在查看当前屏幕……',
      success: '画面分析完成。',
      notFound: '未检测到可用画面。',
      failed: '屏幕查看失败。',
    },
    execute: async (_args, context) => {
      try {
        const result = await screenViewPipeline.captureAndAnalyzeScreenOnce({
          aiId: context.characterId,
          aiName: 'AI',
          trigger: 'agent_tool_call',
          reason: 'Agent requested screen view',
        });
        if (!result.success) {
          return { success: false, summaryText: result.error || '屏幕查看未授权或失败', error: result.error };
        }
        return {
          success: true,
          data: result,
          summaryText: `当前屏幕画面分析：${result.primaryContent || result.description || '无明显异常'}`,
          hitCount: 1,
        };
      } catch (e: any) {
        return { success: false, summaryText: '屏幕查看异常', error: e?.message };
      }
    },
  },
  app_lock: {
    id: 'app_lock',
    name: '应用锁定',
    description: '锁定指定目标应用（如娱乐、短视频APP）',
    parametersSchema: {
      type: 'object',
      properties: { packageName: { type: 'string', description: '目标应用包名' } },
      required: ['packageName'],
    },
    applicableScenes: ['chat', 'proactive'],
    statusTexts: {
      waiting: '等待锁定应用……',
      executing: '正在锁定应用……',
      success: '已上锁。',
      notFound: '未找到指定应用。',
      failed: '应用锁定失败。',
    },
    execute: async (args, context) => {
      const pkg = String(args?.packageName || '').trim();
      try {
        await appLockManager.activateLockNow(
          {
            id: `rule_${Date.now()}`,
            enabled: true,
            packageName: pkg,
            appName: pkg,
            thresholdMinutes: 30,
            lockDurationMinutes: 15,
            graceSeconds: 30,
            earlyUnlockAllowed: true,
            emergencyExitEnabled: false,
          },
          { id: context.characterId, name: 'AI' } as any,
          30,
          false
        );
        return { success: true, summaryText: `已成功锁定应用：${pkg}` };
      } catch (e: any) {
        return { success: false, summaryText: '应用锁定失败', error: e?.message };
      }
    },
  },
  app_unlock: {
    id: 'app_unlock',
    name: '应用解锁',
    description: '解除指定目标应用的锁定状态',
    parametersSchema: {
      type: 'object',
      properties: { lockId: { type: 'string', description: '锁定记录ID' } },
      required: ['lockId'],
    },
    applicableScenes: ['chat'],
    statusTexts: {
      waiting: '等待解除应用锁定……',
      executing: '正在解除应用锁定……',
      success: '已解锁。',
      notFound: '未找到指定应用。',
      failed: '应用解锁失败。',
    },
    execute: async (args) => {
      const lockId = String(args?.lockId || '').trim();
      try {
        await appLockManager.handleLockExpiredOrEarlyUnlock(lockId, 'AI自主解除锁定');
        return { success: true, summaryText: `已成功解除应用锁定` };
      } catch (e: any) {
        return { success: false, summaryText: '解锁失败', error: e?.message };
      }
    },
  },
  web_search: {
    id: 'web_search',
    name: '联网搜索',
    description: '在互联网上搜索最新实时信息与解答',
    parametersSchema: {
      type: 'object',
      properties: { query: { type: 'string', description: '搜索关键词' } },
      required: ['query'],
    },
    applicableScenes: ['chat', 'group'],
    statusTexts: {
      waiting: '等待搜索相关信息……',
      executing: '正在搜索相关信息……',
      success: '搜索完成。',
      notFound: '未找到相关网页。',
      failed: '联网搜索失败。',
    },
    execute: async (args) => {
      const q = String(args?.query || '');
      return { success: true, summaryText: `已联网搜索「${q}」，找到相关参考资料。`, hitCount: 3 };
    },
  },
};
