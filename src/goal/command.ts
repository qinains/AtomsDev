// An empty command switches the composer locally, without starting a project.
export function goalCommand(input:string):string|null {
  const command=/^\/(?:goal|目标)(?:\s+([\s\S]*))?$/.exec(input.trim())
  return command ? command[1]??'' : null
}

export function approvedGoal(original:string,suggestion:string) {
  const prompt=original+'\n\n已确认的目标：'+suggestion
  return prompt.length<=4000 ? prompt : suggestion
}
