# AGENTS.md

从仓库根目录运行 `node scripts/dev.mjs` 开发测试，`node scripts/install.mjs ID --profile NAME` 安装单个插件，`node scripts/install.mjs status --profile NAME` 只读查询。无参数显示各自帮助。安装从当前 Node 环境解析外部 DSH，home 为显式参数 / DSH_HOME / ~/.dsh，profile 必填、固定 Web、platform 默认当前系统。保留缓存复用和必要时构建打包；目标 DSH 精确匹配根声明。日常启动及旧 @local 包由用户自行管理。


本文件是本仓库的工作约定，供在本仓库中工作的 agent 与开发者阅读。**所有自定义 DeepSeek Harness (dsh) 插件都在这里实现，每个活跃插件单独放在 `plugins/<插件 id>/`。**

> 概念与机制（bundle / patch / profile 的定义、安装与配置流程）见 [docs/dsh-concepts.md](docs/dsh-concepts.md)。本文件只讲规则，那份文档解释"为什么"。

> 内部开发/测试使用 workspace DSH 和受管 home，不读取日常目标；安装独立解析用户环境。不再读取 local.json，不要求 config init/target bind；旧配置初始化/迁移、命名目标管理实现及 `config` / `stable-install` package scripts 已移除；旧 bootstrap 仅提示新入口。字段和命令见 [环境输入](docs/configuration-v2.md)。固定 tarball 验收保留在内部 pack/verify-artifacts/L4/L5。

## 1. 仓库定位

- 本仓库是 **dsh 自定义插件仓库**，不是 dsh 本体，也不是 dsh 的 fork。
- 每个插件是一个独立的 npm 包 + Cordis bundle，可以单独安装到 dsh profile、单独启停、单独删除。
- 插件通过 **bundle patch** 把 loader 行插入 profile，通过 **Host 插件入口** 注册工具/服务/事件钩子，通过 **Client 模块** 往 Web UI 的 slot 里渲染界面。
- 仓库只保存插件源码与文档；不保存 `node_modules`、`lib/`、`dist/`，不打包含 dsh 本体的产物。

## 2. 运行环境（运行时解析）

| 项 | 值 |
|---|---|
| dsh 版本 | `0.3.0-rc.2` |
| profile | 开发固定 `web`；测试一次性 `web`；外部安装必须显式填写 profile，其他字段按规则解析 |
| profile 目录 | 由对应上下文的 home/profile 组合，不继承日常 `DSH_PROFILE_DIR` |
| `DSH_HOME` | 开发 `.local/dsh-dev/home`；测试 `.tmp`；外部目标解析出的 home |
| Web GUI | `$env:DSH_WEB_URL` 或启动器打印的地址；带认证信息的地址不入库 |
| 工具链 | Node 26.15.0；仓库命令不依赖 PowerShell 7，Windows/macOS/Linux 共用 Node CLI |
| 本仓库 | 从脚本位置解析；文档中的 `<repo>` 表示本机仓库绝对路径 |

**这些值属于不同用途**：从命令上下文统一解析和向下传递，不在内部函数里重新从环境猜测。日常 DSH/profile/Web 变量从开发/测试子进程清理；父环境不变。包管理器沿用系统 registry、代理、证书及 npm/pnpm 配置、缓存、store、状态，不为日常开发/验收建立独立包管理环境；已有安装也不读取旧 store 关联来覆盖系统配置，不提供旧 store 兼容或迁移。DSH home/profile、会话与插件依赖关系仍分开；测试清理不得删除共享包管理数据。

本机可能同时存在普通 Node 和 Electron 版 `dsh`。**Web 必须用普通 Node 版**。开发 Web 与 L4/L5 只取 workspace 精确声明的开发 DSH；依赖缺失时停止并提示冻结安装。外部安装 `--dsh-cli` / `--home` 可覆盖环境解析值；只要求 --profile，固定 Web；`DSH_CLI` 不覆盖选择。Web、安装及 L4/L5 都用临时 PATH shim 保证 DSH 内部 pnpm 使用选定脚本与当前 Node。

日常启动入口已移除；安装及配置加载见 [指定 profile 安装](docs/profile-install.md)。开发仍使用 `dev-web`，测试仍使用独立临时 home/profile。

