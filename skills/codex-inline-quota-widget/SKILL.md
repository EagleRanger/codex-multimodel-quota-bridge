---
name: codex-inline-quota-widget
description: 额度窗口离线状态核对，仅供用户明确要求核验本离线附件或手工观察记录时使用。无客户端控制或账户操作。
metadata:
  version: "2.4.1-offline.1"
---

# 额度窗口离线状态核对

从本附件根目录运行 `pwsh -NoProfile -File .\scripts\status-json.ps1`。本说明不触发安装、启动、登录或投递。仅在用户指定观察记录时使用 `-Observation`。只接收本机五分钟内的五字段记录。不得搜索账户目录或读取其他输入。

仅报告附件完整性与记录来源。服务、窗口、数据均可为未知。人工观察与在线实测分别标明。更完整的参数、限制及撤回步骤见[接收说明](../../README.md)。
