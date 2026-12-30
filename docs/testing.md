# 测试与评审路径

## 先验证五条产品行为

| 维度 | 推荐操作 | 通过条件 |
| --- | --- | --- |
| 完成度 | 保持首页默认「网页」，创建番茄钟，运行、暂停、刷新，再要求新增重置 | 能实际交互，新增需求不会清空项目；失败可重试 |
| 工程思维 | 对照同一项目上下文、V1 和 V2，恢复 V1 | 新版本恢复当时的代码与记忆，操作不删除后续版本 |
| 用户体验 | 在窄屏打开、切换对话与预览，查看源码、下载 ZIP | 主要操作可达，桌面端切换源码不重启预览，ZIP 可独立使用 |
| 创新与扩展 | 打开「扩展能力」，按 [开发指南](plugins.md) 在本地停用一个工具 | 界面和模型工具清单同步变化；不修改 Agent 循环即可注册新工具 |
| 可交付性 | 发布分享，用无痕窗口打开，复制后撤销原链接 | 访客有独立的运行数据，无法改动原应用；原链接重新打开失效 |

## 核对首页入口

桌面和 320px 窄屏都应只显示「网页」「手机应用」两个创建入口。先输入一段需求，再切换选项，确认草稿保留且不会自动发送。

手动发送会调用当前配置的模型；无需真实推理时使用下方离线测试。分别从首页新建项目，核对生成请求和成功版本的源码：

| 操作 | `POST /api/generate` 的 `target` | 源码入口 |
| --- | --- | --- |
| 「网页」直接发送，或「+ → 高级设置 → 通用网页」 | 省略（默认 `app`） | `index.html` |
| 「网页 → + → 高级设置 → 展示网站」 | `web` | `index.html` |
| 「网页 → + → 高级设置 → React 工程」 | `react` | `src/App.tsx` |
| 「手机应用」直接发送，无需选择 Expo | `expo` | `app/index.tsx` |

重新打开已有项目再修改，确认源码格式不变。切换预览设备宽度不应改变生成目标。

## 默认测试不调用付费模型

```bash
npm ci
npx playwright install chromium --only-shell
npm run verify
```

`verify` 依次运行离线单元/集成测试、严格类型检查和生产构建、Chromium 端到端测试。CI 在 push 和 PR 时执行同样的三层检查。端到端脚本绑定随机本机端口，使用临时分享存储，服务端模型密钥留空。浏览器测试替换生成响应，但使用真实页面、存储、iframe、归档和分享 HTTP 服务。

| 位置 | 主要断言 |
| --- | --- |
| [Agent](../server/agent/agent.test.ts) | 工具选择、增量编辑、取消、配额、异常草稿与有限重试 |
| [历史](../server/agent/history.test.ts) | 顺序与完整批次、调用不重放、撤回未接受的编辑、原档案不可被检查点反向修改、容量边界 |
| [Chat](../server/agent/provider.test.ts)、[Responses](../server/agent/responses.test.ts)、[Messages](../server/agent/anthropic.test.ts) | SSE 分片、UTF-8、并行调用、缓存字段、完整工具批次回放、响应损坏与断流 |
| [服务端模型配置](../server/http/providers.test.ts) 与 [真实回环上游](../server/http/provider-wire.test.ts) | ID 白名单、默认值、敏感字段隔离、错误配置、User-Agent 和环境变量头、三协议完整生成、共享配额 |
| [模型切换](../scripts/providers.test.mjs) | 选择持久化、不同协议复用同型号、双标签页接回原模型、失效选项回退与移动端交互 |
| [输入插件](../scripts/composer-menu.test.mjs) 与 [计划流程](../scripts/planning.test.mjs) | 工具不覆盖草稿、网页高级设置、手机菜单定位、刷新保留计划、编辑确认、放弃、已有应用继续可用 |
| [只读计划](../server/agent/planning.test.ts) | 工具允许清单、禁止构建副作用、拒绝无效计划、取消、确认后只向本轮模型传递计划 |
| [文档](../scripts/documents.test.mjs)、[附件交互](../scripts/attachments.test.mjs) 和 [服务端校验](../server/http/attachments.test.ts) | PDF 同源 Worker、Office 正文、拖放与粘贴、截断和预览、图片格式与尺寸、模型识图能力、失败移除、重连接回、完成后清理 |
| [校验](../server/agent/validate.test.ts) | 文件清单、依赖、按钮和脚本语法、内联事件处理器 |
| [Expo Agent](../server/agent/expo.test.ts)、[React Agent](../server/agent/react.test.ts) 与 [TSX 网关](../server/http/expo.test.ts) | 入口与依赖白名单、工具隔离、只读计划、增量修复、不执行生成代码、拒绝跨格式写入 |
| [Expo](../scripts/expo.test.mjs)、[React](../scripts/react.test.mjs) 与 [手机](../scripts/expo-ui.test.mjs) / [桌面](../scripts/react-ui.test.mjs) | 320px 入口、设备框、真实 hooks 和事件、刷新、源码、组件、图标、样式、ZIP 结构和离线交互、Expo 分享副本 |
| [工具注册](../server/plugins/catalog.test.ts) 与 [搜索](../server/agent/plugins/search-files.test.ts) | 插件按需启用、重名拒绝、增量搜索、输出边界 |
| [网关](../server/http/app.test.ts) 与 [配额](../server/http/limits.test.ts) | 来源、输入、滚动时间窗、IPv6 分组、全局/单来源并发、重启恢复与脱敏错误 |
| [分享存储](../server/http/shares.test.ts) | 重启后读、过期、容量、并发、无权撤销、删除、响应字段 |
| [预览模块](../src/preview/preview.test.ts) | HTML 合并、存储限额与消息来源、静态缩略图、独立 ZIP |
| [工作区](../scripts/studio.test.mjs) | 多轮修改、失败与取消、上下文、历史恢复、项目管理、移动端、真实注册清单的展示契约 |
| [交互预览](../scripts/preview.test.mjs) | 本地表单、禁止外发、特殊字符持久化、代码与预览切换、异常反馈及人工触发修复 |
| [访客流程](../scripts/share.test.mjs) | 固定版本、跨浏览器存储隔离、复制、撤销、删除、跨标签页冲突与补偿撤销 |
| [任务流](../server/http/runs.test.ts) 与 [重连](../scripts/reconnect.test.mjs) | 单次付费请求、网络中断、游标续读、刷新回放、终态过期、显式取消、心跳、内存上限 |
| [离线编辑](../scripts/offline.test.mjs) | 断网禁止发送，首页与项目草稿分离，恢复网络不自动发送 |

