# 将当前插件安装到已有 profile

日常 DSH 的启动、停止和 profile 创建由用户负责。本命令仅支持本机 macOS/Windows/Linux Web，不适配 Desktop。用插件目录名选择单个插件，不要填包名或磁盘路径。

先准备普通 Node 26.15.0、仓库声明的 pnpm 和冻结 workspace 依赖，并由用户创建目标 profile。无需 config init 或命名目标配置。从仓库根目录执行：

```sh
node scripts/install.mjs notify-web --profile custom-web --dry-run
node scripts/install.mjs notify-web --profile custom-web
node scripts/install.mjs status --profile custom-web
# 可选覆盖默认解析结果
node scripts/install.mjs notify-web --profile custom-web --dsh-cli /path/to/dsh/lib/bin.js --home /path/to/home
```

根脚本等价写法：`node --run install-plugin -- notify-web --profile custom-web`。兼容旧写法 `node scripts/install.mjs install --profile custom-web --only @mbda9091/notify-web`。旧 `install` 子命令省略 `--only` 时安装全部兼容插件；选择多个包时用逗号分隔完整包名。不要把 `--only` 和位置参数 ID 混用。

profile 必填；默认解析当前 Node 全局环境中的外部 DSH，home 使用 `DSH_HOME` 或 `~/.dsh`，`--platform` 默认当前系统。固定 Web，不接受 `--surface` 或 `--target`。找不到唯一宿主时提示显式 `--dsh-cli`；不回退到 workspace 开发 DSH。pnpm 默认自动识别 npm/Corepack 安装，可用 `--pnpm-script` 覆盖；工具未准备好或版本不匹配则报错。

安装（含 `--dry-run`）先检查目标 DSH 版本，要求与仓库根 `package.json` 中 `@deepseek-ai/dsh` 的精确版本一致（当前 `0.3.0-rc.2`）；不匹配或无法读取版本时，在安装包和写入配置前停止。安装不要求功能验收记录，也不声明功能已验收。

`--dry-run` 只预览目标、所选插件和配置计划，不构建插件、不打包、不写目标。正式安装按选中范围请求安装包：Wireit 可跳过或恢复构建和候选包，仓库核对发布记录与实际字节后输出 `reused` 或 `published` 清单。`--rebuild` 强制重建所选插件并重新打包，不能绕过同名同版本交付内容不得变化的检查。损坏的正式包不会自动用缓存覆盖。

清单和所选 tarball 默认归档到 `~/.local/share/dsh-plugin/releases`；可用 `--archive-root <绝对路径>` 指定独立持久目录。安装从外部归档取包，仍被 profile 引用的包不得随意删除。安装报告位于 `dist/consumption/run-*/report.json`，外部收据位于归档目录的同级 `receipts/`。失败可能已经安装部分包，不自动卸载或回滚。

默认配置位于：

```text
<home>/profiles/<profile>/mbda9091/cordis.patch.yml
```

首次生成，后续仅补缺失插件行；已有同 ID 配置完整保留，包括禁用状态、`!!js` 和注释。不重写 profile 根 patch，不生成个人模型、凭据或白名单授权。改写前备份到同目录 `.bak`，旧备份另存唯一副本。复杂且无法无损追加的 YAML 会拒绝修改。

通知插件的新配置只展示审批通知、审批延迟、完成通知、错误通知 4 个用户选项。内部通信参数不默认生成，使用插件内置默认值，需要时仍可手动添加到 `config`；参数解释和加载示例见 [通知插件配置](../plugins/notify-web/README.md#配置)。旧文件中的完整参数不会被安装器自动删除；希望恢复内置默认行为时，可以自行备份后移除对应字段。

该子目录不会被 DSH 自动扫描。用户可在自己的 Web 启动命令中传 `--patch <配置绝对路径>`；显式 patch 的优先级高于 profile/home 配置，config 为整段替换，请自行决定加载顺序。安装不申请通知权限、不重启宿主，也不声称功能已验收。

指定旧批次进行[固定包验收](../test/README.md)属于内部测试，不是用户安装步骤。外部安装不接收 `--manifest`；`status --manifest <清单>` 可用于比对安装文件。旧 stable-install 入口已移除。

自有包名前缀改为 `@mbda9091/`。命令不检查或清理旧 `@local/` 包、bundle 和个人引用，由用户手动处理；开发环境也不因旧 scope 拦截初始化。

2026-11-06 已移除审批白名单插件。旧 profile 中的插件与授权文件不自动清理，移除说明见 [已废弃方案](archive/external-directory-authorization-plan.md)。