先准备普通 Node 26.15.0、`packageManager` 指定的 pnpm 11.28.5，再运行 `pnpm install --frozen-lockfile`。编译器、pnpm 和开发 DSH 的 Node 入口统一使用 `process.execPath`；pnpm 脚本必须属于对应版本包的 `bin/pnpm.cjs`，不自动下载或扫描私有 runtime。需要 pnpm 的命令自动发现 npm/Corepack 安装；Corepack 通过离线 exec 返回实际入口，无需手填绝对路径。`--pnpm-script` 或 `DSH_PNPM` 仅作可选覆盖。以下命令假定 Node 在 PATH 中；否则使用已安装 Node 的绝对路径调用 dev.mjs/install.mjs，不能依赖已移除的 `.ps1` 或 `DSH_NODE` 自动定位：

```sh
# 冻结安装依赖后即可构建，无需本机配置初始化
node scripts/dev.mjs build
node scripts/dev.mjs build --check
```

需要查询宿主 API、包或模板时，先使用当前会话的 `dsh-doc` 技能，再按运行时提供的安装路径核对当前版本；不要硬编码某台机器的 Electron 安装目录或假定所有平台都使用 `app.asar`。

## 3. 目录约定

```text
dsh-plugin/
├── AGENTS.md / README.md / CONTEXT.md / CATALOG.md
├── package.json / pnpm-workspace.yaml / pnpm-lock.yaml
├── plugins/                         # 活跃插件；一个目录一个独立 bundle
│   ├── common/                      # 私有共享库，非插件；含 notify-core、notify-host
│   ├── codex-login/
│   ├── compaction-count/
│   ├── notify-web/
│   └── role-agent/
├── archive-plugins/                 # 停更插件及专属历史测试，不参与 workspace/构建/安装
│   ├── app-restart/
│   └── desktop-notify/
├── scripts/                         # dev.mjs / install.mjs / git-hooks.mjs 薄入口
│   ├── src/                         # commands/ 命令；core/ 公共能力
│   └── config/                      # 可能留有被忽略的旧本机数据；不读取、不清理
├── profiles/web/                    # 受管开发 Web patch 模板
├── test/
│   ├── src/runner/                  # L4/L5/L6、CI 与固定包测试编排
│   ├── src/common/                  # l1、l2、l3、l4、environment、harness
│   ├── src/plugins/notify-web/      # l1、l3、l4、l5
│   ├── src/plugins/codex-login/     # l3、l4、l5
│   ├── src/plugins/compaction-count/ # l1、l4、l5
│   ├── src/plugins/role-agent/      # l3、l4、acceptance
│   ├── contracts/                   # 固定包证据的受信覆盖策略
│   └── fixtures/                    # common/、plugins/role-agent/contract
└── docs/                            # 使用指南与方案；docs/archive 为文档归档
```


规则：

1. **`plugins/` 的直接子目录（common 除外）即活跃插件**，目录名用 `kebab-case`。目录名、包名后缀、loader 行 `id` 三者保持一致，例如目录 `plugins/todo-badge` ↔ 包名 `@mbda9091/todo-badge` ↔ 行 `id: todo-badge`。
2. 仓库根目录只放仓库级文件（`AGENTS.md`、`.gitignore`、`.gitattributes`、workspace 配置、`scripts/`）、`plugins/common/` 下的非插件共享库、`archive-plugins/` 下的停更快照和 `plugins/` 下的活跃插件目录。归档插件移入 `archive-plugins/<插件 id>/`，专属测试一并移出 `test/src/`；不参与 workspace、构建、CATALOG、测试或安装打包，不再跟随宿主升级。
3. **插件交付必须自包含**：不得保留跨插件或指向仓库其他目录的运行时相对导入。共用源码放在 `plugins/common/*` 私有 workspace 库，由 esbuild 在构建期内联进各插件；profile 不需要安装这些共享库（见 §8）。
4. 删除插件 = 删除目录，并在插件管理器里移除对应 bundle；profile 里的依赖记录由插件管理器负责回收，别手工改。
5. **仓库只存源码**：`lib/`（`tsc` 产物）和 `dist/`（`pnpm pack` 产物）都不入库，由 `node scripts/dev.mjs build`、`node scripts/dev.mjs pack` 生成。出问题按 构建 → 打包 → 安装 的顺序定位，不要用"提交产物"来保留上一次能跑的状态。

