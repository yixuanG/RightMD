import { defineConfig } from 'vite'

// `npm run dev` serves the page on 4518 and proxies the API to the bridge on
// 4517. changeOrigin makes the bridge's Host guard see its own origin; the
// session cookie is host-scoped, so it is sent on both ports.
export default defineConfig({
  root: new URL('.', import.meta.url).pathname,
  build: { outDir: 'dist', emptyOutDir: true, chunkSizeWarningLimit: 4000 },
  server: {
    port: 4518,
    proxy: { '/api': { target: 'http://127.0.0.1:4517', changeOrigin: true } },
  },
})
