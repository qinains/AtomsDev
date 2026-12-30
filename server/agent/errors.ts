const messages = {
  truncated: '生成内容超出本轮上限，请先生成核心功能，再逐步补充。',
  no_tool: '未收到完整的应用代码，请换一种描述后重试。',
  budget: '本轮已到生成上限，请尝试拆分需求。',
  validation: '应用未通过检查，请精简需求后重试。',
  provider: '模型服务暂时不可用，请稍后重试。',
  stream: '生成未完成，连接中断，请重试。',
  history: '模型未接受当前工作上下文，请恢复先前版本后重试。',
  malformed: '生成结果格式不完整，请重试。',
}

export type FailureCode = keyof typeof messages
export class AgentError extends Error {
  readonly code: FailureCode
  readonly status?: number

  constructor(code: FailureCode, status?: number) {
    super(messages[code])
    this.name = 'AgentError'
    this.code = code
    this.status = status
  }
}
