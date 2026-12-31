# 测试与评审路径

## 先验证五条产品行为

| 维度 | 推荐操作 | 通过条件 | 可复现证据 |
| --- | --- | --- | --- |
| 完成度 | 首页点击「体验自动验收」，发送计数器示例；构建中刷新 | 续接当前阶段，不重复规划；生成后点击、刷新，计数仍在 | [阶段续接](../scripts/goal.test.mjs)、[真实站点脚本](../scripts/live-goal.mjs) |
| 工程思维 | 新增「清零」，查看 V2 的「历史验收」，再恢复 V1 | 自动复验原交互且不另发生成请求；代码与工作集恢复，历史不被覆盖；运行数据不随版本回滚 | [复验清单](../src/goal/regression.test.ts)、[线上实测脚本](../scripts/live-regression.mjs) |
| 用户体验 | 320px 窄屏切换对话与预览，断网输入需求，恢复网络 | 控件可达，草稿保留且不会自动发送；加载失败可重试 | [键盘与移动端](../scripts/ux-coverage.test.mjs)、[离线草稿](../scripts/offline.test.mjs) |
| 创新与扩展 | 在插件中心安装「产品预约页」，关闭面板后发送 `/launch 周末花市`，修改受众并填入草稿 | 两个参数都进入草稿，切到目标模式，不会自动发送或新增版本。刷新后仍有该命令 | [安装步骤](workflow-plugins.md)、[插件中心回归](../scripts/plugin-center.test.mjs)、[服务端工具契约](../server/plugins/catalog.test.ts) |
| 可交付性 | 导出 ZIP，分享后用新窗口复制并撤销原链接 | 归档可独立运行；副本数据独立，原链接失效 | [归档](../scripts/preview.test.mjs)、[分享与并发修改](../scripts/share.test.mjs) |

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
npm run coverage
```

`verify` 依次运行离线单元/集成测试、严格类型检查和生产构建、Chromium 端到端测试、39 项[评测器自测](evals.md)。CI 在 push 和 PR 时执行同样的检查。端到端脚本绑定随机本机端口，使用临时分享存储，服务端模型密钥留空。浏览器测试替换生成响应，但使用真实页面、存储、iframe、归档和分享 HTTP 服务。

### 源码覆盖率

本地基线：**262 项单元与集成测试 + 160 项浏览器测试 + 39 项评测器自测 = 461 项**。下表来自 Node 26 + Chromium 156 的同一次合并采集；只有前两组用于计算工作室源码覆盖率，不含评测器自测和真实模型抽测。每次提交以对应的 CI 报告为准。

| 指标 | 已执行 / 总数 | 覆盖率 |
| --- | ---: | ---: |
| 行 | 3440 / 3440 | 100% |
| 语句 | 4344 / 4344 | 100% |
| 函数 | 925 / 925 | 100% |
| 分支 | 4268 / 4268 | 100% |

另跑 `npm run coverage`，任何测试失败或**行、语句、函数、分支任一低于 95%** 都会使检查失败。两次运行的是同一批用例，不能把数量相加。打开 `.local/coverage/index.html` 查看每个文件未命中的行和分支；机器可读结果在同目录的 `coverage-summary.json` 和 `coverage-final.json`。也可在 [CI](https://github.com/qinains/AtomsDev/actions/workflows/check.yml) 查看本次提交的 Summary 或下载 `source-coverage`（保留 14 天）。

- **分母**：[采集脚本](../scripts/coverage.mjs)在临时副本对 `server/`、`shared/`、`shared.ts`、`src/` 下的 JS、TS、TSX 用 Istanbul 转译前插桩，包括未被加载的文件以及原始导入的验收驱动。按可执行语句的源码位置统计，不统计类型、声明、测试、构建与运维脚本、导出模板、依赖、样式或模型动态生成的代码。字符串中动态执行的脚本不会产生独立的源码计数。
- **合并**：[测试钩子](../scripts/coverage-hook.mjs)收集 Node 子进程和 Chromium 文档及 iframe 的执行计数。每个文档只合并最后一次快照；Vite 构建过程不计入。插桩副本结束即清理，不替换正常构建目录，不发布到线上。
- **Worker**：临时插桩副本中，源码格式化 Worker 在每次发送结果前上报累计计数，每个实例只合并最后一次快照。未响应便被终止的任务没有可合并计数。浏览器测试另行验证实际高亮、格式切换、复制与加载失败回退。
- **控制器**：[独立测试视图](../scripts/controller.test.mjs)只替换展示组件，使用真实 React 和 IndexedDB，直接验证双击、过期操作、写入失败、失联续接和分享防重。真实界面交互另由端到端用例覆盖。
- **解释**：这是工作室实现的测试覆盖率，不是生成应用的业务覆盖率，也不是生成成功率。共享的同一行代码即使只走了一条路径也可能记为已覆盖，所以分支单独设门槛。

### 回归矩阵

| 位置 | 主要断言 |
| --- | --- |
| [首页入口](../scripts/home-ux.test.mjs) | 320px 入口可见，网页和手机示例不同；已有输入需要确认，附件与插件命令不被替换；最近项目显示待处理状态和断点到期时间 |
| [跨版本复验](../scripts/goal.test.mjs) | 故意让 V2 的加一变为加二，检查中刷新不重发；报告指出退化，修复建议不覆盖草稿；V3 恢复通过、取消勾选、恢复 V1。停止检查保留源码，不报通过 |
| [一句话目标](../scripts/goal-intake.test.mjs) | 弹窗带入草稿，点「开始」直接规划；裸命令零请求，明确需求直接构建，模糊需求刷新仍待确认，确认复用原验收项，修改只回填，保留原需求不覆盖已有版本 |
| [目标调度](../src/goal/run.test.ts)、[目标网关](../server/http/goal.test.ts)、[目标 Agent](../server/agent/goal.test.ts) | 损坏的检查点、虚假通过、越权写入、修复缺少依据、人工项撤销、重试上限 |
| [目标全流程](../scripts/goal.test.mjs)、[验收驱动](../scripts/goal-checks.test.mjs)、[报告](../scripts/goal-ui.test.mjs) | 首版点击后错误地变为 2，真实 iframe 验收失败，修复成 1 后复验；再次失败明确标注，限流暂停不循环，检查期间刷新不重新生成 |
| [服务入口](../server/http/startup.test.ts)、[HTTP](../server/http/app.test.ts) | 临时配置启动服务、流式回环模型、配额与日志、超限上传及连接处理 |
| [媒体与预览异常](../scripts/media-coverage.test.mjs) | Office 恰好达到字数上限、共享单元格引用缺失、文档损坏及预览模块加载失败 |
| [Agent](../server/agent/agent.test.ts) | 工具选择、增量编辑、取消、配额、异常草稿与有限重试 |
| [历史](../server/agent/history.test.ts) | 顺序与完整批次、调用不重放、撤回未接受的编辑、原档案不可被检查点反向修改、容量边界 |
| [Chat](../server/agent/provider.test.ts)、[Responses](../server/agent/responses.test.ts)、[Messages](../server/agent/anthropic.test.ts) | SSE 分片、UTF-8、并行调用、缓存字段、完整工具批次回放、响应损坏与断流 |
| [服务端模型配置](../server/http/providers.test.ts) 与 [真实回环上游](../server/http/provider-wire.test.ts) | ID 白名单、默认值、敏感字段隔离、错误配置、User-Agent 和环境变量头、三协议完整生成、共享配额 |
| [模型切换](../scripts/providers.test.mjs) | 选择持久化、不同协议复用同型号、双标签页接回原模型、失效选项回退与移动端交互 |
| [输入插件](../scripts/composer-menu.test.mjs) 与 [计划流程](../scripts/planning.test.mjs) | 工具不覆盖草稿、网页高级设置、手机菜单定位、刷新保留计划、编辑确认、放弃、已有应用继续可用 |
| [插件中心](../scripts/plugin-center.test.mjs) · [在线安装](../src/workflow-registry.test.ts) · [模型创作](../server/plugins/author.test.ts) | 命令解析、权限预览、URL 白名单和下载上限、显式安装与更新、跨标签冲突、取消、停用、卸载、草稿不自动发送 |
| [上下文管理](../server/agent/history.test.ts) · [自主检索](../scripts/eval/context.test.mjs) | 折叠检索、显式引用、拒绝与回滚、转义后长度限制、临时工具隔离、真实盲测不把系统召回算作主动检索 |
| [只读计划](../server/agent/planning.test.ts) | 工具允许清单、禁止构建副作用、拒绝无效计划、取消、确认后只向本轮模型传递计划 |
| [文档](../scripts/documents.test.mjs)、[附件交互](../scripts/attachments.test.mjs) 和 [服务端校验](../server/http/attachments.test.ts) | PDF 同源 Worker、Office 正文、拖放与粘贴、截断和预览、图片格式与尺寸、模型识图能力、失败移除、重连接回、完成后清理 |
| [校验](../server/agent/validate.test.ts) | 文件清单、依赖、按钮和脚本语法、内联事件处理器 |
| [Expo Agent](../server/agent/expo.test.ts)、[React Agent](../server/agent/react.test.ts) 与 [TSX 网关](../server/http/expo.test.ts) | 入口与依赖白名单、工具隔离、只读计划、增量修复、不执行生成代码、拒绝跨格式写入 |
| [Expo](../scripts/expo.test.mjs)、[React](../scripts/react.test.mjs) 与 [手机](../scripts/expo-ui.test.mjs) / [桌面](../scripts/react-ui.test.mjs) | 320px 入口、设备框、真实 hooks 和事件、刷新、源码、组件、图标、样式、ZIP 结构和离线交互、Expo 分享副本 |
| [工具注册](../server/plugins/catalog.test.ts) 与 [搜索](../server/agent/plugins/search-files.test.ts) | 插件按需启用、重名拒绝、增量搜索、输出边界 |
| [网关](../server/http/app.test.ts) 与 [配额](../server/http/limits.test.ts) | 来源、输入、滚动时间窗、IPv6 分组、全局/单来源并发、重启恢复与脱敏错误 |
| [分享存储](../server/http/shares.test.ts) | 重启后读、过期、容量、并发、访问码与撤销权限分离、摘要保存、旧格式兼容、限频、响应字段 |
| [格式化](../src/ui/formatSource.test.ts)、[高亮](../src/ui/sourceTokens.test.ts)、[源码浏览](../scripts/preview.test.mjs) | 语法错误与加载失败回退、原文保真、实体文本、切换格式、复制与 ZIP 不变 |
| [预览模块](../src/preview/preview.test.ts) | HTML 合并、存储限额与消息来源、静态缩略图、独立 ZIP |
| [工作区](../scripts/studio.test.mjs) | 多轮修改、失败与取消、上下文、历史恢复、项目管理、移动端、真实注册清单的展示契约 |
| [交互预览](../scripts/preview.test.mjs) | 本地表单、禁止外发、特殊字符持久化、代码与预览切换、异常反馈及人工触发修复 |
| [源码目录](../scripts/preview.test.mjs) · [Expo](../scripts/expo.test.mjs) · [React](../scripts/react.test.mjs) | 目录折叠、隐藏文件开关、选中隐藏文件后关闭开关回到入口、模板和 ZIP 内容一致、360px 窄屏选文件自动收起 |
| [访客流程](../scripts/share.test.mjs) | 固定版本、无顶栏全屏、访问码校验与刷新、跨浏览器存储隔离、复制、撤销、删除、跨标签页冲突与补偿撤销 |
| [任务流](../server/http/runs.test.ts) 与 [重连](../scripts/reconnect.test.mjs) | 单次付费请求、网络中断、游标续读、刷新回放、终态过期、显式取消、心跳、内存上限 |
| [预算断点](../server/http/checkpoints.test.ts) · [浏览器](../scripts/budget-resume.test.mjs) | 相同任务绑定、额度预留、消费一次、刷新与双击、普通构建和目标阶段恢复、失效与放弃断点；不会把中间草稿提交为版本 |
| [局部读取](../server/agent/read-files.test.ts) · [工作集](../server/agent/history.test.ts) · [真实十轮题](evals.md#长任务对照复测) | 读取区间、早期工具证据折叠、保留最近完整批次、恢复不重放，单独报告各轮调用量和终态交互 |
| [离线编辑](../scripts/offline.test.mjs) | 断网禁止发送，首页与项目草稿分离，恢复网络不自动发送 |

真实断线验收：`node scripts/live-reconnect.mjs https://atomsdev.lninl.com`。脚本消耗一次线上生成，在收到进度后断网、联网并在任务仍运行时刷新。断言只有一个 POST，后续 GET 沿用同一任务标识，只产生一个版本。

