import { readFileSync } from 'node:fs'
import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'
import path from 'node:path'

function backendURL() {
  if (process.env.SHOP_API_URL) return process.env.SHOP_API_URL

  const configPath = path.resolve(__dirname, '../backend/config.json')
  const { listenAddr } = JSON.parse(readFileSync(configPath, 'utf8'))
  if (typeof listenAddr !== 'string' || !listenAddr.trim()) {
    throw new Error(`${configPath}: listenAddr must be configured`)
  }
  return `http://${listenAddr}`
}

export default defineConfig(({ command, mode }) => ({
  plugins: [react(), tailwindcss(), ...(mode === 'desktop' ? [{
    name: 'desktop-content-security-policy',
    transformIndexHtml() {
      return [{
        tag: 'meta',
        attrs: {
          'http-equiv': 'Content-Security-Policy',
          content: "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; object-src 'none'; frame-src 'none'; base-uri 'none'; form-action 'none'",
        },
        injectTo: 'head-prepend' as const,
      }]
    },
  }] : [])],
  ...(mode === 'desktop' ? { base: './' } : {}),
  resolve: { alias: { '@': path.resolve(__dirname, './src') } },
  server: {
    port: 15173,
    strictPort: true,
    ...(command === 'serve' && mode !== 'desktop' ? { proxy: { '/api': backendURL() } } : {}),
  },
}))
