# AI 小手机系统专项重构与功能补全进度文档

更新时间：2026-12-24  
任务范围：Modules 01–10 增量重构（React/TS、Capacitor、Android Java、`server.ts`、本地存储）

---

## 一、模块完成状态总览

| 模块 | 内容 | 代码状态 | 涉及主要文件 | 自动化验证 | 真机验证 |
|---|---|---|---|---|---|
| M01 | 真实生活状态感知与 Android 原生联动 | 已完成 | `ProactiveBackgroundStore.java`, `NativeAppLimitMonitor.java`, `ProactiveBackgroundPlugin.java`, `proactiveLifeSignals.ts`, `proactiveNativeBridge.ts`, `proactiveEngine.ts`, `ProactiveNativeExecutor.java` | 已覆盖（S01–S03） | 待真机验证 |
| M02 | 免打扰来源区分、结构化判断与恢复 | 已完成 | `AiReplyExecutor.ts`, `turnMetaHelpers.ts`, `server.ts`, `proactiveBusyParser.ts`, `proactiveStore.ts` | 已覆盖（S04–S05） | 待真机验证 |
| M03 | WAIT 语义与追问残留清理 | 已完成 | `ProactiveNativeExecutor.java`, `ProactiveFollowUpWorker.java`, `proactiveSchema.ts`, `proactiveStore.ts` | 已覆盖（S06–S07） | 待真机验证 |
| M04 | 前后端与原生 API 配置统一 | 已完成 | `apiCapabilities.ts`, `proactiveNativeBridge.ts`, `ProactiveNativeExecutor.java` | 已覆盖（S08–S09） | 待真机验证 |
| M05 | 原生 AI 模式与角色扮演模式分离 | 已完成 | `types.ts`, `characterIdentity.ts`, `server.ts`, `proactiveNativeBridge.ts`, `ProactiveNativeExecutor.java`, `WeChatApp.tsx`, `CustomAiCreatorModal.tsx` | 已覆盖（S10–S11） | 待真机验证 |
| M06 | 消息双时间戳与独立时间感知 | 已完成 | `types.ts`, `characterTimePerception.ts`, `server.ts`, `AiReplyExecutor.ts`, `WeChatApp.tsx`, `proactiveNativeBridge.ts`, `ProactiveNativeExecutor.java` | 已覆盖（S12–S15） | 待真机验证 |
| M07 | 单角色独立消息发送模式（分段/整体） | 已完成 | `types.ts`, `wechatMultiBubble.ts`, `AiReplyExecutor.ts`, `ChatMessageBridge.ts`, `WeChatApp.tsx`, `proactiveNativeBridge.ts` | 已覆盖（S16–S17） | 待真机验证 |
| M08 | 主动消息统一跨源记忆检索与上下文连续性 | 已完成 | `UnifiedMemoryRetriever.ts`, `proactiveEngine.ts`, `server.ts`, `proactiveNativeBridge.ts` | 已覆盖（S18–S19） | 待真机验证 |
| M09 | 主动消息复盘、`OngoingTopic` 有效性及多事件关联 | 已完成 | `types.ts`, `ongoingTopicsStore.ts`, `proactiveStore.ts`, `proactiveEngine.ts`, `proactiveNativeBridge.ts`, `ProactiveNativeExecutor.java`, `server.ts` | 已覆盖（S20–S24） | 待真机验证 |
| M10 | 主动介入模式（`SEND`/`WAIT`/`SKIP`/`CLOSE`/`REVIEW_LATER`）、反馈与克制 | 已完成 | `types.ts`, `proactiveSchema.ts`, `ongoingTopicsStore.ts`, `proactiveEngine.ts`, `server.ts` | 已覆盖（S06–S07, S20–S24） | 待真机验证 |

---

## 二、核心根因修复与真实调用链

