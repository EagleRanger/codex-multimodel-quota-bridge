# 额度窗口离线状态核对

**codex-multimodel-quota-bridge v2.4.1-offline.1** · Windows · PowerShell 7

这是现有项目的独立离线附件。解压至空目录即可核对文件和人工提供的观察记录。它不安装插件，不启动旧组件，不检测在线账户或实际额度，也不会更改本机配置。无需下载或安装旧版。

## 在解压目录检查

```powershell
pwsh -NoProfile -File .\scripts\status-json.ps1
```

退出码 0 表示本附件的文件与清单一致。退出码 2 表示文件有改动、缺失或多出。退出码 1 表示输入或路径无效。下载后先核对公开发布页的 ZIP 摘要。目录内清单只用于发现文件改变。

`offlinePackage` 单独标识本附件。旧运行组件的准备状态 `preparation` 恒为 `unknown`，`liveVerified` 恒为 false。没有人工记录时，服务、窗口和数据均为未知。调用方请按字段判断，不能将退出码 0 当作在线服务可用。

## 可选的观察记录

在包外保存自己观察到的三个布尔值。使用 UTF-8 JSON，文件名以 `.observation.json` 结尾，最多 2048 字节。只用本机固定磁盘的普通文件。下面的时间是格式示例，检查时请填写五分钟内的实际观察时间，并保留时区。

```json
{
  "runtime": "codex-multimodel-quota-bridge@2.4.1-offline.1",
  "observedAt": "2026-01-01T12:00:00+08:00",
  "service": false,
  "window": true,
  "data": false
}
```

```powershell
pwsh -NoProfile -File .\scripts\status-json.ps1 -Observation ..\demo.observation.json
```

`runtime` 在此表示附件的观察记录版本。程序只接受上面的五个字段。返回 `source=provided-observation` 时，结果来自调用者提供的记录。程序不验证观察真实性。只使用已知来源的本地观察文件，不要传入任何账户文件或个人记录。

## 迁移与撤回

这是可并存的离线附件。请保留完整目录，直接在目录内调用。不要覆盖已装的同名 Skill、主项目或共享缓存。无需运行安装脚本。撤回时停止使用并移出该附件目录即可。旧项目的配置与数据不会迁移。

目录中的 SKILL.md 保留原项目入口名，仅供调用方按需阅读。不要将它们复制到正在使用的同名目录。
