import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { chromium } from '@playwright/test'

const revision = 'ab828e5c5c12b25ec64fe237679ab43e16e37979'
const upstream = 'https://raw.githubusercontent.com/generdio/ourdream-ai-chat-exporter/' + revision + '/'

async function readPinnedScript(name, digest) {
  const response = await fetch(upstream + name)
  if (!response.ok) throw new Error('Could not read pinned ' + name)
  const bytes = Buffer.from(await response.arrayBuffer())
  if (createHash('sha256').update(bytes).digest('hex') !== digest) throw new Error('Unexpected source digest for ' + name)
  return bytes.toString('utf8')
}

const [contentScript, popupScript, html] = await Promise.all([
  readPinnedScript('content.js', 'ab7ba917767a4284406b350b4d6119bc98aed6925ddb624b5c5c41ea1a908253'),
  readPinnedScript('popup.js', '0d1396e29afdc69f605ddb1e0e8749b0f49ea2c7bc7883b6ca1b6c0a240eb386'),
  readFile(new URL('./source.html', import.meta.url), 'utf8'),
])
const browser = await chromium.launch()
try {
  const context = await browser.newContext({ offline: true, serviceWorkers: 'block', acceptDownloads: true })
  const documentUrl = 'https://fixture.ourdream.ai/local-capture'
  const unexpected = []
  await context.route('**/*', async route => {
    if (route.request().url() === documentUrl) {
      await route.fulfill({ status: 200, contentType: 'text/html', body: html })
    } else {
      unexpected.push(route.request().url())
      await route.abort()
    }
  })
  const source = await context.newPage()
  await source.goto(documentUrl)
  await source.evaluate(() => {
    window.chrome ??= {}
    window.chrome.runtime = { onMessage: { addListener(fn) { window.deliverFixtureMessage = fn } } }
  })
  await source.addScriptTag({ content: contentScript })
  const popup = await context.newPage()
  await popup.setContent('<button id="toggleBtn"></button><p id="status"></p><pre id="debug"></pre><button id="copyBtn"></button><button id="downloadBtn">Download Chat as File</button>')
  await popup.exposeFunction('dispatchToFixture', msg => source.evaluate(request =>
    new Promise(resolve => window.deliverFixtureMessage(request, {}, resolve)), msg))
  await popup.evaluate(url => {
    window.chrome ??= {}
    window.chrome.tabs = {
      query: async () => [{ id: 1, url }],
      sendMessage: async (_id, message) => window.dispatchToFixture(message),
    }
    window.chrome.storage = { local: { get: async () => ({ enabledDomains: [new URL(url).hostname] }) } }
    window.chrome.downloads = { download(options) {
      const link = document.createElement('a')
      link.href = options.url
      link.download = options.filename
      link.click()
    } }
  }, documentUrl)
  await popup.addScriptTag({ content: popupScript })
  const [download] = await Promise.all([popup.waitForEvent('download'), popup.locator('#downloadBtn').click()])
  if (download.suggestedFilename() !== 'ourdream_chat_export.txt') throw new Error('Unexpected download name')
  if (unexpected.length) throw new Error('Unexpected browser requests during capture')
  const output = new URL('./ourdream_chat_export.txt', import.meta.url)
  await download.saveAs(fileURLToPath(output))
  const bytes = await readFile(output)
  console.log('Chromium', browser.version(), 'bytes', bytes.length, 'SHA-256', createHash('sha256').update(bytes).digest('hex'))
} finally {
  await browser.close()
}
