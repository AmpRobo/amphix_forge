// `npm run dev:web`: the web server with the UI served by Vite (HMR).
// Backend/server code is loaded through Vite too, so no separate build step;
// restart this script after changing backend/ or server/.
import { createServer } from 'vite'

const vite = await createServer({
  mode: 'web',
  appType: 'spa',
  server: { middlewareMode: true },
})

try {
  const { parseOptions, startServer } = await vite.ssrLoadModule('/server/app.ts')
  await startServer({ ...parseOptions(process.argv.slice(2)), dev: vite.middlewares })
} catch (err) {
  console.error(err)
  await vite.close()
  process.exit(1)
}
