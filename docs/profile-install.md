# 将当前插件安装到已有 profile

日常 DSH 的启动、停止、profile 创建和安装由用户负责。严格安装仅支持本机 macOS/Linux Web，不适配 Desktop。用插件目录名选择单个插件，不要填包名或磁盘路径。

先按[环境输入](configuration-v2.md)初始化仓库并准备测试浏览器。已有匹配的通过报告时不必重验。以下命令在仓库根目录执行：

```sh
node scripts/dev.mjs test real notify-web
# 真实验证在独立环境结束，不安装到日常 profile。以下是用户主动操作：
node scripts/install.mjs notify-web --profile custom-web --dry-run
node scripts/install.mjs notify-web --profile custom-web
node scripts/install.mjs status --profile custom-web
# 可选覆盖默认解析结果
node scripts/install.mjs notify-web --profile custom-web --dsh-cli /path/to/dsh/lib/bin.js --home /path/to/home
```

根脚本等价写法：`node --run install-plugin -- notify-web --profile custom-web`。兼容旧写法 `node scripts/install.mjs install --profile custom-web --only @mbda9091/notify-web`。旧 `install` 子命令省略 `--only` 时安装全部兼容插件；选择多个包时用逗号分隔完整包名。不要把 `--only` 和位置参数 ID 混用。

profile 必填；默认解析当前 Node 全局环境中的外部 DSH，home 使用 `DSH_HOME` 或 `~/.dsh`，`--platform` 默认当前系统。固定 Web，不接受 `--surface` 或 `--target`。找不到唯一宿主时提示显式 `--dsh-cli`；不回退到 workspace 开发 DSH。pnpm 默认自动识别 npm/Corepack 安装，可用 `--pnpm-script` 覆盖；工具未准备好或版本不匹配则报错。

## 预览和实装共用预检

1. 目标须是已有 Web profile，外部 DSH 精确匹配仓库声明（当前 `0.3.0-rc.2`），插件支持当前平台。
2. 按当前包名、版本和 SHA-256 找到同平台、同 DSH 最近登记的真实验收。核对 v3 报告、报告指向的正式清单及包字节。相同包跨批次共享最近登记；新一次登记后失败、中断或缺报告，不能回退旧成功。
3. 批量安装先核完全部所选包。拒绝和预览均不写目标或归档。实装会重新核对，不沿用预览授权。两者都不构建、打包或代跑验收。缺少通过报告时运行 `node scripts/dev.mjs test real ID`；同名同版本内容变化须先升版。

清单和所选 tarball 默认归档到 `~/.local/share/dsh-plugin/releases`；可用 `--archive-root <绝对路径>` 指定独立持久目录。安装从外部归档取包，仍被 profile 引用的包不得随意删除。安装报告位于 `dist/consumption/run-*/report.json`，外部收据位于归档目录的同级 `receipts/`。失败可能已经安装部分包，不自动卸载或回滚。

## 加载默认配置

默认配置位于：

```text
<home>/profiles/<profile>/mbda9091/cordis.patch.yml
```

首次生成，后续仅补缺失插件行；已有同 ID 配置完整保留，包括禁用状态、`!!js` 和注释。不重写 profile 根 patch，不生成个人模型、凭据或白名单授权。改写前备份到同目录 `.bak`，旧备份另存唯一副本。复杂且无法无损追加的 YAML 会拒绝修改。

通知插件的新配置只展示审批通知、审批延迟、完成通知、错误通知 4 个用户选项。内部通信参数不默认生成，使用插件内置默认值，需要时仍可手动添加到 `config`；参数解释和加载示例见 [通知插件配置](../plugins/notify-web/README.md#配置)。旧文件中的完整参数不会被安装器自动删除；希望恢复内置默认行为时，可以自行备份后移除对应字段。

该子目录不会被 DSH 自动扫描。用户可在自己的 Web 启动命令中传 `--patch <配置绝对路径>`；显式 patch 的优先级高于 profile/home 配置，config 为整段替换，请自行决定加载顺序。安装不申请通知权限、不重启宿主，也不声称功能已验收。

`status` 只读查询，不构建、安装或授予安装许可。安装不会用用户指定的旧清单绕过[验收规则](../test/README.md)。

自有包名前缀改为 `@mbda9091/`。命令不检查或清理旧 `@local/` 包、bundle 和个人引用，由用户手动处理；开发环境也不因旧 scope 拦截初始化。

2026-11-06 已移除审批白名单插件。旧 profile 中的插件与授权文件不自动清理，移除说明见 [已废弃方案](archive/external-directory-authorization-plan.md)。
