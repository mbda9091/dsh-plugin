# CI 增加 Linux Firefox 兼容性回归

> 2/5 详细方案 · 待实施 · 完成：否 · 更新：2026-12-18（Asia/Shanghai）
>
> 方向依据：采用方案 B，仅在 Linux（Ubuntu）增加 Firefox，macOS 保留 Chromium。
>
> 设计基线：`f18b5823a7a2a1148c6f902276c4bb7959508c6b`。实现提交：无。验收基线：尚未建立。

## 1. 结论与就绪条件

开发以 Chromium 为主，实际使用也有 Firefox。保留两个 Chromium 任务，增加独立的 Ubuntu Firefox 任务。沿用现有差异选测和真实验证入口，Firefox 失败使工作流失败，其他组合继续运行。

接入前核对 Ubuntu 上的 Firefox 运行依赖、公共测试清理情况和远端必需检查名称。此前 macOS Firefox 创建页面崩溃不作为 Linux 接入前提。仅改工作流可能不会选中浏览器测试，**首次验收必须另跑一次手动全仓**，不能凭三个绿色任务认定 Firefox 已执行。

## 2. 范围与目标

| Runner | 浏览器 | 目标 |
|---|---|---|
| `ubuntu-latest` | `chromium` | 保留 Linux Host 与 Chromium 基线 |
| `macos-latest` | `chromium` | 保留 macOS Host 与 Chromium 基线 |
| `ubuntu-latest` | `firefox` | 新增 Linux Firefox 兼容性回归，可与同平台 Chromium 对照 |

不增加 macOS Firefox、WebKit、移动端或原生通知自动化。保留本地开发默认值、插件 `dsh.targets`、安装过滤、打包和报告格式。不新增浏览器声明、执行器、跨任务缓存或共享运行中的 Host。Firefox 使用 Playwright 专用构建，不读取日常浏览器 profile。

## 3. 当前实现与复用依据

- [工作流](../../.github/workflows/tests.yml)现按 OS 展开两个任务，浏览器环境变量和安装命令均固定为 Chromium。保留 `b74783e` 收敛后的统一验证入口和 `f18b582` 的纯 Markdown 自动事件过滤。
- [选测逻辑](../../tool/test/scope.ts)在全仓或真实验证选中带 Client 或浏览器用例的插件时返回 `needsBrowser=true`。[CLI](../../tool/dev-cli.ts)在 `ci --plan` 输出该值；实跑重新计算范围。不能按目录或插件 ID 再写一套判断。
- [命令上下文](../../tool/command-context.ts)已支持 Playwright 管理的 Chromium 和 Firefox。[公共执行器](../../tool/test/harness/browser-results.ts)按 `DSH_E2E_BROWSER` 选择引擎。[codex-login](../../test/plugins/codex-login/real/login.mjs)使用公共入口，[compaction-count](../../test/plugins/compaction-count/real/support.ts)另有浏览器启动分支，[notify-web](../../test/plugins/notify-web/real/web-l5.ts)已有 Firefox 差异处理。存在代码路径不代表当前版本已通过回归。
- [ISO-05](../../test/tool/test/real/isolation.test.ts)直接检查工作流矩阵、环境变量、安装命令和条件，必须与工作流一起更新。

## 4. 调度与失败处理

### 4.1 独立矩阵

拟在现有 `jobs.test` 下显式列出三个组合，避免笛卡尔积误增 macOS Firefox。保留 45 分钟超时、只读权限、完整检出、固定工具链、安全初始化和 `fail-fast: false`。以下为拟议片段，不是当前配置。

```yaml
strategy:
  fail-fast: false
  matrix:
    include:
      - { os: ubuntu-latest, browser: chromium }
      - { os: macos-latest, browser: chromium }
      - { os: ubuntu-latest, browser: firefox }
runs-on: ${{ matrix.os }}
env:
  DSH_E2E_BROWSER: ${{ matrix.browser }}
```

矩阵增加字段可能改变 GitHub 默认检查名称。接入前比对现有分支保护和实际检查名称；如旧名称是必需检查，显式保留两个原名并给 Firefox 唯一名称。工作流失败不等于分支保护已要求该检查；若需调整远端规则，须另获授权，不在本轮自动修改。

### 4.2 入口与分支

```mermaid
flowchart TD
  A[自动事件通过路径过滤或手动触发] --> B[三个组合各自检出并初始化]
  B --> C{手动 all 为 true?}
  C -->|是| D[安装当前组合浏览器] --> E[test all]
  C -->|否| F[解析 BASE 并运行 ci --plan]
  F --> G{needsBrowser}
  G -->|缺失或类型错误| H[任务失败]
  G -->|true| I[安装当前组合浏览器] --> J[ci --base 重新选测]
  G -->|false| K{当前浏览器}
  K -->|chromium| J
  K -->|firefox| L[跳过安装与实跑，不计浏览器通过]
```