## 4. 插件形态

按需要的扩展点选择最小形态：

| 形态 | 需要的文件 | 用途 |
|---|---|---|
| Host-only | `src/index.ts` + patch | 注册工具（`ctx.tools`）、服务、事件钩子、系统提示片段、session projection |
| Configuration-only | 仅 patch | 连接 MCP、`insert` 新行（**不能覆盖 profile 配置**，见下） |
| UI 插件 | Host 入口 + `src/client/` + `build.json` + `dsh.client` | 在 Web UI 的 slot 里渲染页面/面板/装饰 |

所有形态都是 bundle：`package.json` 里声明 `dsh.bundle.patch`，安装时由插件管理器把它加入 profile 的 bundle 列表。上表区分宿主支持的形态；本仓库现有构建与包契约测试面向含 Host 入口的插件，新增纯配置包时须同步适配验证链，不能假定“仅 patch”即可通过现有检查。

**禁用：用 configuration-only bundle 承载 profile 配置。**

原因：dsh 的 patch 层序是 **bundle 层 → profile 层 → home 层 → `--patch`**，profile 的 `cordis.patch.yml` **永远晚于所有 bundle**。所以 bundle 里的同 id 配置只有两种结局：被 profile 静默覆盖而失效；或者为了生效而清空 profile，让本机失去覆盖手段。详见 [docs/dsh-concepts.md](docs/dsh-concepts.md) §2.1 与 §4.4。

本机配置使用用户授权的 profile patch 或显式 `--patch`，改动前备份为同目录 `.bak`。本仓库安装器只生成或补全 `<profile>/mbda9091/cordis.patch.yml`，不会重写 profile 根 patch，也不会自动加载该子目录；由用户在启动时显式引用。默认行来自各插件的 `profile.defaults.patch.yml`，已有配置（含禁用状态）保留。纯配置 bundle 只允许用于 `insert` 新行（如接 MCP）等不与 profile 冲突的场景，详见 [指定 profile 安装](docs/profile-install.md)。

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
- `linux` 已启用；`headless` 仍为保留值，当前 `node scripts/dev.mjs check-targets` 不接受。
- 一个 bundle 只承载一个场景 envelope；混合就拆包。
- 声明由 `node scripts/dev.mjs check-targets` 校验，`build` 会调用；`CATALOG.md` 由 `node scripts/dev.mjs catalog` 生成，不要手改。
- 安装过滤与运行时守卫都以 `dsh.targets` 为目标声明，不得另写一份平台支持清单。语义见 [docs/plugin-targets.md](docs/plugin-targets.md)。

## 5. 文件模板

### 5.1 包清单与构建声明

新增插件参考当前可构建的清单，而不是复制一份与实现分离的依赖版本模板：Host-only 参考 [role-agent](plugins/role-agent/package.json)，Host + Client 参考 [compaction-count](plugins/compaction-count/package.json)。按实际需要选择依赖、服务和目标，不要整包照搬。

- 使用 `private: true`、`type: module`，声明真实的名称、版本和描述；版本变更遵循 §9.1。
- `dsh.bundle.patch` 指向包内 `cordis.patch.yml`，`dsh.targets` 必填，语义见 §4.1。
- Host 的 `exports["."].types` 指向 `lib/index.d.ts`，`default` 指向 `lib/index.js`；**不要**把入口指回 `src/`。
- UI 插件另声明 `exports["./client"]: "./lib/client.js"` 和 `dsh.client`；`dsh.client.inject` 决定 Client 模块的激活顺序，不是 npm 依赖声明。
- `files` 必须覆盖所有交付文件：`lib` 产物、bundle patch、locale、图标、README 及下面的默认配置文件。新增模块或资源时同步更新，本地链接安装不能代替 tarball 内容检查。
- **接入本仓库安装器必须声明** `dshPlugin.profileDefaults: "./profile.defaults.patch.yml"` 并将该文件打包。无默认配置时内容为 `[]`；有配置时使用本插件的 `id`、`name`、`config` 行。具体约束见 [默认配置解析](scripts/src/core/profile-patch.ts)。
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
- **不要手改 `lib/`**：它是 `tsc` 的产物，不入库；链接安装和打包前先跑 `node scripts/dev.mjs build` 生成。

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
  `node scripts/dev.mjs check-targets` 会检查。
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

