# 模型与网关配置

点击首页或工作区输入框下方、模式选择旁的模型名称即可切换。**选项是管理员配置的一条连接，不是浏览器直连的 API。** 同一模型可以配置不同协议、部署地址或租户。切换只影响下一次提交，原项目的代码、需求、摘要和所选历史可继续使用。切换到另一个供应商也意味着后续需求和被读取的文件会发送给那个供应商。

## 最快体验

在线 Demo 没有输入 Key 的入口。自托管时，在项目根目录复制 `.env.example` 为 `.env`，填写 `DEEPSEEK_API_KEY=` 右边的值，重启服务。只设置该 Key 时沿用单模型模式。要用同一个 Key 体验三种协议，在本地 `.env` 中再加一行：

```dotenv
AI_PROVIDERS_FILE=deploy/providers.deepseek.json
```

[这份示例](../deploy/providers.deepseek.json) 中的 Chat、[Responses](https://api-docs.deepseek.com/guides/responses_api/) 和 [Messages](https://api-docs.deepseek.com/guides/anthropic_api/) 都由 **DeepSeek Flash** 提供，不代表已接入 OpenAI 或 Claude 的原厂模型。试着用 Chat 创建计数器，再用 Messages 添加重置按钮，最后切到 Responses 修改颜色。检查每次生成的版本和上下文。

## 配置自己的 Provider

在开发机上，执行 `mkdir -p .local`，把下方数组保存为 `.local/providers.json`，`.env` 中设置 `AI_PROVIDERS_FILE=.local/providers.json`。在服务端环境里分别设置所需的密钥；模型名用账号实际可用、支持流式工具调用的型号替换，删去不用的选项。也可用 `AI_PROVIDERS` 设置整个 JSON 数组字符串，不与文件同时设置。

```json
[
  {
    "id": "openai-chat",
    "label": "OpenAI Chat",
    "protocol": "chat",
    "model": "YOUR_CHAT_MODEL",
    "apiKeyEnv": "OPENAI_API_KEY"
  },
  {
    "id": "openai-responses",
    "label": "OpenAI Responses",
    "protocol": "responses",
    "model": "YOUR_RESPONSES_MODEL",
    "apiKeyEnv": "OPENAI_API_KEY"
  },
  {
    "id": "anthropic",
    "label": "Anthropic",
    "protocol": "anthropic",
    "vision": true,
    "model": "YOUR_CLAUDE_MODEL",
    "apiKeyEnv": "ANTHROPIC_API_KEY"
  }
]
```

默认为首项，可用 `AI_DEFAULT_PROVIDER=openai-responses` 指定。显式列表会**替换**旧的 DeepSeek 单模型配置，不会根据机器上其他 Key 自动添加选项。服务启动时检查 ID 唯一、协议、地址、环境变量和请求头；错误会阻止启动，不会偷偷切换供应商。修改后重启并刷新页面。`GET /api/config` 可检查公开清单，不会触发推理。

若启动时报 `Invalid AI provider configuration: profiles[1].apiKeyEnv`，请检查数组中**第二项**。每项都必须设置 `apiKeyEnv`（本机网关也不例外），写环境变量名，不写密钥。名称以大写字母或下划线开头，只含大写字母、数字、下划线，不能以 `VITE_` 开头。密钥和自定义请求头的值必须非空且只含可打印 ASCII 字符。详见[配置校验](../server/providers.ts)。

确认模型支持图片与工具混合调用后，设置 `"vision": true`。自定义连接默认仅允许文本和文档；三种协议都支持[图片附件](attachments.md)。是否可识图也随清单公开，前端和服务端均会校验。

| protocol | 默认 baseURL | 自动追加路径 | 适配 |
| --- | --- | --- | --- |
| `chat` | `https://api.openai.com/v1` | `/chat/completions` | [Chat Completions](https://developers.openai.com/api/reference/resources/chat/subresources/completions/methods/create)，Bearer，官方域名默认 `max_completion_tokens`，其他默认 `max_tokens`，可用 `tokenField` 指定两者之一 |
| `responses` | `https://api.openai.com/v1` | `/responses` | [Responses](https://developers.openai.com/api/docs/guides/function-calling)，Bearer，按 `call_id` 回传工具结果 |
| `anthropic` | `https://api.anthropic.com/v1` | `/messages` | [Messages](https://platform.claude.com/docs/en/api/messages/create)，`x-api-key`、`anthropic-version`，按 `tool_use_id` 组合结果 |

自定义 `baseURL` 时写到版本前缀为止，不要重复填写右侧路径。只接受 HTTPS 或本机回环 HTTP；不能包含账户、查询串或片段，不跟随重定向。兼容接口必须支持对应的 SSE 格式和函数工具调用，单纯支持文本对话的模型不适用于本工作室。

## Coding Plan 与自定义请求头

把以下对象加入数组，按已开通的网关替换地址和模型名。`headers` 可用于三种协议，每条连接独立。示例用真实的工作室名称标明兼容性；按供应商的接入规范填写。

```json
{
  "id": "coding-plan",
  "label": "Coding Plan",
  "protocol": "anthropic",
  "baseURL": "https://gateway.example/anthropic/v1",
  "model": "YOUR_CODING_MODEL",
  "apiKeyEnv": "CODING_PLAN_API_KEY",
  "headers": {
    "User-Agent": "AtomsDev/1.0 (Coding Agent; claude-compatible)",
    "X-Project": { "env": "CODING_PROJECT_ID" }
  }
}
```

- 普通标识可写字符串，敏感值用 `{"env":"变量名"}`。不需要 `X-Project` 时直接删掉这一行并去掉前一行的尾逗号。不要将密钥放到 JSON、`VITE_*`、浏览器或仓库。
- Header 名不区分大小写，拒绝重复名称、换行和控制字符。认证、协议版本、Host、Cookie、转发及传输控制头由服务端管理，不能被自定义头覆盖。没有设置的 Header 不会从访客请求中透传。
- 每个配置项的 `id`、`label`、`model`、`protocol` 都会公开。网页只提交 `providerId`；Key、网关地址和完整 Header 不会放进模型清单、项目或分享内容。所有公开选择共用生成限额。请只启用允许访客使用的模型，并在上游设置费用上限。

## 运行时与验证

- [注册表](../server/providers.ts) 将公开元数据与连接参数分离。[HTTP 入口](../server/http/app.ts) 只为新任务解析一次 ID。断网或刷新时按原任务 ID 续读，不再选模型，也不会再次提交生成。
- 每个任务独立创建 [适配器](../server/agent/index.ts)。三种协议共用同一套工具、编辑历史、额度与中止信号。Responses 的加密推理项和 Messages 的签名块只在原任务内按完整批次回传，不写进持久工作记忆。
- 运行 `npm run verify`。其中[本地回环测试](../server/http/provider-wire.test.ts)用临时 HTTP 服务验证实际发出的路径、认证、User-Agent、环境变量头以及三种协议的工具保存结果，不需要外部账号。更多见[测试矩阵](testing.md)。
- 生产部署见[单机发布](../deploy/README.md)。配置文件应置于发布目录之外；重启会中断尚未完成的任务。
