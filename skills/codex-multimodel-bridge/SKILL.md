---
name: codex-multimodel-bridge
description: 在 Windows Codex Desktop 接入 OpenAI、DeepSeek 和 GLM，使用原生模型菜单切换、配对任务和有界上下文衔接对话。用于配置、切换、恢复或排查多模态桥接；普通任务不额外触发，重置信息追踪属于独立 codex-reset-monitor 项目。
---

# Codex 多模态桥接

先读项目根README及[共用组件边界](../../docs/shared-runtime.md)。项目根为本文件的`../..`；只复制Skill不是安装完整运行组件。

- 项目根`scripts/runtime-action.ps1 -Action Prepare`只解压核验公共缓存；`Status`检查已有运行状态。两项目用同一固定路径，不装第二套代理或服务。
- 接收方明确要求对应供应商配置后才用`ConfigureDeepSeek`或`ConfigureGLM`，由其输入自己的凭据。不得导出DPAPI、读取分享Key正文或恢复共享Key环境变量。
- `Launch`装配共用代理、目录、服务并启动Codex，先取得本轮准确配置/启动许可、保存工作并退出旧进程；不因读取Skill自动执行。目录和用量分别用`RefreshCatalog`、`Usage`。
- 同供应商保留本任务；跨供应商先复用已有槽位，仅从未分配才创建。失败、超时、未知回执保留两端，不以新建替代或重放业务。
- 交接先读源任务对应项目STATE，缺失才读PROJECT_LOOP热区。沿用运行时上限：Loop8,000字符，连同最近6轮用户/助手文本共14,000字符；不带整段历史、工具输出或私有推理，读取失败不伪称已核对。
- 目标供应商/模型、历史可读、界面选中、输入可用分别核验。有heartbeat时保留原ID与合同，核实绑定迁移再归档空闲来源；未知不自动归档。
- 菜单、进程、completed回执、实际回复和语义接续是不同证据。不能将模型名当作图片/工具/MCP能力证明，不为验收自动发出付费轮次或覆盖手动模型。

额度显示用本项目的`codex-inline-quota-widget`；重置追踪及提醒窗口用独立`codex-reset-monitor`，不把重置信息故障自动扩成模型切换。共用运行链未功能隔离，不并行运行两套启动器或单独恢复全局代理。

## 本机离线检查

在完整项目根目录使用 PowerShell 7 运行 `pwsh -NoProfile -File scripts/status-json.ps1`。该命令只读核对本机缓存和锁定的 173 个文件，不启动客户端或服务，不读取账户配置，不连接网络。退出码 0 表示缓存文件通过，2 表示缺失或不一致。服务、窗口与数据默认均为 unknown。 
