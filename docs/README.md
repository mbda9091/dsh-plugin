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

- [分叉会话完成通知漏发](plans/notify-web-fork-completion.md) · 待验收 · 3.0.9 修复原对话及分叉中未自动继续的 Goal 拦截普通回复的问题。单插件 27/27，真实隐藏与系统横幅未实测。
- [CI 增加 Linux Firefox 兼容性回归](plans/linux-firefox-ci.md) · 待实施 · 保留 Ubuntu、macOS Chromium 检查，仅在 Ubuntu 增加 Firefox 回归，手动全仓运行三个组合。

## 长期专题

- [角色 Agent](companion/README.md)：研究角色如何记住共同经历、回应纠正并保持自身立场，以及这些能力对长期交流的影响。

## 历史归档

- [归档索引](archive/README.md)