## 7. 安装、重载与验证

### 7.1 安装

开发链接用 `node scripts/dev.mjs dev-install [ID]`，仅进入受管开发 home。外部 Web profile 先用 `node scripts/install.mjs notify-web --profile NAME --dry-run` 预览，不打包、不写目标。旧 `install --only @mbda9091/notify-web` 仍可用；旧 `install` 省略 `--only` 安装全部兼容插件。不要将位置参数 ID 与 `--only` 混用。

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

### 7.3 验证清单

1. `node scripts/dev.mjs build --check` 通过（先跑场景与目录清单检查，为共享库生成声明，再对插件执行 `tsc --noEmit`，含真实 DSH 类型）。
2. `node scripts/dev.mjs build` 准备与当前输入一致的 `lib/`，允许复用或恢复有效输出。局部反馈用 `build plugin ID [--check]`，不代替全仓检查。
3. `package.json`、`locale/*.json` 能解析（JSON 不允许注释和尾逗号）。
4. 安装结果里 `application: applied`、`warnings` 为空；行状态 `enabled`，没有 `overridden` / `failed`。
5. 实际触发一次插件能力（调用工具、看 UI 渲染），而不是只看安装成功。
6. UI 改动：确认控制台没有 `slot entry crashed`，浅色/深色主题都正常。
7. 视觉验证受限时（没有浏览器控制），只报告"已注册、未做视觉验证"，不要声称"看起来正常"。
8. 场景过滤：开发上下文固定 Web，`dev-install --dry-run` 应跳过仅桌面插件；`node scripts/install.mjs status --profile <名称>` 显示 `skip`。开发 Web 使用 workspace 普通 Node DSH（需先冻结安装 workspace 依赖），不匹配的 guard 应让该行 `failed` 而不是静默无操作。surface 判定读 `profileContext.startedBundles`，不要用 `webServer`（`apply` 时未就绪）；详见 [docs/plugin-targets.md](docs/plugin-targets.md) §5。
9. 测试：`node scripts/dev.mjs test plugin ID` 快速跑单插件 L1/L3，`test repo [--real]` 验证仓库流程。全仓 L1–L3 保留 `node scripts/dev.mjs test`；改动安装/加载/Web 服务时再跑 `node scripts/dev.mjs l4`（一次性 profile + 真实 `dsh web`，成功保留报告、日志，`--keep` 另保留现场）。
10. 固定 tarball 验收对 Host-only 包必须执行已登记的能力契约；缺适配器、空实现或缺能力证据不能标 passed。Web Host-only 的 role-agent 已登记 role-agent-v1 作用域／工具执行契约，合成协议证据不等于真实语义／成长效果通过；未知 Host-only 包仍拒绝验收，桌面仍待验。Web/Client 改动再跑 `node scripts/dev.mjs l5 --suite <功能>`：自动构建并启动一次性 Web profile，用 Playwright 验证独立基线、实际 slot/交互、主题/locale、真实 SSE 通知。默认使用系统 Chrome；CI 用 `DSH_E2E_BROWSER=chromium`。报告、截图和 trace 保存在 `.tmp/l5/`，不自动上传；L4 的 `--home` 仅接受 `.tmp` 内新目录。可用功能用 `l5 --list` 查询；不提供 --all。详情见 `test/README.md` 与 `docs/testing-plan.md` §19。

**排障顺序**：先看 `build`（类型 / 编译错误），再看 `pack`（`pnpm pack --dry-run` 对比 `exports` 与包内容），最后看 `install` 之后 profile 里的加载结果。三段互相隔离，定位到哪段就修哪段，不要靠提交构建产物来保留上一次能跑的状态。

### 7.4 内部开发测试与外部安装

```sh
node scripts/dev.mjs dev-install notify-web
node scripts/dev.mjs dev-web --no-open
node scripts/dev.mjs test plugin notify-web --accept
node scripts/dev.mjs test plugin codex-login --accept --suite codex-quota
node scripts/dev.mjs test integration
node scripts/dev.mjs ci --suite notify-web --integration
node scripts/dev.mjs pack plugin notify-web
node scripts/dev.mjs verify-artifacts --manifest MANIFEST --suite notify-web
node scripts/install.mjs notify-web --profile my-web --dry-run
node scripts/install.mjs notify-web --profile my-web
node scripts/install.mjs status --profile my-web
```

