# v2.0.0 - 2026-09-30

本次公开更新对齐本机 `deepseek-codex-picker 0.1.0+codex.20260930072655` 的源码。相对于 v1.0.0，主要变化：

- 适配新版 Codex 的用户级 `CODEX_CLI_PATH` app-server 路由代理；改进冷启动、单实例和页面刷新后的菜单挂载。
- OpenAI 模型目录从当前登录态可访问的官方目录更新，支持手动与运行时定期复查；失败保留上次成功目录。
- 跨供应商交接加入项目 Loop 热状态、配对槽位与可恢复回执；交接文本预算合计 14,000 字符。
- 来源任务绑定 heartbeat 时逐项迁移到配对任务，读回确认后才归档来源。
- 容量不足/服务器过载仅在原生证据完整、无副作用时尝试一次接续；不覆盖普通额度、鉴权和网络故障。
- 左下角三源额度栏继续显示 OpenAI 本机周额度回执、GLM 5 小时/每周窗口、DeepSeek 官方余额，不估算缺失数据。
- 增加运行期、交接语义、容量故障分支的验证入口及 Windows 设置修复/原 OpenAI 路由恢复入口。

发布包包含 `codex-multimodel-bridge` 与 `codex-inline-quota-widget` 两个 Skill。仅支持 Windows；接收方仍需自己的账号、DPAPI 凭据、Codex Desktop 与 Node.js 22+。本包不含密钥、账号配置、聊天内容、运行日志、回执或 Codex 二进制。静态测试不能替代接收方机器上的真实界面往返、定时触发或自然容量故障验收。

源码归属和同类参考见 `README.md`、`THIRD_PARTY_NOTICES.md` 与 `vendor/codex-model-picker/LICENSE`。