| 事件或结果 | Chromium 两个任务 | Ubuntu Firefox |
|---|---|---|
| 仅 Markdown 的主分支推送或 PR | 工作流不触发 | 工作流不触发 |
| 差异预览无需浏览器 | 不装浏览器，执行所选检查 | 只初始化并预览，不装浏览器、不实跑 |
| 差异预览需要浏览器，含自动选中全仓 | 安装 Chromium，执行选测 | 安装 Firefox，执行相同入口和基准的选测 |
| 手动 `all=true` | 不依赖 BASE，安装 Chromium，运行全仓 | 不依赖 BASE，安装 Firefox，运行全仓 |
| 基准无效或预览失败 | 失败 | 失败，不能解释为无需浏览器 |

主分支推送沿用 `before`，PR 使用目标分支 SHA 与检出提交的合并基点，手动差异执行使用输入 `base`。拒绝缺失、全零或不可解析的 SHA。保留完整历史及缺对象时的现有获取逻辑。

### 4.3 输入与执行合同

`matrix.browser` 是 Job 内唯一浏览器选择来源。`DSH_E2E_BROWSER` 同时供 Playwright 安装命令和测试子进程使用，不设置 `CHROME_PATH`，不依赖系统 Chrome。预览输出的 `needsBrowser` 必须先校验为布尔值，再写入步骤输出 `browser`，表达式按字符串比较。手动全仓直接读取布尔输入 `inputs.all`。

以下三个拟议步骤接在现有预览步骤之后：

```yaml
- name: Install matching ${{ matrix.browser }}
  if: inputs.all || steps.plan.outputs.browser == 'true'
  run: node node_modules/playwright-core/cli.js install --with-deps "$DSH_E2E_BROWSER"
- name: Verify selected changes
  if: inputs.all != true && (matrix.browser == 'chromium' || steps.plan.outputs.browser == 'true')
  run: node tool/dev.mjs ci --base "$BASE"
- name: Verify entire repository
  if: inputs.all
  run: node tool/dev.mjs test all
```

```mermaid
sequenceDiagram
  participant CI as 单个矩阵任务
  participant PW as Playwright
  participant T as 现有验证入口
  participant H as 临时 DSH Host
  participant B as 目标浏览器
  CI->>PW: 安装矩阵指定的浏览器
  CI->>T: 传递相同浏览器环境，执行选测或全仓
  T->>T: 解析范围，运行前置检查并准备固定包
  T->>H: 启动一次性 Web profile
  T->>B: 通过对应引擎执行浏览器用例
  B->>H: 访问页面并交互
  B-->>T: 断言与诊断
  T->>T: 清理自有资源，写入 v3 报告
  T-->>CI: 返回退出状态
```

每个任务独立准备工作区、固定包、临时 Host 和报告，不共享验收结果。Firefox 有浏览器需求时会重复部分构建、单测和 Host 验证；无浏览器需求时仍消耗 Ubuntu 初始化与预览时间。先记录实际耗时和排队情况，不为消除重复引入新的预选任务或拆分执行器。

### 4.4 失败、适用性与回退

- 初始化、下载、启动、页面崩溃、断言、超时、清理或报告失败均按原退出状态失败。不设置 `continue-on-error`，不回退 Chromium，不用重试覆盖首次失败。其他矩阵任务继续执行。
- 区分插件行为缺陷、测试依赖 Chromium 专属接口、浏览器客观能力限制。发现缺陷先定位归属，不以放宽断言、整组跳过或新增插件白名单绕过；涉及插件交付或公共框架的额外修改先确认范围。
- `notify-web` 的常规通知、导航和多标签页断言仍需执行。Firefox headless 无法构造原生页面可见但窗口失焦状态，现有焦点子场景保留 `not-executed` 及原因，由完整 Chromium 新 headless 验证。Firefox 任务成功不能写成这些子场景通过。系统原生弹窗和点击聚焦仍属[人工专项](../../test/plugins/notify-web/acceptance/README.md)。
- 保留原有脱敏策略，不上传原始日志、截图或 trace。若必须撤销接入，成组回退工作流、契约断言和指南，恢复双 Chromium，不改插件或用户环境。

## 5. 技术改造对比

| 责任位置 | 基线 | 拟议变化 |
|---|---|---|
| [工作流](../../.github/workflows/tests.yml) | OS 决定 Runner，安装与执行固定为 Chromium | 显式三组合；同源设置安装与执行引擎；仅 Firefox 在无浏览器需求时跳过实跑 |
| [ISO-05](../../test/tool/test/real/isolation.test.ts) | 校验双 OS、固定 Chromium 和原差异条件 | 校验精确三组合、无重复、浏览器传递、步骤顺序、跳过条件、失败传播和全仓分支，保留原工具链与基准断言 |
| [测试指南](../../test/README.md) | 通用选测说明 | 说明三个组合、何时不实跑、Firefox 覆盖限制和本机复现入口 |

预计实现仅涉及上述三处。CLI、选测算法、执行器、依赖锁文件和传递给安装器的验收协议不变。仅调整 CI 和测试文档不升插件版本；若后续确需修复插件交付内容，另按仓库规则升版。