将 `MANIFEST` 替换为 `pack` 输出的清单。`test plugin ID --accept` 自动准备单包并验收，默认跑所属功能，可用 `--suite` 缩小范围；`test integration` 只跑同批兼容成员的 L6。测试使用一次性 profile。外部安装要求已有 profile，先检查宿主版本/路径/兼容性，再按需构建打包，不跑功能验收。`--dsh-cli` / `--home` 可覆盖解析结果，`--platform` 只能确认当前系统；固定 Web，无 `--surface` / `--target`。

安装使用 add/update 覆盖，不通过 remove 删除 link 依赖；Windows pnpm 可能沿链接删除源码。文件、加载和能力结果分别报告；替换已加载包仍需用户重启。安装不自动回滚或重启。

## 8. 依赖与构建

- **外部固定来源**：外部 install 默认将原清单及所选固定包归档至 `~/.local/share/dsh-plugin/releases`，可用 `--archive-root <外部绝对目录>` 覆盖；始终从外部归档副本 add/update；保留 install 完整性和兼容性检查并核对 lockfile 和安装字节。逐包报告同步到归档父目录 `receipts`。仍被 profile 引用的归档不得随仓库清理删除。详见 [日常隔离方案](docs/archive/daily-environment-isolation-plan.md)。

- **运行时零依赖**是默认目标：Host 侧只用 `ctx` 提供的服务与 Node 内置模块；Client 侧用浏览器模块表里的 React。这样插件被链接进 profile 后不需要额外安装步骤。
- **类型依赖**放在 `devDependencies`，版本与运行时对齐（`@deepseek-ai/dsh-*` 用 `0.3.0-rc.2`，cordis 用 `4.2.0`，TypeScript 固定 `7.0.2`）。它们不会进入运行时产物。
- **场景门禁**：`build` 先跑 `check-targets` 校验 `dsh.targets`、locale 前缀和 README 场景，再跑 `catalog --check`；`CATALOG.md` 由 `catalog` 生成，不要手改。实现都在 `scripts/src/commands/`，统一通过 `node scripts/dev.mjs <command>` 调用。
- **构建**：`src/*.ts` → `lib/*.js` + `lib/*.d.ts`，产物**不入库**。只从根目录调用 `node scripts/dev.mjs` 或根脚本（如 `node --run build -- plugin notify-web`），不要直接运行插件包内的 Wireit 任务。入口持工作锁、隔离环境并解析工具。Wireit 只管理本地构建、检查、候选包及已分类的快速测试输出；新增输入、资源或跨包依赖时同步更新任务声明。
  - `node scripts/dev.mjs build` 准备全仓输出；仅完整成功后写入源码及 lib 哈希构建记录，`pack --skip-build` 必须匹配该记录。`pack plugin ID` 仅准备所选包，不接受 `--skip-build`。
  - v2 正式清单按范围发布，保留 `published.sha256` 与对应 tgz。同名同版本跨范围也不能交付不同字节。指定 `--manifest` 的固定包验证允许源码和当前指针前进，仍检查清单、包内容与消费前后摘要；禁止用 Wireit 恢复正式发布目录、报告或 profile。`verify-artifacts --check` 需给相同功能范围，只读核验已有证据。
  - `node scripts/dev.mjs build --check` 检查插件类型，允许生成共享库声明；不生成插件 JS bundle，也不写成功构建记录
  - `node scripts/dev.mjs ci --suite <功能>` 运行环境 all → 类型检查 → 准备当前源码批次 → L1–L3 → 源码 L4 → 所选 L5；`--integration` 追加同批 L6。无适用 L5 时显式填写 `--no-l5-reason`，不能与 `--suite` 同用。核验本次证据，失败即停止，汇总在 `.tmp/ci/last-report.json`。每平台环境套件一次，ART-04-real 与 ART-06 同跑时共享准备、分别断言。需要 workspace 开发 DSH、pnpm、浏览器及冻结安装所需网络，不接受 `--dsh-cli` / `DSH_CLI` 重定向，不提交、推送或上传产物。
  - `node scripts/dev.mjs test-env --suite fast` 独立验证 CFG/TOOL/DEV/ISO/ART/TGT；当前共 28 项，不要求本机配置、真实 DSH 或插件 build。`--suite real` 自动解析 pnpm，验证冻结安装、真实开发/测试生命周期、固定产物与独立外部 profile 安装；当前共 14 项（ART-04-real/06 需要已准备好的测试浏览器）。`all` 共 42 项；`--only ID,ID` 定向选择已实现用例。报告在 `.tmp/environment-tests/`，不代替未执行的平台或桌面验收。
  - macOS/Linux 的 TGT-04/TGT-05-real/TGT-06-real 共用 `.local/environment-tests/host` 中的独立测试 DSH，并持有组级使用锁；输入指纹（含实际 pnpm 安装配置及 hook 文件）、宿主文件与版本检查通过时跨次复用，不按天数失效。安装先在本次 run 的唯一目录完成，再经独立复制和摘要校验发布，防止旧安装进程按原目录延迟写入共享宿主；无法确认所拥有进程组停止时保锁并失败。Windows 尚无同等进程树控制，保持逐用例独立宿主，报告 `isolated`，不宣称共享通过。各用例 home/profile 仍独立，成功清理 fixture 不删除共享宿主。TOOL-04 保持独立冷安装；不自动扫描或回收历史现场。遗留锁须核实持有者及子进程后处理，不按 PID 自动抢占。
  - 历史临时数据清理：根 postinstall 自动注册原生 pre-push（手动修复 `node scripts/git-hooks.mjs setup`），普通 git push 在推送前尝试清理，失败/dry-run 也可能已清理；无专用 push 包装器。hook 使用已准备的编译输出，不运行 tsc；缺输出/Node 或清理失败只提示，不阻断本次推送，不覆盖其他安全 hook 的拒绝。注册保留 core.hooksPath 与其他 hook；linked worktree 按发起工作树清理。`test-env-clean`/`--dry-run` 预览，`test-env-clean --apply` 主动执行。测试与清理共用 `.tmp/test-work.lock`，测试占用时清理跳过，清理占用时测试等待，异常锁不按 PID 抢占。成功剩余数据可清理，普通失败保留 7 天，keep/中断/未确认退出/旧格式跳过；报告日志、清单、固定产物、共享宿主与系统 store 不删。--no-verify 或禁用 hook 会跳过自动清理；不在测试前后扫历史，不自动清理旧目录。
  - L4/L5/L6 的编排、断言、插件探针和一次性 DSH 生命周期在 `test/src/`，`scripts/src/commands/{l4,l5,l6,ci,verify-artifacts}.ts` 只适配调用。单包验收、固定包验证、指定清单的 L4 与独立 L5 按需编译到 `test/.tmp-accept-*`；全仓与 CI 执行器仍用 `test/.runtime/`。L5 仅为选中且需要编译的浏览器入口创建 `test/.tmp-browser-*`，fast 不编译浏览器。临时编译目录在任务退出时清理，不受 `--keep` 影响。
  - L4/L5 共用一次性 DSH 生命周期，包管理配置及缓存/store/状态沿用系统；成功清理本次 home/shim/workspace，保留报告与日志，失败或 `--keep` 保留现场。显式 `l4 --home` 也遵守该规则。可处理中断关闭自己的进程树及已知端口；缺证据、skip、清理/报告写入失败不得报通过。详见 [v2 协议](docs/configuration-v2.md)。
  - `node scripts/dev.mjs test` 先准备构建，再编译并运行 L1–L3；`l4` 使用 workspace 普通 Node 版 DSH。仅本地 `compaction-count` 已分类的投影测试组可复用成功证据，CI 和真实验收不读取历史通过替代本次实测。
  - 可用根脚本 `node --run test:plugin -- notify-web`、`node --run test:repo`、`node --run test:integration`。受限 DSH 沙箱内避免 `pnpm run`；不承诺受限模式能执行 Wireit 子进程。
  - 脚本层自身也会先被编译到 `scripts/.build/`（不入库）；`scripts/dev.mjs` / `scripts/install.mjs` 为薄入口，`scripts/launch.mjs` 共享编译启动逻辑
