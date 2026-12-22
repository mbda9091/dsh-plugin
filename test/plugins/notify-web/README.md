# notify-web 验收规范

验收从会话事件到插件调用浏览器 Web API，再从浏览器回调到插件完成导航、确认和撤回。**检查插件发出了什么请求、怎样处理返回值和回调，不要求证明操作系统实际展示了横幅。** 浏览器与系统的原生集成不作为发版条件。

## 自动化验收

从仓库根目录运行 `node tool/dev.mjs test real notify-web --test-browser chromium`。按[测试指南](../../README.md)核对本次固定包的 v3 报告和[浏览器用例清单](real/cases.json)。单测通过不能代替加载、Host 和浏览器检查。按实际执行的浏览器和分支记录结果，不用组数推断覆盖范围。

| 环节 | 应观察的结果 | 主要断言入口 |
|---|---|---|
| 来源与时序 | 普通根和分叉只报自己的新完成；未自动继续的 Goal 不拦独立回复。目标操作、中间轮、子任务及过期候选不报成功，主 Agent 汇总后再判定。 | [完成判断](unit/notify-completion.test.ts)、[分叉与 Goal](real/fork-completion.ts) |
| 投递与权限 | 按配置、权限和结束原因判定；检查通知 ID、目标会话、tag、标题和正文。拒绝权限不投递，调用失败不能记录为成功。 | [浏览器组](real/web-l5.ts)、[Client](unit/notify-web-client.test.ts)、[投递与恢复](unit/notify-web-client-d3.test.ts) |
| 阅读与撤回 | 仅可见、获焦且主视图为目标时自动已读。失焦或隐藏时不确认新完成，恢复阅读后确认并关闭对应通知。提问和审批按各自请求撤回。 | [焦点与隐藏](real/fork-completion.ts)、[已读边界](unit/notify-web-client-d3.test.ts)、[审批与提问](real/web-l5.ts) |
| 去重与恢复 | 按会话和源序号统计所有相关页面的新增调用及关闭顺序，不只看最终列表。跨页不重复，读 A 不清 B，重连不重报已读，下一轮仍可投递。 | [跨页、替换和刷新](real/fork-completion.ts)、[重放与旧数据](unit/notify-web-client-d3.test.ts) |
| 点击与导航 | 调用插件注册的点击处理函数，检查关闭、确认及实际选中的会话；另测 Worker 聚焦已有页或打开新页、导航失败不回报成功。 | [分叉点击](real/fork-completion.ts)、[Worker](unit/notify-web-host.test.ts)、[导航恢复](unit/notify-web-client-d3.test.ts) |

## 哪些输入可以模拟

- 焦点和可见性可在目标页控制 `hasFocus()`、`visibilityState`、`hidden`，更新后分别派发窗口 `focus` / `blur` 或文档 `visibilitychange`。标明输入来源，核对投递前后的已读值及恢复后的关闭状态；另用隐藏但焦点为真的输入排除仅凭失焦通过的情况。只证明插件响应正确，不声称发生真实窗口切换。
- 可用通知记录器替代 `Notification` 或 Service Worker 通知接口，记录调用并触发真实插件回调。不能由替身自行导航、写已读或决定应否通知。验证分叉来源时必须走真实分叉和新回合，不能以合成结束事件代替。
- 对静默场景先确认回合结束或对应事件已处理，再核对无额外调用。缺少必要输入、跳过或只观察到超时不算通过。可复用共同投递路径的参数断言，但每个独有入口仍需验证身份和分支结果。

## 可选兼容性排查

需要区分 Web API 调用与系统展示差异时，按[原生通知手动专项](acceptance/README.md)记录系统、浏览器、权限及现象。真实隐藏、系统横幅、通知中心和系统点击回传单独记录；未执行不阻塞插件验收，也不记为通过。若发现插件传参或回调处理错误，仍按插件缺陷处理。
