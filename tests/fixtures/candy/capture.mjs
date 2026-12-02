import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { chromium } from '@playwright/test'

const writerHash = '20ea7a4ee5fa7377a7ae1a2dba022ec64d3441162ed530316ef141d572bf206d'
const filename = 'candy_chat__Juniper__start-2026-07-11__export-2026-08-11.txt'
const sha256 = bytes => createHash('sha256').update(bytes).digest('hex')
if (!process.argv[2]) throw new Error('Pass a local copy of the pinned upstream userscript.')
const writer = await readFile(process.argv[2])
if (sha256(writer) !== writerHash) throw new Error('Upstream userscript checksum mismatch.')
const source = await readFile(new URL('./source.html', import.meta.url), 'utf8')
const browser = await chromium.launch()
try {
  const context = await browser.newContext({ offline: true, serviceWorkers: 'block', timezoneId: 'UTC' })
  const requests = []
  await context.route('**/*', async route => {
    requests.push(route.request().url())
    await route.abort()
  })
  const page = await context.newPage()
  await page.clock.setFixedTime(new Date('2026-11-08T12:00:00Z'))
  await page.setContent(source)
  await page.addScriptTag({ content: writer.toString('utf8') })
  await page.getByRole('button', { name: 'Start capture', exact: true }).click()
  const status = await page.locator('#tm-candy-export-status').textContent()
  if (!status?.endsWith('Messages: 4')) throw new Error('Unexpected capture count: ' + status)
  const [download] = await Promise.all([
    page.waitForEvent('download'),
    page.getByRole('button', { name: 'Download .txt', exact: true }).click(),
  ])
  if (download.suggestedFilename() !== filename) throw new Error('Unexpected filename: ' + download.suggestedFilename())
  if (requests.length) throw new Error('Unexpected network request during capture.')
  const output = new URL(filename, import.meta.url)
  await download.saveAs(fileURLToPath(output))
  const bytes = await readFile(output)
  console.log('Chromium', browser.version(), 'bytes', bytes.length, 'SHA-256', sha256(bytes))
} finally {
  await browser.close()
}
