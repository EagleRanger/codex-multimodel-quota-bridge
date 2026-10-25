# 功能、代码与调用归属

| 能力 | 项目归属 | 共用源码中的主要入口 |
| --- | --- | --- |
| 供应商接入、目录、凭据辅助、模型切换 | A：多模态桥接与额度窗口 | `scripts/manager.mjs`、`app-server-proxy-core.mjs`、`responses-compat.mjs`、模型切换与交接模块 |
| OpenAI / GLM / DeepSeek只读额度 | A：多模态桥接与额度窗口 | `scripts/quota-dashboard.mjs`的额度来源、`openai-quota.mjs`及凭据辅助程序 |
| 公开原帖发现、事件图、分类、待核验持久化 | B：Codex重置信息追踪与提醒窗口 | `scripts/tibo-reset-monitor.mjs`、`reset-event-state.mjs` |
| 重置时间、12小时状态、个人反馈匹配 | B：Codex重置信息追踪与提醒窗口 | `reset-signal-timing.mjs`、`reset-presentation.mjs`、`reset-observations.mjs` |
| 可选提醒发件箱与适配器协议 | B：Codex重置信息追踪与提醒窗口 | `scripts/reset-wechat-notifier.mjs`；不附作者的手机适配器或配置 |
| 桌面启动、app-server代理、RPC响应、统一渲染及后台宿主 | 两项目共用基础组件 | `launch-deepseek.ps1`、`app-server-proxy*.mjs`、`injection-source.mjs`、keeper、`quota-dashboard.mjs`宿主 |

表中源码路径以`dependencies/`内的完整组件ZIP解压根为准。直接在来源中保留可运行的相对布局，不把静态依赖按文件名硬切掉。一个公共文件可能同时承载宿主与某个功能，属于当前共享依赖，不意味着第二个项目复制成另一套成果。

项目A公开两个Skill：`codex-multimodel-bridge`和`codex-inline-quota-widget`；项目B公开一个Skill：`codex-reset-monitor`。共用源码存档内的旧Skill仅保留旧版源码测试所需上下文，不作为新的项目安装入口；按外层项目的Skill调用。

当前没有宣称reset-only、bridge-only等底层独立开关。要进一步完成运行时功能隔离，需要另行开发并验收启动、代理、RPC公共监听、渲染、服务及卸载协商；不能把本次发布整理当作这些改造已经发生。
