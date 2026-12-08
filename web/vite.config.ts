import path from 'node:path'
import tailwindcss from '@tailwindcss/vite'
import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'

export default defineConfig({
  plugins: [react(), tailwindcss()],
  resolve: { alias: { '@': path.resolve(import.meta.dirname, './src') } },
  // Same-origin /api in dev: no CORS preflights, and mirrors a reverse-proxy setup in prod.
  server: { proxy: { '/api': 'http://localhost:4000' } },
})
