# AtomsDev · AI 应用工作室

[在线体验](https://atomsdev.lninl.com) · [实现与验收说明](docs/design.md) · [预览与导出](src/preview/README.md)

用自然语言生成可交互的单页应用。在同一个工作区试用、提出修改、检查代码、回退版本或下载完整 ZIP。无需注册，第一次访问可直接点击示例填入需求。

![工作室首页](docs/home.png)

## 两分钟体验

1. 输入「做一个蓝色喝水计数器，每次点击喝一杯，刷新保留杯数」。构建记录会展示真实计划、文件操作及代码检查。
2. 点击几次按钮，刷新网页，确认项目和杯数都还在。
3. 输入「保留现有功能，增加一键清零」。打开 **上下文**，检查模型留下的项目摘要、工作集和调用用量。
4. 切换到手机宽度和代码视图，在 **历史版本** 恢复 V1。恢复会创建新版本，不会删除 V2；应用数据不随代码回滚。
5. 下载源码，审核后打开 ZIP 根目录的 `index.html`。原始文件同时保存在 `source/`。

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

```bash
npm test          # 离线，无需密钥
npm run build     # TypeScript 严格检查 + Vite
npm start         # 生产模式，http://127.0.0.1:17843
```

另开终端运行可选集成测试。以下命令使用真实推理，会消耗运行实例的模型额度；每个脚本创建两轮生成。可在命令后加 `-- https://your-host` 指定站点。

```bash
npm run smoke
npx playwright install chromium
npm run browser
```

浏览器测试依赖模型遵守指定按钮文字及 DOM 标识，失败时需区分生成偏差和产品回归。可指定 `CHROMIUM_PATH` 使用已有浏览器。

## 部署

Node 版本可直接反向代理到 `npm start`。本站使用 [Bun + systemd + Caddy](deploy/README.md) 单机部署，公网只暴露 HTTPS 入口。反向代理部署时设置精确的 `PUBLIC_ORIGIN`；仅在代理覆盖真实 IP 请求头且应用端口仅监听本机时启用 `TRUST_PROXY=1`。

## 项目边界

- 项目、对话、文件和版本保存在当前浏览器 IndexedDB；生成应用数据使用独立的本地存储桥。无跨设备同步。清理浏览器数据前请导出代码。
- 生成请求会向模型服务发送需求、工作上下文及按需读取的代码。不要在项目中输入敏感数据。服务端不持久化项目，也不在服务器执行生成的脚本。
- 目标是可离线运行的 HTML/CSS/JavaScript 应用，不支持任意 npm 安装、外部 API、云数据库或为每个生成物独立托管。预览隔离不等于通用容器。
- 模型额度、调用轮次和大小均有限制。静态验证失败会反馈给 Agent 修复；预览运行异常需用户点击「AI 修复」。代码检查通过不代表所有交互均已验证。
