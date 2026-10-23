# 参考项目、已遇问题与本版迭代

## 点名来源，而不混淆责任

| 项目 | 本项目参考或使用什么 | 不能据此断言什么 |
| --- | --- | --- |
| [Mochall/codex-model-picker](https://github.com/Mochall/codex-model-picker) | 使用并修改MIT模型菜单注入源码 | 它应当直接提供完整三供应商桥接或Tibo语境监测 |
| [xlsophiebrighter-beep/codex-reset-scout](https://github.com/xlsophiebrighter-beep/codex-reset-scout) | 参考并改编重置分类规则；MIT许可完整保留 | 本项目自己的旧分类/集成错误都存在于上游，或当前所有上游版本都不稳定 |
| [keaipiao/codex-quota](https://github.com/keaipiao/codex-quota) | 原生风格Windows侧栏额度同类研究，未复制代码 | 本项目重置解析器来自该项目，或没有本项目新功能就是它的bug |
| [onllm-dev/onWatch](https://github.com/onllm-dev/onwatch) | 本地额度监控边界研究，未复制GPL源码、二进制或UI | 独立Web仪表盘不符合本项目界面偏好就代表其整体不可靠 |

## 早期方案确实不够稳，因此继续迭代

在本项目参考、接入和后续实现过程中，我们遇到过多处bug：新帖已抓到却未分类、公告预告被误判为完成、本人时间回复未关联、预告过期后不显示、失败状态和旧记录混在一起，以及界面/IPC版本变化后的挂载问题。

“理解能力不足”在这里具体指旧实现对时态、否定、对象、回复链和时间上限的判断不充分，并非对参考项目作者或模型智力的评价。这些问题促成重写/扩展本项目的发现、分类、状态保留、时间换算和刷新呈现。上游提供了重要起点，应明确归属；缺陷归因则必须绑定准确实现和版本，不能从一次集成失败外推到整个上游。

## 可复现的问题与现在的处理

| 本项目旧路径的问题 | 当前迭代 | 相关隔离测试 |
| --- | --- | --- |
| 固定Day/Reset标题漏掉句尾公告；预告当成已完成 | 整句否定/时态/对象分类，区分预告与明确完成 | `tests/tibo-monitor.test.mjs` |
| 本人后续时间回复没有连回原预告，孤立Done误关联 | 核验明确回复/引用，唯一事件窗口与竞争事件拒绝 | `tests/tibo-context.test.mjs`、`tests/tibo-monitor.test.mjs` |
| 不识别before/Lands一类表达，刷新让时间漂移 | 以发布时间为锚，保留上限语义和PST/PDT歧义 | `tests/reset-signal-timing.test.mjs` |
| 预告过期隐藏/自动延后；完成后仍显示旧预测 | 到期保留原时间，完成状态优先，原预告留详情 | `tests/tibo-monitor.test.mjs` |
| 抓取失败清空事件或冒称没有新增；刷新无反馈 | 事件与检查状态分离，失败保留，手动/自动/并发统一控制 | `tests/tibo-monitor.test.mjs`、`tests/reset-event-state.test.mjs` |

本表证明的是本项目当前回归覆盖的边界，不是对四个上游项目最新代码进行过全面对照评测。测试不需要付费模型；规则和事件关联仍有误判/漏检可能，X公开页面不可用时必须明确降级。

## 许可证与运行前提

Mochall与Reset Scout的完整MIT许可分别保留在各自vendor目录。本包自己的许可见根LICENSE。Codex Quota和onWatch保持研究引用，不作为运行依赖。包内不含Node、Codex本体、API Key、登录数据、个人事件状态或时间观测数据；接收方安装与实机兼容性仍需单独验证。
