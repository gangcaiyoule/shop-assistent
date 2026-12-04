import { defineConfig, type Plugin } from 'vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'
import path from 'node:path'

const desktopContentSecurityPolicy: Plugin = {
  name: 'desktop-content-security-policy',
  apply: 'build',
  transformIndexHtml() {
    return [{
      tag: 'meta',
      attrs: {
        'http-equiv': 'Content-Security-Policy',
        content: "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; object-src 'none'; frame-src http://127.0.0.1:*; base-uri 'none'; form-action 'none'",
      },
      injectTo: 'head-prepend',
    }]
  },
}

export default defineConfig({
  base: './',
  plugins: [react(), tailwindcss(), desktopContentSecurityPolicy],
  resolve: { alias: { '@': path.resolve(__dirname, './src') } },
  server: {
    port: 15173,
    strictPort: true,
  },
})
