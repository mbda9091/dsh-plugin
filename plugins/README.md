# 活跃插件

| 插件 | 用途 | 专属测试 |
|---|---|---|
| [codex-login](codex-login/README.md) | Codex 订阅登录和额度显示 | [test/plugins/codex-login/](../test/plugins/codex-login/) |
| [compaction-count](compaction-count/README.md) | 会话压缩计数 | [test/plugins/compaction-count/](../test/plugins/compaction-count/) |
| [notify-web](notify-web/README.md) | 浏览器提问、审批及完成通知 | [test/plugins/notify-web/](../test/plugins/notify-web/) |
| [role-agent](role-agent/README.md) | 专属角色、记忆与成长 | [test/plugins/role-agent/](../test/plugins/role-agent/) |

除 common 外，每个直接子目录是一个自包含 npm 包和 Cordis bundle，通过自己的 package.json 声明 dsh.bundle 与适用场景。构建、目录生成和安装只发现这里的活跃包；共享代码放在 plugins/common/，停更包移入根 archive-plugins/。

所有构建、测试与安装命令仍在仓库根执行。源码目录的绝对路径可用 `node -p "require('node:path').resolve('plugins/notify-web')"` 获取。曾安装旧源码目录链接的外部 profile 需重新安装新路径；现有固定归档安装不受目录搬迁影响。

测试目录说明见 [test/README](../test/README.md)，仓库规则见 [AGENTS](../AGENTS.md)。

## 宿主机制

**一个 bundle 是一个安装和启停单元，一个 loader 行是一个插件实例。** profile 管理安装依赖、启用的 bundle 和用户配置。bundle 用 `dsh.bundle.patch` 指向包内补丁，通过 `insert` 注册行。行的 `id` 用于后续定位，`name` 指向插件包。

宿主按 **bundle → profile → home → 命令行 `--patch`** 的顺序应用补丁。后层同一行的 `config` **整段替换**，不深合并。不要用纯配置 bundle 覆盖 profile 设置，也不要把同一行的字段拆到多层。

```yaml
# 插件提供的 bundle patch
- insert:
    - id: my-plugin
      name: '@mbda9091/my-plugin'
      config: {}
```

```yaml
# 用户在后层停用同一行
- id: my-plugin
  disabled: true
```

- Web 设置页写 profile 根目录的 `cordis.patch.yml`。若保存时报 `overridden by a home patch or command-line overlay`，检查 home 和 `--patch` 是否再次定义同一行。需要由页面管理时，备份后把完整配置放到 profile 根补丁，移除更晚的同 ID 覆盖。
- 仓库安装器生成的配置需要[显式加载](../tool/README.md#加载默认配置)。依赖和 bundle 列表交给宿主插件管理器，不手改 profile 的包清单。切换 `link:` 到固定包用更新覆盖，不先删除链接依赖。
- 开发链接可访问源码目录，不能证明打包完整。安装后缺模块时，检查 `exports`、`files` 和 tarball 内容。替换已加载的 Host 后要重启，Client 按提示刷新，见 [Web 重载](../profiles/web/README.md#文件与重载)。

以上机制来自 DSH `0.2.1-rc.2` 的调研，不代表后续宿主各版本都已复验。当前开发约定见 [AGENTS](../AGENTS.md#4-插件形态)。

## 适用场景

各插件实际支持范围见[生成目录](../CATALOG.md)。本仓库按 `package.json` 中的 `dsh.targets` 校验、过滤安装并检查运行环境。两个字段都是非空、无重复的精确集合：

```json
{
  "dsh": {
    "targets": { "surfaces": ["web"], "platforms": ["linux", "mac"] }
  }
}
```

- `surfaces` 可选 `desktop`、`web`。`web` 指运行形态，不是指带界面。桌面内嵌界面也能运行时要同时声明两者。`headless` 暂不接受。`dsh.client.platform` 是加载平台，只能写 `web`。
- `platforms` 可选 `linux`、`mac`、`windows`。声明表示支持所有列出的形态和平台组合；不同组合需要不同能力时拆包。
- 插件 README 必须有“适用场景”二级标题。中英文 `meta.description` 使用[对应前缀](../AGENTS.md#55-本地化与图标)。运行 `node tool/dev.mjs check-targets` 校验，再用 `node tool/dev.mjs catalog` 更新目录。不要手改目录。
- Host 在 `apply` 第一行调用本包 `assertTarget(ctx, name)`，不匹配时抛错。先看 `process.versions.electron` 判断桌面，否则看 `profileContext.startedBundles` 是否含以 `/dsh-web-app` 结尾的包。两者都不是则为 `headless`。不要用 profile 名、环境变量或尚未就绪的 `webServer` 判断。系统平台按 `process.platform` 的 `linux`、`darwin`、`win32` 映射。
- `dev-install --all` 只能绕过开发安装筛选，不能绕过运行时检查。[正式安装](../tool/README.md#正式安装与状态查询)仅面向本机 Linux/macOS Web。跳过不等于卸载，`status` 仅展示兼容性。插件管理器场景徽章（原阶段 3）未实施。
