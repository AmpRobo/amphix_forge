import path from 'node:path'
import { spawn, type ChildProcess } from 'node:child_process'
import { type ElectronApplication, type Page, expect, test, _electron as electron } from '@playwright/test'

const root = path.resolve(import.meta.dirname, '..', '..')
let app: ElectronApplication
let page: Page
let xvfb: ChildProcess | undefined

function startXvfbOnLinux(): Promise<void> {
  if (process.platform !== 'linux' || process.env.DISPLAY) return Promise.resolve()
  return new Promise((resolve, reject) => {
    xvfb = spawn('Xvfb', [':99', '-screen', '0', '1280x800x24', '-ac'], { stdio: 'ignore', detached: true })
    xvfb.once('error', reject)
    setTimeout(() => {
      process.env.DISPLAY = ':99'
      resolve()
    }, 500)
  })
}

test.beforeAll(async () => {
  test.setTimeout(30_000)
  await startXvfbOnLinux()
  app = await electron.launch({ args: ['.', '--no-sandbox'], cwd: root, env: { ...process.env, NODE_ENV: 'development' } })
  page = await app.firstWindow()
})

test.afterAll(async () => {
  if (page) await page.screenshot({ path: 'test/screenshots/e2e.png' })
  await app?.close()
  if (xvfb?.pid) process.kill(-xvfb.pid)
})

test('window title', async () => {
  expect(await page.title()).toBe('AmphiX Forge')
})

test('connects to the simulated arm and streams telemetry', async () => {
  await page.getByRole('button', { name: 'Connect' }).first().click()
  await expect(page.getByText('Connected').first()).toBeVisible({ timeout: 5_000 })
  await page.getByRole('button', { name: 'Run demo trajectory' }).click()
  await expect(page.getByText('RUNNING')).toBeVisible({ timeout: 5_000 })
  await page.waitForTimeout(3_000) // let the chart fill for the screenshot
})
