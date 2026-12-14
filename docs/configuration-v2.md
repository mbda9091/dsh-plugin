# 开发测试与安装：输入和环境

在仓库根目录执行：开发测试用 `node scripts/dev.mjs <命令>`，单包安装用 `node scripts/install.mjs ID --profile NAME`，查看用 `node scripts/install.mjs status --profile NAME`。两个入口分别解析参数，不读取 `scripts/config/local.json`，不要求 `config init`，也不使用命名目标配置。旧 bootstrap、config 和 target 命令不再执行业务。

## 内部开发测试

先准备普通 Node 26.15.0、根 packageManager 指定的 pnpm 和冻结依赖：

```sh
pnpm install --frozen-lockfile
node scripts/dev.mjs build plugin notify-web --check
node scripts/dev.mjs dev-install notify-web
node scripts/dev.mjs dev-web --no-open
node scripts/dev.mjs test plugin notify-web
node scripts/dev.mjs ci --suite notify-web --integration
```

开发和 L4/L5/L6 使用 workspace 精确声明的 DSH，开发 home 位于 `.local/dsh-dev/home`，测试使用 `.tmp` 内一次性 home/profile。编译、插件任务和测试子进程不继承日常 DSH 目标，父环境不变。依赖、模型配置、浏览器等仍由调用者准备；不自动下载或修复工具。

可从根目录用 `node --run build -- plugin notify-web` 等根脚本，勿在插件目录直接执行 Wireit 内部任务。入口负责工作锁、工具定位与环境隔离，使用 Wireit 的本地缓存，不共享其他工作树的缓存。缓存只用于可再生成的输出，不能替代正式批次、真实验收报告或 profile。

macOS/Linux 环境套件的 TGT-04、TGT-05-real、TGT-06-real 共用一套独立测试 DSH，位于 `.local/environment-tests/host`。首次选中这些用例时准备一次；后续核对 DSH/工具链/根依赖输入、pnpm 实际安装配置及 hook 内容、宿主文件和版本，匹配则直接复用，失效则持锁重建。配置查询只保存摘要，不保存凭据。修改插件源码不触发宿主重装。三个用例仍各建独立 home/profile，报告记录宿主准备/复用、安装次数和锁释放结果；用例超时后也须等待实际异步操作结束，并确认所拥有进程组停止后再释放锁。安装在本次独立 staging 完成后复制并校验到共享宿主，避免脱离进程组的旧 installer 按原目录继续写入共享文件。Windows 保持逐用例独立宿主，报告 `isolated`，不申请共享锁。

共享宿主没有过期天数，不随成功 fixture 清理删除。TOOL-04 继续用新 checkout 和空 store 验证从零安装，不使用这个缓存。历史数据由原生 pre-push 在普通 git push 前尝试清理，依赖安装时自动注册，手动修复用 `node scripts/git-hooks.mjs setup`；失败/dry-run 也可能已清理，--no-verify 或禁用 hook 会跳过。不再使用专用 push 入口。hook 使用已准备输出，不重编译；缺输出/Node、占锁或清理失败不阻断推送，其他安全 hook 仍可拒绝。主动入口为 `node scripts/dev.mjs test-env-clean [--dry-run|--apply]`，默认只读预览。测试与清理串行，普通失败保留 7 天，keep、中断、退出未确认和旧格式跳过；报告日志、清单、截图/trace、固定产物和共享宿主不删。规则与结果见[宿主复用与推送清理方案](environment-test-storage-plan.md)。

| 设置 | 默认与覆盖 |
|---|---|
| Node / DSH / pnpm 版本 | 根 package.json 与 lockfile；当前 Node 26.15.0、DSH 0.3.0-rc.2、pnpm 11.28.5 |
| pnpm 脚本 | 默认自动发现 npm/Corepack 安装；可选 `--pnpm-script` > `DSH_PNPM` 覆盖；需要时检查版本 |
| 开发浏览器 | Edge；未指定路径且找不到 Edge 时用系统默认浏览器；`--browser` / `--browser-path` 覆盖 |
| 开发启动 | 打开浏览器、超时 30000 ms；`--no-open` / `--startup-timeout` 覆盖 |
| 测试浏览器 | Chrome；`--test-browser` > `DSH_E2E_BROWSER`，路径 `--test-browser-path` > `CHROME_PATH` > 系统 Chrome 发现 |
| 测试超时 | 120000 ms；`--timeout` 覆盖；环境 test-env 使用各用例独立超时 |

Corepack 安装无需手填路径：脚本在仓库目录中用当前 Node 调用已识别的 Corepack pnpm 入口，通过 `pnpm exec` 获取实际执行文件，再校验包身份和精确版本。探测禁止联网下载和自动修改 packageManager，不扫描缓存；未准备好对应版本时直接报错。构建不要求浏览器；L2/pack/install 等检查 pnpm；涉及 L5、L6、真实环境通知用例或完整 CI 时需要测试浏览器。选择 Chromium 时先准备 Playwright 对应浏览器。

