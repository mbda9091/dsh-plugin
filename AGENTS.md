# AGENTS.md

开发测试入口为 `node scripts/dev.mjs`，外部安装/查看入口为 `node scripts/install.mjs install|status --profile NAME`，无参数显示各自帮助。install 从当前 Node 环境解析外部 DSH，home 为显式参数 / DSH_HOME / ~/.dsh，profile 必填、固定 Web、platform 默认当前系统。保留缓存复用和必要时构建打包；目标 DSH 精确匹配根声明。日常启动及旧 @local 包由用户自行管理。


本文件是本仓库的工作约定，供在本仓库中工作的 agent 与开发者阅读。**所有自定义 DeepSeek Harness (dsh) 插件都在这里实现，每个活跃插件单独放在 `plugins/<插件 id>/`。**

> 概念与机制（bundle / patch / profile 的定义、安装与配置流程）见 [docs/dsh-concepts.md](docs/dsh-concepts.md)。本文件只讲规则，那份文档解释"为什么"。

> 内部开发/测试使用 workspace DSH 和受管 home，不读取日常目标；安装独立解析用户环境。不再读取 local.json，不要求 config init/target bind；旧 bootstrap、stable-install 和配置维护命令仅提示迁移。字段和命令见 [环境输入](docs/configuration-v2.md)。固定 tarball 验收保留在内部 pack/verify-artifacts/L4/L5。

## 1. 仓库定位

- 本仓库是 **dsh 自定义插件仓库**，不是 dsh 本体，也不是 dsh 的 fork。
- 每个插件是一个独立的 npm 包 + Cordis bundle，可以单独安装到 dsh profile、单独启停、单独删除。
- 插件通过 **bundle patch** 把 loader 行插入 profile，通过 **Host 插件入口** 注册工具/服务/事件钩子，通过 **Client 模块** 往 Web UI 的 slot 里渲染界面。
- 仓库只保存插件源码与文档；不保存 `node_modules`、`lib/`、`dist/`，不打包含 dsh 本体的产物。

## 2. 运行环境（运行时解析）

| 项 | 值 |
|---|---|
| dsh 版本 | `0.2.2-rc.5` |
| profile | 开发固定 `web`；测试一次性 `web`；外部安装必须显式填写 profile，其他字段按规则解析 |
| profile 目录 | 由对应上下文的 home/profile 组合，不继承日常 `DSH_PROFILE_DIR` |
| `DSH_HOME` | 开发 `.local/dsh-dev/home`；测试 `.tmp`；外部目标解析出的 home |
| Web GUI | `$env:DSH_WEB_URL` 或启动器打印的地址；带认证信息的地址不入库 |
| 工具链 | Node 24；仓库命令不依赖 PowerShell 7，Windows/macOS/Linux 共用 Node CLI |
| 本仓库 | 从脚本位置解析；文档中的 `<repo>` 表示本机仓库绝对路径 |

**这些值属于不同用途**：从命令上下文统一解析和向下传递，不在内部函数里重新从环境猜测。日常 DSH/profile/Web 变量从开发/测试子进程清理；父环境不变。包管理器沿用系统 registry、代理、证书及 npm/pnpm 配置、缓存、store、状态，不为日常开发/验收建立独立包管理环境；已有安装也不读取旧 store 关联来覆盖系统配置，不提供旧 store 兼容或迁移。DSH home/profile、会话与插件依赖关系仍分开；测试清理不得删除共享包管理数据。

本机可能同时存在普通 Node 和 Electron 版 `dsh`。**Web 必须用普通 Node 版**。开发 Web 与 L4/L5 只取 workspace 精确声明的开发 DSH；依赖缺失时停止并提示冻结安装。外部安装 `--dsh-cli` / `--home` 可覆盖环境解析值；只要求 --profile，固定 Web；`DSH_CLI` 不覆盖选择。Web、安装及 L4/L5 都用临时 PATH shim 保证 DSH 内部 pnpm 使用选定脚本与当前 Node。

日常启动入口已移除；安装及配置加载见 [指定 profile 安装](docs/profile-install.md)。开发仍使用 `dev-web`，测试仍使用独立临时 home/profile。

先准备普通 Node 24、`packageManager` 指定的 pnpm 11.28.5，再运行 `pnpm install --frozen-lockfile`。编译器、pnpm 和开发 DSH 的 Node 入口统一使用 `process.execPath`；pnpm 脚本必须属于对应版本包的 `bin/pnpm.cjs`，不自动下载或扫描私有 runtime。需要 pnpm 的命令自动发现 npm/Corepack 安装；Corepack 通过离线 exec 返回实际入口，无需手填绝对路径。`--pnpm-script` 或 `DSH_PNPM` 仅作可选覆盖。以下命令假定 Node 在 PATH 中；否则使用已安装 Node 的绝对路径调用 dev.mjs/install.mjs，不能依赖已移除的 `.ps1` 或 `DSH_NODE` 自动定位：

