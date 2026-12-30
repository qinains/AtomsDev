import type { Renderer } from './render.js'
import { screens } from '../../shared.js'

interface Screen {
  id: string
  title: string
  subtitle: string
  global: 'AtomsExpo' | 'AtomsWeb'
  template: NonNullable<Renderer['template']>
  load(): Promise<{ runtime: string; styles: string; compile: (source: string) => string }>
}

function screen({ id, title, subtitle, global, template, load }: Screen): Renderer {
  return {
    id, template,
    supports: files => Object.keys(files).length === 1 && typeof files[template.entry] === 'string',
    render: () => ({
      html: '<main><strong>' + title + '</strong><span>' + subtitle + '</span></main>',
      css: `body { margin:0; display:grid; height:100vh; place-items:center; background:#edf2fd; color:#273257 }
        main { text-align:center; font:500 5vw system-ui }
        span { display:block; font-size:3vw; color:#63729d; margin-top:1vw }`,
    }),
    async load() {
      const { runtime, styles, compile } = await load()
      // Only compile here. The runtime, CommonJS wrapper and screen all execute
      // in the isolated document, never in the editor's JS realm.
      return files => ({
        html: '<meta name="viewport" content="width=device-width, initial-scale=1"><title>' +
          title + '</title><div id="root"></div>',
        css: styles,
        js: `${runtime}
;(function ({require, mount}) {
  const module = { exports: {} }
  ;(function(module, exports, require) {
${compile(files[template.entry])}
  })(module, module.exports, require)
  mount(module.exports.default)
})(window.${global});`,
      })
    },
  }
}

export const expo = screen({
  id: 'expo', title: 'Expo App', subtitle: 'React Native', global: 'AtomsExpo',
  template: { entry: screens.expo, offline: 'index.html', files: async () => (await import('../expoTemplate.js')).expoTemplate },
  async load() {
    const [{ compileScreen }, { runtime }] = await Promise.all([import('../../shared/expo.js'), import('../expoRuntime.js')])
    return { runtime, compile: compileScreen,
      styles: 'html,body,#root {height:100%;margin:0} #root {display:flex;flex-direction:column}' }
  },
})

export const react = screen({
  id: 'react', title: 'React Web', subtitle: 'TypeScript', global: 'AtomsWeb',
  template: { entry: screens.react, offline: 'offline.html', files: async () => (await import('../reactTemplate.js')).reactTemplate },
  async load() {
    const [{ compileApp }, { runtime, styles }] = await Promise.all([import('../../shared/react.js'), import('../reactRuntime.js')])
    return { runtime, styles, compile: compileApp }
  },
})