Corepack 与 npm global prefix 探测通过 `.tmp/tool-probes` 内的临时文件捕获输出，兼容禁止管道 stdio 的 DSH 沙箱；结束后清理本次探测文件。status 也可能执行该工具发现过程，但不写目标 profile。

安装仓库当前 Playwright 版本匹配的 Chromium（包括无界面测试组件）：

```sh
node node_modules/playwright-core/cli.js install chromium
node scripts/dev.mjs l5 --suite notify-web --test-browser chromium
```

无需新增 JSON；也可设置 `DSH_E2E_BROWSER=chromium` 供后续测试使用。若 pnpm 无法自动发现，在命令中补 `--pnpm-script <pnpm包>/bin/pnpm.cjs`，或设置 `DSH_PNPM`。浏览器下载到 Playwright 的本机缓存；升级 Playwright 后按需重新执行安装命令。

Firefox 隔离回归使用 Playwright 专用构建，不复用日常 Firefox profile：先运行 `node node_modules/playwright-core/cli.js install firefox`，再运行 `node scripts/dev.mjs l5 --suite notify-web --test-browser firefox`。和 Chromium 模式一样，由 Playwright 选择匹配的浏览器，忽略 Chrome 路径；通知测试替换 OS Notification API，因此通过不代表已验证系统弹窗。

CI 执行环境 all → 类型检查 → 准备当前源码批次 → L1–L3 → 源码 L4 → 指定 L5 → 可选 L6。L5/L6 共享同批包，不共享可写现场；缺少本次所需证据不能通过。真实环境套件需要网络和本地端口。固定包与报告规则见[测试指南](../test/README.md)。

测试编译产物与运行现场分开。全仓和 CI 执行器使用 `test/.runtime/`；单包验收、指定清单的 L4、独立 L5 和固定包验证按需使用 `test/.tmp-accept-*`。L5 需要编译的浏览器入口另用 `test/.tmp-browser-*`，只编译所选功能。两类临时目录在任务退出时清理，不存放验收报告。

包管理沿用系统 registry、代理、证书、缓存和 store；隔离的是 DSH 数据与插件依赖关系，不清理共享缓存。

## 安装到指定 profile

```sh
node scripts/install.mjs notify-web --profile my-web --dry-run
node scripts/install.mjs notify-web --profile my-web
node scripts/install.mjs status --profile my-web
```

`profile` 必填。只支持本机 Web；platform 默认当前系统，可显式传 `mac` / `windows` / `linux`，不匹配时报错。`--surface`、`--target` 已移除。

外部 DSH 默认从当前 Node 的 npm 全局包布局解析，PATH 中同一 Node 的别名可参与定位；存在配套 npm 时，以当前 Node 执行 `npm prefix --global` 读取全局安装前缀（包括 Windows 的 AppData 布局），workspace DSH 不可作为安装宿主；缺失、多个候选或不支持的布局要求显式 `--dsh-cli`。不扫描 Electron 或其他私人 runtime。

home 遵循 DSH 0.3.0-rc.2 的 dsh-home-paths 规则：`--home` > `DSH_HOME` > `~/.dsh`，支持 `~`、`~/`、`~\\`；相对路径按启动时 cwd 解析。`DSH_PROFILE` 不补齐必填 profile，`DSH_PROFILE_DIR` 不覆盖计算结果，`DSH_CLI` 不覆盖宿主选择。解析值和来源会在执行前显示。

目标 profile 必须已经存在，宿主版本必须匹配仓库声明。install 保留缓存复用及必要时构建打包，不自动跑功能验收；status 只读，不构建或安装。完整参数、默认 patch 与失败行为见[安装指南](profile-install.md)。

## 旧配置

旧 local.json、个人 patch、备份、锁和 pending 不被新入口读取，也不自动删除。2026-12-10 已在提交 `08ba3b8037eab20d3d322a62030d92624d77aedd`（已推送）清理旧配置初始化、v1→v2 迁移、命名目标绑定及旧 JSON schema/example 实现；根 package scripts 不再提供 `config` / `stable-install` 别名，旧 bootstrap 仅保留新入口提示。现用的内存设置、环境读取、路径安全检查与哈希能力继续保留。

删除的是仓库实现与静态模板，不是用户数据。旧 JSON 中的 `$schema` 可能因此失去编辑器提示，不为修复提示而改写旧配置。旧事务有残留时，由用户先核对进程、备份 manifest 和哈希，按历史记录人工处理；新流程不认领或迁移旧数据。

历史设计见[归档](archive/local-configuration-design.md)，入口分离见[分离方案](development-delivery-separation-plan.md)，旧系统源码删除及当轮验收见[清理记录](legacy-configuration-cleanup.md)。
