# 文档导航

## 日常指南

- [仓库与安全扫描](../README.md#安全扫描)：首次检出时准备提交钩子，提交被拦截时核对扫描工具和检查结果。
- [开发 Web](../profiles/web/README.md)：查看开发用 Web profile 的配置模板，区分开发环境和日常使用的配置。
- [插件开发](../plugins/README.md)：了解 Host 与 Client 的加载方式、配置覆盖顺序，以及插件如何声明适用场景。
- [插件目录](../CATALOG.md)：按插件查看功能、版本和适用平台，确认目标环境支持哪些插件。
- [构建与打包](../tool/README.md)：从单插件构建到生成正式安装包，查阅命令参数、依赖和环境变量。
- [测试与 CI](../test/README.md)：按改动选择单测、真实验证或全仓回归；失败时从报告定位用例、日志和浏览器现场。
- [正式安装](../tool/README.md#正式安装与状态查询)：核对固定包的验收资格，预览指定 profile 的变更，安装后查询状态。

## 进行中的方案

- [预设生成器下沉](plans/preset-generator.md) · 待验收 · GPT 插件自行派生 Standard 并校验策略；单独修改生成器或策略仅选本插件。macOS 回归通过，Linux 待验证。
- [GPT 压缩预算调整](plans/gpt-preset-budgets.md) · 待验收 · Astra 安全预留降到 4096，摘要上限提高到 32768，近期历史保留比例可独立配置。macOS 隔离验证和基线 CI 通过，Linux 待验证。
- [gpt-标准模式](plans/gpt-preset.md) · 待验收 · 从官方 Standard 生成独立预设，仅调整 Astra 压缩比例和预留。macOS 已验证跨插件版本恢复和分叉；热升级后已运行的会话保留旧策略，重启恢复后用新版。Linux 待验证。

## 长期专题

- [角色 Agent](companion/README.md)：研究角色如何记住共同经历、回应纠正并保持自身立场，以及这些能力对长期交流的影响。

## 历史归档

- [归档索引](archive/README.md)
