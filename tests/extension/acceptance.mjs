import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import http from 'node:http'
import { tmpdir } from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { setTimeout as delay } from 'node:timers/promises'
import { chromium, expect } from '@playwright/test'
import { unzipSync } from 'fflate'
import { gardenPhoto } from '../fixtures/garden-photo.ts'

// Run the shipped extension from a fresh local browser profile. Candy.ai requests
// are fulfilled from fictional fixtures, and all other external requests are blocked.
const root = fileURLToPath(new URL('../../', import.meta.url))
const candyUrl = 'https://candy.ai/ai-girlfriend/kara-prescott'
const sourceOrigin = new URL(candyUrl).origin
const cdnOrigin = 'https://cdn.candy.ai'
const assetPath = '/synthetic-archive-fixtures/'
const pageAssets = [
  'lantern-sketch.png', 'MISSING_DRAWING.png', 'CANARY_PROFILE_AVATAR.png',
  'CANARY_BUBBLE_AVATAR.png', 'CANARY_LOCKED_THUMBNAIL.png', 'CANARY_GALLERY.png',
]
const sourceText = [
  'Where shall we hang the lantern?', 'By the blue gate. Here is my sketch.',
  'My drawing should fit beside yours.', 'The lantern is ready for dusk.',
]
const sha = bytes => createHash('sha256').update(bytes).digest('hex')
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
async function clickPrepare(cdp, extensionDir, popupFile, logs) {
  const extensions = await cdp.send('Extensions.getExtensions')
  const installed = extensions.extensions.find(ext => path.resolve(ext.path) === path.resolve(extensionDir))
  assert.ok(installed?.enabled, 'Expected the packaged extension in the clean browser profile')
  async function findTarget(type, url) {
    const { targetInfos } = await cdp.send('Target.getTargets', { filter: [{ type }] })
    return targetInfos.find(target => target.type === type && target.url === url)
  }
  const tab = await until(() => findTarget('tab', candyUrl), 'selected source tab')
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

async function pixelSignature(page, bytes) {
  return page.evaluate(async encoded => {
    const bytes = Uint8Array.from(atob(encoded), char => char.charCodeAt(0))
    const bitmap = await createImageBitmap(new Blob([bytes], { type: 'image/png' }))
    try {
      const canvas = new OffscreenCanvas(bitmap.width, bitmap.height)
      const context = canvas.getContext('2d')
      context.drawImage(bitmap, 0, 0)
      const rgba = context.getImageData(0, 0, bitmap.width, bitmap.height).data
      const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', rgba))
      return { width: bitmap.width, height: bitmap.height, rgba: Array.from(digest) }
    } finally {
      bitmap.close()
    }
  }, Buffer.from(bytes).toString('base64'))
}

async function inspectDownload(bytes, photo, excludedPhoto, page, visiblePixels) {
  const files = unzipSync(bytes)
  const manifest = JSON.parse(Buffer.from(files['manifest.json']).toString('utf8'))
  assert.equal(manifest.format, 'chat-archive')
  assert.equal(manifest.version, 1)
  assert.deepEqual(manifest.chat.turns.map(turn => [turn.role, turn.text]), sourceText.map((text, i) => [i % 2 ? 'assistant' : 'user', text]))
  assert.deepEqual(manifest.chat.turns.map(turn => turn.photos.length), [0, 1, 1, 1])
  assert.deepEqual(manifest.chat.turns.filter(turn => turn.role === 'assistant').map(turn => turn.name), ['Juniper', 'Juniper'])
  assert.equal(manifest.placements.length, 1)
  const [restored] = manifest.placements
  const turn = manifest.chat.turns[1]
  assert.equal(restored.turnId, turn.id)
  assert.equal(restored.refId, turn.photos[0].id)
  const mediaPath = 'media/' + restored.file.sha256
  const media = files[mediaPath]
  assert.ok(media, 'Expected media for the restored second message')
  assert.equal(restored.file.sha256, sha(media), 'Media bytes must match their manifest digest')
  if (!visiblePixels) assert.equal(sha(media), sha(photo), 'Original-file recovery must retain the exact source bytes')
  const reference = await pixelSignature(page, photo)
  assert.deepEqual([reference.width, reference.height], [120, 80])
  assert.deepEqual(await pixelSignature(page, media), reference, 'The restored photo must preserve every source pixel and both dimensions')
  assert.ok(!files['media/' + sha(excludedPhoto)], 'Excluded display images must not be stored')
  assert.equal(manifest.originals.length, 1)
  const [original] = manifest.originals
  assert.equal(original.sha256, sha(files[original.path]))
  assert.equal(manifest.chat.sourceId, original.sha256)
  assert.equal(manifest.chat.source, 'Candy.ai browser capture')
  assert.equal(original.name, 'candy-conversation.json')
  const source = JSON.parse(Buffer.from(files[original.path]).toString('utf8'))
  assert.deepEqual(source, {
    title: 'Juniper',
    turns: sourceText.map((text, index) => ({
      role: index % 2 ? 'assistant' : 'user', name: index % 2 ? 'Juniper' : 'You',
      text, photoCount: index === 0 ? 0 : 1,
    })),
  })
  assert.deepEqual(Object.keys(files).sort(), ['manifest.json', original.path, mediaPath].sort())
  for (const name of ['manifest.json', original.path]) {
    const text = Buffer.from(files[name]).toString('utf8')
    const containsPageMetadata = /CANARY_|synthetic-archive-fixtures|https?:\/\/|data:image|kara-prescott|sessionCookie|accessToken/i.test(text)
    assert.ok(!containsPageMetadata, 'The archive must omit page and session metadata')
  }
}

async function run(imageOrigin) {
  const parent = path.resolve(tmpdir())
  const scratch = await mkdtemp(path.join(parent, 'candy-extension-acceptance-'))
  const unpacked = path.join(scratch, 'extension')
  let browserContext, viewer
  try {
    const popupFile = await unpackRelease(unpacked)
    viewer = await staticViewer()
    const originalHtml = await readFile(new URL('./candy-conversation.html', import.meta.url), 'utf8')
    const photoPath = assetPath + 'lantern-sketch.png'
    const html = originalHtml.replace('src="' + photoPath + '"', 'src="' + imageOrigin + photoPath + '"')
    const photo = gardenPhoto()
    browserContext = await chromium.launchPersistentContext(path.join(scratch, 'profile'), {
      channel: 'chromium', headless: true, acceptDownloads: true, serviceWorkers: 'block',
      args: ['--disable-extensions-except=' + unpacked, '--load-extension=' + unpacked, '--disable-background-networking',
        '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1'],
    })
    browserContext.setDefaultTimeout(15_000)
    const sourcePage = browserContext.pages()[0] ?? await browserContext.newPage()
    // Use visibly different pixels in the profile and gallery at the same
    // dimensions. A reshaped filename or a fresh PNG encoding cannot hide
    // substitution of one of these display-only pictures.
    const excludedPhoto = Buffer.from(await sourcePage.evaluate(() => {
      const canvas = document.createElement('canvas')
      canvas.width = 120
      canvas.height = 80
      const context = canvas.getContext('2d')
      context.fillStyle = '#294c7a'
      context.fillRect(0, 0, canvas.width, canvas.height)
      return canvas.toDataURL('image/png').split(',')[1]
    }), 'base64')
    const logs = [], sourceReads = []
    let disallowedCount = 0, sentCredential = false
    let captureStarted = false
    browserContext.on('console', message => logs.push(message.text()))
    browserContext.on('weberror', error => logs.push(error.error().message))
    await browserContext.addCookies([sourceOrigin, cdnOrigin].map(url => ({
      url, name: 'synthetic-session', value: 'CANARY_COOKIE_DO_NOT_EXPORT', httpOnly: true, secure: true,
    })))
    await browserContext.route(/^https?:/, async route => {
      const url = new URL(route.request().url())
      if (url.origin === viewer.origin) return route.continue()
      if (url.href === candyUrl && !captureStarted) return route.fulfill({ contentType: 'text/html;charset=utf-8', body: html })
      const name = url.pathname.slice(assetPath.length)
      const expectedOrigin = name === 'lantern-sketch.png' ? imageOrigin : sourceOrigin
      if (url.origin === expectedOrigin && url.pathname.startsWith(assetPath) && pageAssets.includes(name) && !url.search) {
        if (captureStarted) {
          sourceReads.push([route.request().method(), name])
          const headers = await route.request().allHeaders()
          sentCredential ||= Boolean(headers.cookie || headers.authorization)
        }
        if (name === 'MISSING_DRAWING.png') return route.fulfill({ status: 404, body: '' })
        // The CDN fixture displays through a regular cross-origin image tag.
        // A new anonymous CORS request can retrieve the original file.
        return route.fulfill({ contentType: 'image/png', headers: { 'access-control-allow-origin': '*' }, body: name === 'lantern-sketch.png' ? photo : excludedPhoto })
      }
      if (!captureStarted && url.origin === sourceOrigin && url.pathname === '/favicon.ico') return route.fulfill({ status: 204 })
      disallowedCount++
      return route.abort('blockedbyclient')
    })
    await sourcePage.goto(candyUrl, { waitUntil: 'networkidle' })
    await expect(sourcePage.locator('#message_702 img')).toHaveJSProperty('naturalWidth', 120)
    await sourcePage.bringToFront()
    captureStarted = true
    const cdp = await browserContext.browser().newBrowserCDPSession()
    const extensionId = await clickPrepare(cdp, unpacked, popupFile, logs)
    const prep = await until(() => browserContext.pages().find(p => p.url().startsWith('chrome-extension://' + extensionId + '/') && p.url().includes('#tab=')), 'archive preparation tab')
    const downloadLink = prep.getByRole('link', { name: 'Download archive', exact: true })
    await expect(downloadLink).toBeVisible({ timeout: 30_000 })
    await expect(prep.locator('#messages')).toHaveText('4')
    await expect(prep.locator('#photos')).toHaveText('1')
    await expect(prep.locator('#missing')).toHaveText('2')
    const notice = await prep.locator('#notice').innerText()
    const visiblePixels = notice.includes('1 image was saved from visible pixels as PNG.')
    assert.equal(visiblePixels, imageOrigin === sourceOrigin, 'The preparation notice must describe the recovery path used')
    const downloadEvent = prep.waitForEvent('download')
    await downloadLink.click()
    const download = await downloadEvent
    assert.equal(download.suggestedFilename(), 'candy-chat.chatarchive.zip')
    const downloadedPath = path.join(scratch, download.suggestedFilename())
    await download.saveAs(downloadedPath)
    await inspectDownload(await readFile(downloadedPath), photo, excludedPhoto, prep, visiblePixels)
    const readerPage = await browserContext.newPage()
    await readerPage.goto(viewer.origin, { waitUntil: 'networkidle' })
    await browserContext.setOffline(true)
    const chooser = readerPage.waitForEvent('filechooser')
    await readerPage.getByRole('button', { name: 'Open saved archive', exact: true }).click()
    await (await chooser).setFiles(downloadedPath)
    const turns = readerPage.getByRole('article', { name: /^Message \d+ from / })
    await expect(turns).toHaveCount(4)
    for (let i=0; i<sourceText.length; i++) await expect(turns.nth(i)).toContainText(sourceText[i])
    await expect(turns.nth(1).getByText('Restored photo', { exact: true })).toBeVisible()
    await expect(turns.nth(1).getByRole('img')).toHaveJSProperty('naturalWidth', 120)
    await expect(turns.nth(1).getByRole('img')).toHaveJSProperty('naturalHeight', 80)
    for (const index of [2,3]) await expect(turns.nth(index).getByText('Missing photo', { exact: true })).toBeVisible()
    assert.equal(disallowedCount, 0, 'Unknown or external source request was attempted')
    assert.deepEqual(sourceReads, visiblePixels ? [] : [['GET', 'lantern-sketch.png']], 'Only original-file recovery may request the allowed image once')
    assert.equal(sentCredential, false, 'The saver sent a credential while reading the message photo')
    assert.ok(logs.every(text => !/CANARY_|synthetic-session|kara-prescott|synthetic-archive-fixtures/i.test(text)), 'Page or credential metadata appeared in a log')
    console.log('Installed Candy Chat Saver passed using ' + (visiblePixels ? 'visible pixels' : 'the original file') + '. Four ordered turns, one pixel-verified photo, two gaps and offline reopening.')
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

await run(sourceOrigin)
await run(cdnOrigin)
