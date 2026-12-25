# AI 主动消息系统八大模块联合重构进度报告

更新时间：2026-12-24

## 一、总体状态

- **代码改造**：已完成（前端 TypeScript + React UI + Express 后端 Prompt + Android 原生 Java 后台链路 + 自动化测试脚本）。
- **自动化验证**：16 / 16 用例通过（覆盖模块 02、03、04、06、08 核心逻辑）；`npm run build` 编译通过；`tsc --noEmit` 零错误。
- **Android 原生编译**：当前 Linux 容器未安装 `java` / `javac` / `gradle`，未在本地执行 APK 编译，需在 GitHub Actions 或 Android Studio 中运行 `./gradlew clean assembleDebug --stacktrace` 验证。
- **真机验收**：尚未在真实 Android 设备上执行（涉及锁屏、划掉进程、重启、断网恢复、系统通知栏及 Doze 省电策略）。

## 二、八大模块完成情况

| 模块 | 内容 | 代码状态 | 关键文件 |
| --- | --- | --- | --- |
| 01 | Android 原生后台独立调度（60m WorkManager、15m 轻量前台服务 tick、重启恢复、共享锁、不依赖前台包名） | 已完成 | `SceneSession.java`, `AiBackgroundEvaluationService.java`, `ProactivePeriodicWorker.java`, `BootCompletedReceiver.java`, `ProactiveNativeExecutor.java` |
| 02 | 免打扰重构（移除裸关键词误判；`USER_MANUAL > USER_EXPLICIT > AI_INFERRED` 三级来源；按角色隔离 AI 推测暂停；`clearedAt` 墓碑防复活） | 已完成 | `proactiveBusyParser.ts`, `proactiveStore.ts`, `proactiveNativeBridge.ts`, `ProactiveBackgroundStore.java`, `server.ts` |
| 03 | 动态生活状态感知（`sleep_reeval` 仅重评 `AI_INFERRED` 睡眠暂停、`possible_wake_up`、`game_or_leisure_ended`、`active_no_chat_gap`，零新增敏感权限） | 已完成 | `proactiveLifeSignals.ts`, `proactiveEngine.ts` |
| 04 | 触发机制重构（新默认 `inactivity.hours=3`、`minCooldownMinutes=45`、`dailyCap=8`，移除 2× 未回复翻倍；新增 `autonomous_chat` 自主自由聊天与多角色轮询） | 已完成 | `proactiveStore.ts`, `ProactiveGate.ts`, `proactiveEngine.ts`, `ProactiveNativeExecutor.java`, `ProactiveSettingsPanel.tsx` |
| 05 | 上下文与记忆连续性（快照扩容、删除/编辑消息刷新快照、episode 合并新消息、6 级话题优先级与反幻觉护栏） | 已完成 | `proactiveNativeBridge.ts`, `proactiveEngine.ts`, `chatDb.ts`, `ProactiveNativeExecutor.java`, `server.ts` |
| 06 | 拦截、WAIT、追问与任务释放（修复 AI 自拦截；WAIT 绑定结构化字段与到期释放；被拦/失败追问转为 `cancelled`/`failed` 不卡死；幂等启动迁移清理） | 已完成 | `proactiveStore.ts`, `ProactiveGate.ts`, `proactiveEngine.ts`, `ProactiveBackgroundStore.java`, `ProactiveNativeExecutor.java` |
| 07 | 可靠存储、通知与诊断日志（`peekPendingInbox` + IndexedDB 写入确认后 `ackPendingInbox`；不再因后续开免打扰丢弃已发消息；单独记录系统通知提交返回值） | 已完成 | `ProactiveBackgroundStore.java`, `ProactiveBackgroundPlugin.java`, `proactiveNativeBridge.ts`, `ProactiveNativeExecutor.java` |
| 08 | 长期未联系角色自动休眠（严格基于真实用户消息 `lastUserMsgAt`：手动/未聊过/≥7天休眠 0 API，3~7天每日最多 1 次，24h~3天降频 3h，≤24h 活跃；真实消息自动唤醒） | 已完成 | `proactiveDormancy.ts`, `proactiveStore.ts`, `ProactiveGate.ts`, `proactiveEngine.ts`, `ProactiveScheduler.ts`, `ProactiveBackgroundStore.java`, `ProactiveNativeExecutor.java`, `ProactiveSettingsPanel.tsx` |

## 三、验证结果记录

1. **前端构建 (`compile_applet`)**：通过（`Build succeeded - the applet is compiled`）。
2. **类型检查 (`lint_applet` / `tsc --noEmit`)**：通过（无错误）。
3. **自动化测试 (`node --import tsx scripts/test-proactive-refactor.ts`)**：16 项全部通过（0 失败）：
   - M02-01 ~ M02-05：裸关键词/否定/疑问不误触发、明确时长触发 `USER_EXPLICIT`、解除意图、三级优先级及按角色隔离、`clearedAt` 墓碑。
   - M03-01 ~ M03-03：`AI_INFERRED` 睡眠 50m 活跃触发重评、`USER_MANUAL`/`USER_EXPLICIT` 绝不重评、夜间长锁屏早晨解锁触发 `possible_wake_up`。
   - M04-01 ~ M04-02：默认 `3h/45m/8` 与 `autonomousChat`、迁移保留用户自定义覆盖。
   - M06-01 ~ M06-03：`AI_INFERRED` 不自拦截、请求期间 `USER_MANUAL` 仍拦截、升级迁移清理过期暂停/过期 WAIT/孤立 `pending` 追问并保留有效会话。
   - M08-01 ~ M08-03：五档休眠严格按 `lastUserMsgAt` 计算、AI/导入消息不唤醒、真实用户消息自动唤醒、`manualDormant` 保持休眠。
   - （注：测试脚本末尾已补充 `process.exit(failed > 0 ? 1 : 0)`，避免导入模块句柄阻止进程退出。）
4. **Java / Gradle 环境检查**：`which javac gradle java` 返回空，当前容器无 JDK/Gradle。

## 四、已知技术限制与待真机验收项

- **需通过 CI / Android Studio 编译确认**：`ProactiveNativeExecutor.java`、`ProactiveBackgroundStore.java`、`ProactiveBackgroundPlugin.java`、`ProactivePeriodicWorker.java`、`AiBackgroundEvaluationService.java`、`BootCompletedReceiver.java`、`SceneSession.java` 的 Java 编译与 APK 打包。
- **需真机验收场景**：
  1. 锁屏息屏 60m+ 后台独立触发主动消息及通知栏弹出。
  2. 划掉 App 任务卡片及系统强杀/重启手机后 WorkManager 与前台服务自动恢复。
  3. 飞行模式恢复网络后的待发送事件与 `peekPendingInbox` / `ackPendingInbox` 同步完整性。
  4. 厂商省电 / Doze 模式下的 15m 轻量 tick 与 60m 巡检节奏。
  5. “今天别打扰我”跨本地午夜自动恢复与主动消息零误发。
  6. 长期未联系角色（≥7天）在真实 ChatDB 迁移后保持 0 API 调用，发一条真实消息后立即唤醒。
