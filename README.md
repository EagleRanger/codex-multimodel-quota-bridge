# Codex 多模型桥接、额度与重置弹窗

在 Codex 桌面端统一选择 OpenAI、DeepSeek、GLM 模型，跨供应商衔接对话，并在原生风格侧栏查看额度、Tibo 重置公告与预告时间；面向 Windows 的实验性本地扩展。

<!-- project-support:start -->
> 如果本项目对你或你的 AI 开发有帮助，下载使用或借鉴后，欢迎点个 [Star](https://github.com/EagleRanger/codex-multimodel-quota-bridge) 支持，也让更多有同类需求的人找到它。
<!-- project-support:end -->

**Codex Desktop / Windows · OpenAI + DeepSeek + GLM · quota reset popup · Tibo reset monitor · model switching · cross-provider conversation handoff**

这是面向 Windows Codex Desktop 的实验性本地扩展，包含两个职责分开的 Skill，共用完整插件运行链，不是两套互不依赖的免安装程序：

- `codex-multimodel-bridge`：在右下角模型菜单选择 OpenAI、DeepSeek、Z.ai GLM，跨供应商复用配对任务并接续工作。
- `codex-inline-quota-widget`：在左侧栏个人资料上方显示三源只读额度及重置信号，点击查看公告、关联回复、北京时间、过期状态和刷新结果。

本项目不是 OpenAI 官方产品，也不提供模型账户或 API 权限。它不修改 WindowsApps 中的 Codex 文件；运行时使用用户级 `CODEX_CLI_PATH` 指向版本化 app-server 代理，并维护界面模型菜单的挂载。Codex 更新后需要重新验证兼容性。

## v2.2.0 更新：重置弹窗与公告理解迭代（2026-10-23）

基于当前 `deepseek-codex-picker 0.1.0+codex.20261023143000` 完整源码快照更新，不是只换说明文件。保留多模型桥接依赖，本次重点是左下角额度栏及展开后的重置详情。

- **发现与核验分开**：直接读取 Tibo 本人公开主页来发现近期原帖，再用 X 原帖数据核对作者、时间及引用/回复；不执行网页脚本，不依赖第三方 RSS 镜像。可读范围有限或来源失败时不假称“全站没有新消息”。
- **不再只认固定标题和关键词**：区分否定、问题、玩笑、重置卡、未来预告和已完成表述；关联本人后续时间回复。孤立的 Done 不会无条件升级为重置完成。
- **时间在横条和详情都可见**：支持有证据的相对时间与 `before` 等上限表达；换算为北京时间，保留 PST 与加州夏令时可能被混用的歧义，不把“某时刻前”改成精确到账承诺。
- **预告过期仍然显示**：到期但无完成证据时显示“预告已过”和原时间，不消失、不自动向后顺延；已有完成公告后以完成状态为主，原预告只作历史依据。
- **刷新有反馈、失败不清空**：区分检查中、已更新、未检出新增和失败。正常约120秒检查，手动刷新绕过缓存，并发合并；保留旧事件及上次成功时间，不把网络失败当成“没有重置”。
- **公告不等于个人到账**：直接公告、上下文完成信号、账号实际额度分别展示；不调用付费模型来理解公告，不自动启动任务耗额度，不兑换重置卡。
- **OpenAI 周额度独立刷新**：优先使用原生 `account/rateLimits/read`，本机日志仅作带观测时间的延迟回退；重置检查不回退成全供应商额度请求。

接收方说明与负例验收见 [重置弹窗对接](skills/codex-inline-quota-widget/references/reset-monitor.md)。需要完整代理、服务和注入器，不支持只复制几个重置文件后宣称已经安装完成。本次发布不重启用户 Codex，也不以离线回归替代接收方实机验收。

### 为什么没有停留在早期参考方案

本项目在早期参考和集成过程中遇到过多处 bug、稳定性问题，以及公告上下文判断不准的问题，所以进行了持续迭代。这里的“理解能力”指公告分类、回复关联和时间语义，不是声称某个项目或模型整体智力差。

明确点名参考关系：

- [xlsophiebrighter-beep/codex-reset-scout](https://github.com/xlsophiebrighter-beep/codex-reset-scout)：参考并改编重置信号分类规则。上游使用多公共源、镜像和本地观测；本项目为原生弹窗场景改为直接原帖核验、回复关联、明确时间/过期状态和刷新反馈。适配场景和实现不同，不能把本项目旧版漏检、预告误判完成等缺陷当作上游所有版本都存在的事实。
- [Mochall/codex-model-picker](https://github.com/Mochall/codex-model-picker)：模型菜单注入的源码基础。针对本项目当前 Codex 版本继续迭代了启动/IPC 就绪、页面刷新和代理接线；它不是本项目完整的三源额度或重置语义模块。
- [keaipiao/codex-quota](https://github.com/keaipiao/codex-quota) 与 [onllm-dev/onWatch](https://github.com/onllm-dev/onwatch)：侧栏额度和本地监控的同类参考，不是本项目重置解析器的来源，也不应为我们自己的解析缺陷负责。

可复现的旧版问题和对应改进记录在 [参考关系与迭代边界](REFERENCES.md)；这是本项目使用场景与历史接入经验，不是对以上项目当前全部版本的稳定性排名或全面测试结论。

## v2.1.0 更新（2026-10-03）

- **完整运行组件**：从 Windows 已登记的 Codex 安装包复制并校验官方 CLI 与 code-mode、命令执行、sandbox 辅助程序，逐文件 SHA-256 核对；按内容标识复用完整缓存，保留正在运行的旧版本。模型目录和后端代理使用同一套已验证 CLI。
- **桌面冷启动**：补齐并核对官方 cua_node 运行组件，等待真正的界面连接、后端路由和模型菜单就绪。诊断只读取本次启动对应的日志；致命启动错误直接显示原因。Windows 暂不能登记已下载更新时沿用已登记版本，不强制结束现有任务。
- **定时与队列路由**：检查直接 `turn/start`、定时任务与队列携带的模型覆盖，防止把 GPT 请求发进 GLM/DeepSeek 配对任务。发现供应商冲突时请求原配对切换，并明确提示该条指令尚未执行，切换后由用户重新发送。
- **额度服务版本**：启动时核对额度数据源的运行组件版本，避免把仍在监听端口的旧服务当成新版；三源数值口径和侧栏视觉保持一致。
- **可配置执行候选**：临时 worker 默认按 GLM-5.3 Flash → DeepSeek Flash → GPT-6.1 Sol High → GPT-6 Luna High 创建；显式候选与用户选择优先，创建结果不明或执行开始后不自动重放。

本次发布以 `deepseek-codex-picker 0.1.0+codex.20261003174419` 的源码快照为基线。随包测试覆盖 177 项；接收方仍需在自己的 Codex 版本上验收启动、工具执行、模型切换和额度栏。

## 核心功能

- **新版路由与启动**：接入 app-server 代理；冷启动在同一次启动中有界等待，重复启动采用单实例锁。页面刷新后由本地 hook keeper 恢复菜单；只看到菜单或进程存在仍不代表后端路由已生效。
- **模型目录**：从当前 ChatGPT 登录态可访问的 OpenAI 官方目录更新 OpenAI 部分，保留 DeepSeek 与 Z.ai；运行时定期复查，失败时保留上次成功目录。不为目录更新强制重启正在运行的任务。
- **跨供应商接续**：每个任务族为 OpenAI、DeepSeek、Z.ai 保留配对槽位。先读取该项目唯一的 Loop 热状态，再提取最近用户与助手文本；Loop 最多 8,000 字符，交接包合计最多 14,000 字符，不复制工具输出或私有推理。切换回执可在确认丢失后用于对账，结果不明时不自动新建或重放。
- **定时任务绑定**：来源任务有 heartbeat 时，切换前逐项迁移到目标配对任务并读回；迁移、回滚或绑定状态无法确认时，保留来源任务，不把基础切换完成误写为定时任务接续成功。
- **容量错误接续**：仅对有完整原生证据的容量不足或服务器过载轮次尝试一次安全接续；已出现工具执行、助手输出、附件或不明结果时停止自动重放。隔离故障注入通过不代表真实容量故障已自然验收。
- **额度小窗口**：OpenAI 周额度优先原生只读接口、标明观测时间；GLM 5小时/周窗口、DeepSeek 官方人民币余额分别读取；不可读时显示不可用，不推算额度或发起模型调用。

## 搜索与发现词

`Codex 重置弹窗`、`Codex 额度重置提醒`、`Tibo 重置预告时间`、`Codex reset monitor`、`Codex quota reset popup`、`Codex PST PDT 北京时间`、`Codex Desktop Windows 多模型`、`Codex DeepSeek GLM 接入`、`Codex 右下角模型切换`、`Codex 跨供应商对话接续`、`Codex 项目 Loop 交接`、`Codex heartbeat 模型切换迁移`、`Codex app-server CODEX_CLI_PATH`、`Codex 自动刷新模型目录`、`Codex quota sidebar widget`、`OpenAI DeepSeek GLM API 额度`。

## 使用与验收

1. 准备 Windows 10/11、已正常安装的 Codex Desktop 和 Node.js 22+，把整个包解压到稳定目录。在包根目录的 PowerShell 中运行 `& '.\scripts\run-manager.ps1' install` 配置 DeepSeek；需要 GLM 时运行 `& '.\scripts\run-manager.ps1' install-zai`。使用自己的账号与独立 Windows DPAPI 凭据，不复制他人的账号配置或加密文件。
2. 完全退出旧 Codex，使用 `启动-Codex-多模型.cmd` 启动。首次启动要核对真实后端代理、右下角模型菜单和左侧额度栏；`scripts/run-manager.ps1 status` 可查看本机状态。需要时用 `刷新-模型目录.cmd` 主动刷新；`恢复-OpenAI.cmd` 用于恢复安装前的 OpenAI 路由设置。
3. 分别用 OpenAI、DeepSeek、GLM 做各自有权限的新任务，再在一个已核对的任务族做跨供应商往返，验证目标供应商、历史可读、窗口选中、输入框可编辑与来源归档。若任务绑定 heartbeat，还要核对定时任务目标；额度栏要实机展开并刷新。

静态测试、启动检查、真实任务切换、模型回答与跨机器兼容性是不同验收层次。仓库随附 `scripts/verify-runtime-acceptance.mjs`、`scripts/verify-handoff-semantics.mjs`、`scripts/verify-capacity-runtime.mjs`，接收方可在自己的环境中按需运行。`恢复-OpenAI.cmd` 不关闭独立的 DeepSeek Harness。

同供应商内换模型沿用当前任务。跨供应商交接材料会发送给目标供应商；是否允许发送私人材料取决于用户对该供应商的授权。不同供应商的图像、工具、MCP 和桌面控制能力需分别验证，菜单可选不表示能力等价。

## 额度栏定位和同类参考

[Codex Quota](https://github.com/keaipiao/codex-quota) 也提供 Windows Codex 侧栏额度面板。本组件是参考同类产品后自行实现、与多模型插件集成的三源 API 显示小窗口，不宣称首创或唯一。GLM 监控接口尚无公开文档，响应结构不符时会显示不可读取。额度读取经本机 app-server 代理访问 `127.0.0.1:18781`；DeepSeek 与 Z.ai 凭据仅由 Windows DPAPI 助手注入本机子进程内存。

## 来源、许可与贡献

- 包含并修改了 [Mochall/codex-model-picker](https://github.com/Mochall/codex-model-picker) 的 MIT 源码；许可证保留在 `vendor/codex-model-picker/LICENSE`。
- [Codex Quota](https://github.com/keaipiao/codex-quota) 与 [onllm-dev/onWatch](https://github.com/onllm-dev/onwatch) 是同类产品和边界研究来源；本包未复制其源码。归属说明见 `THIRD_PARTY_NOTICES.md`。
- 重置信号规则参考并改编 [codex-reset-scout](https://github.com/xlsophiebrighter-beep/codex-reset-scout)；保留其 MIT 许可与版权，见 `vendor/codex-reset-scout/LICENSE`。参考关系与已验证的改进范围见 `REFERENCES.md`。
- 新增与修改部分按本仓库 `LICENSE` 的 MIT 条款发布。EagleRanger 负责需求、产品取舍、实机验收与发布；OpenAI Codex 协助整理、测试、打包和发布核对。


<!-- windows-app-automation-collection:start -->
## 独立项目与其他工具

本仓库是独立项目，源码、使用说明和发布下载均在本仓库维护。

[办公自动化项目索引（不含本扩展）](https://github.com/EagleRanger/windows-app-automation-skills) · [下载本项目](https://github.com/EagleRanger/codex-multimodel-quota-bridge/releases/latest)。办公合集不包含本扩展，也不是安装依赖。
<!-- windows-app-automation-collection:end -->