1. **M01 真实生活状态**：移除前端硬编码 `unlocked: true`；在 Android `ProactiveBackgroundStore` 中通过 `PowerManager.isInteractive()` 与 `KeyguardManager.isKeyguardLocked()` 采集真实状态，并受 `AiCapabilityGuard.isPaused` 与 `AppLockStore.isMonitoringEnabled` / `getMonitoredPackagesSet` 双重门控，未授权监控应用绝不记录包名与分类；`sleep_reeval`、`possible_wake_up`、`leisure_session_long` 均要求明确 `unlocked === true`。
2. **M02 免打扰来源与恢复**：取消将模型返回的大时长误升格为 `USER_EXPLICIT` 的逻辑，AI 推断暂停统一使用 `AI_INFERRED`（15–1440 分钟，按角色隔离），不得覆盖或延长用户手动/明确约定；7 类日常陈述/疑问句（如“我今天上班”“我好困”“你怎么还没有睡觉？”）全部不误触发免打扰；`turnMetaHelpers.ts` 与 `server.ts` 支持结构化 `pauseDecision`。
3. **M03 WAIT 与追问残留**：全局暂停生效时，`ProactiveNativeExecutor.java` 与 `ProactiveFollowUpWorker.java` 统一调用 `cancelFollowUpStepOnGlobalPause`，避免挂起步骤卡死；`proactiveSchema.ts` 强制非 `send` 决策清空 `messages` 与 `followUpPlan`。
4. **M04 API 配置统一**：`resolveTextGenerationConfig` 统一按“角色 `modelConfig` → `textApiConfig` → 全局 `apiConfig`”解析模型、`temperature`、`maxTokens`；`proactiveNativeBridge.ts` 同步完整配置；`ProactiveNativeExecutor.java` 移除硬编码 `gemini-2.5-flash` 回退，缺失模型或密钥时返回明确错误类型。
5. **M05 身份模式分离**：新增 `native_ai` 与 `roleplay`，新建角色留空人设默认 `native_ai`；`WeChatApp.tsx`「AI 人设与记忆管理」提供独立切换并同步到 `server.ts` 与 Android 原生。
6. **M06 双时间戳与独立时间感知**：AI 消息写入 `sentAt` / `generatedAt` / 可选 `virtualSentAt`；支持 `realtime`（自主感知）、`custom`（独立虚拟时间、自动流逝、流速、暂停、手动推进 +1 小时/+1 天）、`disabled`（隐藏真实时间与消息时间戳）；数据库真实时间戳永不被虚拟时间覆盖。
7. **M07 单角色发送模式**：`WeChatApp.tsx` 将原全局连发开关升级为按角色保存的「消息发送方式（分段发送 / 整体发送）」，`AiReplyExecutor.ts`、`ChatMessageBridge.ts` 与 `WeChatApp.tsx` 回退发送器统一走 `applyCharacterReplyMode`。
8. **M08 统一跨源记忆检索**：直接复用并增强 `UnifiedMemoryRetriever.ts`（新增 `provenance`、`sources`、`failedSources`、授权生活事件/约定/持续话题检索与严格角色隔离），通过 `buildProactiveMemoryContext` 接入 `proactiveEngine.ts`；当 `context_care=DENY` 时严格屏蔽全部记忆源。
9. **M09 `OngoingTopic` 与多事件关联**：新增 `ongoingTopicsStore.ts`，维护 `active/completed/cancelled/expired/uncertain` 生命周期；用户完成计划后自动标记 `completed` 并停止重复追问，明确拒绝标记 `cancelled`，重新提起自动恢复；支持多事件关键词关联；休眠角色返回空候选列表（0 额外模型调用）；同步活跃话题至 Android 原生。
10. **M10 介入模式与克制反馈**：扩展 `proactiveSchema.ts` 支持 `SEND` / `WAIT` / `SKIP` / `CLOSE` / `REVIEW_LATER`（`skip` / `review_later` 不关闭有效话题且不保存未来消息正文）；单次未回复问候不会降低角色活跃度，仅连续 2 次及以上未回复才降低**该话题**优先级。

---

## 三、数据安全性与保留功能

- 未删除或篡改现有聊天记录、角色人设、长期记忆、权限设置或用户自定义 API 地址/模型/密钥。
- 保留：Android 原生定时调度、锁屏主动消息、自主自由聊天、默认及自定义频率、发送前先落盘再触发暂停、原生收件箱 `peek`+`ack`、自动休眠与真实用户消息唤醒、诊断日志、AI 权限与场景规则、“今天别打扰我”总暂停。

---

## 四、验证状态（已更新）

- 自动化测试（`node --import tsx scripts/test-proactive-refactor.ts`）：**26 passed, 0 failed**（覆盖原 16 项回归 + M01–M10 的 24 个验收场景调用链测试）
- TypeScript 检查（`tsc --noEmit` / `lint_applet`）：**通过（0 errors）**
- Web 构建（`compile_applet`）：**构建成功**
- Android APK 编译：**当前容器无本地 JDK/Gradle，无法直接编译 APK**，需在 GitHub Actions 或 Android Studio 中执行构建与真机验证。

---

## 五、Android 真机验证清单（待真机核对）

1. 锁屏/亮屏未解锁不误判起床；解锁且授权应用监控后才记录前台分类并在 ≥30 分钟休闲活动时产生 `leisure_session_long`。
2. 聊天输入“我今天上班”“我好困”“你怎么还没有睡觉？”不触发免打扰；输入“两小时内不要打扰我”触发 `USER_EXPLICIT` 120 分钟暂停。
3. 开启“今天别打扰我”后，挂起的追问步骤被安全取消而不卡死。
4. 角色自定义模型、`temperature`、`maxTokens` 在前后端与原生主动消息链路中保持一致；缺失模型/密钥时明确报错而非静默回退。
5. 切换角色 `原生AI模式` / `角色扮演模式`、`自主感知` / `自定义时间` / `关闭时间感知`、`分段发送` / `整体发送` 后重启 App 持久化正常且角色间互不串扰。
6. 锁屏/后台主动消息能读取已同步的 `ongoingTopics` 与 `timeConfig`，并在 `context_care=DENY` 时屏蔽记忆源。
7. 完成某项计划后停止重复追问；单次未回复问候不降低角色活跃度；连续多次未回复仅降低该话题优先级。
