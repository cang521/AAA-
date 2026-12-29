/**
 * testRegistry.ts
 * Single centralized registry for all added Testing Center modules.
 *
 * Future removal of any single test module ONLY requires:
 *  1. Deleting its UI file under src/components/apps/testing/
 *  2. Deleting its runner file under src/lib/testing/
 *  3. Removing its entry from TEST_MODULES below (and lazy import map)
 *  4. Deleting any module-exclusive Android helper if present
 *
 * Zero production modules depend on this registry.
 */

import type { AiCharacter } from '../../types';
import type { TestModuleDefinition, TestReport } from './testTypes';
import type { SelfCheckTask } from './testRunner';

export const TEST_MODULES: TestModuleDefinition[] = [
  {
    id: 'proactive',
    order: 2,
    title: 'AI主动消息测试',
    shortTitle: '主动消息',
    description: '模拟未联系时长、冷却期结束与每日上限，检查触发条件与Gate拦截链。',
    accentColor: 'sky',
    supportsRealMode: true,
    includedInSelfCheck: true,
    uiFile: 'src/components/apps/testing/ProactiveTest.tsx',
    runnerFile: 'src/lib/testing/proactiveTestRunner.ts',
    nativeFile: 'android/app/src/main/java/com/aistudio/aiphone/testing/DiagnosticTestRunner.java',
  },
  {
    id: 'life_state',
    order: 3,
    title: '生活状态感知测试',
    shortTitle: '生活状态',
    description: '模拟睡觉活跃、晨间解锁、短视频/游戏等场景，严格遵守应用感知权限边界。',
    accentColor: 'indigo',
    supportsRealMode: false,
    includedInSelfCheck: true,
    uiFile: 'src/components/apps/testing/LifeStateTest.tsx',
    runnerFile: 'src/lib/testing/lifeStateTestRunner.ts',
    nativeFile: 'android/app/src/main/java/com/aistudio/aiphone/testing/DiagnosticLifeState.java',
  },
  {
    id: 'dnd',
    order: 4,
    title: '免打扰与恢复测试',
    shortTitle: '免打扰',
    description: '验证 USER_MANUAL/USER_EXPLICIT/AI_INFERRED 优先级、到期恢复与双角色隔离。',
    accentColor: 'amber',
    supportsRealMode: false,
    includedInSelfCheck: true,
    uiFile: 'src/components/apps/testing/DndTest.tsx',
    runnerFile: 'src/lib/testing/dndTestRunner.ts',
  },
  {
    id: 'followup',
    order: 5,
    title: 'WAIT及追问测试',
    shortTitle: 'WAIT追问',
    description: '验证五种介入模式、WAIT不预存正文、过期清理与重复事件拦截。',
    accentColor: 'teal',
    supportsRealMode: false,
    includedInSelfCheck: true,
    uiFile: 'src/components/apps/testing/FollowUpTest.tsx',
    runnerFile: 'src/lib/testing/followUpTestRunner.ts',
  },
  {
    id: 'dormancy',
    order: 6,
    title: '角色休眠测试',
    shortTitle: '角色休眠',
    description: '模拟从未聊天到30天未联系、手动休眠与唤醒规则，绝不改动真实互动时间。',
    accentColor: 'slate',
    supportsRealMode: false,
    includedInSelfCheck: true,
    uiFile: 'src/components/apps/testing/DormancyTest.tsx',
    runnerFile: 'src/lib/testing/dormancyTestRunner.ts',
  },
  {
    id: 'memory',
    order: 7,
    title: '记忆与上下文检索测试',
    shortTitle: '记忆检索',
    description: '逐源检测聊天、归档、记忆库、线下经历、约定与原生索引，验证 30~10000 条范围。',
    accentColor: 'cyan',
    supportsRealMode: true,
    includedInSelfCheck: true,
    uiFile: 'src/components/apps/testing/MemoryTest.tsx',
    runnerFile: 'src/lib/testing/memoryTestRunner.ts',
  },
  {
    id: 'time',
    order: 8,
    title: '时间感知测试',
    shortTitle: '时间感知',
    description: '验证多消息独立时间戳、跨天/月/年、自定义虚拟时间倍率/暂停与关闭模式。',
    accentColor: 'blue',
    supportsRealMode: false,
    includedInSelfCheck: true,
    uiFile: 'src/components/apps/testing/TimeTest.tsx',
    runnerFile: 'src/lib/testing/timeTestRunner.ts',
    nativeFile: 'android/app/src/main/java/com/aistudio/aiphone/testing/DiagnosticClock.java',
  },
  {
    id: 'identity',
    order: 9,
    title: 'AI身份模式测试',
    shortTitle: '身份模式',
    description: '对比原生AI与角色扮演提示词组装，检测是否存在强制假装真人冲突。',
    accentColor: 'violet',
    supportsRealMode: true,
    includedInSelfCheck: true,
    uiFile: 'src/components/apps/testing/IdentityTest.tsx',
    runnerFile: 'src/lib/testing/identityTestRunner.ts',
  },
  {
    id: 'message_mode',
    order: 10,
    title: '消息发送方式测试',
    shortTitle: '发送方式',
    description: '预览单条/多段/换行/表情消息在整体与分段模式下的气泡结果与完整性。',
    accentColor: 'emerald',
    supportsRealMode: false,
    includedInSelfCheck: true,
    uiFile: 'src/components/apps/testing/MessageModeTest.tsx',
    runnerFile: 'src/lib/testing/messageModeTestRunner.ts',
  },
  {
    id: 'app_usage',
    order: 11,
    title: '应用使用监测测试',
    shortTitle: '应用监测',
    description: '12项模拟验证跨午夜拆分、5分钟暂停接续、独立总亮屏、真实日期文案与系统包过滤。',
    accentColor: 'sky',
    supportsRealMode: false,
    includedInSelfCheck: true,
    uiFile: 'src/components/apps/testing/AppUsageTest.tsx',
    runnerFile: 'src/lib/testing/appUsageTestRunner.ts',
  },
  {
    id: 'theater_memory',
    order: 12,
    title: '小剧场记忆与检索测试',
    shortTitle: '剧场记忆',
    description: '验证突破60条召回、500+条全历史摘要、双时间戳、跨日期/原话检索、隔离与回滚清理。',
    accentColor: 'indigo',
    supportsRealMode: false,
    includedInSelfCheck: true,
    uiFile: 'src/components/apps/testing/TheaterMemoryTest.tsx',
    runnerFile: 'src/lib/testing/theaterMemoryTestRunner.ts',
  },
  {
    id: 'theater_transition',
    order: 13,
    title: '剧场与微信衔接测试',
    shortTitle: '剧场衔接',
    description: '验证共游感知、暂退不总结、完整总结不截断、单次幂等恢复真身微信及虚构/现实隔离。',
    accentColor: 'teal',
    supportsRealMode: false,
    includedInSelfCheck: true,
    uiFile: 'src/components/apps/testing/TheaterTransitionTest.tsx',
    runnerFile: 'src/lib/testing/theaterTransitionTestRunner.ts',
  },
  {
    id: 'proactive_overhaul',
    order: 14,
    title: '主动系统专项11项测试',
    shortTitle: '专项11项',
    description: '11项零API隔离模拟：应用档位、5分钟接续、取消默认夜间免打扰、事项清理防复活、WAIT与诊断。',
    accentColor: 'sky',
    supportsRealMode: false,
    includedInSelfCheck: true,
    uiFile: 'src/components/apps/testing/ProactiveOverhaulTest.tsx',
    runnerFile: 'src/lib/testing/proactiveOverhaulTestRunner.ts',
  },
];

