# 小手机修复记录
基线 add264e。原报告的 100% 缺少执行依据，已撤销。按 5 组交付检查点统计，每组 20%，不代表原需求全量验收。
- 0/5 正在修复检索与证据。之后处理工具循环、界面、主动来源、测试。
- 不变更手机授权、原始聊天数据、场景管理规则。
- 1/5 检索模块初修。src/lib/UnifiedMemoryRetriever.ts 与 chatArchiveDb.ts 以主库有效记录校对归档，移除世界书与全局导入日志，接入 matchedChunks 和全部已保存经历。待完成调用方与测试。冲突识别和归档重建仍待查。
- 2/5 server.ts、AiReplyExecutor、ToolRegistry、AgentExecutionStore、chatDb、types 接入只读 JSON 循环与消息级日志。移除模拟天气、网页搜索和已失效的锁控制方法。原生工具选择、完整计费和后台恢复仍待验证。
- 3/5 WeChatApp.tsx、RealtimeExecutionStatusCapsule.tsx、execution.css 已接输入区和详情弹窗，支持按原始 ID 回查、跳转。正在接触发来源。
- 4/5 proactiveEngine、ProactiveGate、ChatMessageBridge 和 types 保存前台主动请求编号、实际放行条件和跟进来源。原生旧消息只显示已有字段。下一步跑 lint、构建与回归。
## 验证与边界
- 已完成 4/5 个本次修复检查点，最后一组在 Android 签名包与真机验收前保持待验收。这个 80% 仅指本次列出的五组检查点。原始十七节计划仍有未接入部分。
- 修复前 tsc 确认两个已删除的 AppLockManager 方法引用。修复后 npm run lint、npm run build、npm run cap:sync 通过。未更改 Android 原生规则、测试模式或正式宽限期。仓库内 gradle-wrapper.jar 无法在本地启动，CI 使用独立 Gradle 8.14.3。本地未生成 APK。
- 浏览器测试使用隔离 Chromium、真实 IndexedDB 与合成消息，模型响应由测试拦截返回。已测试 10000 条范围重载、检索边界、关联组、归档校对、角色隔离、最新线下记录、文件片段、删除、仅 AI 证据、简单正反冲突、实时组件、主动消息元数据渲染、调用上限、暂停及统计。服务端测试使用回环模拟上游，验证响应解析、暂停拒绝和 usage 传递。未请求用户付费 API。
- 运行测试时先安装项目依赖。浏览器测试另需 Playwright 和 Chromium，可设置 PLAYWRIGHT_PATH 与 CHROME_PATH。执行 node scripts/test-agent-browser.mjs。构建后执行 node scripts/test-agent-server.cjs。
- 剩余事项：原生 Function Calling、跨所有业务的请求/缓存/推理 Token 统一统计、失败任务独立持久化、所有工具专属动画及并发状态、原生后台条件追踪、归档自动重建和更复杂的证据冲突判断。当前按字符匹配并核对主库，导入只覆盖进入角色聊天或专属文件的内容。通用绑定世界书仍通过原有角色绑定渠道提供，已从检索证据中移除。
- 下一步从 executeAiReplyTask 与 ProactiveGate.dispatchProactiveMessage 核对真机调用，补齐原生后台、图片、蓝牙等渠道，并验证无障碍和通知。当前使用只读 JSON 工具协议，普通回复无需额外分类，私聊查询最多 3 次、聊天接口最多 4 次（不含独立图像等服务）。

## 修改清单
- AGENT_UPGRADE_PROGRESS.md
- scripts/test-agent-browser.mjs
- scripts/test-agent-server.cjs
- server.ts
- src/components/agent/RealtimeExecutionStatusCapsule.tsx
- src/components/agent/execution.css
- src/components/apps/WeChatApp.tsx
- src/lib/UnifiedMemoryRetriever.ts
- src/lib/agent/AgentExecutionStore.ts
- src/lib/agent/ChatMessageBridge.ts
- src/lib/agent/ToolRegistry.ts
- src/lib/aiReply/AiReplyExecutor.ts
- src/lib/aiReply/contextEvaluator.ts
- src/lib/chatArchiveDb.ts
- src/lib/chatDb.ts
- src/lib/proactive/ProactiveGate.ts
- src/lib/proactive/proactiveEngine.ts
- src/types.ts
