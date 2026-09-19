# Codex 多模型桥接与额度小窗口

**Codex Desktop / Windows · OpenAI + DeepSeek + GLM · model switching · cross-provider conversation handoff · quota sidebar widget**

Windows 上的实验性 Codex Desktop 本地扩展包，含两个可独立调用的 Skill：

- `codex-inline-quota-widget`：参考同类侧栏额度工具后，接在既有多模型插件上的自制三源 API 显示小窗口；在 Codex 左下角显示 OpenAI、GLM、DeepSeek 的紧凑摘要，点击后展开详情。
- `codex-multimodel-bridge`：在右下角选择 OpenAI、DeepSeek、Z.ai GLM；同供应商直接切换，跨供应商以配对任务和受限增量交接自动接续对话。

这不是 OpenAI 官方产品，不授予模型、账户、API 或服务权限。它不改 WindowsApps 内的 Codex 文件，但会以本机回环 DevTools 接口在运行期挂接界面与路由；Codex 更新后必须重新验证兼容性。

## 搜索与发现词

适用于搜索这些需求：`Codex Desktop Windows 多模型`、`Codex DeepSeek GLM 接入`、`Codex 右下角模型切换`、`Codex 跨供应商对话接续`、`Codex quota sidebar widget`、`Codex API 额度左下角`、`OpenAI DeepSeek GLM quota`、`multi-provider model routing`。

## 额度小窗口：范围与差异

发布前的同类对比已确认：[Codex Quota](https://github.com/keaipiao/codex-quota) 同样在 Windows Codex 侧栏底部提供原生感、只读的额度面板。因此本组件不声称自己是第一个、唯一的同类产品，定位就是“参考同类实现后自行做的 API 显示小窗口”。

当前差别是：Codex Quota 专注于 Codex 通用额度，并提供完整的 app-server、跨侧栏生命周期和缓存刷新体系；本组件接入现有多模型插件，只显示三源摘要——OpenAI 的本机最近额度回执、GLM 的 5 小时/每周窗口、DeepSeek 的官方余额——并遵循当前 Codex 侧栏和个人资料菜单的视觉样式。它不做历史曲线、后台监控、托盘常驻或独立黑色浮窗。

GLM 监控端点没有公开文档：结构不匹配或请求失败就显示“暂时无法读取”，不根据 token 估算。凭据仅由 Windows DPAPI 脚本传入本机子进程内存；不会写入网页、URL、浏览器存储或日志。

## 多模型接入与切换

右下角模型菜单可选择 OpenAI、DeepSeek 和 Z.ai GLM：

- 同一供应商内在当前任务继续切换模型。
- 跨供应商时，首次创建目标供应商配对任务；之后复用该任务，只发送最近 6 轮、至多 12,000 字符的用户/助手增量交接，不复制工具输出或私有推理。
- 当前已验证的目录中，`deepseek-flash` 标记为 `text,image`；GLM 当前以文本模型接入。不要把菜单可选误读成各供应商的图片、MCP、桌面控制能力完全等价。

任何交接都会将所选内容发给目标供应商。私人聊天、密钥、未授权文件或整段历史不应进入交接包。共享桌面、同一文件、账户和发布入口仍应串行；自动接续不是自动验收。

## 安装与首验

1. 仅在 Windows 10/11、已正常安装 Codex Desktop、Node.js 22+ 可用的电脑使用。
2. 解压整个包到稳定目录；不要从临时下载目录直接建桌面快捷方式。
3. 先按 `skills/` 中对应 Skill 配置凭据与模型目录，再完全退出 Codex 后使用 `启动-Codex-多模型.cmd` 启动。
4. 首次分别验证一个 OpenAI、一个 DeepSeek、一个 GLM 新任务；再做一次跨供应商切换和一次额度栏刷新。任一项失败时保留原配置与日志，不要重复尝试带写入的工作。

## 借鉴、来源与许可

- 本包包含并修改了 [Mochall/codex-model-picker](https://github.com/Mochall/codex-model-picker) 的 MIT 授权源码；完整归属与许可证见 `vendor/codex-model-picker/` 和 `THIRD_PARTY_NOTICES.md`。
- [Codex Quota](https://github.com/keaipiao/codex-quota) 是额度小窗口的同类功能与架构参考；本包没有复制其源码。完整对比见上文。
- [onllm-dev/onWatch](https://github.com/onllm-dev/onwatch) 仅用于调研多供应商额度产品的本地优先、失败不估算边界；本包没有复制其 GPL-3.0 源码、二进制或界面。
- 插件文件布局遵循 [OpenAI 官方插件打包文档](https://developers.openai.com/zh-Hans/plugins/build/plugins)。官方文档只说明结构与分发方式，不代表 OpenAI 对本项目的背书。

本包新增与修改部分采用 MIT；第三方部分以其各自许可证为准。

## 贡献

EagleRanger 负责需求、产品取舍、真实环境验收与发布；OpenAI Codex 协助 Skill 规范化、打包、验证设计、来源标注和发布核对。
