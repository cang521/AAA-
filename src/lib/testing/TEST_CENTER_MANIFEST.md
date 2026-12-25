# 集中式即时功能测试中心维护与拆卸清单（TEST_CENTER_MANIFEST）

更新时间：2026-12-25  
核心原则：**测试模块可以调用正式业务公开接口，正式业务模块严禁依赖测试模块。**

---

## 一、模块与文件映射表

| 模块ID | 模块名称 | 界面文件（`src/components/apps/testing/`） | 逻辑文件（`src/lib/testing/`） | Android原生文件（`android/.../testing/`） |
|---|---|---|---|---|
| `basic` | 基础运行诊断（原有长期保留） | `TestingApp.tsx` | `diagnosticsClient.ts` | `ProactiveDiagnosticWorker.java` + `plugins/DiagnosticsPlugin.java` |
| `proactive` | 2. AI主动消息测试 | `ProactiveTest.tsx` | `proactiveTestRunner.ts` | `DiagnosticTestRunner.java` |
| `life_state` | 3. 生活状态感知测试 | `LifeStateTest.tsx` | `lifeStateTestRunner.ts` | `DiagnosticLifeState.java` + `DiagnosticTestRunner.java` |
| `dnd` | 4. 免打扰与恢复测试 | `DndTest.tsx` | `dndTestRunner.ts` | — |
| `followup` | 5. WAIT及追问测试 | `FollowUpTest.tsx` | `followUpTestRunner.ts` | — |
| `dormancy` | 6. 角色休眠测试 | `DormancyTest.tsx` | `dormancyTestRunner.ts` | — |
| `memory` | 7. 记忆与上下文检索测试 | `MemoryTest.tsx` | `memoryTestRunner.ts` | `DiagnosticTestRunner.java` |
| `time` | 8. 时间感知测试 | `TimeTest.tsx` | `timeTestRunner.ts` | `DiagnosticClock.java` |
| `identity` | 9. AI身份模式测试 | `IdentityTest.tsx` | `identityTestRunner.ts` | — |
| `message_mode` | 10. 消息发送方式测试 | `MessageModeTest.tsx` | `messageModeTestRunner.ts` | — |
| `app_usage` | 11. 应用使用监测测试 | `AppUsageTest.tsx` | `appUsageTestRunner.ts` | — |
| `theater_memory` | 12. 小剧场记忆与检索测试 | `TheaterMemoryTest.tsx` | `theaterMemoryTestRunner.ts` | — |
| `theater_transition` | 13. 剧场与微信衔接测试 | `TheaterTransitionTest.tsx` | `theaterTransitionTestRunner.ts` | — |
| `core` | 公共架构（首页/角色/报告/历史/自检） | `TestHome.tsx`、`TestCharacterSelector.tsx`、`TestReport.tsx`、`TestHistory.tsx` | `testTypes.ts`、`testRegistry.ts`、`testRunner.ts`、`testContext.ts`、`testClock.ts`、`testDataIsolation.ts`、`testReportStore.ts` | `DiagnosticTestContext.java`、`DiagnosticResult.java` |

---

## 二、测试模块注册位置

- 统一注册文件：`src/lib/testing/testRegistry.ts`（`TEST_MODULES` 与 `collectSelfCheckTasks` 动态 `import`）
- 页面路由分发：`src/components/apps/testing/TestingApp.tsx` 的 `renderSection()`
- Android 原生通信桥（复用现有插件，未新增插件）：`android/app/src/main/java/com/aistudio/aiphone/plugins/DiagnosticsPlugin.java`（新增只读方法 `runScenarioDiagnostic`）

---

## 三、调用的正式业务公开接口（全部单向依赖）

