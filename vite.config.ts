import {defineConfig} from 'vite'
import {fileURLToPath} from 'node:url'
import react from '@vitejs/plugin-react'
import {previewRuntime} from './scripts/preview-runtime.ts'

export default defineConfig({
  plugins:[react(),previewRuntime()],
  worker:{format:'es'},
  // Refractor needs the DOM-free entity decoder inside its worker.
  resolve:{alias:{'decode-named-character-reference':fileURLToPath(import.meta.resolve('decode-named-character-reference'))}},
  server:{proxy:{'/api':'http://127.0.0.1:17843'}},
})
