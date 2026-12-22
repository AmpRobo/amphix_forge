import fs from 'node:fs'
import os from 'node:os'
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

/** Picks an option of the custom listbox `Select` (src/components/Select.tsx) that replaced native `<select>`s. */
async function choose(combobox: string, option: string) {
  await page.getByRole('combobox', { name: combobox }).click()
  await page.getByRole('option', { name: option, exact: true }).click()
}

test.afterAll(async () => {
  if (page) await page.screenshot({ path: 'test/screenshots/e2e.png' })
  await app?.close()
  if (xvfb?.pid) process.kill(-xvfb.pid)
})

test('window title', async () => {
  expect(await page.title()).toBe('AmphiX Forge')
})

test('connects to the simulated arm and streams telemetry', async () => {
  // The Dashboard tab lists the robots; Open shows the chosen one on the Robots tab.
  const arm = page.getByRole('row', { name: /AmphiX Arm \(Sim\)/ })
  await arm.getByRole('button', { name: 'Connect' }).click()
  await expect(arm.getByText('Connected')).toBeVisible({ timeout: 5_000 })
  await arm.getByRole('button', { name: 'Open' }).click()
  await expect(page.getByRole('combobox', { name: 'Active robot' })).toHaveText('AmphiX Arm (Sim)')
  await page.getByRole('button', { name: 'Run demo trajectory' }).click()
  await expect(page.getByText('RUNNING')).toBeVisible({ timeout: 5_000 })
  await page.waitForTimeout(3_000) // let the chart fill for the screenshot
})

test('runs a provision script and streams its output', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'amphix-provision-'))
  fs.writeFileSync(path.join(dir, '10-hello.sh'), 'echo "hello from $(basename "$0")"\necho oops >&2\n')
  fs.writeFileSync(path.join(dir, 'notes.txt'), 'not a script')

  await page.evaluate((d) => localStorage.setItem('amphix.provision.dir', d), dir)
  await page.reload()
  await page.getByRole('button', { name: 'Provision' }).click()
  await expect(page.getByRole('button', { name: /^10-hello\.sh \d/ })).toBeVisible()
  await expect(page.getByText('notes.txt')).toHaveCount(0)

  await page.getByRole('button', { name: 'Run 10-hello.sh' }).click()
  await expect(page.getByText('hello from 10-hello.sh')).toBeVisible({ timeout: 5_000 })
  await expect(page.getByText('oops')).toBeVisible()
  await expect(page.getByText(/10-hello\.sh finished in/)).toBeVisible()

  // Folder list: enter a sub-folder, see its scripts, then go back up.
  fs.mkdirSync(path.join(dir, 'jetson'))
  fs.mkdirSync(path.join(dir, '.hidden'))
  fs.writeFileSync(path.join(dir, 'jetson', '20-inner.sh'), 'echo inner\n')
  await page.getByRole('button', { name: 'Refresh' }).click()
  await expect(page.getByRole('button', { name: 'jetson/' })).toBeVisible()
  await expect(page.getByText('.hidden')).toHaveCount(0)
  await page.getByRole('button', { name: 'jetson/' }).click()
  await expect(page.getByRole('button', { name: /^20-inner\.sh \d/ })).toBeVisible()
  await expect(page.getByRole('button', { name: /^10-hello\.sh \d/ })).toHaveCount(0)
  await page.getByRole('button', { name: '..' }).click()
  await expect(page.getByRole('button', { name: /^10-hello\.sh \d/ })).toBeVisible()
  fs.rmSync(dir, { recursive: true, force: true })
})

test('shows the GitHub download panel and reports invalid sources', async () => {
  await page.getByRole('button', { name: 'Provision' }).click()
  await page.getByRole('button', { name: 'GitHub', exact: true }).click()
  await page.getByLabel('Repository').fill('https://gitlab.com/a/b')
  await page.getByLabel('Branch').fill('main')
  await page.getByLabel('Path in repo').fill('scripts')
  await page.getByRole('button', { name: 'Download', exact: true }).click()
  await expect(page.getByText(/Download failed: Not a github\.com URL/)).toBeVisible()
})

test('builds an options form from the script header and passes values as env', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'amphix-provision-'))
  fs.writeFileSync(
    path.join(dir, 'flash.sh'),
    [
      '#!/usr/bin/env bash',
      '# @title       Flash controller firmware',
      '# @description Flashes the motor controller over serial.',
      '# @option PORT    select:/dev/ttyUSB0|/dev/ttyACM0  "Serial port"  /dev/ttyUSB0',
      '# @option BAUD    number:9600..921600  "Baud rate"  115200 -- Must match the bootloader',
      '# @option VERIFY  bool    "Verify after flashing"  true',
      '# @option HOST    string  "Robot host"  "robot 1.local"',
      'echo "port=$PORT baud=$BAUD verify=$VERIFY host=$HOST"',
      '',
    ].join('\n'),
  )

  // Leave the GitHub panel from the previous test closed.
  if (await page.getByLabel('Repository').isVisible()) await page.getByRole('button', { name: 'GitHub', exact: true }).click()
  await page.evaluate((d) => localStorage.setItem('amphix.provision.dir', d), dir)
  await page.reload()
  await page.getByRole('button', { name: 'Provision' }).click()

  await expect(page.getByText('Flash controller firmware')).toBeVisible()
  await expect(page.getByText('Flashes the motor controller over serial.')).toBeVisible()
  await expect(page.getByRole('combobox', { name: 'Serial port' })).toHaveText('/dev/ttyUSB0')
  await expect(page.getByLabel('Robot host')).toHaveValue('robot 1.local')

  // Out-of-range number blocks Run.
  await page.getByLabel('Baud rate').fill('10')
  await expect(page.getByText('must be ≥ 9600')).toBeVisible()
  await expect(page.getByRole('button', { name: 'Run flash.sh' })).toBeDisabled()

  await page.getByLabel('Baud rate').fill('921600')
  await choose('Serial port', '/dev/ttyACM0')
  await page.getByLabel('Verify after flashing').uncheck()
  await page.getByRole('button', { name: 'Run flash.sh' }).click()
  await expect(page.getByText('port=/dev/ttyACM0 baud=921600 verify=false host=robot 1.local')).toBeVisible({ timeout: 5_000 })
  await expect(page.getByText(/flash\.sh finished in/)).toBeVisible()

  // Values are remembered per script.
  await page.reload()
  await page.getByRole('button', { name: 'Provision' }).click()
  await expect(page.getByRole('combobox', { name: 'Serial port' })).toHaveText('/dev/ttyACM0')
  await expect(page.getByLabel('Baud rate')).toHaveValue('921600')
  fs.rmSync(dir, { recursive: true, force: true })
})

test('switches the interface language and remembers it', async () => {
  await page.getByRole('button', { name: 'Settings' }).click()
  await expect(page.getByRole('combobox', { name: 'Language' })).toHaveText('English')

  await choose('Language', '日本語')
  await expect(page.getByRole('button', { name: 'ダッシュボード' })).toBeVisible()
  expect(await page.evaluate(() => document.documentElement.lang)).toBe('ja')

  await page.reload()
  await page.getByRole('button', { name: '設定' }).click()
  await expect(page.getByRole('combobox', { name: '言語' })).toHaveText('日本語')
  await choose('言語', '中文')
  await expect(page.getByRole('button', { name: '仪表盘' })).toBeVisible()

  await choose('语言', 'English')
  await expect(page.getByRole('button', { name: 'Dashboard' })).toBeVisible()
})
