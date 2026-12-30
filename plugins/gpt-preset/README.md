# gpt-标准模式

新建会话选择 **gpt-标准模式**，再选择所需模型。它不会改变默认工作模式或自动选模型。仅 `openai-codex / gpt-6.3-astra` 使用 90% 的自动压缩比例和 4096 tokens 的预留。其他路由仍使用 Standard 的策略（90%、预留 32768）。

本包 0.3.0 仅适配 DSH `0.4.0-rc.2`，使用 rc.1 时请保留 0.2.0。DSH `0.4.0-rc.2` 按 `floor(min(窗口 × 比例, 窗口 − 预留))` 触发，不再扣除正常回复上限。以 272000 tokens 窗口为例，目标路由在 244800 触发，Standard 在 239232 触发。`maxTokens: 32768` 仅限制摘要输出，实际上限还会按摘要输入和安全余量下调。若调整模型窗口或比例，须确保触发时至少留出 21846 tokens，才能满足本规则的最低摘要输出 16384 tokens。

默认沿用 Standard，在检查点中引用近期对话（最多为窗口的 16% 且不超过 32768 tokens）。若自定义规则原来设置了 `retainRatio`，请同时设置 `retainTail: true` 才能保留原始消息尾部，否则移除 `retainRatio`。

## 适用场景

Linux、macOS 上的 DSH Web（PC），版本须符合包的 `engines.dsh`。预设 ID 为 `gpt`，Loader 行为 `gpt-preset`。这是纯配置包，不注册全局钩子，也不依赖其他自定义插件。

## 安装与回退

在仓库根目录运行 `node tool/dev.mjs test real gpt-preset` 验证固定包。确认目标 profile 中没有其他包占用上述 ID 后，用 `node tool/install.mjs gpt-preset --profile my-web --dry-run` 预览；将 `my-web` 换成已存在的目标，确认后去掉 `--dry-run` 安装。按提示重启。

需要回退时先用 Standard 新建会话，再禁用或移除本包。原会话不会自动迁移，若无法恢复请重新安装匹配版本的包。请勿在编辑器保存完整的预设覆盖，否则更高优先级的配置可能遮蔽更新。

## 配置与同步

调整数值只改插件内的 `policy.yml`；新增策略字段、修改校验或同步 Standard 结构时，修改插件内的 `build/preset.ts` 和专属测试。生成器只在仓库构建时运行，不随包交付。

仓库中只维护 `policy.yml` 的精确模型规则，不读用户对 Standard 的本地编辑。升级仓库 DSH 时同步 `engines.dsh`、锁文件和包版本，运行 `node tool/dev.mjs build --check` 与 `node tool/dev.mjs build`，再执行真实验证。构建从工作区 DSH 随附的 Standard 生成完整声明，保留原生工具、技能、提示词及委派配置。遇到压缩配置或结构冲突先审查上游，不要手改生成文件。只升级本机 DSH 不会更新已安装的预设。