```powershell
# 冻结安装依赖后即可构建，无需本机配置初始化
node scripts/dev.mjs build
node scripts/dev.mjs build --check

# 不在 PATH 时显式选择已安装的普通 Node 24
$node = '<Node24安装目录>\node.exe'
& $node --version

# dsh CLI（管理插件；desktop 的合成配置不能用 --dump-config 读取，
# 它由 Electron 独占管理 —— 要看合成的行树，用 dsh --profile web --dump-config）
$dsh = Join-Path $env:LOCALAPPDATA 'Programs\DeepSeek Harness\resources\runtime\cli\bin\dsh.cmd'
& $dsh plugin --profile desktop list
```

> dsh 的包、技能、模板都打包在 `%LOCALAPPDATA%\Programs\DeepSeek Harness\resources\app.asar` 内。普通 shell 命令（`ls`、`cat`、`node`、pnpm）读不到 asar 里的文件；需要查文档时，用 dsh 自带的 `cordis-plugin-development` / `cordis-composition-reference` 技能，或运行时给出的实现路径。

## 3. 目录约定

```text
dsh-plugin/
├── AGENTS.md / README.md / CONTEXT.md / CATALOG.md
├── package.json / pnpm-workspace.yaml / pnpm-lock.yaml
├── plugins/                         # 活跃插件；一个目录一个独立 bundle
│   ├── common/                      # 私有共享库，非插件；含 notify-core、notify-host
│   ├── notify-web/                  # package.json、src/、locale/、patch、README
│   └── role-agent/
├── archive-plugins/                 # 停更插件及专属历史测试，不参与 workspace/构建/安装
│   ├── app-restart/
│   └── desktop-notify/
├── scripts/                         # dev.mjs / install.mjs / git-hooks.mjs 薄入口
│   ├── src/                         # commands/ 命令；core/ 公共能力
│   └── config/                      # 历史 schema/fixture，运行不读取 local.json
├── profiles/web/                    # 受管开发 Web patch 模板
├── test/
│   ├── src/runner/                  # L4/L5/L6、CI 与固定包测试编排
│   ├── src/common/                  # l1、l2、l3、l4、environment、harness
│   ├── src/plugins/notify-web/      # l1、l3、l4、l5
│   ├── src/plugins/codex-login/     # l3、l4、l5
│   ├── src/plugins/role-agent/      # l3、l4、acceptance
│   ├── contracts/                   # 固定包证据的受信覆盖策略
│   └── fixtures/                    # common/、plugins/role-agent/contract
└── docs/                            # 使用指南与方案；docs/archive 为文档归档
```


规则：

1. **`plugins/` 的直接子目录（common 除外）即活跃插件**，目录名用 `kebab-case`。目录名、包名后缀、loader 行 `id` 三者保持一致，例如目录 `plugins/todo-badge` ↔ 包名 `@mbda9091/todo-badge` ↔ 行 `id: todo-badge`。
2. 仓库根目录只放仓库级文件（`AGENTS.md`、`.gitignore`、`.gitattributes`、workspace 配置、`scripts/`）、`plugins/common/` 下的非插件共享库、`archive-plugins/` 下的停更快照和 `plugins/` 下的活跃插件目录。归档插件移入 `archive-plugins/<插件 id>/`，专属测试一并移出 `test/src/`；不参与 workspace、构建、CATALOG、测试或安装打包，不再跟随宿主升级。
3. **插件必须自包含**：不能从自己目录之外相对导入（安装时插件目录会被单独链接/复制到 profile，跨目录导入会失效）。需要共用代码时，把它复制/内联进各插件，或后续单独引入共享包方案（见 §8）。
4. 删除插件 = 删除目录，并在插件管理器里移除对应 bundle；profile 里的依赖记录由插件管理器负责回收，别手工改。
5. **仓库只存源码**：`lib/`（`tsc` 产物）和 `dist/`（`pnpm pack` 产物）都不入库，由 `node scripts/dev.mjs build`、`node scripts/dev.mjs pack` 生成。出问题按 构建 → 打包 → 安装 的顺序定位，不要用"提交产物"来保留上一次能跑的状态。

## 4. 插件形态

按需要的扩展点选择最小形态：

