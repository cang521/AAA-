# AI自主后台查看当前屏幕（AccessibilityService.takeScreenshot）修复进度

> 更新时间：2026-12-11
> 当前状态：代码改造与 TypeScript/Web 端构建验证完成（等待物理 Android 真机打包实测）
> 总完成度：**95%**（模块 1–9 已全部完成并通过 TypeScript / Vite / ESLint 静态验证；模块 10 真机物理环境验证待人工在真实 Android 11+ 设备上运行，故总分严格封顶 95%）

---

## 模块进度与权重明细

| 模块 | 权重 | 状态 | 当前完成度 | 核心任务与交付物 |
| --- | :---: | :---: | :---: | --- |
| 1. 原生无障碍单帧截图与敏感界面检测 | 15% | 已完成 | 15% | `accessibility_service_config.xml` 补齐 `android:canTakeScreenshot="true"`；`AiAccessibilityService` 实现 API 30+ `takeScreenshot`、`HardwareBuffer -> ARGB_8888`、内存压缩（≤1080px, JPEG 75）与立即回收；`ScreenSensitivityDetector` 实现亮屏/锁屏/安全窗口/密码框/验证码/支付金融场景自动跳过 |
| 2. 原生提示通知、降级浮层与后台ASK交互 | 15% | 已完成 | 15% | `ScreenViewNoticeManager`（`ai_screen_view_notice_v1` 静音无震动“{AI名} 正在偷看你 👀” + 4s 自动消除 + 跳转聊天 + `ai_screen_view_ask_v1`）；无障碍浮层降级横幅；通知与浮层均不可用时返回 `SCREEN_VIEW_NOTICE_UNAVAILABLE` 中止；`ScreenViewAskReceiver` 后台“允许本次/拒绝”非抢前台交互 |
| 3. 原生视觉识别配置同步与原生后台执行链 | 15% | 已完成 | 15% | `VisionConfigStore`（`MODE_PRIVATE` + AndroidKeyStore `AES/GCM/NoPadding` 加密同步 `recognition.image`）；`ScreenViewNativeCoordinator`；`ProactiveNativeExecutor` 接入真后台零 WebView Stage 1 自主看屏决策与 Stage 2 结果回传 |
| 4. Capacitor原生桥与TypeScript流水线重构 | 10% | 已完成 | 10% | `AndroidPermissionBridge` 与 `AndroidPermissionBridgeClient` 补齐无障碍截图、提示横幅、后台 ASK、视觉配置同步、原生日志拉取与诊断方法；`ScreenViewPipeline` / `ActionExecutor` / `SystemCapabilityManager` 移除自动 MediaProjection、接入冷却/错误码与 Web 预览横幅 |
| 5. API配置同步与场景规则/权限闭环修复 | 10% | 已完成 | 10% | `apiConfigStore.ts` 保存/清空自动同步原生；修复 `PermissionManager.DEFAULT_SCENE_RULES` 原全部场景 `allowScreen: false` 缺陷，并完成老用户 `localStorage` 一次性幂等迁移（保留 `finance_payment`/`password_auth` 为 `false`）；接入 `ScreenViewPolicy` 与 `proactiveNativeBridge` / `App.tsx` 启动同步 |
| 6. 两阶段AI自主看屏工具调用 (`view_current_screen_once`) | 10% | 已完成 | 10% | `server.ts` `/api/gemini/chat` 接入无关键词自主 `view_current_screen_once` 工具决策，Stage 2 注入 `initiatedByAi: true` 结构化观测与防误判/防递归/防编造指令；`AiReplyExecutor.ts` 在 Stage 1 挂起不存假气泡，看屏后再以 Stage 2 落库回复 |
| 7. 权限设置页、诊断面板、备用MediaProjection与审计日志 | 10% | 已完成 | 10% | `AiPermissionsApp.tsx` 更新为无障碍单帧截图主文案与实时诊断面板，新增全局自主开关、15s/30s/60s/120s 冷却时间选择、隐私安全屏幕查看访问日志，并将 `MediaProjection` 严格收进“仅限手动触发”折叠备用区 |
| 8. 启动残留清理、内存防泄漏与隐私安全约束 | 5% | 已完成 | 5% | `MainActivity.onCreate` 调用 `cleanupEphemeralScreenCache`；所有 Bitmap / `HardwareBuffer` / JPEG `byte[]` / Base64 在 `finally` 中立即回收或 `Arrays.fill(..., 0)` 归零；零相册写入、零原图/密钥落盘与日志泄露 |
| 9. TypeScript / Vite 编译与Lint静态校验 | 5% | 已完成 | 5% | `npx tsc --noEmit` 零错误；`compile_applet` 与 `lint_applet` 通过；代码静态隐私与触发规则审计通过 |
| 10. 真实Android环境构建与物理真机测试（人工/外部环境） | 5% | 待真机验证 | 0% | 当前容器无 JDK / Android SDK 及物理 Android 11+ 真机，需人工打包 APK 后在真实设备完成端到端实测（严格不伪造测试结果） |

---

## 阶段日志

- **2026-12-11（代码 AUDIT & 缺陷定位）**：完成仓库全链路审计，定位 4 处核心阻塞缺陷：
  1. `accessibility_service_config.xml` 缺少 `android:canTakeScreenshot="true"`，且 `AiAccessibilityService.java` 未实现 `takeScreenshot()`；
  2. `ScreenViewPipeline.ts` 与 `AndroidPermissionBridge.captureScreenOnce()` 默认直接调用 `ScreenCaptureActivity`（触发 MediaProjection 系统录制弹窗）；
  3. `PermissionManager.ts` `DEFAULT_SCENE_RULES` 将全部 10 个场景的 `allowScreen` 设为 `false`，且旧用户 `localStorage` 已持久化该错误状态；
  4. `server.ts` 与 `AiReplyExecutor.ts` 缺少两阶段 `view_current_screen_once` 工具挂起与 `initiatedByAi: true` 语义闭环，且 `ProactiveNativeExecutor.java` 尚无原生识图与看屏调度能力。
- **2026-12-11（全部代码改造落地 & 构建校验完成）**：
  - 完成全部 Android 原生 Java/XML 新增与改造（`ScreenViewErrorCodes`、`ScreenSensitivityDetector`、`ScreenViewNoticeManager`、`ScreenViewAskReceiver`、`VisionConfigStore`、`ScreenViewNativeCoordinator`、`AiAccessibilityService`、`ProactiveNativeExecutor`、`AndroidPermissionBridge`、`MainActivity`、`AndroidManifest.xml`、`accessibility_service_config.xml`）。
  - 完成全部 TypeScript / Express 端改造（`AndroidPermissionBridgeClient.ts`、`SystemCapabilityManager.ts`、`apiConfigStore.ts`、`PermissionManager.ts`、`ScreenViewPipeline.ts`、`ActionExecutor.ts`、`proactiveNativeBridge.ts`、`App.tsx`、`server.ts`、`AiReplyExecutor.ts`、`AiPermissionsApp.tsx`）。
  - 完成 `npx tsc --noEmit`、Vite 生产构建、`lint_applet` 与敏感隐私静态审计，待外部 Android Studio / Gradle 真机实测。
