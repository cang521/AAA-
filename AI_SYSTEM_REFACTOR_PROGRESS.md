# AI 小手机系统专项重构与功能补全进度文档（第217版专项修复后）

更新时间：2026-12-24  
任务范围：第217版专项修复（M01–M10 实际运行链路补全与 BUG 修复）

> **诚实状态说明**：本表严格区分 ①代码已编写、②正式调用链已接入、③单元测试已通过、④集成/回归测试已通过、⑤Android APK 构建已通过、⑥真机已验证。当前环境**无本地 JDK/Gradle 且无真机连接**，因此所有 Android 原生代码均标注为**待 GitHub Actions APK 构建 / 待真机验证**，**不虚报 100% 完成**。

---

## 一、十个模块完成度对比（修复前 → 修复后）

| 模块 | 修复前 | 修复后（含未验证扣减） | ①代码编写 | ②正式调用链 | ③单元测试 | ④回归测试 | ⑤APK构建 | ⑥真机验证 |
|---|---:|---:|:---:|:---:|:---:|:---:|:---:|:---:|
| M01 真实生活状态感知与权限防泄漏 | ~55% | **~82%** | 已完成 | 已接入 | 已通过 | 源码守卫通过 | 待构建 | 待真机 |
| M02 免打扰来源、跨角色隔离与睡眠复核 | ~50% | **~85%** | 已完成 | 已接入 | 已通过 | R01–R03 通过 | 待构建 | 待真机 |
| M03 WAIT/SKIP/REVIEW_LATER 与取消预生成追问 | ~45% | **~85%** | 已完成 | 已接入 | 已通过 | R04–R05/R08 通过 | 待构建 | 待真机 |
| M04 前后端与原生 API 配置统一 | ~80% | **~85%** | 已完成 | 已接入 | 已通过 | S08–S09 通过 | 待构建 | 待真机 |
| M05 原生 AI 模式与角色扮演模式分离 | ~85% | **~88%** | 已完成 | 已接入 | 已通过 | S10–S11 + 提示词审计 | 待构建 | 待真机 |
| M06 消息双时间戳与独立时间感知 | ~60% | **~85%** | 已完成 | 已接入 | 已通过 | S12–S15 + R06 通过 | 待构建 | 待真机 |
| M07 单角色独立消息发送模式（分段/整体） | ~65% | **~85%** | 已完成 | 已接入 | 已通过 | S16–S17 + R07 通过 | 待构建 | 待真机 |
| M08 跨源记忆检索（含原生按需本地索引） | ~55% | **~80%** | 已完成 | 已接入 | 已通过 | S18–S19 + R07 通过 | 待构建 | 待真机 |
| M09 `OngoingTopic` 复盘与多事件关联 | ~70% | **~82%** | 已完成 | 已接入 | 已通过 | S20–S24 + R07 通过 | 待构建 | 待真机 |
| M10 主动介入模式、反馈与克制 | ~75% | **~85%** | 已完成 | 已接入 | 已通过 | S06–S07, S20–S24 | 待构建 | 待真机 |

---

## 二、本次已修复的实际 BUG 与调用链改动

1. **【紧急 #01】修复 Android #217 构建失败**：在 `ProactiveNativeExecutor.java` 的 `runBackgroundInspection` 作用域内补全声明 `aiAppAwarenessPermissions` 与 `deviceLifeState`，并对缺失权限映射改为 fail-closed（默认拒绝）。4 个受改 Java 文件均通过大括号配平与符号引用检查。
2. **【紧急 #02】修复应用感知权限泄漏**：
   - `ProactiveBackgroundStore.java` 新增 `hasSystemAppSensingGrant` 与 `canSensePackageDetail`：默认拒绝，**空白监控列表不再放行所有应用**，同时校验全局监测开关、`AiCapabilityGuard.isPaused`、系统授权、非空监控白名单与 `SceneSession.allowSense`。
   - `getDeviceLifeState` 读取时实时复核权限，权限撤销后立即隐藏/清空旧包名与分类快照；将基础屏幕/解锁状态与 `appDetailAllowed` 分离。
   - `NativeAppLimitMonitor.java` 不再将未授权包名透传给生活状态记录器。
3. **【紧急 #03】修复跨角色误清除免打扰**：
   - `proactiveBusyParser.ts` 新增严格 `isExplicitGlobalFreeIntent`，仅匹配“解除免打扰/取消免打扰/关闭免打扰/不用免打扰/恢复主动消息/全部解除”。
   - `proactiveStore.ts` 的 `settleActiveEpisodeByUserMessage` 收到“我忙完了/不忙了/睡醒了”等日常表达时，**仅清除当前角色的 `AI_INFERRED` 暂停**，不再调用 `clearTemporaryPause` 抹除全局或其他角色的免打扰；`USER_MANUAL` 始终受保护。
4. **【运行 #04】修复睡眠复核提前清除暂停**：
   - 移除 `ProactiveNativeExecutor.java` 与 `proactiveEngine.ts` 在 Gate/API 前提前调用 `clearCharacterAiInferredPause` 的逻辑；保持原 `AI_INFERRED` 暂停有效，直到收到合法 AI 决策（`keep`/`shorten`/`clear`/`clear_and_send`），API 失败或被拦截时完整保留原暂停。
   - 45 分钟连续活跃判定改为从 `max(activeSessionStartedAt/lastUnlockAt, pause.createdAt)` 起算，防止睡前长时用手机刚入睡即误触发复核。