| 形态 | 需要的文件 | 用途 |
|---|---|---|
| Host-only | `src/index.ts` + patch | 注册工具（`ctx.tools`）、服务、事件钩子、系统提示片段、session projection |
| Configuration-only | 仅 patch | 连接 MCP、`insert` 新行（**不能覆盖 profile 配置**，见下） |
| UI 插件 | `src/index.ts` + `client.js` 或 `src/client.ts` + `dsh.client` | 在 Web UI 的 slot 里渲染页面/面板/装饰 |

所有形态都是 bundle：`package.json` 里声明 `dsh.bundle.patch`，安装时由插件管理器把它加入 profile 的 bundle 列表。

**禁用：用 configuration-only bundle 承载 profile 配置。**

原因：dsh 的 patch 层序是 **bundle 层 → profile 层 → home 层 → `--patch`**，profile 的 `cordis.patch.yml` **永远晚于所有 bundle**。所以 bundle 里的同 id 配置只有两种结局：被 profile 静默覆盖而失效；或者为了生效而清空 profile，让本机失去覆盖手段。详见 [docs/dsh-concepts.md](docs/dsh-concepts.md) §2.1 与 §4.4。

本机配置直接写在 profile 的 `cordis.patch.yml`，改动前备份为同目录的 `cordis.patch.yml.bak`。纯配置 bundle 只允许用于 `insert` 新行（如接 MCP）等不与 profile 冲突的场景。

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
- 安装过滤与运行时守卫已落地；UI 徽章/页面属于阶段 3，当前不做。两者都必须读取 `dsh.targets`，不得另写一份环境判断。语义见 [docs/plugin-targets.md](docs/plugin-targets.md)。

## 5. 文件模板

### 5.1 `package.json`（Host-only，TS）

```json
{
  "name": "@mbda9091/my-plugin",
  "version": "1.0.0",
  "private": true,
  "type": "module",
  "description": "一句话说明这个插件做什么",
  "exports": {
    ".": { "types": "./lib/index.d.ts", "default": "./lib/index.js" },
    "./locale/*.json": "./locale/*.json",
    "./icon": "./icon.svg"
  },
  "files": [
    "lib/**/*.js", "lib/**/*.js.map", "lib/**/*.d.ts", "lib/**/*.d.ts.map",
    "cordis.patch.yml", "locale/*.json", "icon.svg", "README.md"
  ],
  "scripts": {
    "build": "tsc -p tsconfig.json",
    "check": "tsc -p tsconfig.json --noEmit"
  },
  "devDependencies": {
    "@deepseek-ai/cordis": "4.1.0",
    "@deepseek-ai/dsh-agent": "0.2.2-rc.5",
    "@deepseek-ai/dsh-session": "0.2.2-rc.5",
    "@types/node": "^24.0.0",
    "typescript": "7.0.2"
  },
  "dsh": {
    "bundle": { "patch": "./cordis.patch.yml" },
    "targets": {
      "surfaces": ["desktop"],
      "platforms": ["windows"]
    }
  }
}
```

UI 插件在此基础上增加：

```json
{
  "exports": {
    ".": { "types": "./lib/index.d.ts", "default": "./lib/index.js" },
    "./client": "./client.js",
    "./locale/*.json": "./locale/*.json",
    "./icon": "./icon.svg"
  },
  "files": [
    "lib/**/*.js", "lib/**/*.js.map", "lib/**/*.d.ts", "lib/**/*.d.ts.map",
    "client.js", "cordis.patch.yml", "locale/*.json", "icon.svg", "README.md"
  ],
  "dsh": {
    "bundle": { "patch": "./cordis.patch.yml" },
    "targets": {
      "surfaces": ["desktop", "web"],
      "platforms": ["linux", "mac", "windows"]
    },
    "client": {
      "platform": "web",
      "immediately": true,
      "inject": ["@deepseek-ai/dsh-client-ui-conversation"]
    }
  }
}
```

要点：

- `private: true`：这些包不发布到 registry。
- `dsh.targets` 必填，示例是桌面 Windows；通用插件写 `["desktop","web"]` / `["linux","mac","windows"]`（UI 模板示例就是通用，locale 前缀按实际值写）。字段语义见 §4.1 与 [docs/plugin-targets.md](docs/plugin-targets.md)。
- `exports.types` 指向编译产物，`default` 指向 `lib/index.js`；loader 只加载 `lib`，**不要**把入口指回 `src/`。
- `files` 必须覆盖**所有运行时文件**；新增模块或资源时同步更新（本地目录安装是链接，不受 `files` 过滤，但打包/发布时会用到）。
- devDependencies 里的 DSH 类型包必须**与运行时版本一致**（当前 `0.2.2-rc.5`）；升级 dsh 后同步升级，否则类型和运行时漂移。
- `dsh.client.inject` 只用于决定 Client 模块的激活顺序，不是依赖声明。
- 运行时依赖保持零：类型包只放在 `devDependencies`，编译时擦除。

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
import type { Session } from '@deepseek-ai/dsh-session'
// 只为了激活类型增强：给 Context 加上 ctx.agents，给 SessionEventMap 加上 approval/*
import type {} from '@deepseek-ai/dsh-agent'
import type {} from '@deepseek-ai/dsh-user-approval'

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

