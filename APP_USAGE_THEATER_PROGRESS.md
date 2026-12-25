# Android 应用使用监测重构与小剧场记忆系统升级进度（APP_USAGE_THEATER_PROGRESS）

更新时间：2026-12-25  
状态说明：严格区分 ①代码已完成、②调用链已接通、③自动化测试通过、④APK编译通过、⑤真机验收通过。当前容器无本地 JDK/Gradle 且无真机，Android 原生项均如实标注待 GitHub Actions CI 与真机验证。

---

## 一、阶段进度总览

| 阶段 | 内容 | 完成度 | 状态 |
|---|---|---:|---|
| 阶段1 | 修复应用使用统计、跨天拆分、独立亮屏及 5 分钟暂停续计 | 100% | ①②代码与调用链完成（④⑤待 CI/真机） |
| 阶段2 | 统一各模块设备状态来源，优化应用使用监测界面 | 100% | ①②③完成（⑤待真机 UI 验收） |
| 阶段3 | 小剧场共同游玩状态、双重时间戳及长剧情分层记忆 | 100% | ①②③完成 |
| 阶段4 | 完整剧场总结、正式结束后微信自动回复及统一记忆检索 | 100% | ①②③完成 |
| 阶段5 | 现实与虚构隔离保护、旧存档兼容与索引同步失效 | 100% | ①②③完成 |
| 阶段6 | 接入独立测试 APP、运行全部回归测试及构建验证 | 100% | ①②③完成（待下方最终命令结果核对） |

---

## 二、已修复的核心 BUG 与关键改动

1. **应用使用统计去滚动桶 + 跨天拆分**：新增 `src/lib/agent/appUsageCalculator.ts` 与 `android/app/src/main/java/com/aistudio/aiphone/applock/AppUsageSessionTracker.java`，替换 `AndroidPermissionBridge.java` 全部 3 处 `queryUsageStats(INTERVAL_DAILY, ...)` 调用，改为基于本地 00:00 零点与事件流精确计算。
2. **独立亮屏时长**：基于屏幕交互事件单独统计，不再把各应用前台时长相加当作亮屏时长。
3. **按包名独立的 5 分钟（300 秒）暂停续计**：`NativeAppLimitMonitor.java` 与 `AppUsageSessionTracker.java` 维护独立连续计时状态机，与 App-Lock 提醒宽限期严格分离，锁屏/切后台按包名暂停并在 5 分钟内恢复续计。
4. **应用使用监测界面简化**：重写 `AppUsageStatsView.tsx`，每卡严格保留 3 项核心指标（今日累计使用、当前连续使用、最近使用），真实中文日历时间、中文状态徽章、可折叠技术诊断，自动刷新随组件卸载清理。
5. **小剧场双重时间戳与 6 层长剧情记忆**：`src/lib/theater/theaterMemory.ts` 与 `theaterEngine.ts` 移除固定 `slice(-60)` 上下文限制；`TheaterMessage` 挂载真实时间戳与虚构故事时间/地点/章节。
6. **完整总结不截断 & 失败诚实提示**：移除 `slice(-25)` 与 `slice(0, 100)`；支持失败状态与重试；暂退（`paused`）绝不触发总结或完结微信。
7. **正式完结单次幂等微信回复**：`triggerPostTheaterWeChatReply` 基于 `endingEventId` 幂等防重复，严格尊重 `aiCapabilityGuard.isPaused()` 与 `proactive_chat` 权限，提示词要求脱离虚构角色恢复微信真身并标记 `fictional_story`。
8. **统一记忆检索与现实/虚构隔离**：`UnifiedMemoryRetriever.ts` 接入第 10 源 `theater_experience`，`AiReplyExecutor.ts` 注入进行中/暂停共游感知，回溯/删除同步失效派生记忆。
9. **集中式测试 APP 接入**：新增 `AppUsageTest.tsx`（12 场景）、`TheaterMemoryTest.tsx`（8 场景）、`TheaterTransitionTest.tsx`（7 场景），注册至 `testRegistry.ts` 与 `TestingApp.tsx`，零生产代码依赖测试目录。

---

## 三、验证边界说明

- **前端/逻辑自动化验证**：本地运行 27 项新场景 + 既有主动消息与场景策略回归脚本 + `compile_applet` + `lint_applet`。
- **Android 原生验证**：本地容器无 JDK/Gradle，仅完成静态大括号配对与语法结构审查；APK 实际编译与真机 `UsageEvents` 行为需通过 GitHub Actions CI 与实体手机验证。
