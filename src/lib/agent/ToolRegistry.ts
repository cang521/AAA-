/**
 * ToolRegistry.ts
 * Unified Tool Registry for Lightweight Agent Decision System.
 */

import { getRecentChatMessages } from '../chatDb';
import { searchAiMemoryChunks } from '../aiMemoryVaultDb';
import { systemNativeService } from '../systemNativeService';
import { weatherService } from '../weatherService';
import { loadCharacters, loadFromStorage } from '../storage';
import { AiPermissions } from '../../types';
import { aiCapabilityGuard } from './AiCapabilityGuard';
import { screenViewPipeline } from './ScreenViewPipeline';
import { androidPermissionBridgeClient } from './AndroidPermissionBridgeClient';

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
      const lowerQuery = query.toLowerCase();
      const limit = Math.max(1, Math.min(50, Number(args?.limit || 10)));
      if (!query) {
        return { success: false, summaryText: '请提供检索关键词', hitCount: 0 };
      }
      try {
        const character = loadCharacters().find((c) => c.id === context.characterId);
        const maxSearchable =
          typeof character?.maxSearchableMessages === 'number' && character.maxSearchableMessages >= 30
            ? Math.min(10000, character.maxSearchableMessages)
            : 100;
        const allMsgs = await getRecentChatMessages(context.characterId, maxSearchable);
        const matches = allMsgs
          .filter((m) => m.text && m.text.toLowerCase().includes(lowerQuery))
          .slice(0, limit);
        if (matches.length === 0) {
          return {
            success: true,
            data: [],
            summaryText: `在最近 ${maxSearchable} 条本地聊天记录中未找到匹配「${query}」的消息`,
            hitCount: 0,
          };
        }
        const summary = matches
          .map((m) => `[${new Date(m.timestamp).toLocaleString()}] ${m.sender === 'user' ? '用户' : 'AI'}: ${m.text}`)
          .join('\n');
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
        const query = String(args?.query || '').trim();
        if (!query) {
          return { success: true, data: [], summaryText: '未提供记忆检索关键词', hitCount: 0 };
        }
        const recall = await searchAiMemoryChunks(context.characterId, query, 5);
        const text = recall?.recalledText || '';
        const hitCount = Array.isArray(recall?.matchedChunks) ? recall.matchedChunks.length : 0;
        if (!text.trim() || hitCount === 0) {
          return { success: true, data: [], summaryText: '未检索到相关长期记忆', hitCount: 0 };
        }
        return {
          success: true,
          data: recall,
          summaryText: `检索到 ${hitCount} 条相关长期记忆片段：\n${text}`,
          hitCount,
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
      const guard = aiCapabilityGuard.canExecute('weather_data');
      if (!guard.allowed) {
        return {
          success: false,
          summaryText: guard.reason || '已开启「今天别打扰我」，天气数据访问已暂停',
          error: 'PAUSED_BY_USER',
        };
      }
      const permissions = loadFromStorage<AiPermissions | null>('phone_ai_permissions', null);
      if (permissions?.appAccess?.weatherData === false) {
        return {
          success: false,
          summaryText: '天气数据访问权限未开启',
          error: 'PERMISSION_DENIED',
        };
      }
      try {
        const weather = await weatherService.getWeather(false);
        if (!weather || !weather.city) {
          return {
            success: false,
            summaryText: '暂未获取到有效天气数据，请先在天气应用中配置位置或刷新',
            hitCount: 0,
          };
        }
        const aqiPart = weather.airQuality?.label ? `，空气质量${weather.airQuality.label}` : '';
        const rangePart =
          typeof weather.tempMin === 'number' && typeof weather.tempMax === 'number'
            ? `（今日 ${weather.tempMin}°C～${weather.tempMax}°C）`
            : '';
        return {
          success: true,
          data: weather,
          summaryText: `${weather.city}当前${weather.condition}，气温 ${weather.temp}°C${rangePart}，湿度 ${weather.humidity}%${aqiPart}。`,
          hitCount: 1,
        };
      } catch (e: any) {
        return { success: false, summaryText: '天气查询失败', error: e?.message };
      }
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
      const guard = aiCapabilityGuard.canExecute('screen_view');
      if (!guard.allowed) {
        return {
          success: false,
          summaryText: guard.reason || '已开启「今天别打扰我」，屏幕查看已暂停',
          error: 'PAUSED_BY_USER',
        };
      }
      try {
        const character = loadCharacters().find((c) => c.id === context.characterId);
        const result = await screenViewPipeline.captureAndAnalyzeScreenOnce({
          aiId: context.characterId,
          aiName: character?.name || 'AI',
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
    requiredPermission: 'app_time_limit',
    statusTexts: {
      waiting: '等待锁定应用……',
      executing: '正在锁定应用……',
      success: '已上锁。',
      notFound: '未找到指定应用。',
      failed: '应用锁定失败。',
    },
    execute: async (args) => {
      const guard = aiCapabilityGuard.canExecute('app_time_limit');
      if (!guard.allowed) {
        return {
          success: false,
          summaryText: guard.reason || '已开启「今天别打扰我」，应用限时锁定已暂停',
          error: 'PAUSED_BY_USER',
        };
      }
      const pkg = String(args?.packageName || '').trim();
      if (!pkg) {
        return { success: false, summaryText: '未指定目标应用包名', error: 'MISSING_PACKAGE_NAME' };
      }
      return {
        success: false,
        data: { packageName: pkg },
        summaryText:
          '当前策略已关闭直接强制锁定入口；应用限时管理仅通过原生定时监测与单次用户授权询问流程触发。',
        error: 'DIRECT_LOCK_DISABLED',
      };
    },
  },
  app_unlock: {
    id: 'app_unlock',
    name: '应用解锁',
    description: '解除指定目标应用的锁定状态',
    parametersSchema: {
      type: 'object',
      properties: {
        lockId: { type: 'string', description: '锁定记录ID' },
        request: { type: 'string', description: '用户解锁请求说明' },
      },
      required: ['lockId'],
    },
    applicableScenes: ['chat'],
    requiredPermission: 'app_time_limit',
    statusTexts: {
      waiting: '等待解除应用锁定……',
      executing: '正在解除应用锁定……',
      success: '已解锁。',
      notFound: '未找到指定应用。',
      failed: '应用解锁失败。',
    },
    execute: async (args, context) => {
      const guard = aiCapabilityGuard.canExecute('app_time_limit');
      if (!guard.allowed) {
        return {
          success: false,
          summaryText: guard.reason || '已开启「今天别打扰我」，应用解锁审批已暂停',
          error: 'PAUSED_BY_USER',
        };
      }
      const lockId = String(args?.lockId || '').trim();
      const requestText = String(args?.request || lockId || '提前解锁').trim();
      try {
        const res = await androidPermissionBridgeClient.requestSceneUnlock(
          context.characterId,
          requestText
        );
        return {
          success: res.success,
          summaryText:
            res.message ||
            (res.success ? `已提交解锁请求（${requestText}）` : '未能解除应用锁定'),
          data: { lockId, request: requestText },
          error: res.success ? undefined : 'UNLOCK_FAILED',
        };
      } catch (e: any) {
        return { success: false, summaryText: '应用解锁失败', error: e?.message };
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
      const q = String(args?.query || '').trim();
      return {
        success: false,
        data: { query: q },
        summaryText: '当前未接入真实联网搜索服务，暂无法执行联网查询。',
        hitCount: 0,
        error: 'NOT_IMPLEMENTED',
      };
    },
  },
};