- **workspace 共享库**：`plugins/common/*` 下的私有包（如 `@mbda9091/notify-core`、`@mbda9091/notify-host`）不是插件，没有 `dsh.bundle`/`dsh.targets`，不进 CATALOG。通过根 `devDependencies` 或 workspace 链接在构建期引用，在 Wireit 任务中显式声明用到的共享库构建依赖。**不要**把它们写成插件的 `dependencies`（link 安装不会装，tarball 会要求分发）。
- **`build.json` 与 esbuild**：需要 import 共享库或多文件的插件，在包根放 `build.json` 声明 `host`/`client` 入口；声明了 `host` 时 Host 的 `tsc` 只产出声明，否则仍由 `tsc` 生成 Host JS，Client 的独立 tsconfig 仅检查类型；`build` 用平台自带的 esbuild 可执行文件（`spawnSync` + `stdio: 'inherit'`）生成 `lib/index.js`（ESM）和 `lib/client.js`（IIFE）。esbuild 不做类型检查；`--check` 检查 Host tsconfig 及存在的 Client tsconfig。原生 esbuild 的 JS wrapper 会启动管道式子进程，在 DSH 沙箱里会 `EPERM`，所以直接调用 `@esbuild/<platform>/esbuild(.exe)`。
- **共享库必须被内联**：`@mbda9091/notify-core`、`@mbda9091/notify-host` 这类构建期库由 esbuild bundle 进插件产物，profile 不需要安装；`files` 里不要列它们，也不要让运行时 `import '@mbda9091/notify-*'` 残留。
- **脚本层约定**（`scripts/src/`）：
  - 业务逻辑只写 TypeScript，入口 mjs 只负责启动，launch.mjs 只负责编译和加载；不要引入 `tsx`/`ts-node`。
  - 子进程必须 `stdio: 'inherit'`：DSH 沙箱会拒绝管道式子进程 stdio（`EPERM`）；需要捕获输出时写临时文件再读，不要用 pipe。
  - 不要在 `scripts/` 下建 `lib/` 目录：`.gitignore` 的 `lib/` 规则会把它连同源码一起忽略；共享代码放 `scripts/src/core/`。
  - 发现插件必须走 `dsh.bundle` 清单判断，不能只看"目录有 `tsconfig.json`"，否则 `scripts/` 自己会被当成插件编译。
  - 测试源码在 `test/src/common/` 和 `test/src/plugins/<id>/`，先按归属再按层级；共用 harness 在 common/harness，L4 探针和 L5 浏览器脚本在插件 l4/l5，独立验收在 acceptance。全仓 L1–L3 由 `test/tsconfig.json` 编译到 `test/.build`，环境套件到 `.build-env`，彼此不清空输出。导入插件包入口的测试需要对应 `lib/`，由命令按需准备。不要手改生成目录。
  - 仓库 `.ps1` 兼容入口已移除；所有业务与参数解析都在 TypeScript。不要新增 shell 转发层或另一套工具定位。
