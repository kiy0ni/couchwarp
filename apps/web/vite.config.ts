import { execSync } from 'node:child_process'
import react from '@vitejs/plugin-react'
import { defineConfig } from 'vite'

/** The commit the site is built from, so an error report says which version broke. */
function buildVersion(): string {
  try {
    return execSync('git rev-parse --short HEAD', { encoding: 'utf8' }).trim()
  } catch {
    // Built outside a git checkout (a source archive): reports then say "dev".
    return 'dev'
  }
}

// In development, the room server runs on 8787 (`wrangler dev`); Vite forwards /api to it,
// WebSockets included. In production the Worker serves both.
export default defineConfig({
  plugins: [react()],
  define: { __SITE_VERSION__: JSON.stringify(buildVersion()) },
  server: {
    port: 5173,
    proxy: {
      '/api': { target: 'http://localhost:8787', ws: true },
    },
  },
})
