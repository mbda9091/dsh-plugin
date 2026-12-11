# scripts 职责收敛与轻量重构方案（v0.3）

> 设计阶段：接口细化中；六入口与职责收口方向已确认，具体参数和默认值仍为草案。
> 状态：草案。完成：否。
> 更新日期：2026-12-11（Asia/Shanghai；按六个重构后入口整理新旧调用对照表）。
> 本轮范围：独立 build/install/test/startup/status/ci 入口，插件操作默认单插件，测试命令收口，统一安装与环境启动；不建设新的工具平台。
> 方向依据：用户要求 build/test/install 单独拆出且不能默认全仓，L1–L6 与固定包验收并入 test，pack 并入 build/install，dev-install 并入 install，dev-web 改为区分日常／开发／测试目标的 startup，check-targets 并入 build/install；本次只授权整理接口文档，不实施。
> 调研基线：`8735c858e86539dd8f3ea4dfb59985fab0f039dd`；工作区另有七份文档状态同步改动，没有源码变化。
> 实现 commit：不适用，仅编写方案，尚未实施。
> 验收基线：尚未建立；不以旧清理或历史 CI 的通过结果代替本轮重构验收。

## 1. 目标与现状对比

**核心方向：不把每条命令变成一个工具项目，而是按职责删除混杂和重复。** 脚本可以有参数、循环、工具调用与退出码处理；有状态、安全约束或独立业务规则的部分，才需要内聚模块。

旧配置初始化、迁移及命名目标已在 `08ba3b8037eab20d3d322a62030d92624d77aedd` 清理，见[清理记录](<legacy-configuration-cleanup.md>)。这是本轮已具备的前提，不再列为待实施事项，也不恢复旧系统。

| 方面 | 当前行为／问题 | 拟议变化 | 收益与代价 |
|---|---|---|---|
| 命令与能力 | CLI 除解析参数，还选择测试契约、保护测试路径、加载固定包并管理部分锁 | CLI 保留参数校验、调用、输出与退出码；操作所需锁和生命周期由能力入口完整负责 | 同一能力直接调用或经 CLI 调用都有完整保护；不能简单把锁删掉 |
| 构建与打包 | 构建调用 tsc/esbuild 并检查元数据，pack 调用包管理器并记录批次；默认处理全部活跃插件 | build 以单插件为单位，支持类型检查和目录／tgz 输出；删除独立 pack，install 复用打包能力；必要目标声明检查内聚到 build/install | 仍是普通脚本，不增加构建框架或独立 npm 包 |
| 测试归属 | L4–L6/CI 主体已在 test，但 L1–L3 与环境测试执行、测试契约、共享测试宿主和清理政策还分散在 scripts | L1–L6、环境测试、固定包验收统一经 test 进入；CI 独立编排；测试执行、断言、报告和资源保留归 test，不再保留一组独立层级命令 | 依赖方向清楚；需要同时处理编译入口及现用引用，不能只搬文件 |
| 日常交付 | profile 安装、缓存、归档、默认配置、状态与固定包验收代码有混合；安装实现仍导入测试证据校验器 | 一个内聚安装模块负责目标和修改操作；测试验收先验证证据，再调用中立安装能力 | 日常安装不需要测试策略；固定包验收仍严格，不降低门禁 |
| 安装与启动 | dev-install 负责受管开发 link，dev-web 启动会自动初始化但不会构建／链接；日常目前无脚本启动入口 | dev-install 并入单插件 install，通过环境参数选目标；startup 统一日常／开发／手工测试的 profile 级启动，不隐式构建或安装 | 区分安装和启动；保留受管生命周期，不承诺 watcher，也不恢复旧 JSON launcher |
| 公共帮助 | 进程、路径、工具定位等确有复用，但与测试政策同处 core | 只留真正共用的机制；专属规则回到所属业务 | 不新增 platform/tooling 大框架；不要求所有函数都抽成公共接口 |

关键源码依据：

