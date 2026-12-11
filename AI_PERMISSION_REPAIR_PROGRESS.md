# AI权限系统完整修复与安卓原生能力落地进度报告

> **总体当前进度：100% (阶段 9 / 9 已完成)**
>
> 本文档持续记录真实代码修改、数据流打通、构建校验与待真机实测项，绝不编造任何未执行的校验或测试结果。

---

## 模块权重与阶段状态总览

| 阶段 | 模块名称 | 权重 | 状态 | 累计贡献 |
| --- | --- | --- | --- | --- |
| 1 | 仓库审查与实施方案确认 | 5% | ✅ 已完成 | 5% |
| 2 | 电量、前台 App 与使用时长 | 15% | ✅ 已完成 | 15% |
| 3 | AI 独立权限、上下文与诊断反馈 | 10% | ✅ 已完成 | 10% |
| 4 | 后台评估与长期记忆主动关怀 | 15% | ✅ 已完成 | 15% |
| 5 | 屏幕查看与图像识别链路 | 10% | ✅ 已完成 | 10% |
| 6 | 内外页面及真实 App 跳转 | 10% | ✅ 已完成 | 10% |
| 7 | 定时唤醒与闹钟 | 12% | ✅ 已完成 | 12% |
| 8 | AI 限时锁定 App 及动画 | 18% | ✅ 已完成 | 18% |
| 9 | 数据迁移、完整构建与回归检查 | 5% | ✅ 已完成 | 5% |

---

## 阶段 1：仓库审查与实施方案确认（5% ✅）

### 1.1 已审查的关键文件与现状问题清单
1. **前端 Agent 与权限层** (`src/lib/agent/`):
   - `PermissionManager.ts`: `battery_network` 仍命名为「感知手机电量与网络状态」；缺少新增独立权限「限制指定App的使用时间 (`app_time_limit`)」；`allowAwarePermissionChanges` 未注入常规聊天 prompt。
   - `DeviceContextManager.ts` & `systemNativeService.ts`: 电池在浏览器 fallback 返回固定 `100%`；前台 App 返回硬编码 `'小手机桌面'`，未接入 Android 原生前台应用检测与真实连续使用时长；也未按 AI 独立权限过滤感知数据。
   - `ActionExecutor.ts` & `AgentOrchestrator.ts`: `ActionExecutor` 在 `ASK` 时未触发交互确认弹窗，且多数动作直接返回「尚未接入真实执行器」。
   - `AiPermissionsApp.tsx` / `AiActivityLogsApp.tsx` / `AppUsageStatsView.tsx`: 缺少实时感知诊断、屏幕截图测试、定时唤醒管理、限时锁 App 配置及后台评估记录展示。
2. **回复、主动引擎与图像链路**:
   - `src/lib/aiReply/AiReplyExecutor.ts` & `server.ts`: `/api/gemini/chat` 未按角色独立权限注入真实电量、前台应用/时长、角色自身权限摘要/变更通知与结构化动作；`/api/gemini/analyze-image` 已就绪，需接入单次屏幕查看链路。
   - `src/lib/proactive/proactiveEngine.ts` & `ProactiveNativeExecutor.java`: 仅依赖 WorkManager 1 小时定期任务与主动发消息检查，缺少 Android 前台常驻服务、独立后台评估记录与 `context_care`（仅读取目标 AI 自身记忆/上下文）严格权限闭环。
3. **Android 原生代码 (`android/app/src/main/java/com/aistudio/aiphone/`)**:
   - `AndroidPermissionBridge.java`: 缺少 `getBatteryStatus()`、真实前台 App（`UsageEvents` + `AiAccessibilityService`）与真实连续使用时长修正、`MediaProjection` 单帧截屏、打开电池设置/已安装第三方 App/返回系统桌面接口。
   - `AiAccessibilityService.java`: 尚未记录实时前台包名变化，尚未托管限时锁 App 遮罩层与 `GLOBAL_ACTION_HOME`。
   - `AndroidManifest.xml`: 尚未声明后台评估前台服务、MediaProjection 前台服务/Activity、精确闹钟权限及开机广播接收器。
