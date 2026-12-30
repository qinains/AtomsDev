# 扩展指南 · 选择合适的扩展点

| 要做什么 | 接入位置 | 是否需要部署 |
| --- | --- | --- |
| 在聊天里直接创建带参数的命令，从 GitHub 安装或分享给同事 | [工作流插件协议与示例](workflow-plugins.md) | 否，用户审阅后安装到本机 |
| 把已审核的 JSON 插件放入站内精选 | [静态清单](../public/plugins)和[展示目录](../src/ui/pluginGallery.ts) | 发布静态资源，不改 Agent |
| 给构建 Agent 增加可调用的工具 | [可信工具注册表](../server/plugins/installed.ts) | 是，需代码审核、构建和重启 |

在线安装的工作流插件只描述**参数、模板和模式**。它不能把自身注册成服务端工具，也不能访问历史、文件、模型密钥或执行脚本。

## 给输入菜单增加一项能力

输入区「+」从 [composerPlugins.ts](../src/ui/composerPlugins.ts) 读取分组、图标和选项。模板、主题只生成**可检查的草稿**；附件进入本地解析器。目标表单在点击「开始」时提交。首页「网页」下的「高级设置」用于选择生成目标，不向草稿追加提示词。若要增加一组常用约束，向任一分组追加：

```ts
{ label:'无障碍', icon:Target, kind:'choices', prefix:'交互要求', options:[
  {label:'键盘操作',description:'所有控件可按 Tab 聚焦；Enter 操作主要按钮，Esc 关闭弹窗。'}
]}
```

无需修改生成 API 或 Agent，也不会自动消耗配额。需要新的交互形式时，给 `ComposerPlugin` 联合类型增加分支并在 [ComposerMenu](../src/ui/ComposerMenu.tsx) 中渲染；同时增加[菜单测试](../scripts/composer-menu.test.mjs)。

## 计划模式与工具权限

[只读计划模块](../server/agent/planning.ts)复用构建引擎的模型、上下文与重连机制，但只给模型 `read_files` 和 `propose_plan`。后续注册的构建插件不会自动获得规划期权限。结果是可编辑的步骤，不是代码版本。确认后另起一次构建，从当前文件和已确认的计划开始；放弃不会启动第二次推理。新增模式应先说明允许的工具、预算与完成条件，不能只改前端标签。

## 扩展验收动作

「+ → 目标」只需一句话。点击「开始」与发送 `/goal 需求` 共用入口，取消不改原稿。目标模式复用 Provider 和 Renderer，将只读拆解、按需确认、构建、独立验收与一次修复串联。控制流在 [runGoal](../src/goal/run.ts)，模型请求、执行检查和持久化分别由 `GoalHooks` 注入。替换检查器不必改模型协议，参见[调度测试](../src/goal/run.test.ts)。

如需增加一种操作，先写[隔离浏览器测试](../scripts/goal-checks.test.mjs)，再更新 [协议与校验](../shared/goal.ts)、[规划工具](../server/agent/goal.ts)、[驱动实现](../src/preview/goal-driver.js)与[可读报告](../src/ui/GoalReport.tsx)。输入只接受有界数据；不要把模型生成的脚本当作扩展加载。新动作必须明确失败判定、超时和持久化语义。

## 给构建 Agent 增加一个工具

从首页「使用帮助 → 扩展能力」或项目「上下文 → 扩展能力」检查当前启用的工具、模型和渲染器。工具名称来自运行中的服务端，而非写死在界面里。仓库默认注册了两个工具插件：

- [search_files](../server/agent/plugins/search-files.ts)：按字面量查找现有代码，只返回少量片段及文件偏移。适用于「把保存按钮改成蓝色」等定点修改。
- [inspect_structure](../server/plugins/structure.ts)：只列出静态 HTML 中的页面标题、控件与 ID，适合「先查看页面结构，再给表单字段补充标签」。不执行脚本，不等同于检查运行后的 DOM。

### 先试一次配置变更

在本地 `.env` 添加 `ENABLED_PLUGINS=search_files`，重启服务，刷新页面。能力清单中只会有一个扩展工具，模型请求中的扩展也同步减少；三个内置工具不变。设为空字符串表示关闭全部扩展，移除配置则加载全部已注册扩展。拼写错误会阻止启动，避免静默回退。

### 实现一个统计文件数的插件

先运行 `npx tsx --test server/plugins/catalog.test.ts`，确认[原有注册表契约](../server/plugins/catalog.test.ts)通过。以下示例仅对轻量网页开放，读取文件名而非内容，不需要改 Agent 主循环。

**第一步：写行为测试。** 新建 `server/plugins/count.test.ts`。此时插件还未注册，测试应在查找工具时失败。

```ts
import {test} from 'node:test'
import assert from 'node:assert/strict'
import {WorkingHistory} from '../agent/history.js'
import {catalog} from './catalog.js'

test('count_project_files reports only the number of draft files', async () => {
  const tool = catalog().tools.find(t => t.name === 'count_project_files')
  assert.ok(tool)
  const events: unknown[] = []
  const result = await tool.run({}, {
    files: {'index.html':'<p>example</p>', 'app.js':'void 0'},
    signal: new AbortController().signal,
    history: new WorkingHistory(undefined, () => {}),
    emit: event => { events.push(event) },
  })
  assert.deepEqual(JSON.parse(result), {count:2})
  assert.deepEqual(events, [{type:'tool', name:tool.name, detail:'2 个文件'}])
})
```

