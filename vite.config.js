import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import { cloudflare } from '@cloudflare/vite-plugin'

const isVercelBuild = process.env.VERCEL === '1'
const plugins = [react()]

if (!isVercelBuild) plugins.push(cloudflare({ viteEnvironment: { name: 'worker' } }))

export default defineConfig({
  plugins,
  ...(!isVercelBuild && { environments: { worker: { build: { sourcemap: true } } } }),
})
