import { defineConfig } from 'vite'

// Bundles the web server (server/index.ts + backend/ + shared/) into
// dist-server/index.js for plain `node`. Dependencies stay external.
export default defineConfig({
  publicDir: false,
  build: {
    ssr: 'server/index.ts',
    outDir: 'dist-server',
    emptyOutDir: true,
    target: 'node22',
    sourcemap: true,
    rolldownOptions: {
      output: { entryFileNames: 'index.js', format: 'es' },
    },
  },
  clearScreen: false,
})
