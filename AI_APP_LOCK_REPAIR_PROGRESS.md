# AI 原生后台限时提醒＋全屏锁定＋矢量锁扣动画重构进度记录

**总体完成度：85%（未达到 100% 真机闭环验收）**

> 说明：当前构建容器内未安装 JDK / Android SDK，且无物理 Android 真机与 Git 环境，因此 Android Java 编译（Gradle `:app:compileDebugJavaWithJavac` / APK 打包）及真机安装实测尚未执行，故整体完成度严格标注为 **85%**，不得标注为 100%。

---

## 一、核心架构改造摘要

1. **单一受管控 APP 名单源（消除重复配置）**
   - 统一读取并写入 `phone_app_usage_monitoring_config_v1`（`monitoredPackages` + `enabled`）。
   - 移除 `AppTimeLimitStore` 中重复的 `rules` 数组结构与 `AppLockSettingsView` 中的独立包名/已安装应用选择器及逐应用规则列表。
   - 当「应用使用监测」或「AI 限时锁定」开关、受管控名单、全局阈值参数、角色 `app_time_limit` 权限、`今天别管我` 状态或语言模型 API 配置变更时，自动触发 `syncToNative()` 同步至 Android 原生 `AppLockStore`。

2. **WebView / JS 独立运行的原生后台限时监测状态机**
   - 新增 `NativeAppLimitMonitor.java`（状态：`IDLE` → `MONITORING` → `THRESHOLD_REACHED` → `WAITING_PERMISSION` → `WARNING_SENT` → `GRACE_PERIOD` → `LOCKING` → `LOCKED` → `UNLOCKING`）。
   - 由 `AiAccessibilityService` 无障碍窗口变化事件直接驱动 + 仅在当前处于受管控 APP 前台时启动 3 秒周期校准 `ticker`，离开或息屏立即停止并清零连续时长，严格不合并 A+B 跨应用时长。
   - 使用 `SystemClock.elapsedRealtime()` 单调时钟计算连续前台耗时，不受系统墙钟时间跳变影响；锁屏（`ACTION_SCREEN_OFF`）与设备重启（`BootCompletedReceiver`）均清空旧的连续会话计时，同时保留有效锁定记录。
   - 全链路原生执行：`allowedAiIds` 管理员筛选 → `app_time_limit` 权限检查（支持 `ALLOW`、前台或通知栏 `ASK` 45 秒超时默认拒绝、`DENY`）→ `ProactiveNativeExecutor` 原生调用用户配置的语言模型 API 生成提醒/锁定文案并落库 API 监控与 AI 活动记录、聊天收件箱 → `Handler` + `AlarmManager`（`AppLimitGraceReceiver`）双保险宽限倒计时 → 到期复查前台包名决定是否触发全屏锁。

3. **100% 不透明全屏梯度锁层与纯矢量 ~4 秒锁扣动画**
   - 新增 `LockAnimationView.java` 与重构 `AppLockOverlayModal.tsx`：纯矢量自绘圆角矩形锁体、金属倒 U 形旋转抬升锁扣（打开角 `18°`、抬升 `20dp`，闭合后 `0px` 无缝插入锁体）、锁孔脉冲光晕、双层扩展光环、卡入压缩回弹（`0.94` → `OvershootInterpolator`）与单次短震动。
   - `4000ms` 五阶段锁入时间线与 `4000ms` 五阶段解锁时间线；**严格在未取消动画结束回调内写入 `introPlayed = true`**，重复返回目标应用采用 ~250ms 快速恢复。
   - 重写 `AppLockOverlayController.java`：`100%` 不透明日间/夜间全屏垂直渐变铺底（绝不使用半透明背景或居中悬浮弹窗），`TYPE_ACCESSIBILITY_OVERLAY` 优先、`TYPE_APPLICATION_OVERLAY` 兜底，无 `FLAG_NOT_TOUCH_MODAL`，消费全部触摸与返回/多任务按键，并内置 `shouldIgnoreOwnPackageWindowEvent()`、`mainActivityActuallyForeground` 与 `navigationAuthorizedUntilElapsedMs` 防闪烁回环锁。