### 5.4 `client.js`（Web UI 入口）

浏览器侧由 `window.__ModuleLoader__` 直接加载一个 classic script，入口文件最终必须是 `client.js`（或 `lib/client.js`）。当前有三条路径：

- **需要 React/JSX 的 UI 插件**：暂时手写 `client.js` 并入库；Host 侧的 `tsc` 不参与它。等第一个这类插件出现时，再引入 esbuild 把 `src/client.tsx` 构建成 `client.js`（届时 `client.js` 变成构建产物、不入库）。
- **纯逻辑、无 JSX、无 import/export 的 Client 模块**：可以写 `src/client.ts`，由插件的 `tsc` 直接产出 `lib/client.js`。这种文件必须是一个 script，而不是 ES module：
  - `tsconfig.json` 里设置 `"moduleDetection": "legacy"`，并在 `lib` 中加入 `"DOM"`；
  - `src/client.ts` 内**不要写** `import`/`export`（否则 `tsc` 会产出 ESM，浏览器加载失败）；
  - `package.json` 的 `./client` 指向 `./lib/client.js`，`files` 用 `lib/**` 覆盖，不单独列根目录 `client.js`。
- **需要 import 共享库/多文件的 Client**（`notify-web` 使用）：写 `src/client/index.ts`，在 `build.json` 里声明 `"client": { "entry": "src/client/index.ts", "format": "iife" }`；`tsc` 只做类型检查，esbuild 把它和 `@mbda9091/notify-core` / `@mbda9091/notify-host` 一起打成 `lib/client.js`。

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

首选：Web UI 左侧 **Plugins（插件）** 页面，安装时填**插件目录的绝对路径**（如 `<repo>\plugins\my-plugin`）。插件管理器会：

1. 用 pnpm 把该目录作为依赖装进 profile；
2. 读取 `package.json` 的 `dsh.bundle.patch` 并把它加入 profile 的 bundle 列表；
3. 应用 patch，插入插件行。

在启用了 `plugin_manager` 工具的预设下，也可以让 agent 调 `install_bundle`，`target` 传绝对包目录。

备选（桌面版必须先**完全退出**，否则 profile 的 `package.json` 被占用）：

```powershell
& $dsh plugin --profile desktop add (Join-Path $PWD 'plugins/my-plugin')
```

这条命令是 pnpm 的透传：安装完成后，`dsh-plugin-manager` 会把新安装且声明了 `dsh.bundle` 的依赖自动加入 profile 的 bundle 列表；没有 `dsh.bundle` 的包只会作为普通依赖安装并给出警告。

**禁止**：

- 手工编辑 profile 的 `package.json` / `cordis.patch.yml`（管理器会覆盖你的改动，且容易和 bundle 层冲突）；
- 在 `$DSH_HOME` 下创建包；
- 在 profile 目录里直接跑 pnpm。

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

