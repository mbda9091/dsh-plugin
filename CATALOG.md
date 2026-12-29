# 插件目录

> 本文件由 `node tool/dev.mjs catalog` 根据各插件 `package.json` 的 `dsh.targets` 生成，不要手动编辑。
> 适用场景语义见 [适用场景](plugins/README.md#适用场景)。

| 插件 | 包名 | 形态 | 平台 | 说明 |
| --- | --- | --- | --- | --- |
| 成长角色 | `@mbda9091/role-agent` | 通用 | 通用平台 | 专属角色模式、可溯源语义记忆与有界成长修订 |
| Codex 订阅登录 | `@mbda9091/codex-login` | Web | macOS / Linux | 登录原生 Codex 订阅，查看周额度，在 Codex Plus 按会话切换 Fast |
| 压缩次数 | `@mbda9091/compaction-count` | Web | macOS / Linux | 在对话输入框下方只读显示当前会话已成功完成的压缩次数。 |
| gpt-标准模式 | `@mbda9091/gpt-preset` | Web | macOS / Linux | 保留标准模式的工具和提示词，仅为 OpenAI Codex 的 GPT-6.3 Astra 调整压缩预留。 |
| 浏览器通知 | `@mbda9091/notify-web` | Web | 通用平台 | 用户提问、权限申请和回合结束时发送浏览器系统通知，点击可定位标签页并切换到对应会话。 |

## 组合规则

- 桌面应用（目标平台）：安装形态为“桌面”或“通用”、且平台覆盖目标平台的插件。
- Web（目标平台）：安装形态为“Web”或“通用”、且平台覆盖目标平台的插件。
- 平台列为“通用平台”的插件同时覆盖 macOS、Windows 与 Linux。
