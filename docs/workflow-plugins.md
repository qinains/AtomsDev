# 工作流插件：从创建到发布

工作流插件是一条可安装的带参数命令。它把输入转换成需求草稿，并切换到构建、计划或目标模式。它不会自动发送需求、访问项目，或执行下载的 JavaScript。要让模型真正调用新工具，请改用[服务端工具插件](plugins.md#给构建-agent-增加一个工具)。

## 两分钟跑通

1. 在[工作室](https://atomsdev.lninl.com)的首页或项目输入框输入 `/安装 /plugins/launch.json`，按 Enter 或点发送。也可在「+ → 插件中心 → 在线精选」选择「产品预约页」。
2. 点击「读取插件」，核对来源、命令、模式、[完整模板和字段](../public/plugins/launch.json)，点击「确认安装」。同名命令会提示「确认更新」，不自动覆盖。
3. 安装后可在插件中心直接点「使用」。要测试命令调用，先关闭面板，把输入框原文替换为 `/launch 周末花市` 并按 Enter。检查「产品名称」变成「周末花市」，将「目标受众」改成「附近居民」。
4. 点「填入草稿」。输入框应出现「为附近居民制作『周末花市』预约页」的需求和预约、取消两项交互要求，模式变成「目标」。**到这里没有请求模型。** 只有主动发送草稿才会开始生成。
5. 刷新后用「+ → 插件中心」查看本机插件，也可输入 `/插件` 并按 Enter。支持停用、重新启用、编辑、导出 JSON、卸载。停用后输入命令不会执行，也不退回普通生成。

## 直接让模型创建

```text
/插件 创建一个读书打卡网页插件，参数是书名和每天目标页数。命令叫 reading，使用目标模式。
```

使用当前选中的模型，仅发送命令后的说明；不附带项目源码、聊天历史或附件。此步骤占一次生成额度。服务端仅向模型开放 `propose_plugin`，每次最多 2,000 输出 Token、最多尝试 3 次，通过协议校验后交给用户审阅，而不是直接安装。关闭可取消；刷新不会静默重发。存在待确认计划、附件或生成任务时，请先处理它们。

## 不使用模型：手写插件

在「插件中心 → 导入插件 → 手写 JSON」粘贴以下内容，或保存成 UTF-8 的 `polish.json` 再选择文件。安装后输入 `/polish 简洁深色`：

```json
{
  "schema": 1,
  "command": "polish",
  "version": "1.0.0",
  "name": "页面润色",
  "description": "保留功能，调整界面风格。",
  "mode": "build",
  "template": "保持功能和现有数据不变，将页面调整为{{style}}风格。检查小屏布局与文本对比度。",
  "fields": [
    { "key": "style", "label": "视觉风格", "initial": "简洁明亮" }
  ]
}
```

| 字段 | 规则 |
| --- | --- |
| schema / version | 协议固定为数字 1；插件版本为三段数字，每段 1–5 位 |
| command | 不含斜杠。2–24 位，以小写英文字母开头，仅限小写字母、数字、短横线。保留 plugin、plugins、install、help、goal |
| name / description | 非空，分别最多 30 / 120 字符 |
| mode | build 直接构建；plan 先规划；goal 带验收与一次修复机会 |
| template | 非空，最多 2,000 字符。只接受已声明的 `{{key}}`，允许重复引用，不支持表达式或嵌套替换 |
| fields | 0–4 项。key 以小写字母开头，允许小写字母、数字、下划线，最长 24 字符、不可重复、禁用 constructor；label 1–30 字符，initial 0–200 字符。所有字段必须在模板使用 |

所有键必填，不接收额外字段。命令后的文字预填第一个参数，其他参数在表单填写，每项最多 500 字符。由菜单打开时会追加到已有普通需求，命令调用则替换命令。最终草稿最多 4,000 字符。

## 发布与在线安装

- 导出 JSON，提交到自己的公开 GitHub 仓库，复制 Raw 地址。例如：`/安装 https://raw.githubusercontent.com/qinains/AtomsDev/main/public/plugins/accessibility.json`。固定版本时把分支名换成提交 SHA。无需修改工作室或重新部署。
- 也支持本站 `/plugins/<命令>.json`。维护者可以把文件放进 [public/plugins](../public/plugins)，将展示信息加到 [pluginGallery.ts](../src/ui/pluginGallery.ts)，重新发布站点即可加入精选。
- 链接由浏览器主动读取，限上述两种来源、不带凭据、不接受重定向、查询串或片段；超时 10 秒，文件上限 32 KiB。不使用服务端代理。若 GitHub Raw 在当地不可用，可改用本地 JSON。
- 安装到当前站点的浏览器 localStorage，最多 24 个；覆盖更新保留停用状态。不会随项目分享或跨设备同步。安装前检查模板中是否有意外要求，切勿在模板里保存口令或密钥。

## 开发与回归

协议实现集中在 [workflow-plugin.ts](../shared/workflow-plugin.ts)，服务端创作模块在 [author.ts](../server/plugins/author.ts)，客户端存储与网络策略见 [workflow-registry.ts](../src/workflow-registry.ts)。只新增插件不应改这些文件。

```bash
npx tsx --test src/workflow-plugins.test.ts src/workflow-registry.test.ts server/plugins/author.test.ts server/http/plugin-author.test.ts
npm run verify
```

第一条验证格式、变量、下载上限、模型权限和 HTTP 契约；第二条还覆盖[插件中心的实际浏览器交互](../scripts/plugin-center.test.mjs)。离线测试不需要密钥。