真实断线验收：`node scripts/live-reconnect.mjs https://atomsdev.lninl.com`。脚本消耗一次线上生成，在收到进度后断网、联网并在任务仍运行时刷新。断言只有一个 POST，后续 GET 沿用同一任务标识，只产生一个版本。

真实附件验收：`node scripts/live-attachments.mjs https://atomsdev.lninl.com "DeepSeek Chat"`。每次运行消耗一次推理任务。随机生成文档标题和一张带六位数字的 JPEG，不将两项答案写进需求和文件名，校验生成页面同时呈现二者。末尾参数可改为其他已启用的识图连接名称。

## 真实推理与回归策略

真实模板验收：以下两条分别走「网页 → + → 高级设置 → React 工程」和「手机应用」，各消耗一次模型任务。使用随机标题创建计数器，验证增量点击、TSX 源码与导出的 ZIP 一致，并检查脚手架文件。只在隔离预览内执行生成物。

```bash
node scripts/live-stack.mjs https://atomsdev.lninl.com react
node scripts/live-stack.mjs https://atomsdev.lninl.com expo
```

完整工程检查是独立步骤，不在每次生成时运行。解压、审查源码后在独立环境按 [React](../templates/react/README.md) 或 [Expo](../templates/expo/README.md) 说明安装与构建。React 需检查 lint、typecheck、build；Expo 需检查 lint、tsc 和 export-web，另可导出 iOS 与 Android 资源。生成 JS 资源包不等于验证了原生安装、权限或设备行为。

真实计划验收：`node scripts/live-plan.mjs https://atomsdev.lninl.com`。先规划，再刷新并加入随机标题，批准后验证仅出现一个版本，且计数器可点击。共发起两次推理任务。

真实模型存在随机性，单独运行 [两轮 API](../scripts/smoke.mjs)、[线上交互](../scripts/browser.mjs)、[番茄钟](../scripts/timer.mjs)。它们不是 CI 自动运行的固定夹具。番茄钟用短指令生成，验证开始后时间变化和暂停后时间不变。浏览器脚本通过可见文字及控件定位，失败时需区分模型未遵守元素约定与平台本身的故障。

出现问题时，先保留最小输入和失败状态，不记录真实凭据或整段项目正文；优先编写可重复失败的隔离测试，再修复并跑全套。例如，历史检查点被修改会影响原记录，先写入断言暴露引用泄漏，再隔离返回对象；浏览器表单用例则发现脚本可运行但表单处理函数没有触发，在开放本地事件的同时验证 CSP 仍阻止原生外发。

当前自动化集中在 Chromium 和单机存储，未验证全浏览器矩阵、高并发、长时间多实例一致性；通过用例数不是覆盖率。
