# 工具指南

从仓库根目录运行。`node tool/dev.mjs` 管开发和验证，`node tool/install.mjs` 管已有 Web profile 的安装与查询；不带参数显示帮助。**开发链接指向本地构建，真实验证使用一次性环境，正式安装使用通过验证的固定包。** 三者不会互相代跑。

## 初始化、检查和打包

在 Git 检出中准备普通 Node 26.15.0、pnpm 11.28.5、Git ≥ 2.54.0 和 uv ≥ 0.13.0，确保它们可从 PATH 调用。先初始化，再按需选择命令。环境覆盖规则见[环境输入](../docs/configuration-v2.md)。

| 任务与命令 | 前提及写入位置 | 失败后先做什么 |
| --- | --- | --- |
| 初始化 `sh tool/init.sh` | 冻结安装到工作区 `node_modules/`，准备[安全扫描](../docs/repo-security.md)并注册本仓库 Git 钩子 | 核对工具版本、依赖源和钩子报错，修复后重跑。单独安装依赖不会配置钩子 |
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

验证面向 Linux/macOS Web。真实验证还需本地端口及安装依赖的条件；有界面检查时先准备[测试浏览器](../docs/configuration-v2.md)。下面是独立选项，不需全部顺序执行。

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

查询失败先核对目标，必要时显式指定 `--dsh-cli`、`--home`。预览和实装都要求当前包在同平台、同 DSH 上最近登记的真实验证通过；缺证据时先运行 `node tool/dev.mjs test real notify-web`，不能用 `pack` 替代。

实装默认从 `~/.local/share/dsh-plugin/releases/` 的归档副本安装，补全目标 profile 的 `mbda9091/cordis.patch.yml`。逐包结果写入 `dist/consumption/<run>/report.json` 及归档目录旁的 `receipts/`。遇到部分失败，先核对报告和目标状态，不假定自动回滚或重启。配置加载和批量选包见[指定 profile 安装](../docs/profile-install.md)。

## 实现位置与入口迁移

`dev.mjs` 和 `install.mjs` 是公开入口，`launch.mjs` 只负责编译到 `tool/.build/` 并加载工具。参数分别由 `dev-cli.ts`、`install-cli.ts` 分发。按任务查找实现：

- [build](build/)：构建、检查和 Wireit 调用；[pack](pack/)：候选包、发布与校验。
- [dev](dev/)：开发链接和 Web 进程；[install](install/)：外部目标、归档、安装和查询。
- [test](test/)：选择、执行、报告与清理。测试工具本身的用例在 [test/tool](../test/tool/)。
- [repo](repo/)：插件发现、平台、目录和 Git 钩子；[shared](shared/)：跨流程基础能力。

旧命令 `sh scripts/init.sh`、`node scripts/dev.mjs`、`node scripts/install.mjs` 分别改用 `sh tool/init.sh`、`node tool/dev.mjs`、`node tool/install.mjs`，其余参数不变。专项启动和汇总统一迁至 `tool/test/acceptance/`。唯一保留的旧入口 `scripts/git-hooks.mjs` 为已登记的 `pre-push` 转发到 `tool/git-hooks.mjs`，后者供初始化和 Git 调用，不是日常命令。
