import { defineConfig, loadEnv } from 'vite'
import react from '@vitejs/plugin-react'
import { cloudflare } from '@cloudflare/vite-plugin'

const isVercelBuild = process.env.VERCEL === '1'
const requiredSupabaseBuildVars = ['VITE_SUPABASE_URL', 'VITE_SUPABASE_ANON_KEY']

export default defineConfig(({ command, mode }) => {
  const env = loadEnv(mode, process.cwd(), 'VITE_')
  const missingSupabaseVars = requiredSupabaseBuildVars.filter(key => !env[key]?.trim())
  if (command === 'build' && missingSupabaseVars.length) {
    throw new Error(`Production builds require these public Supabase variables: ${missingSupabaseVars.join(', ')}`)
  }

  const useCloudflareWorker = !isVercelBuild && (command === 'build' || mode === 'production')
  return {
    plugins: [react(), ...(useCloudflareWorker ? [cloudflare({ viteEnvironment: { name: 'worker' } })] : [])],
    ...(command === 'serve' && mode === 'development' && { server: { proxy: { '/api': 'http://localhost:3001' } } }),
    ...(useCloudflareWorker && { environments: { worker: { build: { sourcemap: true } } } }),
  }
})