1. `node scripts/dev.mjs build --check` 通过（会先跑 `check-targets` 和 `catalog --check`，再 `tsc --noEmit`，含真实 DSH 类型）。
2. `node scripts/dev.mjs build` 重新生成 `lib/`，且 `lib/` 由当前 `src/` 生成（产物不入库，但安装 / 打包前必须是最新的）。
3. `package.json`、`locale/*.json` 能解析（JSON 不允许注释和尾逗号）。
4. 安装结果里 `application: applied`、`warnings` 为空；行状态 `enabled`，没有 `overridden` / `failed`。
5. 实际触发一次插件能力（调用工具、看 UI 渲染），而不是只看安装成功。
6. UI 改动：确认控制台没有 `slot entry crashed`，浅色/深色主题都正常。
7. 视觉验证受限时（没有浏览器控制），只报告"已注册、未做视觉验证"，不要声称"看起来正常"。
8. 场景过滤：开发上下文固定 Web，`dev-install --dry-run` 应跳过仅桌面插件；`node scripts/install.mjs status --profile <名称>` 显示 `skip`。开发 Web 使用 workspace 普通 Node DSH（需 M2/M3 准备），不匹配的 guard 应让该行 `failed` 而不是静默无操作。surface 判定读 `profileContext.startedBundles`，不要用 `webServer`（`apply` 时未就绪）；详见 [docs/plugin-targets.md](docs/plugin-targets.md) §5。
9. 测试：`node scripts/dev.mjs test`（L1–L3，先构建再 `tsc -p test/tsconfig.json` + `node --test`）通过；改动安装/加载/Web 服务时再跑 `node scripts/dev.mjs l4`（一次性 profile + 真实 `dsh web`，默认清理临时目录，`--keep` 保留日志）。
10. 固定 tarball 验收对 Host-only 包必须执行已登记的能力契约；缺适配器、空实现或缺能力证据不能标 passed。Web Host-only 的 role-agent 已登记 role-agent-v1 作用域／工具执行契约，合成协议证据不等于真实语义／成长效果通过；未知 Host-only 包仍拒绝验收，桌面仍待验。Web/Client 改动再跑 `node scripts/dev.mjs l5 --suite <功能>`：自动构建并启动一次性 Web profile，用 Playwright 验证独立基线、实际 slot/交互、主题/locale、真实 SSE 通知。默认使用系统 Chrome；CI 用 `DSH_E2E_BROWSER=chromium`。报告、截图和 trace 保存在 `.tmp/l5/`，不自动上传；L4 的 `--home` 仅接受 `.tmp` 内新目录。可用功能用 `l5 --list` 查询；不提供 --all。详情见 `test/README.md` 与 `docs/testing-plan.md` §19。

**排障顺序**：先看 `build`（类型 / 编译错误），再看 `pack`（`pnpm pack --dry-run` 对比 `exports` 与包内容），最后看 `install` 之后 profile 里的加载结果。三段互相隔离，定位到哪段就修哪段，不要靠提交构建产物来保留上一次能跑的状态。

### 7.4 内部开发测试与外部安装

```sh
node scripts/dev.mjs dev-install
node scripts/dev.mjs dev-web --no-open
node scripts/dev.mjs ci --suite notify-web --integration
node scripts/dev.mjs l6 --test-browser chromium
node scripts/dev.mjs pack
node scripts/dev.mjs verify-artifacts --manifest dist/batches/<批次>/manifest.json --suite <功能>
node scripts/install.mjs install --profile my-web --dry-run
node scripts/install.mjs install --profile my-web
node scripts/install.mjs status --profile my-web
```

内部 link 仅进入受管开发 home；测试在一次性 profile 验证 tarball。外部 install 要求已有 profile，先检查宿主版本/路径/兼容性，再按缓存决定复用、构建或打包，不自动启动完整功能验收。profile 必填；--dsh-cli/--home/--platform 可覆盖解析结果，固定 Web，无 --surface/--target。

安装使用 add/update 覆盖，不通过 remove 删除 link 依赖；Windows pnpm 可能沿链接删除源码。文件、加载和能力结果分别报告；替换已加载包仍需用户重启。安装不自动回滚或重启。

## 8. 依赖与构建

- **外部固定来源**：`install --archive-root <外部绝对目录>` 先归档原清单、所选固定包，再由外部副本 add/update；保留 install 完整性和兼容性检查并核对 lockfile 和安装字节。逐包报告同步到归档父目录 `receipts`。仍被 profile 引用的归档不得随仓库清理删除。详见 [日常隔离方案](docs/archive/daily-environment-isolation-plan.md)。

