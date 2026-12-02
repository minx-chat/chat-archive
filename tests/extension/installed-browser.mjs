import assert from 'node:assert/strict'
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import http from 'node:http'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { setTimeout as delay } from 'node:timers/promises'
import { chromium } from '@playwright/test'
import { unzipSync } from 'fflate'

const root = fileURLToPath(new URL('../../', import.meta.url))
const contained = (dir, candidate) => candidate.startsWith(path.resolve(dir) + path.sep)

async function unpackRelease(dest) {
  const parts = unzipSync(await readFile(path.join(root, 'dist/candy-chat-saver.zip')))
  assert.ok(parts['manifest.json'], 'Build the extension and package it before running acceptance.')
  for (const [name, bytes] of Object.entries(parts)) {
    if (name.endsWith('/')) continue
    const file = path.resolve(dest, name)
    assert.ok(contained(dest, file), 'Invalid path in extension package')
    const compiled = await readFile(path.join(root, 'dist-extension', name))
    assert.ok(Buffer.from(bytes).equals(compiled), 'The distributed extension must match the compiled extension')
    await mkdir(path.dirname(file), { recursive: true })
    await writeFile(file, bytes)
  }
  const manifest = JSON.parse(Buffer.from(parts['manifest.json']))
  assert.equal(manifest.manifest_version, 3)
  assert.ok(manifest.permissions.includes('activeTab'))
  assert.deepEqual(manifest.externally_connectable, { matches: ['https://minx.chat/import'] })
  return manifest.action.default_popup
}

async function staticViewer() {
  const directory = path.resolve(root, 'dist')
  const mime = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.woff2': 'font/woff2', '.webp': 'image/webp', '.svg': 'image/svg+xml', '.png': 'image/png', '.json': 'application/json' }
  const server = http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url, 'http://localhost')
      const file = path.resolve(directory, '.' + decodeURIComponent(url.pathname === '/' ? '/index.html' : url.pathname))
      if (req.method !== 'GET' || !contained(directory, file)) throw new Error()
      const content = await readFile(file)
      res.writeHead(200, { 'content-type': mime[path.extname(file)] ?? 'application/octet-stream' }).end(content)
    } catch {
      res.writeHead(404).end()
    }
  })
  await new Promise((resolve, reject) => server.once('error', reject).listen(0, '127.0.0.1', resolve))
  return { server, origin: 'http://127.0.0.1:' + server.address().port }
}

async function until(find, description) {
  const deadline = Date.now() + 15_000
  while (Date.now() < deadline) {
    const result = await find()
    if (result) return result
    await delay(50)
  }
  throw new Error('Timed out waiting for ' + description)
}

