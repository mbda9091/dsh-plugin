# dsh-plugin

为 DeepSeek Harness（DSH）编写的自定义插件，提供浏览器提问／审批提醒、任务完成通知、角色对话、压缩次数显示和 Codex 订阅登录。

每个插件都是独立的 npm 包和 Cordis bundle，可单独启停。开发和验证使用 `node scripts/dev.mjs`。如需安装到已有 Web profile，先通过真实验证，再由用户单独运行 `node scripts/install.mjs`。两个入口均可无参数查看帮助。

## 插件一览

| 插件 | 用途 | 适用形态 | 平台 |
| --- | --- | --- | --- |
| [codex-login](plugins/codex-login/README.md) | 原生 Codex 订阅登录，无需 API Key | Web | macOS、Linux |
| [compaction-count](plugins/compaction-count/README.md) | 显示当前会话的压缩次数 | Web | macOS、Linux |
| [notify-web](plugins/notify-web/README.md) | 浏览器系统通知；点击后聚焦标签页并切换到对应会话 | Web | Windows、macOS、Linux |
| [role-agent](plugins/role-agent/README.md) | 专用角色对话、可追溯记忆与成长 | 桌面、Web | Windows、macOS、Linux |

`plugins/` 是活跃插件，`plugins/common/` 是共享库，`archive-plugins/` 是停更插件。测试按归属组织，见[测试指南](test/README.md)。

`desktop-notify` 和 `app-restart` 已于 2026-11-24 [归档并停止维护](archive-plugins/README.md)，不再参与构建、测试或安装打包。

表中是插件声明的运行平台，见 [CATALOG.md](CATALOG.md)。仓库的验证和严格安装流程面向 Linux、macOS Web，不代表已验证 Windows 或桌面应用。

## 准备环境

- DeepSeek Harness：当前开发与类型依赖版本为 **`0.3.0-rc.2`**，开发宿主由 workspace 冻结安装，无需全局 DSH；正式桌面应用单独管理。
- Node.js **26.15.0**、pnpm **11.28.5**；下面的依赖安装命令要求 pnpm 在 PATH 中可用。
- **Git ≥ 2.54.0、uv ≥ 0.13.0**。初始化脚本冻结安装依赖、准备安全扫描并注册提交和推送钩子。单独 `pnpm install` 不配置钩子；初始化失败时修复原因后重跑，见[安全扫描说明](docs/repo-security.md)。

2026-12-14 查询 npm `latest` 得到 `0.3.0-rc.2`，仓库使用该精确版本及锁文件保证可复现安装。宿主、插件类型包和真实环境测试版本同步；未来升级仍先解析 `latest` 再更新精确版本。`pnpm-workspace.yaml` 允许新增 WebSocket 原生依赖构建；可选 Kerberos 模块默认不构建，因为其 node-gyp 在带空格的用户目录下编译失败。普通 Web 与代理功能不依赖它；需要 Negotiate/SPNEGO 代理认证时，须在支持的本机环境单独启用并验证 Kerberos 构建。

本次接口迁移与验证边界见 [RC.2 适配归档](docs/archive/dsh-0.3.0-rc.2-plan.md#rc2-close)。普通 Node 26.15.0 需要在 PATH 中，或使用绝对路径启动脚本。无需 config init 或 local.json；工具按命令需要解析。pnpm 默认自动发现，支持 npm 与 Corepack 安装，不需要手填绝对路径；`--pnpm-script` 仅保留为可选覆盖。详见[环境输入](docs/configuration-v2.md)。

```sh
git clone https://github.com/mbda9091/dsh-plugin.git
cd dsh-plugin
sh scripts/init.sh
```

下文命令均在仓库根目录执行。也可用 `node --run build`、`node --run test -- unit notify-web`，不要在插件目录直接运行内部 Wireit 任务。

`pnpm-workspace.yaml` 显式决定依赖安装脚本，允许 esbuild 和 DSH 所需的 node-pty、koffi、spawn-helper 准备，拒绝非必需脚本。peer 依赖随宿主解析并锁定，否则公开 DSH 缺少启动服务。新增需要安装脚本的依赖时，应单独检查并更新该清单。

## 安装插件

先准备[测试浏览器](docs/configuration-v2.md)、与仓库版本一致的外部普通 Node 版 DSH 和已有 Web profile。将 `notify-web` 换成插件 ID，`my-web` 换成实际 profile 名称：

```sh
node scripts/dev.mjs test real notify-web
# 验证通过后，如需安装再执行以下命令
node scripts/install.mjs notify-web --profile my-web --dry-run
node scripts/install.mjs notify-web --profile my-web
node scripts/install.mjs status --profile my-web
```

预览和实装都要求当前包最近登记的真实验证通过，不代跑测试、不构建或打包。预览不写目标或归档。实装从仓外归档安装同一份包，保留已有配置，不启动日常 DSH。批量安装和配置加载见[指定 profile 安装](docs/profile-install.md)。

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

省略 `plugin notify-web` 即全仓检查、构建或打包。Wireit 按输入复用本地构建和候选包；正式 v2 批次按范围发布。同名同版本不可交付不同字节。打包不产生验收结论。

## 验证

```sh
node scripts/dev.mjs test unit notify-web  # 仅单测，不启 Web
node scripts/dev.mjs test real notify-web  # 先单测，再验收固定包
node scripts/dev.mjs test all              # 全仓检查，含插件协作
```

本地和 CI 共用 `node scripts/dev.mjs ci --base SHA` 按变更验证；追加 `--plan` 可预览范围和浏览器需求。真实测试使用一次性环境，不占用开发或日常 profile。报告、失败现场和清理见[测试指南](test/README.md)。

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

DSH 首次启动会通过 `xdg-user-dir DOCUMENTS` 查找文档目录。WSL 未配置该目录时可能返回用户主目录，宿主会拒绝创建默认工作区并显示提示。新建开发环境显式使用 `.local/dsh-dev/home/documents`；真实验证在本次 `work/` 内指定工作区，避免写入个人 Documents。

已有开发环境的 patch 会保留，不自动重写。需要修复时先备份 `.local/dsh-dev/cordis.patch.yml` 为同目录 `cordis.patch.yml.bak`，再在该受管开发 patch 中设置：

```yaml
- id: workspace-controller
  config:
    documentsDirectory: '/绝对路径/dsh-plugin/.local/dsh-dev/home/documents'
```

日常目标可通过界面显式选择工作目录；仓库命令不会改动其个人目录设置。WSL 的 Windows VS Code 命令可能被宿主发现但没有 Linux desktop entry 图标，宿主以通用图标回退；此项不通过修改宿主依赖或伪造图标解决。

已准备 Chromium 时可这样运行：
```sh
DSH_E2E_BROWSER=chromium node scripts/dev.mjs test all
```
Windows 浏览器中的实际系统通知、点击聚焦仍需桌面人工验收；无头测试只替换系统 Notification API，不证明操作系统弹窗行为。
