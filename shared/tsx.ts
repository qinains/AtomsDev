import {parse} from '@babel/parser'
import {transform} from 'sucrase'

const react = 'Children Component Fragment PureComponent StrictMode Suspense cloneElement createContext createElement createRef forwardRef isValidElement lazy memo useCallback useContext useDebugValue useDeferredValue useEffect useId useImperativeHandle useInsertionEffect useLayoutEffect useMemo useReducer useRef useState useSyncExternalStore useTransition'.split(' ')

// Compatibility check, not an execution sandbox. Both the API and preview
// translate the same source; only the opaque iframe runs the result.
export function compileTsx(source:string, filePath:string, dependencies:Record<string,string[]>) {
  if (typeof source !== 'string' || source.length>40_000) throw new Error('Invalid TSX or exceeds 40,000 characters')
  const modules = new Map(Object.entries({react,...dependencies}))
  const program=parse(source,{sourceType:'module',plugins:['typescript','jsx']}).program
  let hasReact=false, hasDefault=false, hasJSX=false
  for(const node of program.body) {
    if(node.type==='ExportDefaultDeclaration') {
      hasDefault=['FunctionDeclaration','ArrowFunctionExpression','ClassDeclaration','Identifier','CallExpression']
        .includes(node.declaration.type)
    }
    if(node.type==='ExportAllDeclaration' || node.type==='ExportNamedDeclaration' && node.source)
      throw new Error('Re-exports are unsupported')
    if(node.type!=='ImportDeclaration') continue
    const name=node.source.value
    const allowed=modules.get(name)
    if(!allowed || !node.specifiers.length) throw new Error('Unsupported module: '+name)
    if(node.importKind==='type') continue
    for(const spec of node.specifiers) {
      if(spec.type==='ImportSpecifier') {
        if(spec.importKind==='type') continue
        const key=spec.imported.type==='Identifier'?spec.imported.name:spec.imported.value
        if(!allowed.includes(key)) throw new Error('Unsupported import '+key+' from '+name)
      } else if(name==='react' && spec.local.name==='React') hasReact=true
      else throw new Error('Use named imports from '+name)
    }
  }
  if(!hasReact || !hasDefault) throw new Error("Provide import React from 'react' and an export default component")
  const pending:unknown[]=[program]
  while(pending.length) {
    const node=pending.pop()
    if(!node || typeof node!=='object') continue
    const ast=node as {type?:string;name?:{type:string;name:string};callee?:{name:string}}
    if(ast.type==='JSXOpeningElement') hasJSX=true
    if(ast.type==='Import' || ast.type==='ImportExpression' || ast.type==='TSImportEqualsDeclaration' ||
      (ast.type==='CallExpression' && ast.callee?.name==='require')) throw new Error('Use static imports only')
    if(ast.type==='JSXOpeningElement' && ast.name?.type==='JSXIdentifier' && /^[a-z]/.test(ast.name.name)
        && ('react-native' in dependencies || /^(iframe|embed|object|script|link|base)$/.test(ast.name.name)))
      throw new Error('Unsupported element: '+ast.name.name)
    for (const child of Object.values(node)) if(child && typeof child==='object') pending.push(child)
  }
  if(!hasJSX) throw new Error('Provide a screen with visible JSX content')
  const {code}=transform(source,{transforms:['typescript','jsx','imports'],jsxRuntime:'classic',production:true,filePath})
  // Reject module-only syntax such as top-level await in the classic wrapper.
  parse(code,{sourceType:'script'})
  return code
}