**第二步：实现工具。** 新建 `server/plugins/count.ts`：

```ts
import type {ToolPlugin} from '../agent/tools.js'

export const countFiles: ToolPlugin = {
  name: 'count_project_files',
  description: 'Count the files of the current draft without reading their content.',
  parameters: { type: 'object', properties: {}, additionalProperties: false },
  run(args, {files, emit}) {
    if (Object.keys(args).length) throw Error('No arguments expected')
    const count = Object.keys(files).length
    emit({type:'tool', name:'count_project_files', detail:count+' 个文件'})
    return JSON.stringify({count})
  }
}
```

**第三步：注册并复验。** 在 [installed.ts](../server/plugins/installed.ts) 顶部加入 `import {countFiles} from './count.js'`，向 `installedTools` 数组追加 `{ label: '统计文件数量', tool: countFiles },`。如果设置了 `ENABLED_PLUGINS`，在原列表中追加 `count_project_files`，否则不需要改环境配置。

```bash
npx tsx --test server/plugins/count.test.ts server/plugins/catalog.test.ts
npm run build
```

重启后在 `/api/config` 的 `tools` 中查找 `count_project_files`。注册成功只说明工具可用；要确认模型确实调用过，请在已有轻量网页中要求「先统计当前草稿文件数，再把文件数显示在页脚」，检查构建记录里的工具事件。模型不一定会选用它，离线测试才是确定性的行为检查。

内置工具与扩展工具不得重名。异步工具必须遵守 `signal`，校验参数并限制结果大小。下线时先通过 `ENABLED_PLUGINS` 仅保留其他工具并重启，确认清单已更新，再移除注册及示例文件。

## 扩展 React 和 Expo

首页的两个入口对应四个生成目标。「网页 → + → 高级设置」中的「通用网页」「展示网站」「React 工程」分别对应 `app`、`web`、`react`；「手机应用」直接对应 `expo`。默认 `app` 在生成请求中省略 `target`。新增目标时应区分[界面选项](../src/ui/composerPlugins.ts)与[项目及 API 使用的标识](../shared.ts)，不要用显示名称替换已保存的标识。

- **生成目标**：[screens](../shared.ts) 定义 TSX 入口。Agent 根据目标选择提示、工具、[文件范围和检查器](../server/agent/validate.ts)，计划阶段只读。构建插件只有显式提供 `react` 或 `expo` 变体才会对相应工程开放。例：[搜索插件](../server/agent/plugins/search-files.ts) 复用查询算法、单独限定路径；HTML 结构工具则不会出现在 TSX 项目里。
- **组件与依赖**：[uiModules](../shared/react.ts) 允许 Button、Card、Input、Badge、Tabs 五组 shadcn 风格组件和选定的 Lucide 图标；[nativeExports](../shared/expo.ts) 允许一组 React Native 核心组件与 API。列表同时用于提示、静态导入校验和预览模块映射。未接入第三方平台 SDK、任意 URL 导入、原生扩展或动态安装。
- **渲染与导出**：[TSX 渲染器](../src/preview/tsx.ts) 按需加载预编译依赖；[Vite 插件](../scripts/preview-runtime.ts) 不接收模型输入。ZIP 内合并对应的 [Web](../templates/react) 或 [Expo](../templates/expo) 工程和模型生成的入口；独立 HTML 复用相同预览器。项目名称、需求、上下文与 API Key 不会被模板自动插入源码。

例如增加一个 React 的 Label 组件：在 `templates/react/src/components/ui/label.tsx` 实现并具名导出 `Label`，在 `uiModules` 中增加 `'@/components/ui/label':['Label']`。如果依赖新包，应将它安装到 `templates/react` 工作区并更新锁文件。重新构建工作台，用[浏览器用例](../scripts/react.test.mjs)验证输入框的标签关联、离线交互与 ZIP 文件清单，最后在导出的工程中运行类型检查和构建。不要在服务端运行生成代码。

## 其他扩展边界

| 需求 | 改动范围 | 契约测试 |
| --- | --- | --- |
| 兼容 Chat Completions、Responses、Anthropic Messages 的模型 | [服务端配置](providers.md)协议、地址、模型、密钥与自定义 Header；不需要修改代码 | [请求契约](../server/http/provider-wire.test.ts) |
| 不同协议或私有推理服务 | 实现 Provider.complete 并在 generate 第三个参数中注入 provider，统一错误与用量 | [Agent 测试](../server/agent/agent.test.ts) |
| 将已有格式转换为网页 | 注册可信 Renderer，输出 HTML、CSS、JS；预览和 ZIP 共用 | [预览测试](../src/preview/preview.test.ts) |
| 支持新文件类型或 npm 编译 | **不止注册**：需扩展文件白名单、校验、导出清单与隔离编译环境 | 增加构建、预览与导出一致性测试 |

服务端工具是部署方审核过的代码，在进程中运行，并非第三方代码沙箱。服务端不下载用户提供的地址、不动态安装 npm 包，也不执行生成项目或用户工作流中的代码。
