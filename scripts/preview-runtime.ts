import {build,transform} from 'esbuild'
import {createRequire} from 'node:module'
import {readFile} from 'node:fs/promises'
import {resolve,dirname} from 'node:path'
import type {Plugin} from 'vite'
import {nativeExports} from '../shared/expo.js'
import {uiModules} from '../shared/react.js'

const webDir=resolve('templates/react')
const fromWeb=createRequire(resolve(webDir,'package.json'))

// Precompile a bounded palette for offline previews. The exported Vite
// project instead scans the actual App.tsx using the normal Tailwind JIT.
async function previewCSS() {
  const postcss=fromWeb('postcss')
  const tailwind=fromWeb('tailwindcss')
  const config=fromWeb('./tailwind.config.cjs')
  const input=await readFile(resolve(webDir,'src/index.css'),'utf8')
  const colors='slate gray zinc neutral stone red orange amber yellow lime green emerald teal cyan sky blue indigo violet purple fuchsia pink rose'.split(' ')
  const simpleColors=['white','black','transparent','current','primary','primary-foreground','secondary','secondary-foreground','muted','muted-foreground','destructive','destructive-foreground','accent','accent-foreground','card','card-foreground','background','foreground','border','input','ring']
  const range=[50,100,200,300,400,500,600,700,800,900,950]
  const palette=colors.flatMap(c=>range.map(i=>c+'-'+i)).concat(simpleColors)
  const utilities='block inline-block inline flex inline-flex grid hidden relative absolute fixed sticky inset-0 top-0 bottom-0 left-0 right-0 flex-row flex-col flex-wrap flex-1 flex-auto flex-none grow shrink-0 items-center items-start items-end items-stretch justify-center justify-start justify-end justify-between justify-around justify-evenly self-center place-items-center mx-auto ml-auto mr-auto mt-auto mb-auto h-full w-full max-w-full w-screen h-screen h-auto w-auto h-fit w-fit w-1/2 w-1/3 w-2/3 w-1/4 w-3/4 min-w-0 min-h-0 min-h-full min-h-screen min-h-dvh h-dvh overflow-auto overflow-hidden overflow-x-auto overflow-y-auto object-cover object-contain whitespace-nowrap break-words truncate cursor-pointer cursor-not-allowed pointer-events-none select-none border border-0 border-2 border-4 border-t border-b border-l border-r border-dashed divide-y divide-x rounded rounded-full rounded-none rounded-sm rounded-md rounded-lg rounded-xl rounded-2xl rounded-3xl shadow shadow-none shadow-sm shadow-md shadow-lg shadow-xl shadow-2xl shadow-inner outline-none ring ring-1 ring-2 ring-offset-2 text-left text-center text-right font-sans font-serif font-mono font-light font-normal font-medium font-semibold font-bold font-extrabold font-black italic uppercase lowercase capitalize underline line-through no-underline tracking-tighter tracking-tight tracking-wide tracking-wider tracking-widest leading-none leading-tight leading-snug leading-normal leading-relaxed tabular-nums transition transition-all transition-colors transition-transform transition-opacity duration-150 duration-200 duration-300 ease-in-out animate-spin animate-pulse aspect-square aspect-video sr-only bg-cover bg-center bg-gradient-to-r bg-gradient-to-br bg-gradient-to-b bg-clip-text backdrop-blur backdrop-blur-sm antialiased list-disc list-decimal'.split(' ')
  const classes=[...utilities,'hover:shadow-lg','hover:shadow-md','hover:underline','hover:scale-105','active:scale-95','disabled:opacity-50','disabled:cursor-not-allowed','focus:outline-none','focus:ring-2']
  const series=(prefixes:string,values:(string|number)[])=>{
    for(const prefix of prefixes.split(' ')) for(const value of values) classes.push(prefix+'-'+value)
  }
  series('bg text border from via to',palette)
  series('hover:bg hover:text dark:bg dark:text dark:border ring',palette)
  series('p px py pt pb pl pr m mx my mt mb ml mr space-y space-x gap gap-x gap-y w h size top right bottom left',[0,'0.5',1,'1.5',2,'2.5',3,'3.5',4,5,6,7,8,9,10,11,12,14,16,20,24,28,32,36,40,44,48,52,56,60,64,72,80,96])
  series('text max-w','xs sm md base lg xl 2xl 3xl 4xl 5xl 6xl 7xl 8xl 9xl'.split(' '))
  series('grid-cols col-span',[1,2,3,4,5,6,8,12])
  series('z opacity',[0,10,20,25,30,40,50,60,70,75,80,90,100])
  const responsive=classes.filter(c=>/^(?:grid-cols|col-span|gap|p[xytb]?|m[xty]?|w|h|max-w|text-(?:xs|sm|base|lg|\d?xl))\b/.test(c))
  for(const key of ['sm','md','lg','xl']) {
    for(const c of [...utilities,...responsive]) classes.push(key+':'+c)
  }
  const content=[resolve(webDir,'src/components/ui/*.tsx'),{raw:classes.join(' '),extension:'html'}]
  const result=await postcss([tailwind({...config,content})]).process(input,{from:undefined})
  return (await transform(result.css,{loader:'css',minify:true,legalComments:'inline'})).code
}

