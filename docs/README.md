# 文档导航与状态清单

目标：`docs/` 顶层只保留本索引。日常操作看对应目录的 README，历史实施与验收记录查[归档索引](archive/README.md)，角色 Agent 单独看[专题导航](companion/README.md)。

## 当前使用与约定

[仓库与安全扫描](../README.md#安全扫描) · [环境与工具](../tool/README.md) · [开发 Web](../profiles/web/README.md) · [测试与 CI](../test/README.md) · [正式安装](../tool/README.md#正式安装与状态查询) · [插件开发](../plugins/README.md) · [插件目录](../CATALOG.md)

## 顶层清单

2026-12-17 盘点：除本页外共 **25 份**。其中 **8 份是跳转页，7 份已完成，9 份已实施但未收尾，1 份是草案**。状态按原文当轮范围记录，不代表当前版本重新验收。以下处理建议尚未执行。

### 已归档，仅剩跳转页（8）

先核对旧路径引用，再移除跳转页。下表左列是顶层文件，右列是应保留的正文。

| 顶层跳转页 | 原轮次结果与归档正文 |
|---|---|
| [日常环境独立运行](daily-environment-isolation-plan.md) | [已完成，后续移除启动器](archive/daily-environment-isolation-plan.md) |
| [DSH 0.3.0-rc.2 适配](dsh-0.3.0-rc.2-plan.md) | [已完成，macOS Web 隔离验证](archive/dsh-0.3.0-rc.2-plan.md) |
| [Web 通知机制](notification-host-design.md) | [已完成，用户确认 Web 人工验证](archive/notification-host-design.md) |
| [前台可读完成确认](notify-web-active-view-read-plan.md) | [已完成，通知插件 2.3.3](archive/notify-web-active-view-read-plan.md) |
| [外部目录审批](external-directory-authorization-plan.md) | [已废弃，原实现已删除](archive/external-directory-authorization-plan.md) |
| [本机配置系统](local-configuration-design.md) | [已废弃，保留前两阶段与 P0 记录](archive/local-configuration-design.md) |
| [OpenViking 伙伴方案](openviking-companion-plan.md) | [已废弃，未实施](archive/openviking-companion-plan.md) |
| [沙箱目录扩展](sandbox-directory-extension-plan.md) | [已废弃，未实施](archive/sandbox-directory-extension-plan.md) |

### 已完成，待归档（7）

| 方案 | 当轮完成范围 |
|---|---|
| [app-restart 停更](app-restart-archive-plan.md) | 插件已移出活跃集合，归档记录本身仍在顶层 |
| [desktop-notify 停更](desktop-notify-archive-plan.md) | 桌面通知插件已停更，活跃插件检查通过 |
| [DSH 0.2.2-rc.5 适配](dsh-rc5-adaptation-plan.md) | 旧宿主适配及当轮 macOS 验证 |
| [插件与测试目录整理](repository-layout-plan.md) | 插件、共享库和测试迁移，`6341f2c` |
| [内部开发测试与外部交付分离](development-delivery-separation-plan.md) | 按约定的 macOS 范围完成，其他平台和真实沙箱暂缓 |
| [旧配置系统清理](legacy-configuration-cleanup.md) | 旧初始化和迁移实现已删除，保留用户数据，`08ba3b8` |
| [跨标签页单通知与撤回](notify-web-read-dismiss-plan.md) | D0–D4 完成，Windows Edge 补验冷启动点击 |

### 已实施，待核对验收范围（9）

先判断原缺口是否仍需补验。若后续重构已取代原方案，归档时保留当轮实际结果，不把未执行项改成通过。

#### 工程重构三轮记录

[第一轮：研发流程轻量化](archive/scripts-refactoring-plan.md#wireit-close)已完成并归档，不计入顶层。第二、三轮仍在顶层：

| 方案 | 当轮状态 | 待确认 |
|---|---|---|
| [第二轮：工程维护轻量化](engineering-maintainability-plan.md) | 四批已实施，`c92a494` 切换为按变更验证 | macOS 验收 |
| [第三轮：工具与测试分离](tool-and-test-layout-plan.md) | M1–M4 已实施，`f33b483`；Linux 全仓与差异验证各 79/79 | macOS 和远程 CI |

#### 其他工程与插件记录

| 方案 | 当轮状态 | 待确认 |
|---|---|---|
| [开发环境隔离](development-environment-plan.md) | M1–M6 已实现，现存能力有 macOS CI 记录 | 原轮次跨平台证据不完整，是否按历史范围归档 |
| [脚本职责与指定 profile 安装](script-scope-and-profile-install-plan.md) | 已实现，macOS 自动化证据已核对 | 旧安装流程已调整，是否仍需补平台验收 |
| [对话压缩次数标签](conversation-compaction-count-plan.md) | Linux Web A1–A6 通过 | macOS 实机验收 |
| [Codex 订阅登录](codex-subscription-login-plan.md) | 首版已交付，用户确认预览登录正常 | 真实推理、自然刷新；极端竞争暂缓 |
| [Codex 额度展示](codex-quota-display-plan.md) | 输入框已实现并通过自动化验证 | 真实账号验证、完整模型选择面板 |
| [用户提问提醒](notify-web-question-plan.md) | 已交付，用户确认通知恢复 | A9 点击与撤回未单独记录 |
| [目标完成通知判定](notify-goal-completion-plan.md) | 已修复过早通知，自动化与用户初验通过 | 嵌套任务、重启恢复等专项是否仍需补验 |

### 草案，待决定（1）

[Codex 原生压缩与上下文管理](codex-native-compaction-plan.md)仅有初步方案，未实施、未验收。它与已交付的压缩次数标签是两项独立需求。下一步确认是否继续。