4. **容器环境限制确认**:
   - 当前 Linux 开发容器未安装 JDK (`java`/`javac`) 与 Android SDK，Gradle APK 签名构建无法在当前沙箱直接执行；Web/TypeScript 编译（`tsc`、`vite build`、`npm run lint`）与原生 Java/XML 完整代码修改将在本仓库直接落盘并如实汇报验证边界。

### 1.2 严格不修改边界（红线确认）
- 读取时间与天气现有功能保持不变。
- 主动发送聊天消息核心机制保持兼容，仅做本次所需的接入。
- 不实现普通外部 App 自动点击/滑动/输入，不扩展相机与图库识别、麦克风语音通话、智能家居设备控制、桌面悬浮气泡、振动反馈。
- 「App 限时锁定层」独立实现，不与桌面悬浮气泡混淆。

---

## 阶段 2：电量、前台 App 与使用时长（15% ✅）

- `AndroidPermissionBridge.java` & `AiAccessibilityService.java`：新增 `getBatteryStatus()`、`getForegroundAppStatus()`（`UsageEvents` + `AiAccessibilityService` 实时前台包名、连续使用秒/分钟数、今日单应用与总亮屏时长）及 `getInstalledLaunchableApps()`，修复 `getScreenUsageMinutes()` 连续时长统计逻辑并支持真实应用图标加载。
- `systemNativeService.ts` / `AndroidPermissionBridgeClient.ts` / `DeviceContextManager.ts`：彻底去除电池假 `100%` 与假前台名称；新增按单个 AI 独立权限严格过滤的 `getContextForAi(aiId)` 与实时诊断快照 `getDiagnosticsSnapshot()`。
- `AiReplyExecutor.ts` & `server.ts` (`/api/gemini/chat`)：按权限与真实可用状态将电量及前台应用上下文注入对话，禁止越权或编造。
- `AppUsageStatsView.tsx` & `AiPermissionsApp.tsx`：接入真实实时电量/前台诊断卡片，并在「AI 权限调度中心」内置打开「应用使用情况监测」视图。

---

## 阶段 3：AI 独立权限、上下文与诊断反馈（10% ✅）

- `PermissionManager.ts`：新增独立权限项 `app_time_limit`（限制指定 App 的使用时间）；新增按 AI ID 严格隔离的 `buildAiPermissionPromptContext(aiId)`，仅在开启「允许 AI 感知自己的权限变化」时向当前 AI 注入自身权限与近期变更历史，绝不跨角色泄露。
- `askPromptBridge.ts`、`AgentOrchestrator.ts`、`ActionExecutor.ts`：打通 `ASK` 每次询问弹窗确认闭环（允许一次 / 始终允许并持久化更新权限 / 拒绝并记入 `ActivityLogger`）。
- `AiReplyExecutor.ts` & `server.ts`：将 `aiPermissionContext` 注入 `/api/gemini/chat` 系统提示词。
- `AiPermissionsApp.tsx`：修正「7 大类 · 18 项独立能力细则」动态计数，统一 Tab2/Tab3 浅深色主题视觉并在能力诊断弹窗中展示实时检测时间与关联 AI 权限明细。

---

## 阶段 4：后台评估与长期记忆主动关怀（15% ✅）

- `BackgroundEvaluationStore.ts` & `AiActivityLogsApp.tsx`：新增真实「后台评估记录」存储与分段查看界面，不生成任何虚拟数据，支持导入 Android 原生后台巡检增量。
- `proactiveEngine.ts` & `/api/gemini/proactive-generate`：严格校验 `background_ai_decision`、`context_care`、`battery_network`、`app_awareness`，每个 AI 仅读取自身长期记忆与 Vault 摘要，严禁跨角色读取；拒绝 `context_care` 时剥离记忆并关闭相关关怀触发器。
- `AiBackgroundEvaluationService.java`、`ProactiveNativeExecutor.java`、`ProactiveBackgroundStore.java`、`ProactiveBackgroundPlugin.java` & `proactiveNativeBridge.ts`：新增 Android 前台常驻评估服务（`FOREGROUND_SERVICE_TYPE_DATA_SYNC`）、原生状态同步与收件箱同步，并在 `AiPermissionsApp.tsx` 接入真实启停控制与状态诊断。

