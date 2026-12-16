# 本地安全扫描

本仓库使用 my-py-utils 提供并入库的安全扫描脚本及 Git 原生 hook，要求 Git **2.54.0 及以上**和 uv **0.13.0 及以上**。初始化和提交扫描不依赖全局 `repo-security` 命令。当前安装脚本支持 Linux/macOS。

准备上述工具、普通 Node 26.15.0 和 pnpm 11.28.5 后，在新 clone 的仓库执行：

```sh
sh tool/init.sh
```

初始化先检查工具版本，再执行 `pnpm install --frozen-lockfile`，最后注册并核对两个本地钩子。提交前安全扫描失败阻断提交；推送前只尝试清理过期现场，失败告警。注册失败恢复原钩子配置，修复原因后重跑初始化。单独运行 `pnpm install` 不会注册或修复钩子。

已有克隆升级后，请在首次推送前重跑 `sh tool/init.sh`。初始化会将仓库原有的 `scripts/git-hooks.mjs pre-push` 注册迁移到 `tool/git-hooks.mjs pre-push`，不覆盖自定义命令。旧入口已删除，未迁移时推送不会执行清理。

GitHub Actions 在初始化前准备 uv 并检查、按需升级 Git。无 Git 元数据源码副本的冻结安装只验证依赖隔离，不代表钩子验收。

安装脚本会按锁文件准备 Python 3.13、Semgrep 和 Presidio，并校验固定版本 Gitleaks 的下载摘要。首次安装可能需要联网，重复执行脚本会校验并复用本地工具。工具及本机安装记录保存在 `.security/.venv/`、`.security/bin/` 和 `.security/install-manifest.json`，不入库。

安装脚本在仓库本地 Git 配置中注册 `hook.repo-security.command = ./.security/hooks/pre-commit`、`hook.repo-security.event = pre-commit`。提交时自动扫描本次暂存变更，发现问题或安装未就绪时阻止提交。不创建 `.git/hooks/pre-commit` 分发器或 `pre-commit.d/10-security` 链接。

需要单独修复扫描环境时，也可以直接运行 `.security/setup.sh`；此入口不更新仓库中的安装代码。需要更新或重装标准文件时，可选用全局 `repo-security setup .`；完整诊断可选用 `repo-security doctor .`。

手动扫描命令：

```sh
# 本次暂存变更
.security/run staged

# 当前提交
.security/run head

# 所有本地引用可达的提交历史
.security/run history
```

Gitleaks 检查密钥，Semgrep 使用本地规则检查代码，Presidio 检查个人信息。规则分别位于 `.security/gitleaks.toml`、`.security/semgrep.yml` 和 `.security/policy.json`。仓库原有自定义规则由安装记录保留；推送前没有自动 hook 检查，完整历史检查需手动执行。