- `src/lib/proactive/ProactiveGate.ts`：`proactiveGate.canSendProactiveMessage`
- `src/lib/proactive/proactiveStore.ts`：`loadProactiveSettings`、`loadProactiveRuntimeState`、`getCharacterProactiveRuntime`、`getActiveProactivePauseState`
- `src/lib/proactive/proactiveDormancy.ts`：`getCharacterDormancyState`、`evaluateCharacterDormancy`、`getDormancyTierLabel`、`formatLocalDateStr`
- `src/lib/proactive/proactiveLifeSignals.ts`：`detectLifeSignals`
- `src/lib/proactive/proactiveBusyParser.ts`：`parseUserBusyPauseIntent`、`isExplicitUserFreeIntent`、`isExplicitGlobalFreeIntent`
- `src/lib/proactive/proactiveSchema.ts`：`validateAndNormalizeProactiveResponse`、`describeInterventionOutcome`
- `src/lib/proactive/ongoingTopicsStore.ts`：`getActiveOngoingTopics`
- `src/lib/proactive/proactiveEngine.ts`：`proactiveEngine.generateProactiveMessage`（仅在用户主动切换“真实执行”时调用）
- `src/lib/proactive/proactiveNativeBridge.ts`：`isAndroidNativeRuntime`、`getNativeWorkerStatus`、`syncProactiveStateToNative`
- `src/lib/UnifiedMemoryRetriever.ts`：`retrieveUnifiedMemories`
- `src/lib/chatDb.ts`：`getRecentChatMessages`、`getAllChatMessagesForCharacter`、`deleteChatMessagesBatch`（仅清理带 `tc_` 测试标记记录）
- `src/lib/chatArchiveDb.ts`：`recallArchivedHistory`
- `src/lib/aiMemoryVaultDb.ts`：`getAiMemoryChunks`
- `src/lib/offline/OfflineSessionDb.ts`：`getSavedSessionsForCharacter`
- `src/lib/characterIdentity.ts`：`resolveCharacterIdentityMode`、`buildIdentityModeHeader`
- `src/lib/characterTimePerception.ts`：`resolveCharacterTimeConfig`、`resolveEffectiveCharacterNow`、`formatLocalDateTime`、`describeDayRelation`、`formatMessageTimestampForPrompt`、`buildTimePerceptionPromptBlock`
- `src/lib/wechatMultiBubble.ts`：`resolveCharacterReplyMode`、`applyCharacterReplyMode`
- `src/lib/agent/PermissionManager.ts`：`permissionManager.checkAiPermission`
- `src/lib/agent/AiCapabilityGuard.ts`：`aiCapabilityGuard.canExecute`
- `src/lib/apiConfigStore.ts`：`loadApiSettings`
- `src/lib/storage.ts`：`loadCharacters`、`loadApiLogs`
- `src/lib/agent/appUsageCalculator.ts`：`computeUsageFromEvents`、`formatRecentUsedLabel`、`formatUsageDuration`、`getLocalMidnightMs`、`APP_CONTINUOUS_PAUSE_GRACE_MS`
- `src/lib/theater/theaterMemory.ts`：`buildLayeredTheaterContext`、`buildFullTheaterSummaryDigest`、`searchTheaterSessionsList`、`formatTheaterCoPlayPromptBlockFromSessions`、`triggerPostTheaterWeChatReply`、`buildTheaterEndingEventId`、`formatRealDateShort`
- `src/lib/theater/theaterHistory.ts`：`truncateAndRollbackSession`
- `android/.../proactive/ProactiveBackgroundStore.java`：`hasStateSnapshot`、`getDeviceLifeState`、`searchMemoryIndexForCharacter`

---

## 四、测试专属存储键（独立命名空间）

所有新增测试中心数据统一使用前缀 `test_center_v1_`：
- `test_center_v1_reports`（结构化测试报告与历史记录，自动脱敏）
- `test_center_v1_selected_character_id`（当前测试目标角色 ID，不影响正式角色）
- `test_center_v1_tracked_records`（真实执行模式下产生的测试记录 ID 追踪表）

**严禁覆盖的正式前缀**：`phone_proactive_`、`proactive_`、`ai_phone_api_settings`、`ai_phone_messages`、`ai_phone_characters`、`ai_permissions`、`wechat_`。

---

## 五、如何单独移除某一项新增测试（示例：移除 `dormancy`）

1. 删除界面文件：`src/components/apps/testing/DormancyTest.tsx`
2. 删除逻辑文件：`src/lib/testing/dormancyTestRunner.ts`
3. 在 `src/lib/testing/testRegistry.ts` 中删除 `dormancy` 对应条目与 `switch` 分支
4. 在 `src/components/apps/testing/TestingApp.tsx` 中删除 `DormancyTest` 的 import 与 `case 'dormancy'`
5. （若该模块有独有原生类）删除对应 `Diagnostic*.java` 文件
6. 无需修改任何正式业务代码。

## 六、移除后需要执行的回归检查

- `npx tsc --noEmit`（确认无残留引用）
- `npm run build`（前端生产构建）
- `node --import tsx scripts/test-proactive-refactor.ts`
- `node --import tsx scripts/test-scene-policy.ts`

---

## 七、严禁删除的正式业务文件

- `src/lib/proactive/*`、`src/lib/agent/*`、`src/lib/aiReply/*`
- `src/lib/UnifiedMemoryRetriever.ts`、`src/lib/chatDb.ts`、`src/lib/storage.ts`
- `src/lib/characterIdentity.ts`、`src/lib/characterTimePerception.ts`、`src/lib/wechatMultiBubble.ts`
- `src/components/apps/WeChatApp.tsx`、`src/components/apps/AiPermissionsApp.tsx`、`src/components/apps/SettingsApp.tsx`
- `server.ts`
- `android/app/src/main/java/com/aistudio/aiphone/proactive/*`、`applock/*`、`guard/*`
- 原有基础测试：`TestingApp.tsx` 中 7 项状态监测与 5 项手动测试、`diagnosticsClient.ts`、`ProactiveDiagnosticWorker.java`、`DiagnosticsPlugin.java`

---

## 八、本次修改过的正式业务文件及原因

**无（0 个正式业务文件被修改）。**  
所有新增功能均完全复用现有正式公开接口，未在正式业务中植入任何 `isTesting` / `forceTest` / `skipPermission` / `ignoreDnd` 判断。