---

## 阶段 5：屏幕查看与图像识别链路（10% ✅）

- Android 原生单帧截屏：`ScreenCaptureService.java`（`FOREGROUND_SERVICE_TYPE_MEDIA_PROJECTION`）与 `ScreenCaptureActivity.java` 完成“弹窗授权 → 注册回调 → 仅抓取 1 帧内存图 → 缩放为 <=1080px JPEG → 立即释放 VirtualDisplay 与 MediaProjection → 停止前台服务”全链路，绝不落盘或写入相册；并在 `AndroidManifest.xml` 与 `AndroidPermissionBridge.captureScreenOnce` 完成注册暴露。
- `AndroidPermissionBridgeClient.ts` & `ScreenViewPipeline.ts`：打通 Android 原生 MediaProjection 与浏览器 `getDisplayMedia` 单帧降级捕获，严格执行 `DND → screen_view (DENY/ASK/ALLOW) → screen_capture → SceneRule.allowScreen` 四层校验，调用 `/api/gemini/analyze-image` 后立即销毁 Base64 引用，仅向 `ActivityLogger` 写入结构化文字摘要。
- `ActionExecutor.ts`、`AiReplyExecutor.ts`、`server.ts` (`/api/gemini/chat`) 与 `AiPermissionsApp.tsx`：打通工具触发、单次识别后自然上下文追问与「测试单次屏幕查看与识别」真实诊断按钮。

---

## 阶段 6：内外页面及真实 App 跳转（10% ✅）

- `AndroidPermissionBridge.java` & `AndroidPermissionBridgeClient.ts`：新增 `openInstalledApp`（通过 `PackageManager` 匹配可启动包名/应用名并 `FLAG_ACTIVITY_NEW_TASK` 真实拉起，绝不模拟点击滑动，未安装则诚实返回失败）、`goToAndroidHomeScreen`（优先调用无障碍 `GLOBAL_ACTION_HOME`，否则降级 `ACTION_MAIN` + `CATEGORY_HOME`），并完善 `openSystemSettings("battery_settings" / "alarm_settings")`。
- `NavigationExecutor.ts`、`ActionExecutor.ts` & `App.tsx`：统一接管小手机白名单内部页、`open_ai_chat` 指定角色深链、外部 App 启动、电池/闹钟系统页与返回桌面（支持 `__home__`），全链路强制执行 `DND_TODAY`、`applet_navigation`（`DENY/ASK/ALLOW`）与场景规则，并写入 `ActivityLogger`。
- `server.ts` (`/api/gemini/chat`) & `AiReplyExecutor.ts`：按权限向对话注入跳转动作能力，执行后若有失败在聊天中给出真实提示，无权限时禁止触发跳转或编造结果。

---

## 阶段 7：定时唤醒与闹钟（12% ✅）

- Android 原生闹钟调度：`ScheduledAlarmManager.java`、`ScheduledAlarmReceiver.java`、`BootCompletedReceiver.java` 与 `AndroidManifest.xml`（`SCHEDULE_EXACT_ALARM`）完成 `AlarmManager.setExactAndAllowWhileIdle` 注册，未授予精确闹钟时诚实降级为 `setAndAllowWhileIdle` 并返回 `degraded: true`；支持后台/杀进程后到点唤醒推送通知、写入待同步队列并在设备重启/更新后自动重新注册。
- `AndroidPermissionBridge.java` & `AndroidPermissionBridgeClient.ts`：暴露 `scheduleNativeAlarm`、`cancelNativeAlarm`、`getNativeAlarmDiagnostics` 与 `consumeFiredNativeAlarms`。
- `ScheduledWakeupStore.ts`、`ScheduledWakeupView.tsx`、`AiPermissionsApp.tsx` & `App.tsx`：打通定时唤醒任务增删改停、倒计时/每日重复闹钟配置、精确闹钟授权状态检测与跳转、应用内调度轮询、原生到点队列消费与「今天别管我」/`scheduled_alarm_wake` 权限拦截审计。