- **运行时零依赖**是默认目标：Host 侧只用 `ctx` 提供的服务与 Node 内置模块；Client 侧用浏览器模块表里的 React。这样插件被链接进 profile 后不需要额外安装步骤。
- **类型依赖**放在 `devDependencies`，版本与运行时对齐（`@deepseek-ai/dsh-*` 用 `0.2.2-rc.5`，cordis 用 `4.1.0`，TypeScript 固定 `7.0.2`）。它们不会进入运行时产物。
- **场景门禁**：`build` 先跑 `check-targets` 校验 `dsh.targets`、locale 前缀和 README 场景，再跑 `catalog --check`；`CATALOG.md` 由 `catalog` 生成，不要手改。实现都在 `scripts/src/commands/`，统一通过 `node scripts/dev.mjs <command>` 调用。
- **构建**：`src/*.ts` → `lib/*.js` + `lib/*.d.ts`，产物**不入库**（`.gitignore` 忽略 `lib/`）。链接安装和打包都不会替你编译，所以 `dev-install` / `pack` 都会先构建，缺产物时直接报错。构建命令：
  - `node scripts/dev.mjs build` 重新构建；仅完整成功后写入源码及 lib 哈希构建记录，`pack --skip-build` 必须匹配该记录
  - `node scripts/dev.mjs build --check` 只做类型检查
  - `node scripts/dev.mjs ci --suite <功能>` 运行完整本地检查（独立环境 all → 类型检查 → L1–L3 → L4 → 所选 L5；--integration 追加 L6），失败即停止；无适用 L5 时显式填写 --no-l5-reason；不能与 --suite 同用。汇总在 `.tmp/ci/last-report.json`，引用本次独立报告并校验完整结果。需要 workspace 开发 DSH、已准备 pnpm 和冻结安装所需网络；不接受 `--dsh-cli` / `DSH_CLI` 重定向。该入口不提交、推送或上传产物。
  - `node scripts/dev.mjs test-env --suite fast` 独立验证 CFG/TOOL/DEV/ISO/ART/TGT；当前共 28 项，不要求本机配置、真实 DSH 或插件 build。`--suite real` 自动解析 pnpm，验证冻结安装、真实开发/测试生命周期、固定产物与独立外部 profile 安装；当前共 14 项（ART-04-real/06 需要已准备好的测试浏览器）。`all` 共 42 项；`--only ID,ID` 定向选择已实现用例。报告在 `.tmp/environment-tests/`，不代替未执行的平台或桌面验收。
  - macOS/Linux 的 TGT-04/TGT-05-real/TGT-06-real 共用 `.local/environment-tests/host` 中的独立测试 DSH，并持有组级使用锁；输入指纹（含实际 pnpm 安装配置及 hook 文件）、宿主文件与版本检查通过时跨次复用，不按天数失效。安装先在本次 run 的唯一目录完成，再经独立复制和摘要校验发布，防止旧安装进程按原目录延迟写入共享宿主；无法确认所拥有进程组停止时保锁并失败。Windows 尚无同等进程树控制，保持逐用例独立宿主，报告 `isolated`，不宣称共享通过。各用例 home/profile 仍独立，成功清理 fixture 不删除共享宿主。TOOL-04 保持独立冷安装；不自动扫描或回收历史现场。遗留锁须核实持有者及子进程后处理，不按 PID 自动抢占。
  - 历史临时数据清理：根 postinstall 自动注册原生 pre-push（手动修复 `node scripts/git-hooks.mjs setup`），普通 git push 在推送前尝试清理，失败/dry-run 也可能已清理；无专用 push 包装器。hook 使用已准备的编译输出，不运行 tsc；缺输出/Node 或清理失败只提示，不阻断本次推送，不覆盖其他安全 hook 的拒绝。注册保留 core.hooksPath 与其他 hook；linked worktree 按发起工作树清理。`test-env-clean`/`--dry-run` 预览，`test-env-clean --apply` 主动执行。测试与清理共用 `.tmp/test-work.lock`，测试占用时清理跳过，清理占用时测试等待，异常锁不按 PID 抢占。成功剩余数据可清理，普通失败保留 7 天，keep/中断/未确认退出/旧格式跳过；报告日志、清单、固定产物、共享宿主与系统 store 不删。--no-verify 或禁用 hook 会跳过自动清理；不在测试前后扫历史，不自动清理旧目录。
  - L4/L5/L6 的编排、断言、插件探针和一次性 DSH 生命周期在 `test/src/`，`scripts/src/commands/{l4,l5,l6,ci,verify-artifacts}.ts` 只适配调用。测试命令先编译 `test/tsconfig.runtime.json` 到 `test/.runtime/`；浏览器入口由 L5 的 `test/tsconfig.browser.json` 按需编译到同一输出，fast 环境测试不编译浏览器代码。L4/L5 共用一次性 DSH 生命周期，包管理配置及缓存/store/状态沿用系统；成功只清理本次 home/shim/workspace，保留报告与日志，失败或 `--keep` 保留现场。显式 `l4 --home` 也遵守该规则。可处理中断关闭自己的进程树及已知端口；缺证据、skip、清理/报告写入失败不得报通过。详见 [v2 协议](docs/configuration-v2.md)。
  - `node scripts/dev.mjs test` 先构建，再编译并运行 L1–L3；`node scripts/dev.mjs l4` 跑真实 `dsh web` 的 L4 harness（慢、需要本机 DSH）
  - 普通终端且 `node` 在 PATH 上时，也可以用根 `package.json` 的 `pnpm build` / `pnpm check` / `pnpm catalog` / `pnpm status` / `pnpm test`；**DSH 沙箱内不要用 `pnpm run`**（它会用管道 spawn 子进程，被沙箱拒绝后会卡住），直接用 `node scripts/dev.mjs <cmd>`。
  - 脚本层自身也会先被编译到 `scripts/.build/`（不入库）；`scripts/dev.mjs` / `scripts/install.mjs` 为薄入口，`scripts/launch.mjs` 共享编译启动逻辑，旧 bootstrap 只报迁移说明
