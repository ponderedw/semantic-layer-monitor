import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'

const api = { target: 'http://localhost:4101', changeOrigin: false }
export default defineConfig({
  root: 'web',
  plugins: [react()],
  build: { outDir: '../dist/web', emptyOutDir: true },
  // In dev, Vite owns the public port and the API runs behind it.
  server: { port: 4100, strictPort: true, proxy: { '/api': api, '/auth': api, '/healthz': api } },
})