// Only repository-controlled packages and components enter this build. No
// model output is supplied to esbuild, npm or the server module loader.
async function bundle(native:boolean) {
  const directory=native?process.cwd():webDir
  const modules=native?{'react-native':nativeExports}:uiModules
  const imports=["import * as React from 'react'", "import {createRoot} from 'react-dom/client'"]
  const entries=['react: React']
  for(const [name,names] of Object.entries(modules)) {
    const path=native?'react-native-web':name.replace(/^@\//,'./src/')
    const key='dep'+entries.length
    imports.push('import * as '+key+' from '+JSON.stringify(path))
    entries.push(JSON.stringify(name)+': {'+names.map(n=>n+':'+key+'.'+n).join(',')+'}')
  }
  const contents=imports.join('\n')+'\nconst modules = {'+entries.join(',')+'};\n'+
    'window.'+(native?'AtomsExpo':'AtomsWeb')+` = {
      require(name) {
        if (!Object.hasOwn(modules,name)) throw new Error('Unsupported module: '+name)
        return modules[name]
      },
      mount(Component) {
        createRoot(document.getElementById('root')).render(React.createElement(Component))
      }
    }`
  const result=await build({
    stdin:{contents,resolveDir:directory},absWorkingDir:directory,
    // Pin Radix and the template to the same React 18, even when npm hoists dependencies.
    alias:native?{}:{react:dirname(fromWeb.resolve('react/package.json')),'react-dom':dirname(fromWeb.resolve('react-dom/package.json'))},
    define:{'process.env.NODE_ENV':'"production"',__DEV__:'false',global:'globalThis'},
    format:'iife',platform:'browser',jsx:'automatic',bundle:true,write:false,minify:true,legalComments:'inline',
  })
  return result.outputFiles![0].text
}

export function previewRuntime():Plugin {
  const ids=['virtual:atoms-expo','virtual:atoms-react']
  const scaffold='virtual:expo-template'
  return {
    name:'atoms-preview-runtime',
    resolveId(id){ if(ids.includes(id) || id===scaffold) return '\0'+id },
    async load(id) {
      if(id==='\0'+scaffold) {
        // Expo is not installed on the host. Read the scaffold as text instead
        // of having Vite resolve its SDK-specific tsconfig.
        const files:Record<string,string>={'.npmrc':'node-linker=hoisted\n'}
        for(const name of ['package.json','app.json','app/_layout.tsx','tsconfig.json','eslint.config.js','README.md']) {
          const file=resolve('templates/expo',name)
          this.addWatchFile(file)
          files[name]=await readFile(file,'utf8')
        }
        return 'export const expoTemplate='+JSON.stringify(files)
      }
      if(!id.startsWith('\0') || !ids.includes(id.slice(1))) return
      const expo=id.endsWith('expo')
      const runtime=await bundle(expo)
      const styles=expo?'':await previewCSS()
      return 'export const runtime='+JSON.stringify(runtime)+';export const styles='+JSON.stringify(styles)
    },
  }
}