## 6. 验证方法

以下是授权实施后的验证步骤，不是本轮已执行记录。按[测试指南](../../test/README.md)从仓库根目录执行，先核实已有工作锁归属；进程退出未确认时不抢锁。

```bash
# 本地验证未提交的实现差异；验证已提交分支时改用实际比较基准
base=$(git rev-parse HEAD)
node tool/dev.mjs ci --base "$base" --plan
node tool/dev.mjs ci --base "$base"

# 以下仅在 Ubuntu 验证环境执行；无本地 Linux 时由获授权的 Ubuntu CI 任务覆盖
node node_modules/playwright-core/cli.js install --with-deps firefox
DSH_E2E_BROWSER=firefox node tool/dev.mjs test all
```

先确认 ISO-05 确实执行；若差异选测不含它，不能以其他测试成功替代。全仓失败先查看本次 v3 报告首个失败和诊断，再按需用 `DSH_E2E_BROWSER=firefox node tool/dev.mjs test real <id>` 定位，修复后重跑受影响范围。报告按是否登记固定包在 `dist/verification/<run>/report.json` 或 `.tmp/tests/<run>/report.json` 查找。

远端需另获推送和触发授权。用同一实现提交分别验证无浏览器差异、有浏览器差异和手动全仓；可用手动 `base` 选择真实历史范围，记录实际选测结果。检查浏览器安装、执行步骤和用例证据，不从 Job 名推断实际引擎。若当前日志不能区分引擎，先确认可用证据，再决定是否需要最小化的非敏感诊断。

## 7. 实施单元

| 单元 | 入口与交付 | 完成条件 | 状态 |
|---|---|---|---|
| U1 基线 | 核查 Ubuntu Firefox 依赖、页面创建、进程清理和必需检查名称 | 明确阻断项及责任归属，确认可执行环境 | 未执行 |
| U2 调度 | 按 §5 同步工作流、ISO-05 与指南 | 差异检查和工作流契约通过，无多余组合 | 未执行 |
| U3 回归 | Ubuntu Firefox 全仓及获授权后的远端三组合运行 | 按 §8 对账实现 SHA、报告和远端运行记录 | 未执行 |

## 8. 验收清单

| 编号 | 验收对象与独立预期 | 证据 | 结果 |
|---|---|---|---|
| V1 | 仅三个目标组合，原必需检查不失配，无 macOS Firefox | ISO-05、远端检查名称 | 未执行 |
| V2 | 纯 Markdown 自动事件忽略；无浏览器差异下 Firefox 仅预览，Chromium 仍执行 | 事件过滤、步骤状态及预览 | 未执行 |
| V3 | 有浏览器差异下按同一基准实跑，Ubuntu Firefox 不误用 Chromium | 选测、安装与实际执行证据 | 未执行 |
| V4 | Ubuntu 与 macOS 的 Chromium 原有检查均通过 | 两个远端任务结果 | 未执行 |
| V5 | Ubuntu Firefox 下登录、压缩次数、通知及适用协作用例实际执行 | Ubuntu v3 报告、远端用例结果 | 未执行 |
| V6 | 手动全仓无须 BASE，三个组合均执行 `test all` | 同一提交的手动运行记录 | 未执行 |
| V7 | 无效基准或非法预览不默认为跳过；失败不被忽略，其他组合不因其取消 | 契约断言、失败路径检查 | 未执行 |
| V8 | Firefox 未执行的焦点子场景有明确原因，Chromium 仍验证 | 焦点子场景记录及 Chromium 结果 | 未执行 |
| V9 | 各任务使用隔离环境，原始敏感产物不上传，收尾成功 | 工作流、清理及报告结果 | 未执行 |
| V10 | 插件 schema、默认开发行为、安装和打包规则不变 | 最终差异审查 | 未执行 |

## 9. 历史记录与修正

2026-12-18（Asia/Shanghai）：按用户决定，在实施前将新增 Firefox 任务从 macOS 改为 Ubuntu。macOS 只保留原 Chromium 任务，不要求补验 macOS Firefox，Linux 结果也不代表 macOS Firefox 已通过。

2026-12-18（Asia/Shanghai）：前期试改已撤回，无实现提交。本机 macOS 单独启动 Playwright Firefox 时创建页面报 `Target crashed`；公共测试运行 `86a11856e9f5cfe979e9` 出现进程树退出未确认等失败，随后取消。原因未确定，两者没有已证实的关联。该次本地记录仅供 U1 排障，不代表当前基线或 GitHub Runner 的验收结果。临时证据可能随受管清理失效。

## 10. 当前结论与下一步

详细设计已写入，未实施、未验收。获实施授权后从 U1 开始。若需要修改远端分支保护、插件行为或公共测试框架，先说明必要性和影响范围。后续在本文追加实现提交、实际差异、验证环境、运行记录和未覆盖项；本机结果不能代替远端验收。