- **新增插件**：复制一个现有插件的 `tsconfig.json`、`package.json` 的 `scripts`/`devDependencies` 起步；写好 `dsh.targets` 后运行 `node scripts/dev.mjs catalog` 更新 `CATALOG.md`；`build` 按 `dsh.bundle` 清单发现插件（不只看 `tsconfig.json`），新目录只要声明了 bundle 就会被构建。
- **确需运行时依赖时**：优先打包进 `lib/`；否则要保证依赖能从插件真实路径解析（解析基准受 Node 符号链接选项影响，必须在实际链接安装和 tarball 环境中验证，不能假定总从仓库或 profile 解析）。
- **安装**：只有 `devDependencies` 变化时才需要 `pnpm install`。DSH 沙箱会拒绝 pnpm 替换/清理包目录（`EPERM`），这一步需要一次沙箱外批准，或在 DSH 外的普通终端执行。这是沙箱的设计边界，不要为了绕过它去手工删 ACL。
- **不要**提交 `node_modules`、`.pnpm-store`、`lib/`、`dist/`；**不要**手改 `lib/`。
- 跨插件共享代码放 `plugins/common/*` 私有 workspace 库（如 `@mbda9091/notify-core`、`@mbda9091/notify-host`），由 esbuild 在构建期内联进各插件；不要用跨插件的运行时 import。

## 9. Git 约定