真实附件验收：`node scripts/live-attachments.mjs https://atomsdev.lninl.com "DeepSeek Chat"`。每次运行消耗一次推理任务。随机生成文档标题和一张带六位数字的 JPEG，不将两项答案写进需求和文件名，校验生成页面同时呈现二者。末尾参数可改为其他已启用的识图连接名称。

## 真实推理与回归策略

首页到第二版：`node scripts/live-regression.mjs --live https://atomsdev.lninl.com`。通过站点默认连接发送 3–4 个任务，若首版用完 3 次额度，等首个滚动窗口到期再提交修改。验证首版点击和刷新、第二版历史复验、清零再累加、再次刷新，以及普通修改只增加一个 POST。不加 `--live` 不调用模型。不要与下面的其他脚本连续运行。

目标澄清：`node scripts/live-intake.mjs https://atomsdev.lninl.com`。只发送两个只读规划任务，不构建。对照「做一个习惯打卡应用」和明确计数规则的需求，分别检查是否返回待确认建议，以及验收项格式。它只验证两个样本的判断，不代表所有自然语言分类都正确。与下面的完整构建脚本分开执行，避免触发分钟限额。

目标模式：`node scripts/live-goal.mjs https://atomsdev.lninl.com`。会消耗 2–3 次任务额度。使用随机标题，先检查模型是否提出可执行的点击步骤，再对右侧应用独立操作，确认 0 → 1 → 刷新仍为 1、报告保留、只写入一个版本、刷新没有新 POST。见[实测截图](goal.png)。模型输出有随机性，真实验证不能替代稳定的离线回归。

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