export function getRegisteredTestModule(moduleId: string): TestModuleDefinition | undefined {
  return TEST_MODULES.find((m) => m.id === moduleId);
}

/**
 * Dynamically collect zero-cost simulated self-check tasks from all registered modules.
 * Using dynamic import guarantees removing a single module file + registry entry
 * cleanly decouples it from the self-check suite.
 */
export async function collectSelfCheckTasks(character: AiCharacter): Promise<SelfCheckTask[]> {
  const tasks: SelfCheckTask[] = [];
  for (const mod of TEST_MODULES) {
    if (!mod.includedInSelfCheck) continue;
    try {
      switch (mod.id) {
        case 'proactive': {
          const { getProactiveSelfCheckTasks } = await import('./proactiveTestRunner');
          tasks.push(...getProactiveSelfCheckTasks(character));
          break;
        }
        case 'life_state': {
          const { getLifeStateSelfCheckTasks } = await import('./lifeStateTestRunner');
          tasks.push(...getLifeStateSelfCheckTasks(character));
          break;
        }
        case 'dnd': {
          const { getDndSelfCheckTasks } = await import('./dndTestRunner');
          tasks.push(...getDndSelfCheckTasks(character));
          break;
        }
        case 'followup': {
          const { getFollowUpSelfCheckTasks } = await import('./followUpTestRunner');
          tasks.push(...getFollowUpSelfCheckTasks(character));
          break;
        }
        case 'dormancy': {
          const { getDormancySelfCheckTasks } = await import('./dormancyTestRunner');
          tasks.push(...getDormancySelfCheckTasks(character));
          break;
        }
        case 'memory': {
          const { getMemorySelfCheckTasks } = await import('./memoryTestRunner');
          tasks.push(...getMemorySelfCheckTasks(character));
          break;
        }
        case 'time': {
          const { getTimeSelfCheckTasks } = await import('./timeTestRunner');
          tasks.push(...getTimeSelfCheckTasks(character));
          break;
        }
        case 'identity': {
          const { getIdentitySelfCheckTasks } = await import('./identityTestRunner');
          tasks.push(...getIdentitySelfCheckTasks(character));
          break;
        }
        case 'message_mode': {
          const { getMessageModeSelfCheckTasks } = await import('./messageModeTestRunner');
          tasks.push(...getMessageModeSelfCheckTasks(character));
          break;
        }
        case 'app_usage': {
          const { getAppUsageSelfCheckTasks } = await import('./appUsageTestRunner');
          tasks.push(...getAppUsageSelfCheckTasks(character));
          break;
        }
        case 'theater_memory': {
          const { getTheaterMemorySelfCheckTasks } = await import('./theaterMemoryTestRunner');
          tasks.push(...getTheaterMemorySelfCheckTasks(character));
          break;
        }
        case 'theater_transition': {
          const { getTheaterTransitionSelfCheckTasks } = await import('./theaterTransitionTestRunner');
          tasks.push(...getTheaterTransitionSelfCheckTasks(character));
          break;
        }
        case 'proactive_overhaul': {
          const { getProactiveOverhaulSelfCheckTasks } = await import('./proactiveOverhaulTestRunner');
          tasks.push(...getProactiveOverhaulSelfCheckTasks(character));
          break;
        }
        default:
          break;
      }
    } catch {
      tasks.push({
        moduleId: mod.id,
        moduleTitle: mod.title,
        taskName: `${mod.title} 模块未加载`,
        run: async (): Promise<TestReport> => ({
          testId: `tc_missing_${mod.id}_${Date.now()}`,
          moduleId: mod.id,
          scenarioId: 'module_missing',
          testName: `${mod.title} 模块加载检查`,
          characterId: character.id,
          characterName: character.name,
          testMode: 'simulate',
          startedAt: Date.now(),
          finishedAt: Date.now(),
          durationMs: 0,
          status: 'UNSUPPORTED',
          steps: [{ id: 'load', label: '模块未安装或已移除', status: 'skipped' }],
          expectedResult: '模块正常加载',
          actualResult: '模块文件不存在或已独立拆卸',
          apiCallCount: 0,
          tokenUsage: 0,
          affectedRecords: [],
        }),
      });
    }
  }
  return tasks;
}
