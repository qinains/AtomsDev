# AtomsDev · AI 应用工作室

[在线体验](https://atomsdev.lninl.com) · [实现与验收说明](docs/design.md) · [测试矩阵](docs/testing.md) · [模型与请求头](docs/providers.md) · [插件开发](docs/plugins.md) · [预览与导出](src/preview/README.md)

用自然语言生成可交互的单页应用。在同一个工作区试用、提出修改、检查代码、回退版本或下载完整 ZIP。无需注册，第一次访问可直接点击示例填入需求。

[![持续集成](https://github.com/qinains/AtomsDev/actions/workflows/check.yml/badge.svg)](https://github.com/qinains/AtomsDev/actions/workflows/check.yml) · [源码覆盖率与验证路径](docs/testing.md) · [模型回归评测与实测数据](docs/evals.md) · [无需密钥的失败修复用例](scripts/goal.test.mjs)

![工作室首页](docs/home.png)

## 两分钟体验

1. 保持首页默认的「网页」，输入「做一个蓝色喝水计数器，每次点击喝一杯，刷新保留杯数」并发送。构建记录会展示真实计划、文件操作及代码检查。
2. 点击几次按钮，刷新网页，确认项目和杯数都还在。
3. 输入「保留现有功能，增加一键清零」。打开 **上下文**，检查模型留下的项目摘要、工作集和调用用量。
4. 切换到手机宽度和代码视图，在 **历史版本** 恢复 V1。恢复会创建新版本，不会删除 V2；应用数据不随代码回滚。
5. 下载源码，审核后打开 ZIP 根目录的 `index.html`（React 选择 `offline.html`）。各目标的工程入口见下表。
6. 点击 **分享**，确认公开名称后创建 14 天有效的链接。用另一个浏览器打开，可操作快照或复制到独立工作区。回到原项目即可撤销链接。

**长会话怎么用**：工作区「上下文」里能看到保留与折叠的轮次、摘要和操作记录。试试「按第一轮的规则修改」；若该轮仍在可检索范围，系统会临时补回原需求。未点名的旧决定由模型自己查找。聊天每次展示 20 条，向前加载不影响记忆；模型可检索的历史另有 64 轮 / 24,000 字符上限。参考自我的项目 [i.lninl.com（GitHub）](https://github.com/qinains/i)，详见[工作集设计](docs/design.md#模型怎样决定上下文)和[真实模型盲测](docs/evals.md#自主检索盲测)。

**创建自己的插件**：在首页或工作区输入 `/插件 做一个带书名、每日目标页数两个参数的阅读打卡插件`。检查 AI 提案后确认安装。也可以直接输入 `/安装 /plugins/launch.json`，安装后输入 `/launch 山野读书会`，检查参数和草稿。只有创作提案和主动发送需求会使用模型。入口「+ → 插件中心」支持编辑、导出、停用与卸载。[工作流插件快速接入](docs/workflow-plugins.md) · [服务端工具开发](docs/plugins.md)

**选择生成目标**：首页只需选「网页」或「手机应用」。网页默认生成轻量的交互应用；如需展示网站或 React 工程，发送前点击「+ → 高级设置」。手机应用自动使用 Expo。首次发出需求后，迭代、恢复和分享副本会沿用对应的源码格式。

| 首页入口 | 高级设置 | 适合做什么 | ZIP 内容 |
| --- | --- | --- | --- |
| 网页 | 通用网页（默认） | 计数器、表单、任务清单等交互工具 | `source/` 下的 HTML、CSS、JS；`index.html` 离线运行 |
| 网页 | 展示网站 | 作品集、产品介绍等以内容和导航为主的网站 | `source/` 下的 HTML、CSS、JS；`index.html` 离线运行 |
| 网页 | React 工程 | 用 React 18、TypeScript、Vite、Tailwind 3 和 shadcn 风格组件开发 Web 产品 | [Web 工程](templates/react/README.md) + `src/App.tsx`；`offline.html` 离线运行 |
| 手机应用 | 无需设置 | 用 Expo Router、React Native 开发手机应用 | [Expo 工程](templates/expo/README.md) + `app/index.tsx`；`index.html` 离线运行 Web 预览 |

例如在「网页」的高级设置中选择「React 工程」，输入「用卡片、输入框和标签页做一个可筛选的任务清单」；或直接选「手机应用」，输入「做一个喝水打卡 App，每次记录 250ml，支持撤销和重置」。两者都支持直接操作、查看源文件、继续修改、切换版本、分享及下载。页面由模型生成，工程配置和可用依赖由模板提供。手机壳内运行 React Native Web，不是原生模拟器。

## 构建、计划和目标有什么区别？

| 模式 | 什么时候用 | 完成条件 |
| --- | --- | --- |
| 构建 | 已有明确想法，直接生成 | 模型提交代码，静态检查通过 |
| 计划 | 尚需对齐需求 | 只读提案可修改或放弃，点「按计划构建」才会写代码 |
| 目标 | 需要验证行为，例如刷新后保留计数 | 浏览器按固定步骤操作候选应用；失败自动修复一次并全量复验，主观项交给你确认 |

试试「网页 → 构建 → 目标 → 填入示例：点击计数器」。填入不会自动发送；发送后通常消耗 2 次任务额度，修复再用 1 次。展开验收项查看实际步骤。检查使用独立数据，所以右侧应仍从 0 开始。亲自点击一次，刷新工作室，确认计数仍为 1，且只有一个版本。

![真实生成的计数器：展开验收步骤，手动点击后刷新保留 1](docs/goal.png)

自动检查未通过时会明确标记，不能靠人工勾选改成通过。断网可接回原任务，暂停后可继续或放弃。[运行机制与限制](docs/design.md#目标模式如何验收)

## 其他能力

**输入插件**：点击左下角「+」选择目标与验收标准、需求模板、附件或设计主题。选择模板和主题只是补充可编辑的需求，不会替换原稿或自动发起推理。见[插件扩展点](docs/plugins.md)。

**切换模型**：点击输入框右侧的模型名称，选择已配置的模型。支持 OpenAI Chat Completions、OpenAI Responses 和 Anthropic Messages。线上示例的三个协议均由 DeepSeek Flash 提供。切换后可以继续修改同一个项目，不改变已启动的任务。

**用文档和图片构建**：点击「+ → 附件」、拖放文件，或直接粘贴截图。例如上传表格和页面草图，输入「用表格里的数据，按草图做一个可筛选的看板」。点击附件核对实际提取的内容再发送。支持 PDF、DOCX、PPTX、XLSX、Markdown、CSV、JSON、文本、代码及 PNG、JPEG、WebP、GIF。详见[解析与隐私边界](docs/attachments.md)。

**查看扩展**：首页「使用帮助」和工作区「上下文」均可展开「扩展能力」，查看实际加载的模型、工具和渲染器。通过环境配置启停工具，无需改动 Agent 循环。

**断线恢复**：已经开始的生成不依赖单个浏览器连接。短暂断网后会按事件位置自动接回同一任务；刷新或重新打开原项目时重读该任务的事件流，不重新提交模型请求。服务端检测最后一个订阅者断开后给运行中任务 60 秒宽限，任务结束后的结果可重取 120 秒。超出窗口、服务重启或主动停止后不能续算，保留原需求供手动重试。未发送草稿保存在当前标签页，联网不会自动发送。

![生成后的工作区](docs/workspace.png)

## 本地运行

Node.js 22.18+（推荐 24 LTS），npm。开发模式下 Vite 将 `/api` 代理给本机 17843 端口。生成需要具备工具调用能力的模型和服务端 API Key。

```bash
npm ci
cp .env.example .env
# 在 .env 填入 DEEPSEEK_API_KEY；不要使用 VITE_ 前缀
npm run dev
```

打开 Vite 输出的地址。也可在环境中提供密钥，不创建文件。默认模型为 `deepseek-flash`，可用 `MODEL`、`MODEL_BASE_URL` 设置兼容的 Chat Completions 接口，需支持流式工具调用与 usage。

多模型模式：在 `.env` 设置 `AI_PROVIDERS_FILE=deploy/providers.deepseek.json` 即可用同一个 DeepSeek Key 体验三种协议。其他厂商、独立 Key、Coding Plan 的 User-Agent 和自定义 Header 见[配置示例](docs/providers.md)。

```bash
npm test          # 离线，无需密钥
npm run build     # TypeScript 严格检查 + Vite
npx playwright install chromium --only-shell
npm run test:e2e  # 无密钥，启动独立临时服务并测试生产构建
npm run test:eval # 无密钥，校验模型评测器能识别静态假通过、错误交互和逐题退化
npm run coverage  # 无密钥，合并 Node + Chromium，四项覆盖率任一低于 95% 失败
npm start         # 生产模式，http://127.0.0.1:17843
```

### 用真实模型测交付质量

`npm run eval:ai -- --suite product` 只预览任务数。配置模型后显式添加 `--live --out first-run --evidence`，即可执行冥想计时、记账持久化、Excel 看板、截图生成、连续十轮修改和故障修复。完整题集需要支持图片的模型，最多 15 次 Agent 任务。CI 不进行付费推理。

首轮真实抽测 4/6 通过。两项失败与通过项一起保留，见[逐题证据及复跑命令](docs/evals.md#产品实测记录)。不把源码覆盖率当作模型成功率。

另开终端运行可选集成测试。以下命令使用真实推理，会消耗运行实例的模型额度。前两个测试各创建两轮生成，番茄钟测试创建一轮。可在 npm 命令后加 `-- https://your-host` 指定站点。

```bash
npm run smoke
npx playwright install chromium
npm run browser
node scripts/timer.mjs
node scripts/live-reconnect.mjs https://atomsdev.lninl.com
node scripts/live-attachments.mjs https://atomsdev.lninl.com "DeepSeek Chat"
node scripts/live-plan.mjs https://atomsdev.lninl.com
node scripts/live-goal.mjs https://atomsdev.lninl.com
```

浏览器测试依赖模型遵守指定按钮文字及 DOM 标识，失败时需区分生成偏差和产品回归。可指定 `CHROMIUM_PATH` 使用已有浏览器。

## 部署

Node 版本可直接反向代理到 `npm start`。本站使用 [Bun + systemd + Caddy](deploy/README.md) 单机部署，公网只暴露 HTTPS 入口。反向代理部署时设置精确的 `PUBLIC_ORIGIN`；仅在代理覆盖真实 IP 请求头且应用端口仅监听本机时启用 `TRUST_PROXY=1`。

## 项目边界

- 项目、对话、文件和版本保存在当前浏览器 IndexedDB；生成应用数据使用独立的本地存储桥。无跨设备同步。清理浏览器数据前请导出代码。
- 生成请求会向模型服务发送需求、工作上下文及按需读取的代码。不要在项目中输入敏感数据。服务端不执行生成的脚本，也不保存未分享的项目。
- 仅在主动创建链接时，服务器保存该版本的名称和源码快照。任何持有链接的人均可访问和复制，不包含聊天、其他版本或运行数据。源码本身可能含有输入过的内容，请先检查。撤销凭据留存在发布浏览器，清理站点数据后无法提前撤销。撤销不影响已打开或已复制的内容。
- 预览可离线运行，不支持任意 npm 安装、外部 API、云数据库或为每个生成物独立托管。React 和 Expo 各生成一个 TSX 入口，支持[固定依赖](docs/plugins.md)；Expo 屏幕内状态只在当前运行期间保存。预览隔离不等于通用容器。
- 模型额度、调用轮次和大小均有限制。静态验证失败会反馈给 Agent 修复；预览运行异常需用户点击「AI 修复」。代码检查通过不代表所有交互均已验证。
