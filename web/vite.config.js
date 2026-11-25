import { defineConfig } from 'vite'
export default defineConfig({
  root: new URL('.', import.meta.url).pathname,
  build: { outDir: 'dist', emptyOutDir: true, chunkSizeWarningLimit: 4000 },
  server: { port: 4518, proxy: { '/api': 'http://127.0.0.1:4517' } },
})