- 安全扫描使用 my-py-utils 提供并入库的脚本，要求 **Git 2.54.0 及以上**和 **uv**：根 `postinstall` 自动执行 `.security/setup.sh`，安装工具并通过 Git 原生 `hook.repo-security` 注册 `pre-commit`，无需全局 `repo-security`。配置失败使依赖安装返回失败；手动修复用 `.security/setup.sh`，更新标准脚本可选用 `repo-security setup .`。使用 `--ignore-scripts` 会跳过自动配置；见[安全扫描说明](docs/repo-security.md)。

- 当前输入规则见 [环境输入](docs/configuration-v2.md)。开发与安装分别读取必要参数，不读取旧 JSON/迁移状态，也不创建旧式本机目标配置；外部安装补全插件默认配置的行为见 §4。只有安装读取 DSH_HOME 并要求 --profile；内部始终使用受管数据目录。pnpm/测试浏览器允许明确列出的环境覆盖。旧配置和备份不删除，不提交机器路径或凭据。Node 由调用方选择，DSH_NODE 不参与启动。

- 主分支 `main`，提交保持可读历史。
- 提交信息：`feat(<plugin>): ...`、`fix(<plugin>): ...`、`docs: ...`、`chore: ...`；一个插件的完整改动尽量放在一个提交里。
- 提交前：`git status` 确认没有 `node_modules/`、临时文件、凭据；`.credentials.yaml` 之类永远不要入库。
- 不提交 `lib/`、`dist/`（除非该插件明确以产物交付并在 README 说明）。

### 9.1 插件版本管理（必须）

- **只要修改插件功能代码，就必须提升该插件 `package.json` 的 `version`，并与功能改动一起提交。影响范围只决定升哪一位，不决定是否升版。** 即使只修一处缺陷、做内部重构或适配宿主 API，且用户可见行为不变，也至少升 PATCH。
- 每个插件独立判断影响范围，未受影响的插件不跟随升版。对外打包、安装前必须完成升版，不得用同一包名、同一版本交付不同的插件内容。
- 升版范围包括 Host/Client 源码、配置与默认值、bundle patch、locale、图标、包元数据、随包 README 等交付内容。共享库、依赖或构建逻辑变动若改变插件交付内容，也必须升级所有受影响的插件；仅修改仓库级文档、测试或不影响交付内容的开发工具时不要求插件升版。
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
- [ ] `node scripts/dev.mjs build --check` 通过；JSON 可解析
- [ ] `node scripts/dev.mjs test` 通过（L1/L2 契约会检查本插件的 `lib` 入口、`files`、locale 前缀）
- [ ] `node scripts/dev.mjs build` 已重建 `lib/`（产物不入库，但装 / 打包前必须最新）
- [ ] 需要共享库/多文件 Client 的插件已声明 `build.json`，`lib/client.js` 由 esbuild 产出且不含运行时 `@mbda9091/*` import
- [ ] 安装后行 `enabled`、无 `error`，能力实际可用
- [ ] README 写清用途、**适用场景**、配置、安装、限制
- [ ] `node scripts/dev.mjs catalog` 已生成 `CATALOG.md`（`build --check` 会校验）
- [ ] `git status` 干净，提交信息符合约定

## 12. 方案与迭代文档

- 新增方案和迭代记录遵循 [方案与迭代记录模板](docs/plan-template.md)：结论摘要 → 范围 → 现状 → 具体方案 → 里程碑 → 决策记录 → 风险与开放问题 → 验收状态 → 实施结果与修正 → 当前未完成事项与下一步。按规模简写，具体方案可拆成多个专题章节。
- 同一轮次内的实施与修正回写原方案；新的建设、调整或删除另建完整轮次文档，链接只供追溯。每份文档独立记录使命、范围、实现 commit、验收基线和当轮结果，不依赖后续文档补全。避免仅为套模板重排历史章节或破坏链接。
- 前部方案与状态在本文轮次内保持一致；历史完成不因后续功能调整或删除而撤销。核验当前代码先查目标分支已包含的后续 commit，排除主动变更后才能判定缺损，不据旧方案自动恢复功能。事实更正注明依据与日期。
- 用户明确废弃时标记“已废弃”，记录日期、原因与决定来源，保留原完成范围；剩余事项关闭为“不再实施”，不记为验收通过。已废弃方案可归档，不自动卸载用户环境或删除数据。
- 分开记录已决定、已实现和已验收。完成结论须关联版本、环境、日期与证据，明确未执行、失败、受阻、跳过及覆盖边界，不能用历史或局部通过代替当前完整验收。