- **workspace 共享库**：`plugins/common/*` 下的私有包（如 `@mbda9091/notify-core`、`@mbda9091/notify-host`）不是插件，没有 `dsh.bundle`/`dsh.targets`，不进 CATALOG。`build` 会先按依赖顺序用 `tsc` 构建它们，再构建插件。插件通过根 `devDependencies` 或 workspace 链接在构建期引用它们；**不要**把它们写成插件的 `dependencies`（link 安装不会装，tarball 会要求分发）。
- **`build.json` 与 esbuild**：需要 import 共享库或多文件的插件，在包根放 `build.json` 声明 `host`/`client` 入口；`tsc` 只产出声明和做类型检查，`build` 用平台自带的 esbuild 可执行文件（`spawnSync` + `stdio: 'inherit'`）生成 `lib/index.js`（ESM）和 `lib/client.js`（IIFE）。esbuild 不做类型检查；`--check` 仍跑两个 tsconfig。原生 esbuild 的 JS wrapper 会启动管道式子进程，在 DSH 沙箱里会 `EPERM`，所以直接调用 `@esbuild/<platform>/esbuild(.exe)`。
- **共享库必须被内联**：`@mbda9091/notify-core`、`@mbda9091/notify-host` 这类构建期库由 esbuild bundle 进插件产物，profile 不需要安装；`files` 里不要列它们，也不要让运行时 `import '@mbda9091/notify-*'` 残留。
- **脚本层约定**（`scripts/src/`）：
  - 业务逻辑只写 TypeScript，入口 mjs 只负责启动，launch.mjs 只负责编译和加载；不要引入 `tsx`/`ts-node`。
  - 子进程必须 `stdio: 'inherit'`：DSH 沙箱会拒绝管道式子进程 stdio（`EPERM`）；需要捕获输出时写临时文件再读，不要用 pipe。
  - 不要在 `scripts/` 下建 `lib/` 目录：`.gitignore` 的 `lib/` 规则会把它连同源码一起忽略；共享代码放 `scripts/src/core/`。
  - 发现插件必须走 `dsh.bundle` 清单判断，不能只看"目录有 `tsconfig.json`"，否则 `scripts/` 自己会被当成插件编译。
  - 测试源码在 `test/src/common/` 和 `test/src/plugins/<id>/`，先按归属再按层级；共用 harness 在 common/harness，L4 探针和 L5 浏览器脚本在插件 l4/l5，独立验收在 acceptance。L1–L3 由 `test/tsconfig.json` 编译到 `test/.build`，环境套件到 `.build-env`，测试执行器到独立 `.runtime`，彼此不清空输出；测试 import 插件**已构建**的入口（`@mbda9091/*` → `lib/index.js`），所以要先构建。不要手改 `test/.build/`。
  - 仓库 `.ps1` 兼容入口已移除；所有业务与参数解析都在 TypeScript。不要新增 shell 转发层或另一套工具定位。
- **新增插件**：复制一个现有插件的 `tsconfig.json`、`package.json` 的 `scripts`/`devDependencies` 起步；写好 `dsh.targets` 后运行 `node scripts/dev.mjs catalog` 更新 `CATALOG.md`；`build` 按 `dsh.bundle` 清单发现插件（不只看 `tsconfig.json`），新目录只要声明了 bundle 就会被构建。
- **确需运行时依赖时**：优先打包进 `lib/`；否则要保证依赖能从插件真实路径解析（链接安装可能保留符号链接，裸 `import '@scope/pkg'` 会从 profile 目录解析而找不到）。
- **安装**：只有 `devDependencies` 变化时才需要 `pnpm install`。DSH 沙箱会拒绝 pnpm 替换/清理包目录（`EPERM`），这一步需要一次沙箱外批准，或在 DSH 外的普通终端执行。这是沙箱的设计边界，不要为了绕过它去手工删 ACL。
- **不要**提交 `node_modules`、`.pnpm-store`、`lib/`、`dist/`；**不要**手改 `lib/`。
- 跨插件共享代码放 `plugins/common/*` 私有 workspace 库（如 `@mbda9091/notify-core`、`@mbda9091/notify-host`），由 esbuild 在构建期内联进各插件；不要用跨插件的运行时 import。

## 9. Git 约定