5. **【运行 #05】补全消息双时间戳与原生时间模式**：
   - `AiReplyExecutor.ts` 与 `server.ts` (`/api/gemini/chat`) 支持 `userMessageItems`，多条连发消息逐条保留真实发送时间（如 08:00、08:15）并与回复生成时间区分。
   - `ProactiveNativeExecutor.java` 为双方历史消息逐条附带时间戳，按 `autoFlow` / `flowRate` / `paused` 动态计算 `custom` 虚拟时间，并在 `disabled` 模式下严格隐藏真实时间与触发摘要钟点。
6. **【运行 #06】补全 Android 原生单角色 `replyMode`**：`ProactiveNativeExecutor.java` 读取 `replySettings.replyMode`，为 `"whole"` 时按顺序以换行合并为单条气泡及单条通知，不影响其他角色。
7. **【运行 #07】统一五种介入模式并停用预生成追问正文**：
   - `ProactiveNativeExecutor.java` 解析器支持 `skip` 与 `review_later`（兼容大小写），`skip` 跳过本次机会不关闭话题，`review_later` 保留话题并仅安排 `followUpAt` 复核。
   - 从 `ProactiveNativeExecutor.java`、`ProactiveFollowUpWorker.java`、`server.ts` (`/api/gemini/proactive-generate`)、`proactiveSchema.ts` 与 `proactiveEngine.ts` 移除未来追问正文的预生成与落盘，改为仅保存 `followUpAt`/`nextCheckAt`/`followUpReason`/`expiresAt`，到期重新读取最新上下文与权限后再评估；旧版预生成 pending 步骤会被安全取消而不发送陈旧文案。
8. **【检索 #08】补全 Android 原生按需本地记忆检索**：
   - `proactiveNativeBridge.ts` 按角色 `maxSearchableMessages`（上限 600）同步精简 `memoryIndex`（聊天历史、长期记忆、记忆库、线下事件、持续话题），标注 `isAiGenerated`，并在 `context_care=DENY` 时下发 `memoryIndexRevoked=true`。
   - `ProactiveBackgroundStore.java` 将索引按角色隔离写入私有文件目录 `proactive_memory_index_v1/`，权限撤销或角色删除时立即清理；新增 `searchMemoryIndexForCharacter`，由 `ProactiveNativeExecutor.java` 在后台无 WebView 时按需检索并记录来源与命中数。
9. **【话题 #09–#10】补全原生持续话题反馈与克制更新**：新增 `ProactiveBackgroundStore.updateNativeOngoingTopic`，`close`/`cancel` 更新话题状态，单次未回复不抑制，连续 ≥2 次仅降低该话题优先级。
10. **【审计】提示词与 API 兼容性审计**：全文检查未发现强制覆盖 `native_ai` 的“假装真人/禁止承认AI”提示词，未发现 API Key/Authorization 日志泄漏；确认 `callAiProviderDirectly` 支持角色级模型/温度/maxTokens 覆盖与三种协议。

---

## 三、修改文件清单

- `android/app/src/main/java/com/aistudio/aiphone/proactive/ProactiveNativeExecutor.java`
- `android/app/src/main/java/com/aistudio/aiphone/proactive/ProactiveBackgroundStore.java`
- `android/app/src/main/java/com/aistudio/aiphone/proactive/ProactiveFollowUpWorker.java`
- `android/app/src/main/java/com/aistudio/aiphone/applock/NativeAppLimitMonitor.java`
- `src/lib/proactive/proactiveBusyParser.ts`
- `src/lib/proactive/proactiveStore.ts`
- `src/lib/proactive/proactiveSchema.ts`
- `src/lib/proactive/proactiveEngine.ts`
- `src/lib/proactive/proactiveNativeBridge.ts`
- `src/lib/aiReply/AiReplyExecutor.ts`
- `server.ts`
- `scripts/test-proactive-refactor.ts`
- `AI_SYSTEM_REFACTOR_PROGRESS.md`

---

## 四、验证结果与未验证项

- 自动化测试（`node --import tsx scripts/test-proactive-refactor.ts`）：**34 passed, 0 failed**（含原有 26 项 + 新增 R01–R08 回归与源码守卫测试）
- TypeScript 检查（`lint_applet` / `tsc --noEmit`）：**通过（0 错误）**
- Web 构建（`compile_applet`）：**构建成功**
- **Android APK 构建**：未执行（当前容器无 JDK/Gradle，需通过 GitHub Actions CI 或 Android Studio 验证）
- **Android 真机运行验证**：未执行（需安装 APK 后逐项验收锁屏感知、权限撤销、睡眠复核、后台记忆检索、整条/分段发送、五种介入模式与 API 失败恢复）

---

## 五、下一步建议

1. 推送本次修复至 GitHub 触发 Actions 构建，确认 #217 的 `ProactiveNativeExecutor.java` 编译错误彻底消除且全量 APK 构建通过。
2. 真机安装 APK 后优先验收：权限撤销与空监控白名单、多角色免打扰隔离、睡眠复核在断网/429 时的暂停保留、连发双时间戳、`replyMode=whole` 后台通知与气泡、后台离线按需记忆检索。
3. 待真机验证发现的具体细节再做针对性收尾。
