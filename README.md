# dsh-plugin

为 DeepSeek Harness（DSH）编写的自定义插件，提供浏览器提问／审批提醒、任务完成通知、角色对话、压缩次数显示和 Codex 订阅登录。

每个插件都是独立的 npm 包和 Cordis bundle，可单独启停。准备好依赖后，从**仓库根目录**运行 `node scripts/install.mjs notify-web --profile my-web` 安装到已有 Web profile，无需手工构建。开发测试使用 `node scripts/dev.mjs`。两个入口均可无参数查看帮助。

## 插件一览

| 插件 | 用途 | 适用形态 | 平台 |
| --- | --- | --- | --- |
| [codex-login](plugins/codex-login/README.md) | 原生 Codex 订阅登录，无需 API Key | Web | macOS、Linux |
| [compaction-count](plugins/compaction-count/README.md) | 显示当前会话的压缩次数 | Web | macOS、Linux |
| [notify-web](plugins/notify-web/README.md) | 浏览器系统通知；点击后聚焦标签页并切换到对应会话 | Web | Windows、macOS、Linux |
| [role-agent](plugins/role-agent/README.md) | 专用角色对话、可追溯记忆与成长 | 桌面、Web | Windows、macOS、Linux |

源码目录按归属组织：`plugins/` 是活跃插件，`archive-plugins/` 是停更插件，`plugins/common/` 是共享库。测试先看 `test/src/common/`（通用工具链）或 `test/src/plugins/<插件 id>/`（插件专属），目录内再按 L1–L5 或 acceptance 区分；L4/L5、CI 和固定包测试编排位于 `test/src/runner/`，命令入口保留在 `scripts/`。[目录与迁移说明](docs/repository-layout-plan.md)。

`desktop-notify` 和 `app-restart` 已于 2026-11-24 [归档并停止维护](archive-plugins/README.md)，不再参与构建、测试或安装打包。