// Headless Chromium's toolbar popup is an extension page outside Playwright's
// regular tab list. Use the Extensions and Target protocol domains to invoke
// the toolbar action, then click its actual visible button in that popup.
async function clickPrepare(cdp, extensionDir, popupFile, logs, sourceUrl, loadedOnly) {
  const extensions = await cdp.send('Extensions.getExtensions')
  const installed = extensions.extensions.find(ext => path.resolve(ext.path) === path.resolve(extensionDir))
  assert.ok(installed?.enabled, 'Expected the packaged extension in the clean browser profile')
  assert.equal(installed.id, 'edecanbgpienhkpkjfdocdfjffigeakg', 'The unpacked package must keep the Chrome Web Store identity')
  async function findTarget(type, url) {
    const { targetInfos } = await cdp.send('Target.getTargets', { filter: [{ type }] })
    return targetInfos.find(target => target.type === type && target.url === url)
  }
  const tab = await until(() => findTarget('tab', sourceUrl), 'selected source tab')
  await cdp.send('Extensions.triggerAction', { id: installed.id, targetId: tab.targetId })
  const popup = await until(() => findTarget('page', 'chrome-extension://' + installed.id + '/' + popupFile), 'toolbar popup')
  const { sessionId } = await cdp.send('Target.attachToTarget', { targetId: popup.targetId, flatten: false })
  const collectPopupLogs = event => {
    if (event.sessionId !== sessionId) return
    const message = JSON.parse(event.message)
    if (message.method === 'Runtime.consoleAPICalled' || message.method === 'Runtime.exceptionThrown') {
      logs.push(JSON.stringify(message.params))
    }
  }
  cdp.on('Target.receivedMessageFromTarget', collectPopupLogs)
  let nextId = 0
  function send(method, params) {
    const id = ++nextId
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => done(new Error('The toolbar popup did not respond to ' + method)), 5000)
      const receive = event => {
        if (event.sessionId !== sessionId) return
        const reply = JSON.parse(event.message)
        if (reply.id === id) done(reply.error && new Error(reply.error.message), reply.result)
      }
      function done(error, result) {
        clearTimeout(timer)
        cdp.off('Target.receivedMessageFromTarget', receive)
        if (error) reject(error)
        else resolve(result)
      }
      cdp.on('Target.receivedMessageFromTarget', receive)
      cdp.send('Target.sendMessageToTarget', { sessionId, message: JSON.stringify({ id, method, params }) }).catch(done)
    })
  }
  await send('Runtime.enable')
  if (loadedOnly) {
    const option = await until(async () => {
      const { result } = await send('Runtime.evaluate', { returnByValue: true, expression: `(() => {
        const input = document.getElementById('older');
        if (!input?.checked || input.disabled || document.getElementById('prepare')?.disabled !== false) return null;
        const box = input.getBoundingClientRect();
        return box.width && box.height ? {x:box.x + box.width/2,y:box.y + box.height/2} : null;
      })()` })
      return result.value
    }, 'selected Load older messages option')
    await send('Input.dispatchMouseEvent', { type: 'mousePressed', ...option, button: 'left', clickCount: 1 })
    await send('Input.dispatchMouseEvent', { type: 'mouseReleased', ...option, button: 'left', clickCount: 1 })
    const { result } = await send('Runtime.evaluate', {
      returnByValue: true,
      expression: "document.getElementById('older').checked",
    })
    assert.equal(result.value, false, 'The test must uncheck automatic history loading in the visible popup')
  }
  const position = await until(async () => {
    const { result } = await send('Runtime.evaluate', { returnByValue: true, expression: `(() => {
      const button = [...document.querySelectorAll('button')].find(b => b.textContent.trim() === 'Prepare archive' && !b.disabled);
      if (!button) return null;
      const box = button.getBoundingClientRect();
      return box.width && box.height ? {x:box.x + box.width/2,y:box.y + box.height/2} : null;
    })()` })
    return result.value
  }, 'enabled Prepare archive button')
  await send('Input.dispatchMouseEvent', { type: 'mousePressed', ...position, button: 'left', clickCount: 1 })
  // The browser closes the popup when the real button opens its preparation tab.
  // That can remove the popup target before it acknowledges mouseReleased.
  await send('Input.dispatchMouseEvent', { type: 'mouseReleased', ...position, button: 'left', clickCount: 1 })
    .catch(error => { if (!/closed|session|respond|target/i.test(error.message)) throw error })
  cdp.off('Target.receivedMessageFromTarget', collectPopupLogs)
  return installed.id
}

export async function inInstalledBrowser(check) {
  const parent = path.resolve(tmpdir())
  const scratch = await mkdtemp(path.join(parent, 'candy-extension-acceptance-'))
  const unpacked = path.join(scratch, 'extension')
  let browserContext, viewer
  try {
    const popupFile = await unpackRelease(unpacked)
    viewer = await staticViewer()
    browserContext = await chromium.launchPersistentContext(path.join(scratch, 'profile'), {
      channel: 'chromium', headless: true, acceptDownloads: true, serviceWorkers: 'block',
      args: ['--disable-extensions-except=' + unpacked, '--load-extension=' + unpacked, '--disable-background-networking',
        '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1'],
    })
    browserContext.setDefaultTimeout(15_000)
    const sourcePage = browserContext.pages()[0] ?? await browserContext.newPage()
    async function prepare(logs, { loadedOnly = false } = {}) {
      await sourcePage.bringToFront()
      const cdp = await browserContext.browser().newBrowserCDPSession()
      const id = await clickPrepare(cdp, unpacked, popupFile, logs, sourcePage.url(), loadedOnly)
      return until(() => browserContext.pages().find(page =>
        page.url().startsWith('chrome-extension://' + id + '/') && page.url().includes('#tab=')), 'archive preparation tab')
    }
    async function downloadArchive(prep) {
      const downloadEvent = prep.waitForEvent('download')
      await prep.getByRole('link', { name: 'Download archive', exact: true }).click()
      const download = await downloadEvent
      assert.equal(download.suggestedFilename(), 'candy-chat.chatarchive.zip')
      const file = path.join(scratch, download.suggestedFilename())
      await download.saveAs(file)
      return file
    }
    async function openOffline(file) {
      const page = await browserContext.newPage()
      await page.goto(viewer.origin, { waitUntil: 'networkidle' })
      await browserContext.setOffline(true)
      const chooser = page.waitForEvent('filechooser')
      await page.getByRole('button', { name: 'Open saved archive', exact: true }).click()
      await (await chooser).setFiles(file)
      return page
    }
    await check({ browserContext, sourcePage, prepare, downloadArchive, openOffline, viewerOrigin: viewer.origin })
  } finally {
    try { if (browserContext) await browserContext.close() }
    finally {
      if (viewer) await new Promise(resolve => viewer.server.close(resolve))
      if (path.dirname(scratch) === parent && path.basename(scratch).startsWith('candy-extension-acceptance-')) {
        await rm(scratch, { recursive: true, force: true, maxRetries: 3, retryDelay: 200 })
      }
    }
  }
}
