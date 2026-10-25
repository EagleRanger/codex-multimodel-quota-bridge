# Codex 多模态桥接与额度窗口

在 Windows Codex Desktop 原生模型菜单接入 OpenAI、DeepSeek 和 GLM，切换模型并衔接对话，在侧栏查看三源只读额度。轻度接入，复用 Codex 前端，不另造一套聊天客户端。

> 如果本项目对你或你的 AI 开发有帮助，下载使用或借鉴后，欢迎点个 [Star](https://github.com/EagleRanger/codex-multimodel-quota-bridge) 支持。

**Codex Desktop · Windows · OpenAI / DeepSeek / GLM · multimodal bridge · model switching · conversation handoff · API quota window · agent skill**

## 两个项目的明确分工

| 项目 | 本项目负责 | Skill |
| --- | --- | --- |
| 本仓库：多模态桥接与额度窗口 | 模型接入、菜单选择、对话接续、用量及额度显示 | `codex-multimodel-bridge`、`codex-inline-quota-widget` |
| [Codex重置信息追踪与提醒窗口](https://github.com/EagleRanger/codex-reset-monitor) | 重置原帖发现、事件关联、分类与时间判断、提醒窗口 | `codex-reset-monitor` |

不是“模型桥接”与“额度+重置”的分法。重置追踪现在有独立仓库、Skill、说明和发布包；原仓库名称、Star、链接和历史 Release 保留，不迁走也不重写旧版本。

**底层组件仍共用，并未做功能完全隔离。** 两个项目各自附完整同版源码依赖，并核验、复用同一个缓存，不必安装另一个项目的 Skill。运行链仍可能同时呈现已装配的另一项界面；不要启动两套服务。详见 [共用组件与职责边界](docs/shared-runtime.md)。

## v2.3.0：拆清项目，保留已验证运行链

- 本仓库聚焦桥接＋额度；将重置说明与调用职责转到独立重置项目。
- 固定共享组件更新到已验收源码 `0.1.0+codex.20261025160000`。未重新设计模型路由或声称所有供应商多模态能力相同。
- 完整依赖随包离线提供，来源锁含143个文件指纹；两项目准备时复用相同路径，拒绝损坏包与被修改的缓存。
- 修正旧公开包 PowerShell 中文入口缺少 UTF-8 BOM 的兼容问题。最终共享源码444/444离线回归通过；准备和组包验证不替代接收方实机验收。

重置功能的本次更新内容见[独立项目](https://github.com/EagleRanger/codex-reset-monitor)，不把它当作本项目单独新增的成果。

## 能做什么

- 原生右下角选择 OpenAI、DeepSeek、GLM；跨供应商复用配对任务，以有界项目热状态与对话增量接续。
- 不复制完整历史，不在未知回执下重放业务；目标身份、历史、界面及必要定时绑定分别核验。
- 凭据使用接收方本机独立 Windows DPAPI，不分发账号或 Key。
- 额度窗口沿用 Codex 原生字阶、表面色、分隔及圆角风格：OpenAI周额度、GLM5小时/每周额度、DeepSeek人民币余额。
- 旧值和失败有明确状态，不估算未知额度。额度读取不调用付费模型、不充值、不自动消耗。

“多模态桥接”不保证每个模型都支持图片、语音、工具、MCP或桌面控制；应按实际模型分别验收。

## 接收方使用

1. 下载[最新完整ZIP](https://github.com/EagleRanger/codex-multimodel-quota-bridge/releases/latest)，完整解压并保留 `dependencies/`。自备Windows10/11、Codex Desktop、Node.js22+及所需账号。
2. 运行 `准备运行组件.cmd`：仅解压、逐文件校验共用缓存，不启动Codex、不读实际Key、不写模型配置。
3. 按需安装 `skills/` 中两个Skill；Skill只是入口，不能代替整包依赖。
4. 如需外部供应商，自己运行 `配置-DeepSeek.cmd` / `配置-GLM.cmd`，使用自己的凭据，不上传或发给他人。
5. 保存工作并完全退出Codex，再从 `启动-Codex-多模态与额度.cmd` 启动。此明确入口会装配共用代理、目录与服务；本次发布不会代你执行。
6. `检查状态.cmd`、实际模型菜单、空闲测试任务的一次切换与回复分别验收。额度摘要、详情、刷新、头像不被遮挡也需实机检查。

可用 `刷新-模型目录.cmd`、`查看-模型用量.cmd` 和 `刷新-额度数据源.cmd`。后台数据源存在不等于窗口已挂载。不要通过恢复共用代理来“只卸载”其中一项。

## 历史、许可与贡献

10月25日拆分之前的本仓访问/克隆/下载属于历史组合版本，不能准确分成桥接和重置两部分；新重置仓库从公开后独立统计。

MIT；依赖中保留完整源码、Mochall/codex-model-picker与codex-reset-scout许可及实际参考边界，见[第三方说明](THIRD_PARTY_NOTICES.md)。非OpenAI官方产品；EagleRanger提出需求与验收，OpenAI Codex协助实现、整理和校验。Codex更新后需重新验证兼容性。
