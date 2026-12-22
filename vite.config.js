import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'
import { cloudflare } from '@cloudflare/vite-plugin'

const isVercelBuild = process.env.VERCEL === '1'

export default defineConfig(({ command, mode }) => {
  const useCloudflareWorker = !isVercelBuild && (command === 'build' || mode === 'production')
  return {
    plugins: [react(), ...(useCloudflareWorker ? [cloudflare({ viteEnvironment: { name: 'worker' } })] : [])],
    ...(command === 'serve' && mode === 'development' && { server: { proxy: { '/api': 'http://localhost:3001' } } }),
    ...(useCloudflareWorker && { environments: { worker: { build: { sourcemap: true } } } }),
  }
})