- 安全扫描使用 my-py-utils 提供并入库的脚本，要求 **Git 2.54.0 及以上**和 **uv**：根 `postinstall` 自动执行 `.security/setup.sh`，安装工具并通过 Git 原生 `hook.repo-security` 注册 `pre-commit`，无需全局 `repo-security`。配置失败使依赖安装返回失败；手动修复用 `.security/setup.sh`，更新标准脚本可选用 `repo-security setup .`。使用 `--ignore-scripts` 会跳过自动配置；见[安全扫描说明](docs/repo-security.md)。

- 当前输入规则见 [环境输入](docs/configuration-v2.md)。开发与安装分别读取必要参数，不读取旧 JSON/迁移状态，不自动写配置。只有安装读取 DSH_HOME 并要求 --profile；内部始终使用受管数据目录。pnpm/测试浏览器允许明确列出的环境覆盖。旧配置和备份不删除，不提交机器路径或凭据。Node 由调用方选择，DSH_NODE 不参与启动。

- 主分支 `main`，提交保持可读历史。
- 提交信息：`feat(<plugin>): ...`、`fix(<plugin>): ...`、`docs: ...`、`chore: ...`；一个插件的完整改动尽量放在一个提交里。
- 提交前：`git status` 确认没有 `node_modules/`、临时文件、凭据；`.credentials.yaml` 之类永远不要入库。
- 不提交 `lib/`、`dist/`（除非该插件明确以产物交付并在 README 说明）。

### 9.1 插件版本管理（必须）

- **改动插件必须升级该插件 `package.json` 的 `version`**，与改动一起提交，并在对外打包、安装前完成。每个插件独立升版，未受影响的插件不跟随升版；不得用同一包名、同一版本交付不同的插件内容。
- 升版范围包括 Host/Client 源码、配置与默认值、bundle patch、locale、图标、包元数据、随包 README 等交付内容。共享库、依赖或构建逻辑变动若改变插件交付内容，也必须升级所有受影响的插件；仅修改仓库级文档、测试或不影响交付内容的开发工具时不要求插件升版。
- 版本采用 `主版本.次版本.修订版本`（`MAJOR.MINOR.PATCH`），按对用户的影响决定，不按代码改动行数决定；兼容性覆盖现有配置、工具/API、持久数据及宿主/平台支持。

| 升哪一位 | 适用改动 | 示例 |
| --- | --- | --- |
| 修订版本 PATCH（第三位） | 向后兼容的缺陷/安全修复、性能优化、内部重构，以及不改变功能契约的文案、样式、图标或随包文档修正 | `2.3.3` → `2.3.4` |
| 次版本 MINOR（第二位） | 向后兼容的新功能、新增可选配置、扩展支持的平台或宿主；升版时修订版本归零 | `2.3.3` → `2.4.0` |
| 主版本 MAJOR（第一位） | 不兼容改动，如删除/重命名配置或工具、改变既有行为契约、持久数据需要不兼容迁移、移除平台支持或提高最低宿主要求而使原环境不能运行；升版时次版本与修订版本归零 | `2.3.3` → `3.0.0` |

- **`0.x` 开发阶段约定**：兼容修复升 PATCH（`0.1.0` → `0.1.1`）；新功能或不兼容改动升 MINOR（`0.1.1` → `0.2.0`），其中不兼容改动必须明确说明影响和迁移方法。承诺稳定兼容契约时发布 `1.0.0`，之后严格按上表执行。
- 同一轮尚未交付的完整改动可合并升版一次，包含多种改动时取最高级别；版本一旦已对外交付，后续即使只修正一处也必须使用新版本。不能仅按提交信息中的 `feat`/`fix` 自动判定，破坏兼容的修复仍按不兼容改动处理。
- 升版不能代替内容核验：继续保留打包清单中的源码提交、工作区状态、批次与 SHA-256，用于追溯和完整性检查；本节是开发与审查约定，不代表已有自动升版或 CI 拦截。

## 10. 安全边界

- 插件 Host 代码在 dsh 进程内、以当前用户权限运行，**等同于本机代码**；只安装自己写的或已审阅的插件。
- 不要读取或外传 `~/.dsh/.credentials.yaml`、会话数据、其他用户的文件。
- 测试时不要修改用户已有的 profile 配置、会话或工作区状态；测试后恢复。
- 不要在插件里静默执行 shell 命令、下载并运行远程代码。

## 11. 新插件检查清单

- [ ] plugins 下目录名 = 包名后缀 = loader 行 `id`
- [ ] `package.json` 字段完整，`files` 覆盖所有运行时文件（含 `lib/**`），`dsh.targets` 已声明 `surfaces` / `platforms`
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