- [开发 CLI](<../scripts/src/dev-cli.ts#L79-L138>) 包含固定包与测试准备；[启动器](<../scripts/launch.mjs#L10-L43>) 当前在每次调用前编译 scripts，包括帮助和只读命令。
- [L1–L3 执行器](<../scripts/src/commands/test.ts#L29-L74>)、[环境执行器](<../scripts/src/commands/test-env.ts#L25-L75>) 仍在 scripts；[CI 执行器](<../test/src/runner/ci.ts#L3-L24>) 导入 scripts 私有编译目录及命令模块，[测试加载器](<../scripts/src/core/test-entry.ts#L19-L38>) 又反向编译和加载 test。这是职责与编译耦合，不据此断言存在实际 ESM 循环。
- [CI 适配器](<../scripts/src/commands/ci.ts#L6-L10>) 已经很薄，不需要为它再建转发层。
- [安装编排](<../scripts/src/commands/profile-install.ts#L21-L66>)、[安装与证据混合点](<../scripts/src/commands/install-artifacts.ts#L80-L112>)、[测试证据策略](<../scripts/src/core/verification-contract.ts#L14-L25>) 体现交付和测试规则的边界问题。公开 install 现在不以功能验收通过为前置，本轮不偷偷增加此门槛。

## 2. 实现思路与选择理由

### 2.1 先归位，再删重复，不先建新工程

建议沿用当前仓库和 Node/TypeScript 工具链，只做三类调整：

1. **归位测试。** 将仍留在 scripts 的测试执行、契约和环境管理归入现有 test；薄适配负责进入测试入口，测试内部不反过来调用 CLI 私有命令。测试可以验证 CLI，也可以调用明确的构建／安装能力，这两者不等于运行时依赖 CLI 分发器。
2. **收拢安装。** 在现有源码中形成一个安装模块，包含目标检查、缓存、归档、包安装、默认配置补全与状态查询。它可以有少量职责文件，不按每个步骤拆一个项目。内部固定包验收负责测试策略，中立交付负责包、目标和写入安全。
3. **统一启动。** 在已有受管生命周期上提供 startup，区分日常／开发／手工测试目标；只负责 profile 启动与自有实例管理，不隐式构建、安装或测试。此前“一次操作构建＋链接＋启动”的初步提议不再作为当前设计；用户需要时组合调用独立能力。

构建、目录生成、打包和安全 hook 保持普通脚本；不用把它们也迁到一个总称 tooling 的大目录，制造另一个 core。安装逻辑不是插件运行能力，不为了“放业务里”塞进 plugins。

### 2.2 目标职责分布，不是新增项目列表

| 归属 | 负责 | 不负责／复用 |
|---|---|---|
| scripts 的 CLI 与普通任务脚本 | 六个业务入口的参数、单插件构建／打包、必要元数据检查、catalog 与 hook 接线 | 不保留独立 pack/check-targets，不放插件功能断言，不编写通用任务引擎 |
| test | L1–L6、环境测试、CI 组合、固定包验收、报告、fixture、测试数据保留与清理政策 | 调用明确能力，不依赖 CLI 私有输出布局；不拥有日常安装规则 |
| 安装模块，留在现有仓库源码内 | 外部目标、归档、配置补全、安装／状态及失败报告 | 不读取测试 suite/插件特定断言；不新增服务、npm 工具或 DSH 插件 |
| startup 与生命周期 | profile 级启动、自有实例状态／停止；受管 dev 与手工 test 的初始化／显式重置 | 日常启动是拟新增能力，只用显式目标，不接管其他进程、不重置日常数据，不另建平台 |
| 少量共享机制 | 文件摘要、路径安全、工具定位、子进程及必要锁原语 | 不携带某个插件的通过标准、测试保留天数等专属政策 |

这几项是代码职责，不是五个包。具体目录和导出边界留到详细设计；仅有一个调用点的小函数优先留在使用处。

### 2.3 粗粒度推进顺序

1. **先处理依赖边界。** 区分中立的构建／包／安装能力与测试策略，确定可直接调用的最小入口；一并明确测试编译、加载和仓库根目录解析，避免移动后靠原目录深度凑路径。
2. **再归位测试和安装实现。** 消除测试执行器依赖 CLI 命令内部实现、日常安装依赖测试策略的情况；按职责删除旧转发与重复准备，不把同样逻辑搬完就算完成。
3. **最后统一启动与调用说明。** 按六入口替换调用和帮助，明确安装状态与实例状态、自有 stop/reset 及旧接口迁移；不为保持旧命令而暗中恢复全量行为。

不新增一个全仓库配置文件、任务注册表或自动依赖图。若迁移中确实需要共同入口，只公开现有用例需要的少量函数，不预先设计一套扩展框架。

### 2.4 核心行为与边界

本节保留已核对的行为基线及当前重构边界；具体新旧调用见 §2.5。构建静态检查、功能测试和安装完整性核验是三类不同检查，不能互相替代。v0.1/v0.2 的预览组合及全仓默认提议已按后续讨论修正，不是当前接口要求。

#### 2.4.1 构建、打包、静态校验

| 操作 | 包括的行为 | 产物与边界 |
|---|---|---|
| 当前静态门禁（现状） | 检查插件平台声明、locale 场景前缀、README 适用场景、生成目录是否过期；执行 TypeScript 类型检查 | 不是拟议的统一大检查步骤；必要声明校验融入 build/install，类型检查归 build --check，文档约定不再与构建混为一谈 |
| 构建 | 执行静态检查 → 编译共享库 → 编译 Host → 检查适用的 Client 类型 → 按声明调用 esbuild 并内联共享代码 → 保存成功构建记录 | 生成 Host JS／声明与适用的 Client bundle；完整构建成功后才保存记录 |
| 打包 | 默认先构建，或核验已有构建 → 调用 pnpm pack → 核对包名、版本、包内容 → 生成批次清单与 SHA-256 | 生成 tarball 与 manifest；不安装、不启动、不自动执行功能验收 |
| catalog | 根据插件元数据生成目录文档，或只检查现有文档是否一致 | 只生成／检查文档，不运行插件 |

- build --check 不生成插件 JS，但允许共享库声明输出。
- 构建记录用于判断产物能否复用，不等于功能测试通过；打包期间源码或输出变化时拒绝该批次。
- 当前 pack 默认处理全部活跃插件；拟删除独立 pack，build/install 的产品构建和打包都限定到指定插件。单插件输入／输出记录也要同步收窄，不能只过滤最终安装名单。
- 保持普通脚本，直接调用编译器／包管理器，不新增构建平台。

现状依据：[构建](<../scripts/src/commands/build.ts#L149-L201>)、[静态场景检查](<../scripts/src/commands/check-targets.ts#L22-L88>)、[打包](<../scripts/src/commands/pack.ts#L25-L59>)。

#### 2.4.2 测试执行、断言、报告、清理政策

**执行的检查：**

| 类型 | 验证什么 |
|---|---|
| L1–L3 | 纯逻辑、真实包契约、组件协作，以及正常／异常／边界行为 |
| L4 | 真实 DSH 加载、link／tarball 安装、兼容过滤、已登记 Host 能力 |
| L5 | 明确选定功能的独立验收；需要 Client 交互时包含浏览器验证 |
| L6 | 多个兼容插件共同运行与相互影响，不替代各功能的独立 L5 |
| 环境测试 | 工具定位、输入隔离、开发生命周期、安装保护和清理机制自身 |
| 固定包验收 | 消费确定批次的 tarball，校验哈希与功能证据；不能重建后冒称同一批包 |
| CI | 独立组合既有检查并汇总结果；显式选择单插件或全仓范围，不建设流水线框架，也不借改名减少必要门禁 |

**执行前后还包括：**

1. 解析测试层级／suite，编译测试；必要时调用既有构建能力。
2. 准备 fixture、临时 home/profile、shim 与所需测试宿主。
3. 执行测试并断言结果、错误与边界行为。
4. 保存范围、通过／失败原因、日志、清理状态；适用时保存截图／trace，绑定包哈希与宿主信息。
5. 停止自有进程，清理本次可删除数据。
6. 按政策保留失败、keep、中断或未确认退出的现场；历史清理由明确入口／hook 按既有规则执行，不在每次测试前后扫描历史。

缺报告、skip、清理失败或未确认退出不能算通过。测试可以调用构建／安装能力，但测试通过政策不应反过来成为普通安装依赖。通用锁、路径保护与进程机制继续复用；测试清理不删除源码、共享 store、归档或日常 profile。环境测试不是每次预览的必经前置。

现状依据：[L1–L3 执行](<../scripts/src/commands/test.ts#L29-L74>)、[环境执行](<../scripts/src/commands/test-env.ts#L25-L75>)、[CI 组合](<../test/src/runner/ci.ts#L27-L88>)、[既有清理政策](<../scripts/src/core/test-storage.ts>)。

#### 2.4.3 安装与状态

**当前外部 tarball 安装按以下行为串联；拟议统一 install 保留必要保护，但改为显式单插件和目标选择，具体调用见 §2.5.2：**

1. **确认目标：**解析外部 DSH、home、显式 profile；检查宿主版本、已有 profile、本机 Web 与平台兼容性。
2. **安全预检：**拒绝越界、链接重定向、源码与目标重叠；记录并在操作期间复检真实路径身份。
3. **选择插件：**默认选择兼容项；显式 only 必须为唯一、已知且兼容的插件。
4. **准备产物：**选择复用 tarball、复用构建后打包，或重新构建打包；不自动执行功能验收。
5. **规划配置：**读取包内默认行，保留已有值和禁用状态，只补缺项；dry-run 展示目标、插件、缓存与配置计划，不执行产品构建打包或交付写入，仍做必要只读预检。
6. **执行交付：**归档确定的包到仓库外 → DSH plugin add → pnpm update。
7. **核验结果：**核对实际路径、安装字节、依赖指向、bundle 与 lockfile，防止仍指向源码或残留旧链接。
8. **记录结果：**逐包保存收据；补全默认 patch 并按需要备份；部分失败时区分已安装、失败和未尝试。

**状态查询包括：**查看是否安装、link／tarball 方式、bundle 登记、平台兼容性；指定 manifest 时，比对实际安装内容。不构建、不安装、不修改目标。

**边界：**状态查询不是运行健康检查，不证明插件已加载或功能正常。默认 patch 子目录不会自动加载，仍由用户显式引用；不自动 remove 链接目标、不回滚、不重启日常 DSH。内部固定包验收由测试侧严格把关，不给普通安装增加同样前置门槛。

现状依据：[安装编排](<../scripts/src/commands/profile-install.ts#L21-L66>)、[交付与收据](<../scripts/src/commands/install-artifacts.ts#L125-L197>)、[状态查询](<../scripts/src/commands/status.ts#L25-L72>)。

#### 2.4.4 startup：统一环境启动，不隐式构建或安装

拟议 startup 启动的是指定环境的 **profile**，不是单个插件。开发 link 归 install，编译归 build；startup 只准备必要受管环境、启动与管理自有实例。

| 行为 | 当前拟议边界 |
|---|---|
| 日常启动 | 新增能力，使用明确已有的日常 profile 与外部普通 Node DSH，不恢复旧 JSON launcher，不导入或重写个人配置 |
| 开发启动 | 复用受管开发 home/web profile 和 workspace DSH，可按需初始化；不自动 build/install |
| 手工测试启动 | 先 init 创建独立手工 run，再由 install/startup/status 显式传同一运行 ID；不接管自动测试 runner 的现场 |
| 就绪与停止 | 前台启动，检查端口、等待 HTTP 就绪，按参数打开浏览器；Ctrl+C 或 stop 只停止身份可验证的自有实例 |
| 重置 | 仅 dev 与明确手工 test run；默认预览，--yes 才处理受管数据；不删除源码或共享 store，daily 不提供 reset |

当前 dev-web start 已自动初始化但不会构建／链接。本轮把它改为统一 startup，而不是自动串联构建和安装。profile 内已有其他插件时，启动后它们仍可能加载；只安装一个插件不代表获得单插件隔离环境。

不新增自动下载工具、依赖安装、源码 watcher、后台 daemon、抢占端口或自动重启。自动测试 run 仍由 test 负责创建、报告和收尾，公共启动器只复用中立启动机制。

现状依据：[开发链接安装](<../scripts/src/commands/install.ts#L38-L98>)、[受管启动](<../scripts/src/commands/web.ts#L107-L167>)、[辅助操作](<../scripts/src/commands/web.ts#L73-L105>)。

### 2.5 六入口调用与参数对照

**阅读规则：左列为重构后的拟议接口，右侧为当前已有接口；左列全部尚未实现，不能按现有命令执行。** 以下使用具体插件名举例，不再用字母占位符表示插件。`<产物清单路径>`、`<报告路径>`、`<手工测试运行ID>` 等尖括号内容是需要替换的说明性占位值。

- build/install 与 L1–L5 test 默认都要求明确一个插件；不传插件不会自动操作全仓。插件可写目录 ID 或完整包名，不用路径代替身份。
- 源码模式要求项目存在；给定固定包或查询已安装项时，不要求仓库仍有该插件源码。包内身份必须与参数匹配。
- install/startup/status 显式选择 `--env daily|dev|test`。daily 必须 `--profile`，可用 `--home`、`--dsh-cli` 覆盖，home 优先级保持显式值 > DSH_HOME > 用户默认 home；dev 固定受管 home/web 和 workspace DSH，不接受这些重定向；手工 test 通过运行 ID 定位，使用 workspace DSH 与固定 web。install/status 的 `--platform` 如保留，只确认当前系统，不提供跨平台安装。
- `--artifact` 接受单包 tgz 或批次 manifest，按内容验证，不只看后缀。只消费指定插件／显式组合的固定字节，不重建替换、不缺包回源，也不因另一插件的新批次使已有包凭空失效。
- `--pnpm-script` 保留可选覆盖；Node 仍由调用者选择，包管理设置／缓存／store 沿用系统。不恢复旧 JSON、命名目标或任意参数透传。
- 右列常是全仓／固定多插件范围，左列多为单插件；这是迁移对应关系，不是无损的字符串替换。范围变化逐行注明，不能用较窄运行冒称原覆盖全部通过。

#### 2.5.1 build

普通脚本负责指定插件的类型检查、编译与包输出。默认 `--format dir`；`tgz` 在构建后生成固定包、manifest 和 SHA-256，仍可能保留标准构建目录作为中间产物。Host ESM／Client IIFE 由插件声明决定，不另提供任意 bundler 格式选择。

| 重构后接口（拟议） | 重构前接口（当前） | 参数与行为变化 |
|---|---|---|
| `node scripts/build.mjs notify-web` | `node scripts/dev.mjs build` | 从全部活跃插件改为 notify-web 及必要共享构建输入，不编译其他插件 |
| `node scripts/build.mjs notify-web --check` | `node scripts/dev.mjs build --check` | 只检查该插件声明和类型；允许必要共享库声明输出，不生成插件 JS／包或成功构建记录 |
| `node scripts/build.mjs notify-web --format dir` | `node scripts/dev.mjs build` | dir 为默认值，生成标准 lib 布局，不等于复制一个独立安装目录 |
| `node scripts/build.mjs notify-web --format tgz` | `node scripts/dev.mjs pack` | 删除 pack 入口，只打所选插件包；保留内容／身份／来源核验 |
| `node scripts/build.mjs notify-web --format tgz --no-build` | `node scripts/dev.mjs pack --skip-build` | 统一参数名；必须有该插件当前有效成功构建记录，不能只看文件存在 |
| `node scripts/build.mjs notify-web --format tgz --out-dir "<包输出目录>"` | 当前 pack 没有用户可选输出目录参数 | 拟新增；仅 tgz 可用，不改变插件 exports/lib 路径；该位置的 manifest 可直接供 test/install 消费 |
| `node scripts/build.mjs notify-web --pnpm-script "<pnpm脚本路径>"` | `node scripts/dev.mjs build --pnpm-script "<pnpm脚本路径>"` | 保留可选工具覆盖，默认自动发现 |
| `node scripts/build.mjs notify-web` 内部进行必要目标声明校验 | `node scripts/dev.mjs check-targets`；当前 build 也会调用它 | 删除独立 check-targets；复用声明规则。README 标题、locale 展示约定与全仓 catalog 不再统称类型检查，其门禁去向不靠本表悄悄决定 |

`--check` 与显式 `--format`、`--out-dir`、`--no-build` 互斥；`--no-build` 在 build 下仅用于 tgz。构建记录与缓存要按插件及共享／工具输入收窄，不能表面选一个插件、内部仍构建全仓或受无关插件产物牵连。

#### 2.5.2 install

统一安装入口，目标由环境参数选择，安装模式不随环境暗中改变。拟默认 `--mode tgz`；没有固定输入时，按该插件缓存决定是否构建／打包；有固定输入时绝不重建。开发 link 不是另一套安装器。

| 重构后接口（拟议） | 重构前接口（当前） | 参数与行为变化 |
|---|---|---|
| `node scripts/install.mjs notify-web --env daily --profile my-web` | `node scripts/install.mjs install --profile my-web --only @mbda9091/notify-web` | 删除 install 子命令和多插件 only 选择；位置参数明确单插件，保留已有 profile 要求与必要时构建打包 |
| `node scripts/install.mjs notify-web --env dev --mode link` | `node scripts/dev.mjs dev-install` | 开发安装并入 install；原命令默认多个兼容插件，新命令只链接 notify-web |
| `node scripts/install.mjs notify-web --env dev --mode tgz` | 当前没有同等公开调用；dev-install 固定 link | 同一开发目标也可验看固定包安装，不把 dev 硬编码为 link |
| `node scripts/install.mjs notify-web --env test --run "<手工测试运行ID>" --mode link` | 当前测试 runner 内部准备隔离安装，无对应公开命令 | 新增手工目标；运行 ID 必须来自 startup init，不能附着自动测试 runner 的现场 |
| `node scripts/install.mjs notify-web --env daily --profile my-web --artifact "<tgz或产物清单路径>"` | 当前公开 install 不接受 manifest | 拟新增固定输入；只安装匹配插件，不重新 build/pack，不扩大到清单其他包 |
| `node scripts/install.mjs notify-web --env daily --profile my-web --dry-run` | `node scripts/install.mjs install --profile my-web --only @mbda9091/notify-web --dry-run` | 预检并显示目标、产物、缓存与配置计划；不触发产品构建、打包或交付写入 |
| `node scripts/install.mjs notify-web --env daily --profile my-web --rebuild` | `node scripts/install.mjs install --profile my-web --only @mbda9091/notify-web --rebuild` | 强制重新准备该插件产物，不执行全仓重建或功能验收 |
| `node scripts/install.mjs notify-web --env dev --mode link --no-build` | `node scripts/dev.mjs dev-install --skip-build` | 统一命名并收紧核验：必须有该插件当前有效构建，不只是必要文件存在 |
| `node scripts/install.mjs notify-web --env daily --profile my-web --archive-root "<外部归档绝对目录>"` | `node scripts/install.mjs install --profile my-web --only @mbda9091/notify-web --archive-root "<外部归档绝对目录>"` | 仅 tgz；日常默认仓库外归档，dev/test 默认各自受管位置，不污染日常归档 |
| `node scripts/install.mjs notify-web --env daily --profile my-web --home "<DSH home>" --dsh-cli "<普通Node版DSH入口>"` | `node scripts/install.mjs install --profile my-web --only @mbda9091/notify-web --home "<DSH home>" --dsh-cli "<普通Node版DSH入口>"` | 保留显式外部目标覆盖；不把 daily 参数用于 dev/test 重定向 |
| `node scripts/install.mjs notify-web --env daily --profile my-web` 内部进行目标声明及兼容检查 | `node scripts/dev.mjs check-targets`；当前 install 自身也有兼容判断 | build/install 复用必要声明规则，install 另验证与实际目标匹配；不再暴露独立检查入口 |

`--artifact` 与 link、`--rebuild`、`--no-build` 冲突；`--rebuild` 与 `--no-build` 冲突；link 不接受 `--archive-root`。所有源码模式的 `--no-build` 都要求有效构建记录。保留路径／身份／字节／lockfile 核验、默认配置补缺与收据，不自动测试、启动、回滚或重启。

日常 link 是否开放仍待确认，本版不默认为其解除当前限制；统一入口不等于取消保护。默认 patch 子目录仍不会自动加载，需要日常启动时显式引用。

#### 2.5.3 test

统一 L1–L6、固定包验收、环境测试与清理。源码默认 L1–L3；固定包默认 L2＋L4＋适用 L5。L6 是显式组合例外，必须单独选择，不能与单包层级混成一个通过结论。`--suite` 只选择该插件功能，不等于插件选择。

| 重构后接口（拟议） | 重构前接口（当前） | 参数与行为变化 |
|---|---|---|
| `node scripts/test.mjs notify-web` | `node scripts/dev.mjs test` | 默认该插件 L1–L3；不运行其他插件业务测试，不是旧全仓运行的完整等价替代 |
| `node scripts/test.mjs notify-web --level l1,l3` | `node scripts/dev.mjs test --only l1,l3` | 层级筛选统一为 level，逗号分隔；不接受未知／重复层级 |
| `node scripts/test.mjs notify-web --no-build` | `node scripts/dev.mjs test --skip-build` | 先核验该插件有效构建；仍可编译测试代码，不能借此跳过完整性检查 |
| `node scripts/test.mjs notify-web --level l4` | `node scripts/dev.mjs l4` | 验证该插件加载／安装路径；旧 L4 的固定多插件与 fixture 场景需拆归相应公共、插件或组合测试 |
| `node scripts/test.mjs notify-web --level l5 --suite notify-web` | `node scripts/dev.mjs l5 --suite notify-web` | suite 必须属于 notify-web；重复 suite 参数可选择多个功能 |
| `node scripts/test.mjs codex-login --level l5 --suite codex-login --suite codex-quota` | `node scripts/dev.mjs l5 --suite codex-login --suite codex-quota` | 展示一个插件可以拥有多个功能 suite，不能把 suite ID 当成插件 ID |
| `node scripts/test.mjs notify-web --level l6 --with compaction-count,role-agent` | `node scripts/dev.mjs l6` | 新范围是主插件加显式 with 成员，不自动补全全部兼容插件；无适用组合场景不能算通过 |
| `node scripts/test.mjs notify-web --level l4 --artifact "<产物清单路径>"` | `node scripts/dev.mjs l4 --manifest "<产物清单路径>"` | 固定输入只选择 notify-web，不让清单中无关包扩大本次范围 |
| `node scripts/test.mjs notify-web --level l5 --suite notify-web --artifact "<产物清单路径>"` | `node scripts/dev.mjs l5 --suite notify-web --manifest "<产物清单路径>"` | 对同一固定包执行选定功能，不从源码补包 |
| `node scripts/test.mjs notify-web --level l6 --with compaction-count,role-agent --artifact "<产物清单路径>"` | `node scripts/dev.mjs l6 --manifest "<产物清单路径>"` | manifest 必须覆盖明确组合全部成员；不再以全仓兼容集作为隐式组合 |
| `node scripts/test.mjs notify-web --artifact "<产物清单路径>" --suite notify-web` | `node scripts/dev.mjs verify-artifacts --manifest "<产物清单路径>" --suite notify-web` | 固定包默认验收范围含适用 L5；删除独立 verify-artifacts，不因为清单完整就自动执行全仓 L6 |
| `node scripts/test.mjs notify-web --artifact "<tgz路径>"` | 当前公开固定包验收要求 manifest，无裸 tgz 输入 | 拟新增单包固定输入；核验内容与身份，不凭文件名猜版本；L6 不接受单个 tgz |
| `node scripts/test.mjs notify-web --artifact "<产物清单路径>" --verify-report "<报告路径>"` | `node scripts/dev.mjs verify-artifacts --manifest "<产物清单路径>" --check` | 只核验指定报告的包哈希、宿主、目标、范围与证据，不执行测试、不猜 last-report |
| `node scripts/test.mjs --list`；`node scripts/test.mjs notify-web --list` | `node scripts/dev.mjs l5 --list` | 拟扩展为列插件、层级、功能和组合能力；可只查看一个插件，均不执行测试 |
| `node scripts/test.mjs common --level l1,l2,l3` | 当前 `node scripts/dev.mjs test` 内混合运行公共测试 | 公共工具／共享逻辑／harness 回归有明确入口；插件参数化包契约仍限定所选插件 |
| `node scripts/test.mjs env --suite fast` | `node scripts/dev.mjs test-env --suite fast` | 环境套件支持 fast/real/all，默认 fast，不接受测试 timeout 覆盖 |
| `node scripts/test.mjs env --case "<用例ID>" --keep` | `node scripts/dev.mjs test-env --only "<用例ID>" --keep` | 环境用例筛选改为可重复 case；keep 语义不变 |
| `node scripts/test.mjs clean`；`node scripts/test.mjs clean --apply` | `node scripts/dev.mjs test-env-clean`；`node scripts/dev.mjs test-env-clean --apply` | 默认预览，显式 apply 才执行；只保留既有窄清理范围，不扫描删除全部测试目录 |
| `node scripts/test.mjs notify-web --level l5 --keep --browser chromium --timeout 120000` | `node scripts/dev.mjs l5 --suite notify-web --keep --test-browser chromium --timeout 120000` | 新调用未给 suite 时运行该插件全部已登记适用 L5；统一 browser 命名；keep 默认 false，timeout 默认 120000ms，为操作超时而非整套总时限 |
| `node scripts/test.mjs notify-web --level l5 --browser-path "<浏览器路径>"` | `node scripts/dev.mjs l5 --suite notify-web --test-browser-path "<浏览器路径>"` | 保留显式浏览器路径；浏览器优先级保持参数 > 白名单环境覆盖 > 默认 chrome |

源码未选 L5 时给 `--suite` 报错，不暗中加层级；固定包默认包含适用 L5，可直接筛选 suite。`--with` 仅用于 L6，组合至少含主插件和一个其他成员；不允许未知、重复或不兼容成员。固定包不接受源码 L1/L3、`--no-build`，也不缺包回源。

`--verify-report` 不与执行／现场控制参数混用；显式 level/suite/with 必须匹配报告作用域。缺能力契约、缺报告、skip、清理失败或未确认退出不能报通过。默认范围中的不适用项要有依据，显式选择不存在能力则报错。common/env/clean 为保留子命令；若以后有同名插件，使用完整包名消歧。

旧 L4 的 `--home` 不迁移成外部目标参数，测试仍创建隔离 run，保留现场用 keep；旧 `--skip-tarball` 不保留为模糊跳过开关。源码 L4 验证所需安装路径，固定包模式验证指定包。报告必须区分本次单插件、公共 fixture 和组合覆盖，不给单包结果贴“全批次通过”。

#### 2.5.4 startup

启动操作的对象是 profile。默认动作为 start，前台运行，默认不打开浏览器；不构建、不安装、不执行测试。daily 使用明确已有的用户目标；dev 复用受管环境；手工 test 先 init 再传明确运行 ID，不接管自动 test runner。

| 重构后接口（拟议） | 重构前接口（当前） | 参数与行为变化 |
|---|---|---|
| `node scripts/startup.mjs --env dev` | `node scripts/dev.mjs dev-web --no-open` | 新默认不弹浏览器；仍可按需初始化开发环境，不额外执行 build/install |
| `node scripts/startup.mjs start --env dev --open` | `node scripts/dev.mjs dev-web --open` | 显式打开浏览器；start 为可省略默认动作 |
| `node scripts/startup.mjs init --env dev` | `node scripts/dev.mjs dev-web init` | 复用开发环境准备，不恢复旧 JSON 初始化 |
| `node scripts/startup.mjs status --env dev` | `node scripts/dev.mjs dev-web status` 的实例状态部分 | 安装情况另由 status 查询，避免进程存在被当作插件功能正常 |
| `node scripts/startup.mjs stop --env dev` | `node scripts/dev.mjs dev-web stop` | 只停止身份可验证的自有实例，保留数据 |
| `node scripts/startup.mjs reset --env dev` | `node scripts/dev.mjs dev-web reset` | 默认预览重置范围，不执行删除 |
| `node scripts/startup.mjs reset --env dev --yes` | `node scripts/dev.mjs dev-web reset --yes` | 明确确认后才处理受管开发数据，不删除源码或共享 store |
| `node scripts/startup.mjs --env daily --profile my-web` | 当前仓库无日常脚本启动入口 | 拟新增；使用外部普通 Node DSH 与已有 profile，不恢复旧 daily-launcher，不重置日常数据 |
| `node scripts/startup.mjs --env daily --profile my-web --patch "<用户显式选择的patch路径>"` | 当前由用户自行启动 DSH 并显式加载 patch，无仓库等价入口 | patch 可重复；不自动加载安装器生成的子目录 patch，不重写用户根 patch |
| `node scripts/startup.mjs init --env test` | 当前没有手工测试 run 初始化入口 | 拟新建独立手工环境并打印运行 ID，不启动 Web，不复用 last-report 或自动测试现场 |
| `node scripts/startup.mjs --env test --run "<手工测试运行ID>"` | 当前只有 test runner 内部的一次性启动，无公开等价入口 | 同一运行 ID 与 install/status 配套；test start 缺 ID 报错，不悄悄新建另一个空环境 |
| `node scripts/startup.mjs stop --env test --run "<手工测试运行ID>"`；`node scripts/startup.mjs reset --env test --run "<手工测试运行ID>" --yes` | 当前无手工 test run 的公开停止／重置入口 | 仅处理明确手工 run 与自有实例，不扫描历史；daily 不支持 init/reset |
| `node scripts/startup.mjs --env dev --host 127.0.0.1 --port 3081 --timeout 30000` | `node scripts/dev.mjs dev-web --no-open --host 127.0.0.1 --port 3081 --startup-timeout 30000` | timeout 统一命名，默认 30000ms；dev/test 默认 port=0，daily 沿用 DSH 默认；显式端口占用即失败，不抢占或静默换端口 |
| `node scripts/startup.mjs --env dev --open --browser edge --browser-path "<浏览器路径>"` | `node scripts/dev.mjs dev-web --open --browser edge --browser-path "<浏览器路径>"` | 保留浏览器覆盖；拟默认 browser=default，仅在 open 时有效，browser-path 要求 edge |

首版只支持 loopback Web，不新增后台 daemon、自动 restart、任意 DSH 参数透传或外部进程接管。Ctrl+C 只停自己的实例，跨终端 stop 需要 owner／运行身份吻合，不能按端口或 PID 杀未知进程。手工 test 数据不自动删除，按显式 reset 处理；自动 test run 的清理仍由 test 负责。

#### 2.5.5 status

只读查询目标 profile 的插件安装情况，不负责进程状态或功能验收。插件参数可省略；默认查询 bundle 登记与插件安装记录的并集，不扫描全部普通 npm 依赖，也不再靠仓库源码猜安装清单。

| 重构后接口（拟议） | 重构前接口（当前） | 参数与行为变化 |
|---|---|---|
| `node scripts/status.mjs --env daily --profile my-web` | `node scripts/install.mjs status --profile my-web` | 从遍历仓库插件改为目标安装记录；输出实际版本、spec、来源、解析路径、bundle、兼容性及异常 |
| `node scripts/status.mjs notify-web --env daily --profile my-web` | 当前 status 没有单插件筛选参数 | 拟新增；只查询 notify-web，不要求仓库仍有该插件源码 |
| `node scripts/status.mjs @mbda9091/notify-web --env daily --profile my-web` | 当前不能直接按已安装包身份独立查询 | 完整包名可用于无源码查询；link manifest 可沿安装引用读取，不等于全仓源码扫描 |
| `node scripts/status.mjs notify-web --env daily --profile my-web --artifact "<tgz或产物清单路径>"` | `node scripts/install.mjs status --profile my-web --manifest "<产物清单路径>"` | 只比对指定插件，扩展接受单包 tgz；不是运行健康检查 |
| `node scripts/status.mjs --env dev` | `node scripts/dev.mjs dev-web status` 的安装情况部分 | 与 startup status 分开；前者看安装、后者看实例 |
| `node scripts/status.mjs notify-web --env test --run "<手工测试运行ID>"` | 当前无手工 test 目标的公开安装查询入口 | 显式查询该手工测试环境，不自动寻找或接管自动测试现场 |
| `node scripts/status.mjs notify-web --env daily --profile my-web --json` | 当前没有结构化输出模式 | 拟新增；stdout 只输出结构化结果，诊断写 stderr，方便其他脚本消费 |

未安装、断链、缺 bundle、spec 与实际不符要分别显示；runtime loaded、配置已加载、能力正常仍为未确认。不给 artifact 时不猜安装内容应该等于当前仓库版本。“只读”指不修改目标 profile，不承诺脚本自身运行缓存零写入。

#### 2.5.6 ci

独立编排，不重新定义测试层级。必须显式选择一个插件或全仓；本表只定调用与报告范围，不借接口改名减少现有环境检查／必要门禁，也不纳入独立 CI 性能优化草案。

| 重构后接口（拟议） | 重构前接口（当前） | 参数与行为变化 |
|---|---|---|
| `node scripts/ci.mjs notify-web` | `node scripts/dev.mjs ci --suite notify-web` | 新默认明确主插件，使用该插件全部已登记适用功能；旧 CI 的环境与其他层级范围较广，非字面等价 |
| `node scripts/ci.mjs codex-login --suite codex-login --suite codex-quota` | `node scripts/dev.mjs ci --suite codex-login --suite codex-quota` | 功能筛选必须属于主插件；只代表本次选择范围，不冒称所有功能通过 |
| `node scripts/ci.mjs notify-web --with compaction-count,role-agent` | `node scripts/dev.mjs ci --suite notify-web --integration` | 原 integration 触发全兼容组合；新调用显式指明主插件加其他成员，保留独立 L6 报告 |
| `node scripts/ci.mjs --all` | 当前全仓 CI 使用 `node scripts/dev.mjs ci --suite "<适用功能ID>" --integration` 等明确功能调用，没有 --all 参数 | 拟新增显式全仓入口，包含公共回归、各插件适用功能及完整适用组合；不能只把旧所选 suite 改名成全量结论 |
| `node scripts/ci.mjs role-agent --no-l5-reason "无适用L5，执行已登记Host能力契约"` | `node scripts/dev.mjs ci --no-l5-reason "无适用L5，执行已登记Host能力契约"` | 保留可核实的不适用说明；不算通过，也不能借理由跳过已要求的功能契约 |
| `node scripts/ci.mjs notify-web --keep --browser chromium --timeout 120000` | `node scripts/dev.mjs ci --suite notify-web --keep --test-browser chromium --timeout 120000` | 复用 test 的 keep/browser/browser-path/timeout；timeout 是测试操作上限，不是整套 CI 总时限 |
| `node scripts/ci.mjs notify-web --pnpm-script "<pnpm脚本路径>"` | `node scripts/dev.mjs ci --suite notify-web --pnpm-script "<pnpm脚本路径>"` | 继续自动发现 pnpm，保留必要显式覆盖；不新增任务注册表／steps／pipeline 参数 |

插件与 `--all` 二选一；`--all` 与 `--with`、`--suite`、`--no-l5-reason` 互斥，避免“全量”被隐式缩小。单插件模式的 suite 与 no-l5-reason 互斥；组合成员和单包报告分开记录。CI 不自动 commit、push、部署或重启用户环境。

**六表之外的维护命令：**catalog 仍是仓库级低频维护，暂保留 `node scripts/dev.mjs catalog [--check] [--output PATH]`，不塞进单插件构建；Git hook 与安全扫描保持原职责。这里是六个业务入口，不声称仓库只能有六个脚本。

**共同失败语义（拟议）：**裸命令／help 显示帮助；缺必填值、未知参数或冲突组合在产品副作用前拒绝，退出码 2；请求范围完成为 0，执行／验收失败为 1，Ctrl+C 为 130。status 可正常报告未安装，指定 artifact 比对不一致则返回 1；无 owner 证据的 stop 拒绝操作。旧全仓命令不静默转发为“默认所有插件”。

当前调用依据：[开发参数分发](<../scripts/src/dev-cli.ts#L60-L143>)、[安装参数分发](<../scripts/src/install-cli.ts#L12-L47>)、[Web 参数与动作](<../scripts/src/commands/web.ts#L17-L48>)、[状态事实来源](<../scripts/src/commands/status.ts#L25-L72>)、[固定包验收](<../test/src/runner/verify-artifacts.ts#L19-L78>)、[L6 成员范围](<../test/src/runner/l6-scenarios.ts#L8-L14>)。具体参数、默认值和新增能力仍待评估；未将用户要求整理表格视为逐项参数批准或实施授权。

## 3. 本轮范围与不做事项

### 本轮包含

- 命令入口、测试实现、安装实现和公共帮助之间的职责与依赖整理。
- 配套的编译／运行衔接，不能让删除旧编译输出或从非仓库 cwd 启动时失效。
- 六个业务入口、新旧调用与参数合同；必要的 package scripts、CI、hook 及使用说明迁移。
- startup 区分日常／开发／手工测试目标；日常启动为本轮新提议，不恢复旧 JSON launcher，不把启动和构建／安装混在一起。

### 本轮不做

- 不改变插件业务、默认配置值、宿主版本或系统包管理设置；daily 的现有目标解析优先级保留。dev/test 的目标选择仅按本文显式规则扩展。
- 不更换测试框架，不做逐文件影响分析、通用依赖图、增量编译引擎或跨次测试通过缓存。单插件操作隔离不是这些优化的替代名称。
- CI 的选择范围按六入口重新明确，但不因改名删除环境 all/L4 或必要 suite 门禁，不更改 GitHub job 调度。已有 [CI 轻量化草案](<ci-workflow-optimization-plan.md>) 独立保留；重复产品构建的性能优化不在本轮顺带承诺。
- 固定包报告、源快照、构建记录与缓存需要适配单插件／显式组合范围；内部 schema 尚未冻结。全仓 commit/dirty 保留追溯，但不能让无关插件变更牵连本插件构建；哈希、契约、失败校验和既有证据保留，不伪造全批次通过。
- 不增加自动回滚、自动重启或日常部署，不读取和清理旧个人配置／备份。
- 不把所有大文件都当作必须拆分，也不要求代码必须降到一个任意行数。

## 4. 前提、风险与待确认项

### 必须保留的约束

- **隔离与配置保护：**开发和测试不继承日常目标，外部安装仍要求明确已有 profile；默认配置保留已有和禁用行，必要时备份，不重写根 patch。
- **路径与目标身份：**保留越界／链接拒绝、源码与 home 隔离、操作前后宿主真实路径复检；迁移到新模块不削弱这些安全边界。
- **进程与锁：**复用当前文件式子进程输出、超时／中断清理和进程所有权；通用锁机制与测试保留政策分开，但 pack、安装、预览与清理之间的现有互斥保护不能因“测试代码归 test”而丢失。
- **证据与交付：**固定包测试继续绑定同一批 tarball 和哈希；缺能力、缺报告、跳过、失败或未确认退出不能报通过。普通 install 不被改成必须先做功能验收。

### 待验证前提与代价

- 当前 [repoRoot](<../scripts/src/core/repo.ts#L4-L7>) 与编译目录深度有关，测试也有多套输出目录。需要选定稳定调用和编译方式，不能承诺只改 import 就完成归位。本阶段不预先锁定项目引用、独立包或打包器方案。
- [test-storage](<../scripts/src/core/test-storage.ts>) 同时涉及锁和测试清理，安装实现也同时服务日常与内部验收。应拆专属政策与中立机制，不能按文件名整块移动或删除。
- startup 的环境解析、重复启动、中断与自有进程停止须明确；不接管其他进程、不重置日常数据。手工 test run 与自动 runner run 必须区分，不能把失败现场认作可随意重置的手工环境。
- 日常 link 是否开放、CI 是否仅提供 --all 作为全仓入口、手工测试 init→install→start 流程，以及 dir/tgz 与 link/tgz 两组模式的默认值仍需确认；不能把整理对照表当成这些参数已获批准。
- 运行逻辑应尽量保持，但位置变化会影响环境测试指纹、内部测试引用及 hook 预编译输出。实施时要验证干净编译和真实生命周期，不能仅依赖类型通过。

### 如何判断方向有效

- 阅读入口时能直接看出调用哪个能力，不必跨 CLI、测试执行器和若干 core 文件猜所有权。
- 测试业务规则集中在 test；普通安装不需要加载测试策略或读取 test/contracts。
- 构建／打包仍是可读的普通脚本；已经薄的入口不增加包装层。
- 从依赖准备好的仓库开始，用户能明确区分单插件 build/install/test、profile 级 startup、安装 status 与组合 ci；startup 不隐式安装，单插件选择不在内部扩大成全仓。
- 安装／配置／进程／清理安全和既有测试覆盖不退化；复杂度减少体现在重复准备、策略混杂和隐式依赖减少，而不只是文件换位置。

六入口方向与职责收口已由后续讨论确定；当前需要评估的是 §2.5 的具体调用、默认值与冲突规则，而不是重新决定是否按六入口设计。目录、编译加载和内部接口不在本次表格中预先冻结。

## 5. 下一步与当前状态

当前已将接口讨论归入同一份方案：§2.5 按 build、install、test、startup、status、ci 顺序各列一张新旧调用表，重构后在前、重构前在后，使用具体插件名并注明范围差异、参数与新增能力。

下一步先评估表中的参数与开放边界，再补关键依赖、编译／加载、生命周期与失败恢复、缓存／报告作用域及相应验证设计。只有取得实施授权后才修改代码，不另建接替文档。

接口整理阶段只更新本文与导航，未修改 scripts/test/插件代码，未运行构建或功能验收，也未操作日常环境。2026-12-11 用户随后要求“改动整体提交 push”，授权发布本批文档；这不代表参数逐项批准、重构实施授权或功能验收完成，发布结果以本批文档的 Git 历史和远端对账为准。

- v0.1：初步职责方案；未实施。
- v0.2：按用户要求补四组行为清单；当时仍待方向确认，文档链接／差异检查通过，未执行功能测试。
- v0.3：根据后续已确认的命令收口方向，按用户要求加入六张“新接口→旧接口”表，并同步纠正此前保留 pack、保留所有旧命令、一次预览组合和全仓缓存不变等已不适用提议；具体参数仍为草案。已核对六类共 67 行映射、新旧列顺序、33 个本地链接／源码行号及差异格式；源码无变化，未运行功能测试。

v0.1/v0.2 曾尝试使用 agy 的 `gemini-4-neon-high` / `high` 润色，但账号资格校验失败（Eligibility check failed），未完成。v0.3 先执行 agy --help 与 agy models 核实参数／模型，在 models 阶段再次遭遇相同资格错误，未进入润色调用，原稿保留；未切换模型或操作账号认证。这不代表重构实施或验收失败。
