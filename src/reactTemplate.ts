// Include only the reviewed scaffold, never a workspace lockfile or local environment.
const sources = import.meta.glob<string>([
  '../templates/react/{README.md,package.json,components.json,index.html,tsconfig*.json,*.config.*}',
  '../templates/react/src/**/*.{ts,tsx,css}',
], {query:'?raw',import:'default',eager:true})
export const reactTemplate = Object.fromEntries(
  Object.entries(sources).map(([name,value])=>[name.slice('../templates/react/'.length),value])
)
