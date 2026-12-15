# 开发测试与安装：输入和环境

在仓库根目录执行：开发测试用 `node scripts/dev.mjs <命令>`，单包安装用 `node scripts/install.mjs ID --profile NAME`，查看用 `node scripts/install.mjs status --profile NAME`。两个入口分别解析参数，不读取 `scripts/config/local.json`，不要求 `config init`，也不使用命名目标配置。旧 bootstrap、config 和 target 命令不再执行业务。

## 内部开发测试

在 Linux 或 macOS 准备普通 Node 26.15.0、pnpm 11.28.5、Git ≥ 2.54.0 和 uv ≥ 0.13.0。初始化负责冻结安装和[钩子注册](repo-security.md)。真实界面验证前先按下文准备浏览器。

```sh
sh scripts/init.sh
node scripts/dev.mjs build plugin notify-web --check
node scripts/dev.mjs dev-install notify-web
node scripts/dev.mjs dev-web --no-open
node scripts/dev.mjs test unit notify-web
node scripts/dev.mjs test real notify-web
```

开发和真实验证 使用 workspace 精确声明的 DSH，开发 home 位于 `.local/dsh-dev/home`，测试使用 `.tmp` 内一次性 home/profile。编译、插件任务和测试子进程不继承日常 DSH 目标，父环境不变。依赖、模型配置、浏览器等仍由调用者准备；不自动下载或修复工具。

可从根目录用 `node --run build -- plugin notify-web` 等根脚本，勿在插件目录直接执行 Wireit 内部任务。入口负责工作锁、工具定位与环境隔离，使用 Wireit 的本地缓存，不共享其他工作树的缓存。缓存只用于可再生成的输出，不能替代正式批次、真实验收报告或 profile。

隔离的外部目标测试可复用 `.local/environment-tests/host` 中的独立测试 DSH，按输入和宿主完整性判断是否重建。各用例独立 home/profile，成功清理不删除共享宿主。冷安装检查不使用这个缓存。

| 设置 | 默认与覆盖 |
|---|---|
| Node / DSH / pnpm 版本 | 根 package.json 与 lockfile；当前 Node 26.15.0、DSH 0.3.0-rc.2、pnpm 11.28.5 |
| pnpm 脚本 | 默认自动发现 npm/Corepack 安装；可选 `--pnpm-script` > `DSH_PNPM` 覆盖；需要时检查版本 |
| 开发浏览器 | Edge；未指定路径且找不到 Edge 时用系统默认浏览器；`--browser` / `--browser-path` 覆盖 |
| 开发启动 | 打开浏览器、超时 30000 ms；`--no-open` / `--startup-timeout` 覆盖 |
| 测试浏览器 | 默认系统 Chrome，可用 `CHROME_PATH` 指定路径；`DSH_E2E_BROWSER` 可选择 Chromium 或 Firefox 对应的小写名称 |
| 测试超时 | 默认 120000 ms；环境用例有独立超时 |

Corepack 安装无需手填路径：脚本在仓库目录中用当前 Node 调用已识别的 Corepack pnpm 入口，通过 `pnpm exec` 获取实际执行文件，再校验包身份和精确版本。探测禁止联网下载和自动修改 packageManager，不扫描缓存；未准备好对应版本时直接报错。仅有浏览器检查时才需准备测试浏览器。

工具探测使用当前仓库 `.tmp/` 内的临时文件捕获输出，兼容禁止管道 stdio 的 DSH 沙箱。`status` 也可能执行工具发现，但不写目标 profile。

安装仓库当前 Playwright 版本匹配的 Chromium（包括无界面测试组件）：

```sh
node node_modules/playwright-core/cli.js install chromium
DSH_E2E_BROWSER=chromium node scripts/dev.mjs test real notify-web
```

无需新增 JSON；也可设置 `DSH_E2E_BROWSER=chromium` 供后续测试使用。若 pnpm 无法自动发现，在命令中补 `--pnpm-script <pnpm包>/bin/pnpm.cjs`，或设置 `DSH_PNPM`。浏览器下载到 Playwright 的本机缓存；升级 Playwright 后按需重新执行安装命令。

Firefox 隔离回归先运行 `node node_modules/playwright-core/cli.js install firefox`，再运行 `DSH_E2E_BROWSER=firefox node scripts/dev.mjs test real notify-web`。使用 Playwright 专用构建，不复用日常 Firefox profile。通知测试替换系统 Notification API，不能证明操作系统弹窗行为。

本地和 CI 共用 `ci --base SHA`，通过 `--plan` 查看范围和浏览器需求。执行顺序、报告位置与清理见[测试指南](../test/README.md)。

包管理沿用系统 registry、代理、证书、缓存和 store；隔离的是 DSH 数据与插件依赖关系，不清理共享缓存。

## 安装到指定 profile

```sh
node scripts/install.mjs notify-web --profile my-web --dry-run
node scripts/install.mjs notify-web --profile my-web
node scripts/install.mjs status --profile my-web
```

`profile` 必填。严格安装支持 Linux/macOS 本机 Web；platform 默认当前系统，显式提供时必须匹配。不接受 `--surface` 或 `--target`。

外部 DSH 默认从当前 Node 的 npm 全局包布局解析，PATH 中同一 Node 的别名可参与定位；存在配套 npm 时，以当前 Node 执行 `npm prefix --global` 读取全局安装前缀（包括 Windows 的 AppData 布局），workspace DSH 不可作为安装宿主；缺失、多个候选或不支持的布局要求显式 `--dsh-cli`。不扫描 Electron 或其他私人 runtime。

home 遵循 DSH 0.3.0-rc.2 的 dsh-home-paths 规则：`--home` > `DSH_HOME` > `~/.dsh`，支持 `~`、`~/`、`~\\`；相对路径按启动时 cwd 解析。`DSH_PROFILE` 不补齐必填 profile，`DSH_PROFILE_DIR` 不覆盖计算结果，`DSH_CLI` 不覆盖宿主选择。解析值和来源会在执行前显示。

目标 profile 必须已经存在，宿主版本必须匹配仓库声明。安装与预览需要同平台、同 DSH、同一份正式包最近登记的通过报告；不会自动构建、打包或验收。`status` 只读查询。完整参数、默认 patch 与失败行为见[安装指南](profile-install.md)。

## 旧配置

旧 local.json、个人 patch、备份、锁和 pending 不被新入口读取，也不自动删除。2026-12-10 已在提交 `08ba3b8037eab20d3d322a62030d92624d77aedd`（已推送）清理旧配置初始化、v1→v2 迁移、命名目标绑定及旧 JSON schema/example 实现；根 package scripts 不再提供 `config` / `stable-install` 别名，旧 bootstrap 仅保留新入口提示。现用的内存设置、环境读取、路径安全检查与哈希能力继续保留。

删除的是仓库实现与静态模板，不是用户数据。旧 JSON 中的 `$schema` 可能因此失去编辑器提示，不为修复提示而改写旧配置。旧事务有残留时，由用户先核对进程、备份 manifest 和哈希，按历史记录人工处理；新流程不认领或迁移旧数据。

历史设计见[归档](archive/local-configuration-design.md)，入口分离见[分离方案](development-delivery-separation-plan.md)，旧系统源码删除及当轮验收见[清理记录](legacy-configuration-cleanup.md)。
