// npm run build:server → supabase/functions/desk-server/bundle.js, the Trading Desk for Supabase.
import { defineConfig } from 'vite'
import { resolve } from 'node:path'

const at = (p) => resolve(import.meta.dirname, p)
const swaps = {
  [at('src/lib/platform.js')]: at('src/server/platform.js'),
  [at('src/lib/idb.js')]: at('src/server/idb.js'),
  [at('src/desk/live/claims.js')]: at('src/server/claims.js'),
}

export default defineConfig({
  publicDir: false,
  plugins: [{
    name: 'server-versions', enforce: 'pre',
    async resolveId(id, from, options) {
      const found = await this.resolve(id, from, { ...options, skipSelf: true })
      return found && swaps[found.id] ? swaps[found.id] : found
    },
  }],
  ssr: { noExternal: true, target: 'webworker' },
  build: {
    ssr: at('src/server/desk.js'), outDir: at('supabase/functions/desk-server'), emptyOutDir: false, minify: false, target: 'es2022',
    rollupOptions: { output: { entryFileNames: 'bundle.js', codeSplitting: false } },
  },
})
