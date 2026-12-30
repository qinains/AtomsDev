import {defineConfig} from 'vite'
import react from '@vitejs/plugin-react'
import {previewRuntime} from './scripts/preview-runtime.ts'

export default defineConfig({
  plugins:[react(),previewRuntime()],
  server:{proxy:{'/api':'http://127.0.0.1:17843'}},
})