4. **分项手动测试与诊断日志闭环**
   - 彻底拆分 `测试全屏锁层与动画`（纯视觉全屏矢量动画测试，不写入永久规则）与 `模拟达到使用阈值`（走真实统一监测名单、AI 权限与 ASK、提醒文案、宽限倒数与前台复查锁定全链路）。
   - `AppLockSettingsView.tsx` 集成实时原生监测状态、锁层状态、窗口类型、前台包名校验与 120 条循环隐私安全流水日志查看面板（绝不记录 PIN 或 API Key 明文）。

---

## 二、修改与新增文件清单

### 新增文件
- `android/app/src/main/java/com/aistudio/aiphone/applock/NativeAppLimitMonitor.java`
- `android/app/src/main/java/com/aistudio/aiphone/applock/LockAnimationView.java`
- `android/app/src/main/java/com/aistudio/aiphone/applock/AppLimitAskReceiver.java`
- `android/app/src/main/java/com/aistudio/aiphone/applock/AppLimitGraceReceiver.java`
- `AI_APP_LOCK_REPAIR_PROGRESS.md`

### 修改文件
- `src/lib/agent/AppTimeLimitStore.ts`
- `src/lib/agent/AppLockManager.ts`
- `src/lib/agent/AndroidPermissionBridgeClient.ts`
- `src/lib/agent/ActionExecutor.ts`
- `src/lib/agent/PermissionManager.ts`
- `src/lib/apiConfigStore.ts`
- `src/components/apps/permissions/AppUsageStatsView.tsx`
- `src/components/apps/permissions/AppLockSettingsView.tsx`
- `src/components/apps/AiPermissionsApp.tsx`
- `src/components/agent/AppLockOverlayModal.tsx`
- `android/app/src/main/AndroidManifest.xml`
- `android/app/src/main/java/com/aistudio/aiphone/applock/AppLockStore.java`
- `android/app/src/main/java/com/aistudio/aiphone/applock/AppLockOverlayController.java`
- `android/app/src/main/java/com/aistudio/aiphone/proactive/ProactiveNativeExecutor.java`
- `android/app/src/main/java/com/aistudio/aiphone/services/AiAccessibilityService.java`
- `android/app/src/main/java/com/aistudio/aiphone/plugins/AndroidPermissionBridge.java`
- `android/app/src/main/java/com/aistudio/aiphone/MainActivity.java`
- `android/app/src/main/java/com/aistudio/aiphone/alarm/BootCompletedReceiver.java`
- `android/app/src/main/java/com/aistudio/aiphone/alarm/ScheduledAlarmReceiver.java`

---

## 三、已验证项与未验证项

### 已在当前环境检查/验证项
- 前端 TypeScript 类型与语法静态检查（`npm run lint`）。
- 前端生产包构建（`npm run build`）与 `npx cap sync android` 同步 Web 产物到 Android 工程。
- Web 预览环境下全屏渐变矢量锁层与 5 阶段锁扣动画结构完整性、单一 `monitoredPackages` 同步逻辑及分项测试 UI 检查。

### 未能在本容器验证项（待后续 CI / 真机阶段确认）
- **Android Gradle 编译**：容器缺少 JDK 与 Android SDK，未执行 `./gradlew :app:compileDebugJavaWithJavac` 与 `assembleDebug`。
- **Android 真机安装与实测**：尚未在真机或 GitHub Actions 构建 APK 后验证以下场景：
  1. 杀掉小手机 App 进程（滑卡清除）后打开受管控第三方 App，验证无障碍事件持续计时、原生提醒通知、45 秒交互式 ASK 通知、宽限期结束锁屏；
  2. 锁入/解锁 4 秒 `LockAnimationView` 在真机上的视觉流畅度、单次短震动及 `TYPE_ACCESSIBILITY_OVERLAY` 全屏触摸拦截；
  3. 点击「前往聊天」与「返回主屏幕」切换后是否零闪烁、息屏重启后计时清零与锁恢复。
