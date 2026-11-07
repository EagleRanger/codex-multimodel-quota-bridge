# 功能与测试

完整代码和功能清单位于同版共享组件的 FEATURE_MANIFEST.json；Prepare 解包后由接收 AI 按行核对。

覆盖四项额度及 API 自动同步/日期/状态、详情和挂载、重置事件与时间、可选 AI。运行离线测试用 node --test tests/*.test.mjs；verify-quota-widget 和 verify-reset-monitor 是会读取当前窗口/公开信源的实机入口，不是离线检查。verify-reset-ai --run 会消耗一次 Codex 额度，须另获授权。

可选账单扩展、来源校验、账户绑定和自然刷新见 [余额同步](api-balance-snapshot.md)；首次安装默认关闭，不能复制作者绑定。