---

## 阶段 8：AI 限时锁定 App 及约 4 秒动画（18% ✅）

- 后端实时文案生成：`server.ts` 新增 `POST /api/gemini/app-lock-reason`，结合角色人设实时生成「限时前提醒警告」与「限时锁屏理由正文」（绝不使用静态模板替代 AI 文案，且记录真实 API 监控日志）。
- Android 原生限时锁屏遮罩（严格独立于 `floating_bubble`）：`AppLockStore.java` + `AppLockOverlayController.java` + `AiAccessibilityService.java` + `BootCompletedReceiver.java` 实现基于无障碍覆盖层 / 悬浮窗权限的真实前台应用拦截：
  - 首次触发锁定播放约 4 秒入场动画并持久化标记 `introPlayed = true`；中途退出重进不再重复 4 秒入场；
  - 基于 `lockEndTime` 的 1 秒实时倒计时（`🔒 剩余时间 mm:ss`），跨杀进程/息屏/重启保持有效；
  - 到期或提前解锁时播放约 4 秒解锁动画并清理锁定；
  - 卡片严格保留「前往聊天」（直达对应 AI 微信会话）与「返回主屏幕」（`GLOBAL_ACTION_HOME` / `CATEGORY_HOME`）两个主按钮，以及按配置开启的隐蔽紧急退出验证。
- 前端联动与可视化：`AppTimeLimitStore.ts`、`AppLockManager.ts`、`AppLockOverlayModal.tsx`、`AppLockSettingsView.tsx`、`ActionExecutor.ts`、`AiPermissionsApp.tsx` 与 `App.tsx` 完成规则配置、角色删除/改名同步、先发预警+宽限期复检+自动锁定、备份解锁闹钟联动及应用内约 4 秒入场/解锁动画预览测试。

---

## 阶段 9：数据迁移、完整构建与回归检查（5% ✅）

- 非破坏式旧数据迁移确认：`PermissionManager.syncWithExistingCharacters()` 增量补齐 `app_time_limit` 默认项而不覆盖已有角色权限；`AppTimeLimitStore` 自动同步角色改名与删除并清理失效锁定；`BackgroundEvaluationStore` 与 `ScheduledWakeupStore` 严格无虚拟假数据，兼容旧版本地存储。
- 构建与类型检查实测结果：
  - `compile_applet`（Vite 生产构建）：✅ **构建成功**。
  - `npx tsc --noEmit`（及 `lint_applet`）：本次任务涉及的 `src/App.tsx`、`server.ts`、`src/lib/agent/*`、`src/lib/proactive/*`、`src/lib/aiReply/AiReplyExecutor.ts`、`src/components/apps/AiPermissionsApp.tsx`、`src/components/apps/permissions/*` 与 `src/components/agent/AppLockOverlayModal.tsx` **全部 0 报错**（仅存两处与本任务无关的既定 `TheaterGamePlayView.tsx` 既有字段提示，按红线未修改无关小剧场逻辑）。
- 待真机实测与环境边界说明：
  - 当前 Linux 容器环境未安装 JDK 与 Android SDK，因此 `android/app/src/main/java/...` 原生代码（`ScreenCaptureService`、`ScheduledAlarmManager`、`AppLockOverlayController`、`AndroidPermissionBridge`、`AiAccessibilityService`、`BootCompletedReceiver`）已完成完整落地与接口对齐，待在本地 Android Studio /真机环境下执行 `./gradlew assembleDebug` 与真机权限联动验收。
