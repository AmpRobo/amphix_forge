// Entry point of the production web server (`npm run start:web`).
// Built to dist-server/index.js; serves the UI from dist-web/ next to it.
import path from 'node:path'
import { parseOptions, startServer } from './app'

try {
  const options = parseOptions(process.argv.slice(2))
  await startServer({ ...options, staticDir: path.join(import.meta.dirname, '..', 'dist-web') })
} catch (err) {
  console.error(`amphix-forge-web: ${(err as Error).message}`)
  process.exit(1)
}
