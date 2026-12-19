# 桌面原生通知手动专项（A11，可选）

按[插件验收规范](../README.md)，本专项只排查浏览器与操作系统的兼容性，不是发版前置条件。记录系统、浏览器版本、通知权限、勿扰状态、实际横幅次数、点击目标及撤回结果；未执行不记通过。

只在需要人工确认操作系统通知时执行；不参加常规自动验证。先准备与当前插件版本和工作区 DSH 版本匹配的正式包及其清单。以下命令从仓库根目录运行：

```sh
DSH_E2E_BROWSER=chromium node tool/test/acceptance/run-live.mjs --live --manifest dist/batches/<batch>/manifest.json
```

`<batch>` 替换为实际批次。可改用 `CHROME_PATH` 指定浏览器。驱动只在一次性环境安装正式包和 Web 夹具，启动 Web、准备 QA-A/B 两个会话并等待人工操作。控制台会打印私有 `ready.json` 的位置；其中包含认证地址，不可提交或外传。

完成核验后，在 `ready.json` 标明的 `finishFile` 路径创建 `finish.json`，由驱动关闭本次服务。正常退出仅说明服务已收尾，不代表原生通知通过。
