# v1.0.0 - 2026-09-20

首次公开包，包含两个 Skill：

- `codex-inline-quota-widget`：参考同类侧栏额度工具后，自行实现的 OpenAI、GLM、DeepSeek 三源 API 摘要小窗口；嵌入 Codex 左下角，使用侧栏摘要 + 个人菜单详情的视觉层级。
- `codex-multimodel-bridge`：OpenAI、DeepSeek、Z.ai GLM 可从右下角选择；跨供应商以配对任务和有界增量自动接续。

已知限制：仅 Windows；非官方运行期注入；Codex 更新后需复验。DeepSeek Flash 当前标记为文本/图像，GLM 当前按文本接入。公开包不含任何用户凭据、DPAPI 文件、账号配置、聊天内容、日志、机器状态或 Codex 二进制文件。

完整来源和许可见 `README.md`、`THIRD_PARTY_NOTICES.md` 与 `vendor/codex-model-picker/`。
