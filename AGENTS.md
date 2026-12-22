# AGENTS.md

## 开始工作前

从仓库根目录执行命令。`node tool/dev.mjs` 负责开发、构建和验证；`node tool/install.mjs` 负责外部 Web profile 的查询与安装。两个入口均可无参数查看帮助。

1. **确认范围**：先看 `git status -sb` 和现有差异，区分本次任务与用户改动。新检出或升级旧钩子时运行 `sh tool/init.sh`，不需要初始化本机目标配置。
2. **公共框架负责机制，插件负责策略**：新增或修改插件时，默认只改插件及其专属测试，不改公共框架（例外见 §4）。影响插件交付内容时，在同一提交升版并检查目录清单（§9.1）。
3. **按改动验证**：从 §7.3 选择入口。每批改动都要检查结果、修复失败、重跑受影响项；只在授权范围内提交或推送。不要把开发链接、打包成功或历史报告当作本次验收。
4. **收尾**：按 §7.4 回收本次创建的临时资源，核对最终差异，说明验证范围、未覆盖项和保留现场。**不要在仓库父目录创建测试副本。**
5. **默认止于验证**：只有用户明确要求安装，才按 §7.5 操作指定的外部目标。日常启动及旧 `@local` 包由用户自行管理。

查阅：[工具指南](tool/README.md) · [测试指南](test/README.md) · [环境输入](tool/README.md#环境输入) · [宿主概念](plugins/README.md#宿主机制) · [指定 profile 安装](tool/README.md#正式安装与状态查询)。

## 1. 仓库定位

- 本仓库是 **dsh 自定义插件仓库**，不是 dsh 本体，也不是 dsh 的 fork。
- **仅适配 PC 端 Web**：插件界面仅面向桌面浏览器设计、开发和验收。不做移动端适配，不添加手机或平板专用布局、触屏交互或移动端视口测试。
- 每个插件是一个独立的 npm 包 + Cordis bundle，可以单独安装到 dsh profile、单独启停、单独删除。
- 插件通过 **bundle patch** 把 loader 行插入 profile，通过 **Host 插件入口** 注册工具/服务/事件钩子，通过 **Client 模块** 往 Web UI 的 slot 里渲染界面。
- 仓库只保存插件源码与文档；不保存 `node_modules`、`lib/`、`dist/`，不打包含 dsh 本体的产物。

## 2. 运行环境（运行时解析）

| 项 | 值 |
|---|---|
| dsh 版本 | `0.3.0-rc.3` |
| profile | 开发固定 `web`；测试一次性 `web`；外部安装必须显式填写 profile，其他字段按规则解析 |
| profile 目录 | 由对应上下文的 home/profile 组合，不继承日常 `DSH_PROFILE_DIR` |
| `DSH_HOME` | 开发 `.local/dsh-dev/home`；测试 `.tmp`；外部目标解析出的 home |
| Web GUI | `$env:DSH_WEB_URL` 或启动器打印的地址；带认证信息的地址不入库 |
| 工具链 | Node 26.15.0；仓库命令不依赖 PowerShell 7，验证和严格安装面向 Linux/macOS Web |
| 本仓库 | 从脚本位置解析；文档中的 `<repo>` 表示本机仓库绝对路径 |

**这些值属于不同用途**：从命令上下文统一解析和向下传递，不在内部函数里重新从环境猜测。日常 DSH/profile/Web 变量从开发/测试子进程清理；父环境不变。包管理器沿用系统 registry、代理、证书及 npm/pnpm 配置、缓存、store、状态，不为日常开发/验收建立独立包管理环境；已有安装也不读取旧 store 关联来覆盖系统配置，不提供旧 store 兼容或迁移。DSH home/profile、会话与插件依赖关系仍分开；测试清理不得删除共享包管理数据。

本机可能同时存在普通 Node 和 Electron 版 `dsh`。**Web 必须用普通 Node 版**。开发 Web 与 真实验证 只取 workspace 精确声明的开发 DSH；依赖缺失时停止并提示冻结安装。外部安装 `--dsh-cli` / `--home` 可覆盖环境解析值；只要求 --profile，固定 Web；`DSH_CLI` 不覆盖选择。Web、安装及 真实验证 都用临时 PATH shim 保证 DSH 内部 pnpm 使用选定脚本与当前 Node。

日常启动入口已移除；安装及配置加载见 [指定 profile 安装](tool/README.md#正式安装与状态查询)。开发仍使用 `dev-web`，测试仍使用独立临时 home/profile。

先准备普通 Node 26.15.0、`packageManager` 指定的 pnpm 11.28.5、Git ≥ 2.54.0 和 uv ≥ 0.13.0，再运行 `sh tool/init.sh`。编译器、pnpm 和开发 DSH 的 Node 入口统一使用 `process.execPath`；pnpm 脚本必须属于对应版本包的 `bin/pnpm.cjs`，不自动下载或扫描私有 runtime。需要 pnpm 的命令自动发现 npm/Corepack 安装；Corepack 通过离线 exec 返回实际入口，无需手填绝对路径。`--pnpm-script` 或 `DSH_PNPM` 仅作可选覆盖。以下命令假定 Node 在 PATH 中；否则使用已安装 Node 的绝对路径调用 dev.mjs/install.mjs，不能依赖已移除的 `.ps1` 或 `DSH_NODE` 自动定位：

```sh
# 冻结安装依赖后即可构建，无需本机配置初始化
node tool/dev.mjs build
node tool/dev.mjs build --check
```

需要查询宿主 API、包或模板时，先使用当前会话的 `dsh-doc` 技能，再按运行时提供的安装路径核对当前版本；不要硬编码某台机器的 Electron 安装目录或假定所有平台都使用 `app.asar`。

## 3. 目录约定

```text
dsh-plugin/
├── AGENTS.md / README.md / CATALOG.md
├── package.json / pnpm-workspace.yaml / pnpm-lock.yaml
├── plugins/                         # 活跃插件；一个目录一个独立 bundle
│   ├── common/                      # 私有共享库，非插件；含 notify-core、notify-host
│   ├── codex-login/
│   ├── compaction-count/
│   ├── notify-web/
│   └── role-agent/
│       └── CONTEXT.md               # 角色成长领域术语
├── archive-plugins/                 # 停更插件及专属历史测试，不参与 workspace/构建/安装
│   ├── app-restart/
│   └── desktop-notify/
├── tool/                            # dev.mjs、install.mjs 公开入口
│   ├── build/、pack/、dev/、install/   # 构建、打包、开发和正式安装
│   ├── test/                        # 选择、编译、执行、报告与清理
│   └── repo/、shared/                # 仓库维护和跨流程基础能力
├── profiles/web/                    # 受管开发 Web patch 模板
├── test/
│   ├── plugins/<id>/                # unit、real、专属 fixtures 与手动 acceptance
│   ├── integration/                 # 同一实例内的跨插件协作
│   ├── tool/                        # 按流程测试仓库工具本身
│   └── fixtures/                    # 共用测试素材
└── docs/                            # 方案与迭代记录；docs/archive 为文档归档
```


规则：

1. **`plugins/` 的直接子目录（common 除外）即活跃插件**，目录名用 `kebab-case`。目录名、包名后缀、loader 行 `id` 三者保持一致，例如目录 `plugins/todo-badge` ↔ 包名 `@mbda9091/todo-badge` ↔ 行 `id: todo-badge`。
2. 工程工具放 `tool/`，非插件共享库放 `plugins/common/`。归档插件移入 `archive-plugins/<插件 id>/`，专属测试一并移出 `test/plugins/`；不参与 workspace、构建、CATALOG、测试或安装打包，不再跟随宿主升级。
3. **插件交付必须自包含**：不得保留跨插件或指向仓库其他目录的运行时相对导入。共用源码放在 `plugins/common/*` 私有 workspace 库，由 esbuild 在构建期内联进各插件；profile 不需要安装这些共享库（见 §8）。
4. 删除插件 = 删除目录，并在插件管理器里移除对应 bundle；profile 里的依赖记录由插件管理器负责回收，别手工改。
5. **仓库只存源码**：`lib/`（`tsc` 产物）和 `dist/`（`pnpm pack` 产物）都不入库，由 `node tool/dev.mjs build`、`node tool/dev.mjs pack` 生成。出问题按 构建 → 打包 → 安装 的顺序定位，不要用"提交产物"来保留上一次能跑的状态。

## 4. 插件形态

**插件开发的职责边界：**

- 插件专属的业务规则、配置、生成逻辑和构建任务放在 `plugins/<id>/`；单测、夹具、真实验证和专项验收放在 `test/plugins/<id>/`。通过现有清单、目录约定和任务入口接入公共流程。按需更新目录清单和依赖锁文件，不属于修改公共框架。
- 不在公共构建、打包、安装、测试或 CI 流程中硬编码插件 ID、专属路径、模型名称或业务参数，不为单个插件添加分支或放宽通用校验。
- **只有确认公共框架存在功能缺陷时，才随插件开发修改框架。** 先说明违反了哪项已有契约、如何复现，再做最小通用修复，补充框架回归测试并按 §7.3 验证。现有契约未提供的新能力不算缺陷；确需扩展时，单独提出并经用户确认后实施。

**修改公共框架前，必须先判断职责归属：**

1. **插件优先**：能通过现有扩展点在插件内部实现的功能，不得通过修改公共框架实现。
2. **历史实现不构成设计依据**：即使公共框架中已有插件专属逻辑，也不得直接沿用、扩展或仿照。优先提出将其迁回插件的方案。
3. **潜在复用不是入框架的理由**：不得仅因其他插件将来可能复用某段逻辑，就将其放入公共框架。
4. **反向验证**：假设删除目标插件，这段逻辑是否仍是公共框架履行自身契约所必需的？若否，归入插件。
5. **授权不豁免职责边界**：即使用户同意修改公共框架，也不得将插件专属业务逻辑放入公共框架。

按需要的扩展点选择最小形态：

| 形态 | 需要的文件 | 用途 |
|---|---|---|
| Host-only | `src/index.ts` + patch | 注册工具（`ctx.tools`）、服务、事件钩子、系统提示片段、session projection |
| Configuration-only | 仅 patch | 连接 MCP、`insert` 新行（**不能覆盖 profile 配置**，见下） |
| UI 插件 | Host 入口 + `src/client/` + `build.json` + `dsh.client` | 在 Web UI 的 slot 里渲染页面/面板/装饰 |

所有形态都是 bundle：`package.json` 里声明 `dsh.bundle.patch`，安装时由插件管理器把它加入 profile 的 bundle 列表。上表列出宿主支持的形态，不代表仓库已支持所有形态。纯配置预设可通过 `dshPlugin.preset` 接入现有生成与验证流程；其他纯配置包先核对交付契约，不默认修改公共流程。

**禁用：用 configuration-only bundle 承载 profile 配置。**

原因：dsh 的 patch 层序是 **bundle 层 → profile 层 → home 层 → `--patch`**，profile 的 `cordis.patch.yml` **永远晚于所有 bundle**。所以 bundle 里的同 id 配置只有两种结局：被 profile 静默覆盖而失效；或者为了生效而清空 profile，让本机失去覆盖手段。详见 [宿主机制](plugins/README.md#宿主机制)。

本机配置使用用户授权的 profile patch 或显式 `--patch`，改动前备份为同目录 `.bak`。本仓库安装器只生成或补全 `<profile>/mbda9091/cordis.patch.yml`，不会重写 profile 根 patch，也不会自动加载该子目录；由用户在启动时显式引用。默认行来自各插件的 `profile.defaults.patch.yml`，已有配置（含禁用状态）保留。纯配置 bundle 只允许用于 `insert` 新行（如接 MCP）等不与 profile 冲突的场景，详见 [指定 profile 安装](tool/README.md#正式安装与状态查询)。

### 4.1 适用场景（必填）

每个插件必须在 `package.json` 的 `dsh.targets` 声明它能运行的形态和平台：

```json
"dsh": {
  "bundle": { "patch": "./cordis.patch.yml" },
  "targets": {
    "surfaces": ["desktop"],
    "platforms": ["windows"]
  }
}
```

- `surfaces` 是精确集合：`["desktop"]`（桌面）、`["web"]`（仅 Web 形态）、`["desktop","web"]`（通用）。`web` **不表示**“Web UI 插件”：桌面内嵌同一套 Web UI，纯 Client 插件如果桌面里也能渲染，必须同时写 `desktop` 和 `web`。
- `platforms` 是精确集合：`["windows"]`、`["mac"]`、`["linux"]`、`["linux","mac","windows"]`（通用平台）。
- `linux` 已启用；`headless` 仍为保留值，当前 `node tool/dev.mjs check-targets` 不接受。
- 一个 bundle 只承载一个场景 envelope；混合就拆包。
- 声明由 `node tool/dev.mjs check-targets` 校验，`build` 会调用；`CATALOG.md` 由 `node tool/dev.mjs catalog` 生成，不要手改。
- 安装过滤与运行时守卫都以 `dsh.targets` 为目标声明，不得另写一份平台支持清单。语义见 [适用场景](plugins/README.md#适用场景)。

## 5. 文件模板

### 5.1 包清单与构建声明

新增插件参考当前可构建的清单，而不是复制一份与实现分离的依赖版本模板：Host-only 参考 [role-agent](plugins/role-agent/package.json)，Host + Client 参考 [compaction-count](plugins/compaction-count/package.json)。按实际需要选择依赖、服务和目标，不要整包照搬。

- 使用 `private: true`、`type: module`，声明真实的名称、版本和描述；版本变更遵循 §9.1。
- `dsh.bundle.patch` 指向包内 `cordis.patch.yml`，`dsh.targets` 必填，语义见 §4.1。
- Host 的 `exports["."].types` 指向 `lib/index.d.ts`，`default` 指向 `lib/index.js`；**不要**把入口指回 `src/`。
- UI 插件另声明 `exports["./client"]: "./lib/client.js"` 和 `dsh.client`；`dsh.client.inject` 决定 Client 模块的激活顺序，不是 npm 依赖声明。
- `files` 必须覆盖所有交付文件：`lib` 产物、bundle patch、locale、图标、README 及下面的默认配置文件。新增模块或资源时同步更新，本地链接安装不能代替 tarball 内容检查。
- **接入本仓库安装器必须声明** `dshPlugin.profileDefaults: "./profile.defaults.patch.yml"` 并将该文件打包。无默认配置时内容为 `[]`；有配置时使用本插件的 `id`、`name`、`config` 行。具体约束见 [默认配置解析](tool/install/profile-patch.ts)。
- 类型包放在 `devDependencies`，DSH 包版本与仓库声明的宿主精确对齐。类型增强用到的包也必须声明，例如监听 `approval/*` 时依赖 `@deepseek-ai/dsh-user-approval`，不要依赖 workspace 偶然提升的包。
- 运行时零外部依赖是默认目标；需要保留的运行时代码由构建内联，不能误以为 `devDependencies` 中的普通运行时 import 会自动擦除。

### 5.2 `cordis.patch.yml`

> **层序（重点）**：dsh 的 patch 应用顺序是 **bundle 层 → profile 层 → home 层 → `--patch`**。profile 的 patch **永远晚于所有 bundle**，同 id 时 profile 必胜。这就是"纯配置 bundle 不能承载 profile 配置覆盖"的原因（见 §4）。

```yaml
- insert:
    - id: my-plugin
      name: '@mbda9091/my-plugin'
      config: {}
```

- `insert` 把行追加到 profile；行 `name` 指向本包。
- 只有插件声明了 `Config` 时才写 `config`；否则省略。
- 覆盖已有内置行用 `id` 定位并**整体替换** `config`（不是深合并），所以要把该行需要的字段写全。
- 需要条件启用时可用 `disabled: !!js "..."`（Loader 表达式，不是 `!js`）。

### 5.3 `src/index.ts`（Host 入口）

```ts
import type { Context } from '@deepseek-ai/cordis'
// 激活 session/event 与 approval/* 的类型声明
import type {} from '@deepseek-ai/dsh-session'
import type {} from '@deepseek-ai/dsh-user-approval'
import { assertTarget } from './targets.js'

/** 配置字段；运行时不做校验，字段类型就是文档。 */
export interface Config {
  /** 是否在权限申请时通知。 */
  notifyOnApproval?: boolean
}

/** 默认值，和 Config 的字段保持一致。 */
const DEFAULTS: Required<Config> = {
  notifyOnApproval: true,
}

export const name = 'my-plugin'

export function apply(ctx: Context, config: Config = {}): void {
  assertTarget(ctx, name)
  const options = { ...DEFAULTS, ...config }
  ctx.on('session/event', (session, event) => {
    if (event.type === 'approval/asked') {
      // event.data.toolName / reason 由 DSH 的 SessionEventMap 提供真实类型
      void event.data.toolName
      void options.notifyOnApproval
    }
  }, { global: true })
}
```

`tsconfig.json`：

```json
{
  "extends": "../../tsconfig.base.json",
  "compilerOptions": { "rootDir": "src", "outDir": "lib", "types": ["node"] },
  "include": ["src/**/*.ts"]
}
```

约定：

- **类型必须来自 DSH 包**，不要用 `object`、`unknown` 或手写 `any` 糊弄：`ctx` 用 `Context`，事件用监听器自动推导出的 `SessionEvent` 联合类型，`ctx.get('agents')` 靠 `import type {} from '@deepseek-ai/dsh-agent'` 增强后自动有 `AgentRegistry` 类型。
- 需要哪类事件，就 `import type {} from` 声明它的包（`approval/*` 来自 `dsh-user-approval`，`turn/end` 来自 `dsh-session`）；空导入只拉类型、不进运行时。
- `Config` 用 `interface` 描述并导出，运行时不做校验：字段注释就是文档，配置和 `cordis.patch.yml` 的示例保持一致即可。
- 使用 ESM，**不要同时** `export default` 和 `export function apply`：Loader 的 `unwrapExports` 会折叠模块并丢掉 `inject`。
- `inject` 只列真正需要的服务；注册即副作用，用 `ctx.effect()` / `ctx.on()` 承载并返回清理函数。注册到其他上下文（如 `agent.ctx`）时，同时在本插件的 effect 里保留 disposer。
- 事件监听：waterfall 类监听器（`agent/pre-step`、`llm/stream`、`tools/pre-execute` 等）不接管决策时必须 `return next()`；改写 `agent/pre-step` 的决策时要展开（`{ ...decision, messages }`）保留其他字段。
- 只拒绝而不改写用 `ctx.tools.guard()`；只隐藏工具用对应 agent 上下文上的 `ctx.tools.restrict()`；观察最终结果用 `tools/result`，不要用 `tools/post-execute` 单纯观察。
- 不要在 import 时做网络/磁盘/时间敏感操作；启动路径保持轻量。
- **场景守卫**：`apply` 第一行调用包内 `src/targets.ts` 的 `assertTarget(ctx, name)`；不匹配直接抛错，不要静默 return。守卫必须在任何注册表/命令/文件副作用之前。`detectEnvironment` 的判定是：`process.versions.electron` → `desktop`；否则 `profileContext.startedBundles` 含 `@deepseek-ai/dsh-web-app`（或以 `/dsh-web-app` 结尾）→ `web`；否则 `headless`。**不要用 `webServer`/`webStartup`**：它们在插件 `apply` 时尚未就绪。
- **不要手改 `lib/`**：它是 `tsc` 的产物，不入库；链接安装和打包前先跑 `node tool/dev.mjs build` 生成。

### 5.4 Client 源码与 Web UI 入口

浏览器通过 `window.__ModuleLoader__` 加载 classic script。当前 UI 插件均通过包内 `build.json` 的 `client` 声明，由 esbuild 生成 IIFE 格式的 `lib/client.js`；不要将未打包的 ESM 直接交给浏览器加载，也不要手改或提交该产物。

- TypeScript 源码与类型检查参考 [compaction-count Client](plugins/compaction-count/src/client/index.ts) 和对应的 [构建声明](plugins/compaction-count/build.json)；现有 JavaScript 多文件入口可参考 [codex-login 构建声明](plugins/codex-login/build.json)。
- 源码可以使用包内模块和构建期共享库 import；运行时所需代码必须被内联。React 仍从宿主模块表获取，不打包另一份 React。
- `build.json` 使用 `"client": { "entry": "src/client/index.ts", "format": "iife" }`；TypeScript Client 配套 `tsconfig.client.json` 做 `--noEmit` 检查。以下仅示意模块注册形态，具体 slot props、类型与 locale 用法以当前插件及宿主 API 为准。

```js
window.__ModuleLoader__.load({
  id: '@mbda9091/my-plugin',
  factory(require) {
    const React = require('react')
    const h = React.createElement

    function MyPanel() {
      return h('div', { style: { padding: 8 } }, 'hello')
    }

    return {
      inject: ['slots'],
      apply(ctx) {
        ctx.slots.inject('conversation.composer.dock', () => ctx.slots.register({
          name: 'conversation.composer.dock',
          id: 'my-plugin',
          order: 5,
        }, MyPanel))
      },
    }
  },
})
```

约定：

- 注册的 factory `id` 必须等于包名；React 从浏览器的模块表 `require('react')` 取，**不要**另装 React、引 CDN 或找 UMD。
- 不要 `require` 任何 `@deepseek-ai/dsh-client-*` 包；需要控件就按宿主样式自己写。
- 组件样式只用主题 token（`--dsw-alias-*`），不要硬编码颜色；插件的**图标/插画**可以有自己的配色。
- 不要替换应用根节点、不要向 `document.body` 追加节点、不要读写其他插件的 DOM。
- 在 slot 里渲染，用 slot props 提供的 selector 读取最小数据切片；可见文案走 Client 的 locale 服务。
- 组件内注册的样式/计时器/监听器要在 `apply` 里用 `ctx.effect`/`ctx.on` 管理，或作为 React 元素渲染以便卸载时移除。

### 5.5 本地化与图标

- `locale/en.json`、`locale/zh.json` 至少包含：

```json
{
  "meta": {
    "title": "插件标题",
    "description": "【桌面 · Windows】一句话描述这个插件的能力"
  }
}
```

- `meta.description` 必须以场景前缀开头，并与 `dsh.targets` 一致：
  - surface：`桌面`/`Desktop`、`Web`/`Web`、`通用`/`Universal`；
  - platform：`Windows`/`Windows`、`macOS`/`macOS`、`Linux`/`Linux`、`通用平台`/`All platforms`；
  - 组合成 `【桌面 · Windows】`、`【通用 · 通用平台】`，英文用 `[Desktop · Windows]`。
  `node tool/dev.mjs check-targets` 会检查。
- 图标：`icon.svg`（或 png/jpeg/webp），**必须放在包内**，≤ 256 KiB；自定义或确认可再分发，保留必要的署名。不要留模板占位图。
- 插件管理器与设置页在没有激活插件的情况下读取这些元数据，所以 `meta.title` / `meta.description` 要写真实内容。

### 5.6 `README.md`

每个插件目录都要有一份简短 README：用途、**适用场景**、配置项、安装方式、已知限制。不要复述 `AGENTS.md` 的通用规则。

## 6. 编写规则（重要）

1. **会话日志是唯一事实来源**：模型看到的内容必须能从已提交的 session event 重建；插件内存只是派生缓存。
2. **不要自造 session event 类型**：`Session.append()` 无法写 `ignorable: true`，未知类型会导致会话无法重新打开。需要派生状态时，用 `ctx.sessionProjections` 注册投影单元（`apply(state, event)` 纯同步、忽略事件时返回原引用）。
3. **扩展点从弱到强**：`ctx.tools.restrict()`（只能移除）< `ctx.tools.guard()`（只能拒绝）< waterfall 监听（可改写、依赖注册顺序）< `system-prompt/assemble`（整体替换）。选能满足需求的最弱机制。
4. **配置放 `Config`**，不要在代码里写死可调参数；用户的 patch 层在升级后仍然保留。
5. **性能**：不要轮询 `agent/status`，等待 `turn/end`、`tool/result` 等持久事件；派生状态放投影单元；计时器要能被清理。
6. **UI 即宿主 UI**：一个应用只有一个视觉体系，插件必须沿用宿主的主题 token、locale、间距和排版；先确定渲染位置（slot），再写视图。

## 7. 开发、验证与交付

### 7.1 开发调试（按需）

```sh
node tool/dev.mjs dev-web init            # 首次准备持久开发环境
node tool/dev.mjs dev-install notify-web  # 构建并链接；--dry-run 只预览
node tool/dev.mjs dev-web --no-open       # 前台启动，访问地址不要入库
```

开发使用 workspace DSH 和 `.local/dsh-dev/`，不指向日常 profile。用 `dev-web status` 核对实例，`dev-web stop` 只停自己启动的实例。`dev-web reset` 默认预览，用户明确要求删除开发数据后才可加 `--yes`。验证不依赖这个实例，不必为了跑测试重置环境。

单包调试也可在 Plugins 页面填写已构建插件目录的绝对路径；启用了 `plugin_manager` 时，可经用户授权调用 `install_bundle`。这类目录安装不会替你构建，也不执行仓库安装器的归档与默认配置补全流程。

依赖和 bundle 列表由宿主插件管理器维护，不手改 profile 的 `package.json`，不在 profile 目录里手动跑 pnpm，不在 `$DSH_HOME` 下创建插件源码包。用户配置 patch 的授权修改与备份遵循 §4；不要把依赖管理与用户配置混为一谈。

### 7.2 重载

- 新增 bundle：通常可通过 HMR 立即生效。
- **替换已安装的包、或修改了已加载的 Host 代码**：需要重启 dsh 才能加载新的 JS 模块代；插件管理器可能报 `restart-required`，这不是失败。
- 修改 Client 代码后，按界面提示刷新页面；不要假设 slot id 不变就代表新代码已加载。
- **模块加载失败会被缓存**：import 解析不到或顶层抛错时，Node 会缓存这个失败，修复后 HMR 也未必重试该入口，通常要重启（或更换入口文件）。所以在触发重载前先验证导入：
  - `node --preserve-symlinks --input-type=module -e "import('<入口绝对路径>')"`
  - 以及不带 `--preserve-symlinks` 的同一命令
- 开发期建议在 profile patch 里让 HMR 监听仓库，改代码/构建后自动重载，不必反复改 profile：
  ```yaml
  - id: hmr
    config:
      root: ['<repo>']
  ```

### 7.3 按改动选择验证入口

下表命令均接在 `node tool/dev.mjs` 后面，**按需选择，不是顺序执行的流水线**。`ID` 是插件目录名。

| 改动或目的 | 入口 | 验证边界 |
|---|---|---|
| 普通文档（含插件根 README 内容修正） | 检查链接、示例与 `git diff --check` | 纯文档编辑不打包、不做功能验证；删除必需文件或混合变更按实际影响验证 |
| 类型、构建或包内容 | `build --check`、`build` 或 `pack plugin ID` | 局部排障可用 `build plugin ID --check`；构建和打包不证明功能通过 |
| 单插件纯逻辑 | `test unit ID` | 类型检查、必要构建、单测；不启动 Web |
| Host、Client、混合改动 | `test real ID` | 已含单测，再验证固定包的加载、Host 能力及适用的全部浏览器组 |
| 工具、共享库、多处变更 | `ci --base SHA --plan` 后 `ci --base SHA` | 预览范围和 `needsBrowser`；实跑重新取并集，不能用预览替代 |
| 全仓回归 | `test all` | 公共检查、全部活跃插件单测、当前平台兼容的真实验证、同实例协作 |

- **单插件验收边界**：Host 按操作系统验证，Client 按 PC 浏览器引擎复用业务用例，保留两端真实联通。验证插件对 Web API 的调用及结果、异常和回调处理，不把浏览器与操作系统的原生集成作为发版条件。新增或调整断言按[测试指南](test/README.md#单插件验收边界)核对，不因驱动限制跳过业务分支。
- **比较基准**：验证本轮未提交修改可用 `git rev-parse HEAD`；覆盖整个分支可用 `git merge-base HEAD origin/main`。传入实际的非零提交 SHA。前者不包含已提交批次。本地还纳入未忽略的新文件，CI 比较基准与检出提交。缺失基准或无法归类时先修正，不缩小范围绕过失败。依赖升级、协作用例或专属输入变化自动选全仓。
- **真实能力**：所选单测全部完成后才准备固定包；在一次性 Web profile 内按包名去重安装，不为每组用例重复启动整轮。Host-only 仍须验证能力；UI 核查交互、控制台及浅深色主题。合成契约不证明真实语义效果。需外部服务、凭据或付费的手动专项不自动执行。未做视觉、平台或远程 CI 验证时明确说明。
- **结果判定**：以本次 v3 报告为准。登记正式包后看 `dist/verification/<run>/report.json`，其余看 `.tmp/tests/<run>/report.json`。先查首个失败项及 `diagnostics`。缺项、重复、`not-run`、中断、清理或写报告失败均不能报通过；`not-applicable` 即使退出 0 也只是无适用检查。

### 7.4 临时资源与收尾（含 Agent 手工实验）

- **创建前**：所有自建临时仓库、冷暖对照、测试宿主、虚拟 home、日志和辅助脚本都放在当前工作树 `.tmp/` 内。需要隔离时用 `mktemp -d "$PWD/.tmp/<任务>-XXXXXXXX"`（先确认 `.tmp/` 位于仓库内并已创建）。记录路径、用途和归属。不要在父目录、旁边的项目或系统临时目录另起副本；遇到路径或模块解析问题先定位原因。
- **执行中**：优先使用现有测试入口。必须独立检出时只建必要副本，能串行复用就不批量克隆。手工实验由创建者负责收尾，不依赖 Git 钩子兜底。不要改写系统包管理器配置、清空共享缓存或读取日常凭据。
- **结束时**：确认本次进程已退出，核对临时路径的绝对位置、归属和未保存改动；提取必要的脱敏记录后，只回收本次拥有且无需保留的副本及依赖。失败或中断需保留时，交代位置、原因和后续清理条件。不得按前缀、时间或忽略规则批量删除，不整体清空 `.tmp/`、`.local/` 或 `dist/`。
- **受管测试现场**：`.tmp/tests/<run>/work/` 成功自动回收。`node tool/dev.mjs test-env-clean` 默认预览，`--apply` 和推送前钩子只回收已登记且满七天的普通失败工作目录。保留报告、正式包、备份和未确认退出的现场；锁占用时核实状态，不按 PID 抢锁。

### 7.5 正式安装（仅在明确授权后）

从当前 Node 环境解析与根声明精确匹配的外部 DSH；home 按 `--home`、`DSH_HOME`、`~/.dsh` 选择。指定已有 Web profile，平台默认当前系统。先核对目标、版本和预览范围：

```sh
node tool/install.mjs status --profile my-web
node tool/install.mjs notify-web --profile my-web --dry-run
node tool/install.mjs notify-web --profile my-web
```

预览不写目标或归档。批量 `install` 不带 `--only` 会选择全部兼容插件，不能用来代替单包操作。安装器先核对全部所选包的身份、正式批次和同平台同 DSH 最近登记的 v3 验收，不构建、打包、补测或回退旧成功。缺证据时停止，提示 `test real ID`。实装后查 `dist/consumption/<run>/report.json` 和外部回执。

安装使用 add/update 覆盖，不通过 remove 删除 link 依赖；Windows pnpm 可能沿链接删除源码。文件、加载和能力结果分别报告；替换已加载包仍需用户重启。安装不自动回滚或重启。

## 8. 依赖与构建

- **外部固定来源**：外部 install 默认将原清单及所选固定包归档至 `~/.local/share/dsh-plugin/releases`，可用 `--archive-root <外部绝对目录>` 覆盖；始终从外部归档副本 add/update；保留 install 完整性和兼容性检查并核对 lockfile 和安装字节。逐包报告同步到归档父目录 `receipts`。仍被 profile 引用的归档不得随仓库清理删除。详见 [日常隔离方案](docs/archive/daily-environment-isolation-plan.md)。

- **运行时零依赖**是默认目标：Host 侧只用 `ctx` 提供的服务与 Node 内置模块；Client 侧用浏览器模块表里的 React。这样插件被链接进 profile 后不需要额外安装步骤。
- **类型依赖**放在 `devDependencies`，版本与运行时对齐（`@deepseek-ai/dsh-*` 用 `0.3.0-rc.3`，cordis 用 `4.2.1`，TypeScript 固定 `7.0.2`）。它们不会进入运行时产物。
- **场景门禁**：`build` 先跑 `check-targets` 校验 `dsh.targets`、locale 前缀和 README 场景，再跑 `catalog --check`；`CATALOG.md` 由 `catalog` 生成，不要手改。校验和目录生成实现在 `tool/repo/`，统一通过 `node tool/dev.mjs <command>` 调用。
- **构建**：`src/*.ts` → `lib/*.js` + `lib/*.d.ts`，产物**不入库**。只从根目录调用 `node tool/dev.mjs` 或根脚本（如 `node --run build -- plugin notify-web`），不要直接运行插件包内的 Wireit 任务。入口持工作锁、隔离环境并解析工具。Wireit 只管理本地构建、检查、候选包；新增输入、资源或跨包依赖时同步更新任务声明。
  - `node tool/dev.mjs build` 准备全仓输出；仅完整成功后写入源码及 lib 哈希构建记录，`pack --skip-build` 必须匹配该记录。`pack plugin ID` 仅准备所选包，不接受 `--skip-build`。
  - v2 正式清单按范围发布，保留 `published.sha256` 与对应 tgz。同名同版本跨范围也不能交付不同字节。`pack` 只产包。禁止用 Wireit 恢复正式发布目录、验收报告或 profile。
  - `node tool/dev.mjs build --check` 检查插件类型，允许生成共享库声明；不生成插件 JS bundle，也不写成功构建记录
  - 临时资源与现场回收遵守 §7.4。用例、夹具及手动专项约定见[测试指南](test/README.md)。
  - 测试和清理共用工作锁，验收和实装按工作锁、批次锁的顺序加锁。退出未确认时保锁，不按 PID 自动抢占。进程、端口、目录仅清理本次拥有的资源。详见[测试指南](test/README.md)。
  - 脚本层自身也会先被编译到 `tool/.build/`（不入库）；`tool/dev.mjs` / `tool/install.mjs` 为薄入口，`tool/launch.mjs` 共享编译启动逻辑
- **workspace 共享库**：`plugins/common/*` 下的私有包（如 `@mbda9091/notify-core`、`@mbda9091/notify-host`）不是插件，没有 `dsh.bundle`/`dsh.targets`，不进 CATALOG。通过根 `devDependencies` 或 workspace 链接在构建期引用，在 Wireit 任务中显式声明用到的共享库构建依赖。**不要**把它们写成插件的 `dependencies`（link 安装不会装，tarball 会要求分发）。
- **`build.json` 与 esbuild**：需要 import 共享库或多文件的插件，在包根放 `build.json` 声明 `host`/`client` 入口；声明了 `host` 时 Host 的 `tsc` 只产出声明，否则仍由 `tsc` 生成 Host JS，Client 的独立 tsconfig 仅检查类型；`build` 用平台自带的 esbuild 可执行文件（`spawnSync` + `stdio: 'inherit'`）生成 `lib/index.js`（ESM）和 `lib/client.js`（IIFE）。esbuild 不做类型检查；`--check` 检查 Host tsconfig 及存在的 Client tsconfig。原生 esbuild 的 JS wrapper 会启动管道式子进程，在 DSH 沙箱里会 `EPERM`，所以直接调用 `@esbuild/<platform>/esbuild(.exe)`。
- **共享库必须被内联**：`@mbda9091/notify-core`、`@mbda9091/notify-host` 这类构建期库由 esbuild bundle 进插件产物，profile 不需要安装；`files` 里不要列它们，也不要让运行时 `import '@mbda9091/notify-*'` 残留。
- **工具层约定**（`tool/`）：
  - 公开命令的业务逻辑只写 TypeScript，根目录的 mjs 入口只负责启动，`launch.mjs` 只负责编译和加载；不要引入 `tsx`/`ts-node`。
  - 子进程必须 `stdio: 'inherit'`：DSH 沙箱会拒绝管道式子进程 stdio（`EPERM`）；需要捕获输出时写临时文件再读，不要用 pipe。
  - 不要在 `tool/` 下建 `lib/` 目录：`.gitignore` 的 `lib/` 规则会把它连同源码一起忽略。跨流程基础能力放 `tool/shared/`，不可反向导入具体流程。
  - 发现插件必须走 `dsh.bundle` 清单判断，不能只看"目录有 `tsconfig.json`"，否则 `tool/` 自己会被当成插件编译。
  - `tool/test/` 负责执行与环境管理，`test/tool/` 测工具本身。新增插件在 `test/plugins/<id>/` 下提供 `unit/**/*.test.ts`、`real/host.ts`；有 Client 时还要提供 `real/cases.json` 与对应浏览器用例。同类插件按目录发现，不在通用执行器新增 ID 分支。手动专项场景在 `acceptance/`，启动与汇总在 `tool/test/acceptance/`。不要手改生成目录。
  - 仓库 `.ps1` 和旧脚本入口已移除；不要新增 shell 转发层或另一套工具定位。`pre-push` 直接调用 `tool/git-hooks.mjs`，已有克隆重跑 `sh tool/init.sh` 迁移旧注册。旧本机配置不读取、不清理。
- **新增插件**：复制一个现有插件的 `tsconfig.json`、`package.json` 的 `scripts`/`devDependencies` 起步；写好 `dsh.targets` 后运行 `node tool/dev.mjs catalog` 更新 `CATALOG.md`；`build` 按 `dsh.bundle` 清单发现插件（不只看 `tsconfig.json`），新目录只要声明了 bundle 就会被构建。
- **确需运行时依赖时**：优先打包进 `lib/`；否则要保证依赖能从插件真实路径解析（解析基准受 Node 符号链接选项影响，必须在实际链接安装和 tarball 环境中验证，不能假定总从仓库或 profile 解析）。
- **安装**：只有 `devDependencies` 变化时才需要 `pnpm install`。DSH 沙箱会拒绝 pnpm 替换/清理包目录（`EPERM`），这一步需要一次沙箱外批准，或在 DSH 外的普通终端执行。这是沙箱的设计边界，不要为了绕过它去手工删 ACL。
- **不要**提交 `node_modules`、`.pnpm-store`、`lib/`、`dist/`；**不要**手改 `lib/`。
- 跨插件共享代码放 `plugins/common/*` 私有 workspace 库（如 `@mbda9091/notify-core`、`@mbda9091/notify-host`），由 esbuild 在构建期内联进各插件；不要用跨插件的运行时 import。

## 9. Git 约定

- 安全扫描使用 my-py-utils 提供并入库的脚本。`sh tool/init.sh` 在冻结安装后调用 `.security/setup.sh`，安装工具并通过 Git 原生 `hook.repo-security` 注册 `pre-commit`，无需全局 `repo-security`。扫描异常、违规或工具未就绪均阻断提交。初始化失败修复后重跑；普通 `pnpm install` 不配置钩子。见[安全扫描说明](README.md#安全扫描)。


- 当前输入规则见 [环境输入](tool/README.md#环境输入)。开发与安装分别读取必要参数，不读取旧 JSON/迁移状态，也不创建旧式本机目标配置；外部安装补全插件默认配置的行为见 §4。只有安装读取 DSH_HOME 并要求 --profile；内部始终使用受管数据目录。pnpm/测试浏览器允许明确列出的环境覆盖。旧配置和备份不删除，不提交机器路径或凭据。Node 由调用方选择，DSH_NODE 不参与启动。

- 主分支 `main`，提交保持可读历史。
- 提交信息：`feat(<plugin>): ...`、`fix(<plugin>): ...`、`docs: ...`、`chore: ...`；一个插件的完整改动尽量放在一个提交里。
- 提交前用 `git status -sb` 核对范围，按文件或区块暂存本批修改，检查 `git diff --cached` 和 `git diff --cached --check`。不得夹带用户改动、临时文件或凭据。安全扫描失败时修复后重试，不跳过钩子。
- 提交和推送分开授权。要求分批时逐批验证、修复、复测再提交；要求推送时核对目标分支，正常推送后核实远端提交。不要把本地通过写成远端 CI 通过。
- 不提交 `lib/`、`dist/`（除非该插件明确以产物交付并在 README 说明）。

### 9.1 插件版本管理（必须）

- **只要修改插件功能代码，就必须提升该插件 `package.json` 的 `version`，并与功能改动一起提交。影响范围只决定升哪一位，不决定是否升版。** 即使只修一处缺陷、做内部重构或适配宿主 API，且用户可见行为不变，也至少升 PATCH。
- 每个插件独立判断影响范围，未受影响的插件不跟随升版。对外打包、安装前必须完成升版，不得用同一包名、同一版本交付不同的插件内容。
- 升版范围包括 Host/Client 源码、配置与默认值、bundle patch、locale、图标、包元数据等交付内容。共享库、依赖或构建逻辑变动若改变插件交付内容，也必须升级所有受影响的插件；仅修改仓库级文档、测试或不影响交付内容的开发工具时不要求插件升版。
- 仅编辑插件根 README 时不单独升版，随下次正常升版交付。如需单独发布文档修订，打包前升 PATCH；同名同版本不得交付不同字节。
- 版本采用 `主版本.次版本.修订版本`（`MAJOR.MINOR.PATCH`），按对用户的影响决定，不按代码改动行数决定；兼容性覆盖现有配置、工具/API、持久数据及宿主/平台支持。

| 升哪一位 | 适用改动 | 示例 |
| --- | --- | --- |
| 修订版本 PATCH（第三位） | 向后兼容的缺陷/安全修复、性能优化、内部重构，以及不改变功能契约的文案、样式、图标或随包文档修正 | `2.3.3` → `2.3.4` |
| 次版本 MINOR（第二位） | 向后兼容的新功能、新增可选配置、扩展支持的平台或宿主；升版时修订版本归零 | `2.3.3` → `2.4.0` |
| 主版本 MAJOR（第一位） | 不兼容改动，如删除/重命名配置或工具、改变既有行为契约、持久数据需要不兼容迁移、移除平台支持或提高最低宿主要求而使原环境不能运行；升版时次版本与修订版本归零 | `2.3.3` → `3.0.0` |

- **`0.x` 开发阶段约定**：兼容修复升 PATCH（`0.1.0` → `0.1.1`）；新功能或不兼容改动升 MINOR（`0.1.1` → `0.2.0`），其中不兼容改动必须明确说明影响和迁移方法。承诺稳定兼容契约时发布 `1.0.0`，之后严格按上表执行。
- 同一提交内对同一插件的多项改动合并升版一次，取影响最大的级别。后续提交再次修改该插件功能代码时必须再次升版，不能沿用前一个里程碑已提升的版本号。不能仅按提交信息中的 `feat`/`fix` 自动判定，破坏兼容的修复仍按不兼容改动处理。
- 升版不能代替内容核验：继续保留打包清单中的源码提交、工作区状态、批次与 SHA-256，用于追溯和完整性检查；本节是开发与审查约定，不代表已有自动升版或 CI 拦截。

## 10. 安全边界

- 插件 Host 代码在 dsh 进程内、以当前用户权限运行，**等同于本机代码**；只安装自己写的或已审阅的插件。
- 不要读取或外传 `~/.dsh/.credentials.yaml`、会话数据、其他用户的文件。
- 测试时不要修改用户已有的 profile 配置、会话或工作区状态；测试后恢复。
- 不要在插件里静默执行 shell 命令、下载并运行远程代码。

## 11. 新插件检查清单

- [ ] plugins 下目录名 = 包名后缀 = loader 行 `id`
- [ ] `package.json` 字段完整，`files` 覆盖所有运行时文件（含 `lib/**`），`dsh.targets` 已声明 `surfaces` / `platforms`
- [ ] 初始版本或本轮升版符合 §9.1；已声明并打包 `profile.defaults.patch.yml`（无默认配置时为 `[]`）
- [ ] `cordis.patch.yml` 能插入正确的行，`config` 与 `Config` 一致
- [ ] `locale/en.json`、`locale/zh.json` 有真实的 `meta.title` / `meta.description`，且描述以场景前缀开头
- [ ] Host 入口的 `apply` 第一行有 `assertTarget(ctx, name)`，不匹配时抛错
- [ ] `icon.svg` 合法、在包内、≤ 256 KiB、非占位图
- [ ] `node tool/dev.mjs build --check` 通过；JSON 可解析
- [ ] `node tool/dev.mjs test all` 覆盖新插件的打包契约、单测和适用的 Web 真实验证；不能用单测证明 Host 或 UI 功能
- [ ] `node tool/dev.mjs build` 已重建 `lib/`（产物不入库，但装 / 打包前必须最新）
- [ ] 需要共享库/多文件 Client 的插件已声明 `build.json`，`lib/client.js` 由 esbuild 产出且不含运行时 `@mbda9091/*` import
- [ ] 安装后行 `enabled`、无 `error`，能力实际可用
- [ ] README 写清用途、**适用场景**、配置、安装、限制
- [ ] `node tool/dev.mjs catalog` 已生成 `CATALOG.md`（`build --check` 会校验）
- [ ] `git status` 干净，提交信息符合约定

## 12. 方案与迭代文档

### 12.1 方案正文与验收

- 同一轮次内的实施与修正回写原方案；新的建设、调整或删除另建完整轮次文档，链接只供追溯。每份文档独立记录使命、范围、实现 commit、验收基线和当轮结果，不依赖后续文档补全。保留历史章节和链接。
- 前部方案与状态在本文轮次内保持一致；历史完成不因后续功能调整或删除而撤销。核验当前代码先查目标分支已包含的后续 commit，排除主动变更后才能判定缺损，不据旧方案自动恢复功能。事实更正注明依据与日期。
- 用户明确废弃时标记“已废弃”，记录日期、原因与决定来源，保留原完成范围；剩余事项关闭为“不再实施”，不记为验收通过。已废弃方案可归档，不自动卸载用户环境或删除数据。
- 分开记录已决定、已实现和已验收。完成结论须关联版本、环境、日期与证据，明确未执行、失败、受阻、跳过及覆盖边界，不能用历史或局部通过代替当前完整验收。

### 12.2 公共索引的适用范围

§12.2–12.4 只约束 `docs/` 顶层导航、`docs/plans/` 的普通方案清单和 `docs/archive/` 的归档索引。**独立功能专题自行组织文档**，例如[角色 Agent](docs/companion/README.md)。专题不必建立索引，README 可直接写设计、进度和验收结论，不要求套用公共模板、状态枚举或同步维护内部清单。全局导航只保留专题入口和简介。

**索引让读者不打开正文也能判断文档讲什么、工作做到哪一步。** 使用相对链接。描述用一至两句话写清核心改动或用途，按需保留关键结果、适用范围和重要限制。验收通过与未验证的范围并存时，两者都写明；不在索引展开实施过程、流水线编号或详细证据。

- **全局导航**：[docs/README.md](docs/README.md) 是 `docs/` 顶层唯一的文档，按顺序只保留四个板块：**日常指南**（开发、构建、测试、安装等入口）、**进行中的方案**（`docs/plans/` 下普通方案的名称链接、当前状态、简短目标；无条目时写“暂无”）、**长期专题**（专题名称及导航链接）、**历史归档**（仅链接归档索引）。不列历史精选、实现提交或专题内部进度。
- **普通方案清单**：`docs/plans/` 的进行中方案统一列在全局导航的“进行中的方案”板块，不重复维护第二份清单。独立专题的内部方案不列入此处。
- **归档索引**：[docs/archive/README.md](docs/archive/README.md) 按“工程与工具链、测试与验收、开发环境与安装、插件功能、架构与技术研究”分类。每份方案按主要目标只列一次，分类内按归档日期倒序。统一列为 `方案 | 最终状态 | 归档日期 | 实现提交 | 简述`；方案名链接正文，日期用 `YYYY-MM-DD`，多笔提交可指向正文对账章节，无实现提交写“—”。

### 12.3 公共索引最小模板

全局导航使用以下 Markdown 格式。日常指南和长期专题每行一个入口；没有进行中的方案时，用“暂无”替换整个方案列表。

```md
# 文档导航

## 日常指南
- [测试与 CI](../test/README.md)：按改动选择单测、真实验证或全仓回归；失败时从报告定位用例和日志。

## 进行中的方案
- [方案名称](plans/example.md) · 待评审 · 说明要解决的问题和当前需要确认的范围。

## 长期专题
- [角色 Agent](companion/README.md)：角色设计与成长研究。

## 历史归档
- [归档索引](archive/README.md)
```

归档索引以“归档索引”为一级标题，每个非空分类使用二级标题和一张表：

```md
## 测试与验收

| 方案 | 最终状态 | 归档日期 | 实现提交 | 简述 |
|---|---|---|---|---|
| [测试报告排障优化](test-report-diagnostics.md) | 已完成 | 2026-12-17 | `d1984ac` | 提取失败用例和断言差异，区分运行与收尾错误。本机 macOS 与远端 Ubuntu 全仓通过，远端 macOS 未获执行资源。 |
```

### 12.4 公共索引状态与同步维护

- 索引状态只选一项。进行中：`待评审`、`待实施`、`实施中`、`待验收`、`受阻`；已结束：`已完成`、`已取消`、`已废弃`、`已取代`、`已部分交付`。原因和范围写入简述或正文，不拼进状态名。**归档不等于完成**；整理历史条目时以正文当轮结论为准，不因后续替代改判历史完成状态。
- 新建普通方案时同步加入全局“进行中的方案”；状态变化时同批更新正文和清单。独立专题仅在新增、入口变动或简介失实时更新全局导航，内部进度变化无需同步到公共索引。
- 方案移入公共归档时，先核对正文结论、实现提交与验收证据，再将方案移入 `docs/archive/`，移除已有的公共进行中条目，补入归档索引。同步修正正文相对链接及其他文档的旧路径引用，按 §7.3 检查链接和差异。
