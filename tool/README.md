# 工具指南

从仓库根目录运行。`node tool/dev.mjs` 管开发和验证，`node tool/install.mjs` 管已有 Web profile 的安装与查询；不带参数显示帮助。**开发链接指向本地构建，真实验证使用一次性环境，正式安装使用通过验证的固定包。** 三者不会互相代跑。

## 初始化、检查和打包

在 Git 检出中准备普通 Node 26.15.0、pnpm 11.28.5、Git ≥ 2.54.0 和 uv ≥ 0.13.0，确保它们可从 PATH 调用。先初始化，再按需选择命令。环境覆盖规则见[环境输入](#环境输入)。

| 任务与命令 | 前提及写入位置 | 失败后先做什么 |
| --- | --- | --- |
| 初始化 `sh tool/init.sh` | 冻结安装到工作区 `node_modules/`，准备[安全扫描](../README.md#安全扫描)并注册本仓库 Git 钩子 | 核对工具版本、依赖源和钩子报错，修复后重跑。单独安装依赖不会配置钩子 |
| 全仓检查 `node tool/dev.mjs build --check` | 已初始化。检查目标声明、目录和类型；可生成共享库声明，不生成插件 JS | 修正声明或类型；若目录过期，用 `node tool/dev.mjs catalog` 重新生成 `CATALOG.md` |
| 构建 `node tool/dev.mjs build` | 已初始化。准备各包 `lib/`，全仓成功后写 `dist/build-record.json` | 看首个失败包，运行 `node tool/dev.mjs build plugin notify-web --check`，换成该包的 ID |
| 打包 `node tool/dev.mjs pack plugin notify-web` | 已初始化。按需构建，向 `dist/batches/<批次>/` 发布清单、校验值及 tgz，终端打印路径 | 核对 `files`、`exports` 与版本；同名同版本不能交付不同字节，不要删除旧批次来绕过检查 |

`build plugin notify-web` 只构建所选插件及必要依赖。`pack` 不带 `plugin ID` 时打全仓包；仅全仓打包能用 `--skip-build`，且当前输入和输出必须匹配全仓构建记录。Wireit 只复用本地任务结果，不代替正式发布或验收。不要直接在插件目录运行内部任务。

## 开发 Web

需要 workspace 的普通 Node 版 DSH 和可用本地端口。以下命令只操作仓库内 `.local/dsh-dev/`，不使用日常 profile。

```sh
node tool/dev.mjs dev-web init           # 准备持久开发 home、web profile 和 patch
node tool/dev.mjs dev-install notify-web # 构建并链接；加 --dry-run 只预览
node tool/dev.mjs dev-web --no-open      # 启动并打印访问地址，不自动打开浏览器
```

链接失败先检查插件 ID、平台和构建输出。启动失败或重复启动时，在另一终端运行 `node tool/dev.mjs dev-web status`，必要时用 `node tool/dev.mjs dev-web stop` 停止自己的实例，保留会话和配置。`node tool/dev.mjs dev-web reset` 仅预览清理范围，明确要删除开发数据时才追加 `--yes`。详见 [Web 配置与启动](../profiles/web/README.md)。

## 验证、CI 与清理

验证面向 Linux/macOS Web。真实验证还需本地端口及安装依赖的条件；有界面检查时先准备[测试浏览器](#测试浏览器)。下面是独立选项，不需全部顺序执行。

```sh
node tool/dev.mjs test unit notify-web  # 仅类型检查、构建和单测，不启动 Web
node tool/dev.mjs test real notify-web  # 含该插件单测和正式包真实验证
node tool/dev.mjs test all              # 含公共检查、全部适用真实验证和同实例协作

base=$(git merge-base HEAD origin/main)
node tool/dev.mjs ci --base "$base" --plan  # 打印选择范围和 needsBrowser，不执行测试
node tool/dev.mjs ci --base "$base"         # 重新计算范围，运行选中的检查
```

- 预览失败时核对基准提交是否存在、路径是否能归类，以及所选真实用例声明是否完整。依赖升级或协作场景变更会选择全仓；没有适用项的 `not-applicable` 不是通过。
- 实跑以终端打印的报告为准。登记正式包后写 `dist/verification/<run>/report.json`，否则写 `.tmp/tests/<run>/report.json`。失败先查首个失败项及 `diagnostics`，修复后重新验证。成功后自动清理本次工作目录。
- `node tool/dev.mjs test-env-clean` 预览；追加 `--apply` 只回收已登记且满七天的普通失败工作目录，不删除报告和正式包。若提示锁占用，先确认运行状态，不抢锁。用例写法、协作和手动专项验收见[测试指南](../test/README.md)。

## 正式安装与状态查询

只有用户明确要求安装时才操作指定的外部 Web profile。准备与仓库精确匹配的普通 Node 版 DSH，将 `my-web` 换成已有 profile 名称。先核对命令打印的目标，尤其是 home 和 DSH 路径。

```sh
node tool/install.mjs status --profile my-web                 # 只读查询，结果输出到终端
node tool/install.mjs notify-web --profile my-web --dry-run   # 预览，不写目标或归档
node tool/install.mjs notify-web --profile my-web             # 确认后才实装
```

单包使用目录名，不填包名或路径。已有匹配的通过报告就不必重验。日常启动、停止和创建 profile 由用户负责。

根脚本等价写法：`node --run install-plugin -- notify-web --profile my-web`。兼容旧写法 `node tool/install.mjs install --profile my-web --only @mbda9091/notify-web`。旧 `install` 子命令省略 `--only` 时安装全部兼容插件；选择多个包时用逗号分隔完整包名。不要把 `--only` 和位置参数 ID 混用。

### 目标解析

`profile` 必填。严格安装支持 Linux/macOS 本机 Web；platform 默认当前系统，显式提供时必须匹配。不接受 `--surface` 或 `--target`。

外部 DSH 默认从当前 Node 的 npm 全局包布局解析，PATH 中同一 Node 的别名可参与定位；存在配套 npm 时，以当前 Node 执行 `npm prefix --global` 读取全局安装前缀（包括 Windows 的 AppData 布局），workspace DSH 不可作为安装宿主；缺失、多个候选或不支持的布局要求显式 `--dsh-cli`。不扫描 Electron 或其他私人 runtime。

home 遵循 DSH 0.3.0-rc.3 的 dsh-home-paths 规则：`--home` > `DSH_HOME` > `~/.dsh`，支持 `~`、`~/`、`~\\`；相对路径按启动时 cwd 解析。`DSH_PROFILE` 不补齐必填 profile，`DSH_PROFILE_DIR` 不覆盖计算结果，`DSH_CLI` 不覆盖宿主选择。解析值和来源会在执行前显示。

例：`node tool/install.mjs notify-web --profile my-web --dry-run --dsh-cli /path/to/dsh/lib/bin.js --home /path/to/home`。

### 预览和实装共用预检

1. 目标须是已有 Web profile，外部 DSH 精确匹配仓库声明（当前 `0.3.0-rc.3`），插件支持当前平台。
2. 按当前包名、版本和 SHA-256 找到同平台、同 DSH 最近登记的真实验收。核对 v3 报告、报告指向的正式清单及包字节。相同包跨批次共享最近登记；新一次登记后失败、中断或缺报告，不能回退旧成功。
3. 批量安装先核完全部所选包。拒绝和预览均不写目标或归档。实装会重新核对，不沿用预览授权。两者都不构建、打包或代跑验收。缺少通过报告时运行 `node tool/dev.mjs test real ID`；同名同版本内容变化须先升版。

清单和所选 tarball 默认归档到 `~/.local/share/dsh-plugin/releases`；可用 `--archive-root <绝对路径>` 指定独立持久目录。安装从外部归档取包，仍被 profile 引用的包不得随意删除。安装报告位于 `dist/consumption/run-*/report.json`，外部收据位于归档目录的同级 `receipts/`。失败可能已经安装部分包，不自动卸载或回滚。

### 加载默认配置

默认配置位于：

```text
<home>/profiles/<profile>/mbda9091/cordis.patch.yml
```

首次生成，后续仅补缺失插件行；已有同 ID 配置完整保留，包括禁用状态、`!!js` 和注释。不重写 profile 根 patch，不生成个人模型、凭据或白名单授权。改写前备份到同目录 `.bak`，旧备份另存唯一副本。复杂且无法无损追加的 YAML 会拒绝修改。

通知插件的新配置只展示审批通知、审批延迟、完成通知、错误通知 4 个用户选项。内部通信参数不默认生成，使用插件内置默认值，需要时仍可手动添加到 `config`；参数解释和加载示例见 [通知插件配置](../plugins/notify-web/README.md#配置)。旧文件中的完整参数不会被安装器自动删除；希望恢复内置默认行为时，可以自行备份后移除对应字段。

该子目录不会被 DSH 自动扫描。用户可在自己的 Web 启动命令中传 `--patch <配置绝对路径>`；显式 patch 的优先级高于 profile/home 配置，config 为整段替换，请自行决定加载顺序。安装不申请通知权限、不重启宿主，也不声称功能已验收。

`status` 只读查询，不构建、安装或授予安装许可。安装不会用用户指定的旧清单绕过[验收规则](../test/README.md)。

自有包名前缀改为 `@mbda9091/`。命令不检查或清理旧 `@local/` 包、bundle 和个人引用，由用户手动处理；开发环境也不因旧 scope 拦截初始化。

2026-11-06 已移除审批白名单插件。旧 profile 中的插件与授权文件不自动清理，移除说明见 [已废弃方案](../docs/archive/external-directory-authorization-plan.md)。

## 环境输入

### 内部开发测试

开发和真实验证使用 workspace 精确声明的 DSH，开发 home 位于 `.local/dsh-dev/home`，测试使用 `.tmp` 内一次性 home/profile。编译、插件任务和测试子进程不继承日常 DSH 目标，父环境不变。依赖、模型配置、浏览器等仍由调用者准备；不自动下载或修复工具。

可从根目录用 `node --run build -- plugin notify-web` 等根脚本，勿在插件目录直接执行 Wireit 内部任务。入口负责工作锁、工具定位与环境隔离，使用 Wireit 的本地缓存，不共享其他工作树的缓存。缓存只用于可再生成的输出，不能替代正式批次、真实验收报告或 profile。

隔离的外部目标测试可复用 `.local/environment-tests/host` 中的独立测试 DSH，按输入和宿主完整性判断是否重建。各用例独立 home/profile，成功清理不删除共享宿主。冷安装检查不使用这个缓存。

| 设置 | 默认与覆盖 |
|---|---|
| Node / DSH / pnpm 版本 | 根 package.json 与 lockfile；当前 Node 26.15.0、DSH 0.3.0-rc.3、pnpm 11.28.5 |
| pnpm 脚本 | 默认自动发现 npm/Corepack 安装；可选 `--pnpm-script` > `DSH_PNPM` 覆盖；需要时检查版本 |
| 开发浏览器 | Edge；未指定路径且找不到 Edge 时用系统默认浏览器；`--browser` / `--browser-path` 覆盖 |
| 开发启动 | 打开浏览器、超时 30000 ms；`--no-open` / `--startup-timeout` 覆盖 |
| 测试浏览器 | 默认系统 Chrome，可用 `CHROME_PATH` 指定路径；`DSH_E2E_BROWSER` 可选择 Chromium 或 Firefox 对应的小写名称 |
| 测试超时 | 默认 120000 ms；环境用例有独立超时 |

Corepack 安装无需手填路径：脚本在仓库目录中用当前 Node 调用已识别的 Corepack pnpm 入口，通过 `pnpm exec` 获取实际执行文件，再校验包身份和精确版本。探测禁止联网下载和自动修改 packageManager，不扫描缓存；未准备好对应版本时直接报错。仅有浏览器检查时才需准备测试浏览器。

工具探测使用当前仓库 `.tmp/` 内的临时文件捕获输出，兼容禁止管道 stdio 的 DSH 沙箱。`status` 也可能执行工具发现，但不写目标 profile。

### 测试浏览器

安装仓库当前 Playwright 版本匹配的 Chromium（包括无界面测试组件）：

```sh
node node_modules/playwright-core/cli.js install chromium
DSH_E2E_BROWSER=chromium node tool/dev.mjs test real notify-web
```

无需新增 JSON；也可设置 `DSH_E2E_BROWSER=chromium` 供后续测试使用。若 pnpm 无法自动发现，在命令中补 `--pnpm-script <pnpm包>/bin/pnpm.cjs`，或设置 `DSH_PNPM`。浏览器下载到 Playwright 的本机缓存；升级 Playwright 后按需重新执行安装命令。

Firefox 隔离回归先运行 `node node_modules/playwright-core/cli.js install firefox`，再运行 `DSH_E2E_BROWSER=firefox node tool/dev.mjs test real notify-web`。使用 Playwright 专用构建，不复用日常 Firefox profile。通知测试替换系统 Notification API，不能证明操作系统弹窗行为。

本地和 CI 共用 `ci --base SHA`，通过 `--plan` 查看范围和浏览器需求。执行顺序、报告位置与清理见[测试指南](../test/README.md)。

包管理沿用系统 registry、代理、证书、缓存和 store；隔离的是 DSH 数据与插件依赖关系，不清理共享缓存。

### 旧配置

旧 local.json、个人 patch、备份、锁和 pending 不被新入口读取，也不自动删除。2026-12-10 已在提交 `08ba3b8037eab20d3d322a62030d92624d77aedd`（已推送）清理旧配置初始化、v1→v2 迁移、命名目标绑定及旧 JSON schema/example 实现。根 package scripts 不再提供 `config` / `stable-install` 别名，迁至 `tool/` 后也不再保留 bootstrap 提示入口。现用的内存设置、环境读取、路径安全检查与哈希能力继续保留。

删除的是仓库实现与静态模板，不是用户数据。旧 JSON 中的 `$schema` 可能因此失去编辑器提示，不为修复提示而改写旧配置。旧事务有残留时，由用户先核对进程、备份 manifest 和哈希，按历史记录人工处理；新流程不认领或迁移旧数据。历史见[清理记录](../docs/archive/legacy-configuration-cleanup.md)。

## 实现位置与入口迁移

`dev.mjs` 和 `install.mjs` 是公开入口，`launch.mjs` 只负责编译到 `tool/.build/` 并加载工具。参数分别由 `dev-cli.ts`、`install-cli.ts` 分发。按任务查找实现：

- [build](build/)：构建、检查和 Wireit 调用；[pack](pack/)：候选包、发布与校验。
- [dev](dev/)：开发链接和 Web 进程；[install](install/)：外部目标、归档、安装和查询。
- [test](test/)：选择、执行、报告与清理。测试工具本身的用例在 [test/tool](../test/tool/)。
- [repo](repo/)：插件发现、平台、目录和 Git 钩子；[shared](shared/)：跨流程基础能力。

旧命令 `sh scripts/init.sh`、`node scripts/dev.mjs`、`node scripts/install.mjs` 分别改用 `sh tool/init.sh`、`node tool/dev.mjs`、`node tool/install.mjs`，其余参数不变。专项启动和汇总统一迁至 `tool/test/acceptance/`。已有克隆升级后，首次推送前重跑 `sh tool/init.sh`，将旧 `pre-push` 注册迁移到 `tool/git-hooks.mjs`。