完整场景声明见 [CATALOG.md](CATALOG.md)。平台支持按各插件的 `dsh.targets` 判断。2026-11-06 宿主升级轮次的 macOS 完整 CI 通过记录见[历史验收](docs/testing-plan.md#1910-dsh-022-rc1-整体适配2026-11-06)，不代表后续入口重构已全量验收。入口拆分轮次已按用户确认的 macOS 范围完成，验收基线 `4049f6f` 的完整 CI 通过；Windows/Linux 与真实 DSH 沙箱暂缓，详见[分离方案记录](docs/development-delivery-separation-plan.md)。真实 Desktop 和个人日常 profile 不作为本轮已验收结果。

## 准备环境

- DeepSeek Harness：当前开发与类型依赖版本为 **`0.3.0-rc.2`**，开发宿主由 workspace 冻结安装，无需全局 DSH；正式桌面应用单独管理。
- Node.js **26.15.0**、pnpm **11.28.5**；下面的依赖安装命令要求 pnpm 在 PATH 中可用。
- 安全扫描要求 **Git 2.54.0 及以上**和 **uv**；`pnpm install` 会自动运行仓库内的 `.security/setup.sh`，安装扫描工具并注册 Git 原生 `pre-commit` hook，无需全局 `repo-security`。配置失败会打印原因并使安装命令返回失败；见[安全扫描说明](docs/repo-security.md)。

2026-12-14 查询 npm `latest` 得到 `0.3.0-rc.2`，仓库使用该精确版本及锁文件保证可复现安装。宿主、插件类型包和真实环境测试版本同步；未来升级仍先解析 `latest` 再更新精确版本。`pnpm-workspace.yaml` 允许新增 WebSocket 原生依赖构建；可选 Kerberos 模块默认不构建，因为其 node-gyp 在带空格的用户目录下编译失败。普通 Web 与代理功能不依赖它；需要 Negotiate/SPNEGO 代理认证时，须在支持的本机环境单独启用并验证 Kerberos 构建。

本次接口迁移与验证边界见 [RC.2 适配归档](docs/archive/dsh-0.3.0-rc.2-plan.md#rc2-close)。普通 Node 26.15.0 需要在 PATH 中，或使用绝对路径启动脚本。无需 config init 或 local.json；工具按命令需要解析。pnpm 默认自动发现，支持 npm 与 Corepack 安装，不需要手填绝对路径；`--pnpm-script` 仅保留为可选覆盖。详见[环境输入](docs/configuration-v2.md)。

```sh
git clone https://github.com/mbda9091/dsh-plugin.git
cd dsh-plugin
sh scripts/init.sh
```

下文命令均在仓库根目录执行。根脚本也可用 `node --run build`、`node --run test -- plugin notify-web` 等方式调用，不要在插件目录直接运行内部 Wireit 任务。

`pnpm-workspace.yaml` 显式决定依赖安装脚本，允许 esbuild 和 DSH 所需的 node-pty、koffi、spawn-helper 准备，拒绝非必需脚本。peer 依赖随宿主解析并锁定，否则公开 DSH 缺少启动服务。新增需要安装脚本的依赖时，应单独检查并更新该清单。

## 安装插件

先准备与仓库版本一致的外部普通 Node 版 DSH 和已有 Web profile。将 `notify-web` 换成插件 ID，`my-web` 换成实际 profile 名称：

```sh
node scripts/install.mjs notify-web --profile my-web --dry-run
node scripts/install.mjs notify-web --profile my-web
node scripts/install.mjs status --profile my-web
```

预览不打包、不写目标。安装会按需构建、归档固定包并保留已有配置，不启动日常 DSH，也不运行验收。旧 `install --only @mbda9091/notify-web` 仍可用；`install --profile my-web` 安装全部兼容插件。配置加载、更新及失败处理见[指定 profile 安装](docs/profile-install.md)。

通过宿主 Plugins 页面安装本地目录时，先构建对应插件并填写目录绝对路径；这种方式不归档安装包，也不补全默认配置。替换已加载的 Host 代码或安装包后按宿主提示重启；更新 Client 代码后刷新页面。

## 启动 Web

Web 需要**普通 Node 版 DSH CLI**。桌面应用自带的 Electron CLI 不适用于此启动器。

从仓库根目录执行：

```sh
# 初始化持久开发环境，再链接一个插件；省略 ID 时处理兼容插件
node scripts/dev.mjs dev-web init
node scripts/dev.mjs dev-install notify-web

node scripts/dev.mjs dev-web
# 另一个终端查看/停止；停止保留会话和配置
node scripts/dev.mjs dev-web status
node scripts/dev.mjs dev-web stop
# 默认只预览；添加 --yes 才停止自己的实例并清理开发数据
node scripts/dev.mjs dev-web reset
```

开发只使用 workspace 锁定的普通 Node DSH。缺依赖时先冻结安装，不接受 `--dsh-cli` 或日常环境变量重定向。`dev-web` 默认使用随机空闲端口，可用 `--port 0` 选择空闲端口；重复启动或端口占用会报错。

日常启动入口已移除；安装及配置加载见 [指定 profile 安装](docs/profile-install.md)。开发仍使用 `dev-web`，测试仍使用独立临时 home/profile。

浏览器通知需要允许站点通知权限，并保持标签页打开。完整参数、配置层序和 Windows 排障见 [Web 配置与启动说明](profiles/web/README.md)。

## 配置职责

内部开发测试使用仓库声明、默认值和命令参数，不读取用户安装目标。安装只要求 profile，其余从当前 Node/DSH 环境解析或显式覆盖，不建立新的本机配置文件。旧配置保留但不读取。

## 开发与打包

以 `notify-web` 为例，各命令可以独立执行。开发链接指向仓库产物；修改源码后重新构建即可，无需反复安装未变的链接。

```sh
node scripts/dev.mjs build plugin notify-web --check
node scripts/dev.mjs build plugin notify-web
node scripts/dev.mjs pack plugin notify-web
```

省略 `plugin notify-web` 即全仓检查、构建或打包。Wireit 按输入复用本地构建和候选包；正式 v2 批次按范围发布，以命令输出的清单路径为准。同名同版本不可交付不同字节。固定包复验不要求源码仍在原提交，不会重新打包替换指定批次。

## 验证

```sh
node scripts/dev.mjs test plugin notify-web            # 快速反馈，不启 Web
node scripts/dev.mjs test plugin notify-web --accept   # 实际交付验收
node scripts/dev.mjs test repo                         # 仓库流程；加 --real 补真实环境
node scripts/dev.mjs test integration                  # 同一 profile 组合验证
node scripts/dev.mjs ci --suite notify-web --integration
```

真实测试使用一次性环境，不占用日常 profile。CI 在每个平台执行一次环境套件，复用同批产物，核验本次报告；汇总见 `.tmp/ci/last-report.json`。GitHub Actions 配置为 macOS 和 Ubuntu，不自动上传日志、截图或 trace。完整 CI 需要网络和测试浏览器。功能选择、固定包复验和旧入口见[测试指南](test/README.md)；本轮边界见[脚本重构记录](docs/archive/scripts-refactoring-plan.md)。

## 文档

- [插件目录与适用场景](CATALOG.md)
- [DSH 的 bundle、patch 与 profile](docs/dsh-concepts.md)
- [插件场景声明与运行时守卫](docs/plugin-targets.md)
- [通知机制与设计记录](docs/archive/notification-host-design.md)
- [仓库开发约定](AGENTS.md)

## 许可证

[BSD 3-Clause](LICENSE)。

## Linux 开发

使用普通 Node 26.15.0、pnpm 11.28.5、Git ≥ 2.54.0 和 uv ≥ 0.13.0；在仓库根目录运行：

```sh
sh scripts/init.sh
node scripts/dev.mjs build --check
node scripts/dev.mjs dev-install
node scripts/dev.mjs dev-web --no-open
```

Corepack 安装也自动发现 pnpm，无需初始化 JSON 或填写 pnpm 绝对路径；工具版本必须匹配仓库声明。

启动器打印访问地址；有桌面会话时可去掉 `--no-open`，通过 `xdg-open` 打开默认浏览器。自动化测试可用 `node node_modules/playwright-core/cli.js install --with-deps chromium` 准备浏览器及系统依赖。

平台默认识别为 Linux，适用插件见[目录](CATALOG.md)。日常 DSH 启动由用户自行管理；仓库的 `web`、`daily-launcher` 入口已移除，开发环境使用 `dev-web`。

### WSL 默认工作区与验收边界

DSH 首次启动会通过 `xdg-user-dir DOCUMENTS` 查找文档目录。WSL 未配置该目录时可能返回用户主目录，宿主会拒绝创建默认工作区并显示提示。新建开发环境现在显式使用 `.local/dsh-dev/home/documents`；L5 使用本次 `.tmp/l5/run-*/workspace/documents`，并检查默认工作区确实创建，避免写入个人 Documents。

已有开发环境的 patch 会保留，不自动重写。需要修复时先备份 `.local/dsh-dev/cordis.patch.yml` 为同目录 `cordis.patch.yml.bak`，再在该受管开发 patch 中设置：

```yaml
- id: workspace-controller
  config:
    documentsDirectory: '/绝对路径/dsh-plugin/.local/dsh-dev/home/documents'
```

日常目标可通过界面显式选择工作目录；仓库命令不会改动其个人目录设置。WSL 的 Windows VS Code 命令可能被宿主发现但没有 Linux desktop entry 图标，宿主以通用图标回退；此项不通过修改宿主依赖或伪造图标解决。

完整真实环境验收须显式选择 Chromium：
```sh
node scripts/dev.mjs test-env --suite real --test-browser chromium
```
Windows 浏览器中的实际系统通知、点击聚焦仍需桌面人工验收；无头测试只替换系统 Notification API，不证明操作系统弹窗行为。
