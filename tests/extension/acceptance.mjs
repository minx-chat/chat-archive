import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { expect } from '@playwright/test'
import { inInstalledBrowser } from './installed-browser.mjs'
import { verifyLifelike } from './lifelike-acceptance.mjs'
import { verifyInstalledHistory } from './history-acceptance.mjs'
import { unzipSync } from 'fflate'
import { gardenPhoto } from '../fixtures/garden-photo.ts'

// Run the shipped extension from a fresh local browser profile. Candy.ai requests
// are fulfilled from fictional fixtures, and all other external requests are blocked.
const candyUrl = 'https://candy.ai/ai-girlfriend/kara-prescott'
const sourceOrigin = new URL(candyUrl).origin
const cdnOrigin = 'https://cdn.candy.ai'
const minxTransferUrl = 'https://minx.chat/import?transfer=1'
const liveMinxImport = process.env.VITE_MINX_IMPORT_LIVE === 'true'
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

async function expectConversation(page) {
  const turns = page.getByRole('article', { name: /^Message \d+ from / })
  await expect(turns, 'The archive viewer should show the prepared conversation').toHaveCount(4)
  for (const [index, text] of sourceText.entries()) await expect(turns.nth(index)).toContainText(text)
  await expect(turns.nth(1).getByText('Restored photo', { exact: true })).toBeVisible()
  await expect(turns.nth(1).getByRole('img')).toHaveJSProperty('naturalWidth', 120)
  await expect(turns.nth(1).getByRole('img')).toHaveJSProperty('naturalHeight', 80)
  for (const index of [2, 3]) {
    await expect(turns.nth(index).getByText('Missing photo', { exact: true })).toBeVisible()
    await expect(turns.nth(index).getByRole('button', { name: 'Add photo', exact: true })).toBeEnabled()
  }
  await expect(page.getByRole('button', { name: 'Save archive', exact: true })).toBeEnabled()
}

async function expectResultChoices(prep, offerAvailable) {
  const primaryClass = /(?:^|\s)primary(?:\s|$)/
  const read = prep.getByRole('button', { name: 'Open Chat Archive', exact: true })
  const download = prep.getByRole('link', { name: 'Download archive', exact: true })
  const offer = prep.getByRole('region', { name: 'Minx import offer' })
  await prep.setViewportSize({ width: 360, height: 740 })
  await expect(read).toBeEnabled()
  await expect(download).toBeVisible()
  if (offerAvailable) {
    const action = offer.getByRole('button', { name: 'Import to Minx', exact: true })
    await expect(action).toBeInViewport()
    await expect(action).toHaveClass(primaryClass)
    await expect(read).not.toHaveClass(primaryClass)
    await expect(action).toHaveAccessibleDescription(/stays on this device until you confirm on Minx/i)
    assert.ok((await action.boundingBox()).y < (await read.boundingBox()).y, 'Import should appear before the archive alternatives')
  } else {
    await expect(offer).toHaveCount(0)
    await expect(read).toHaveClass(primaryClass)
  }
  await expect.poll(() => prep.evaluate(() => document.documentElement.scrollWidth)).toBeLessThanOrEqual(360)
}

async function run(imageOrigin, group = false) {
  await inInstalledBrowser(async ({ browserContext, sourcePage, prepare, downloadArchive, openOffline, viewerOrigin }) => {
    const originalHtml = await readFile(new URL('./candy-conversation.html', import.meta.url), 'utf8')
    const photoPath = assetPath + 'lantern-sketch.png'
    const sourceHtml = group ? originalHtml.replace('>Juniper</h1>', '>Juniper, Fern</h1>') : originalHtml
    const html = sourceHtml.replace('src="' + photoPath + '"', 'src="' + imageOrigin + photoPath + '"')
    const photo = gardenPhoto()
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
    const logs = [], sourceReads = [], viewerRequests = [], handoffRequests = []
    let disallowedCount = 0, sentCredential = false
    let captureStarted = false, openingViewer = false
    browserContext.on('console', message => logs.push(message.text()))
    browserContext.on('weberror', error => logs.push(error.error().message))
    await browserContext.addCookies([sourceOrigin, cdnOrigin].map(url => ({
      url, name: 'synthetic-session', value: 'CANARY_COOKIE_DO_NOT_EXPORT', httpOnly: true, secure: true,
    })))
    await browserContext.route(/^https?:/, async route => {
      const url = new URL(route.request().url())
      if (openingViewer) viewerRequests.push(url.origin)
      if (url.origin === viewerOrigin) return route.continue()
      if (url.origin === 'https://minx.chat' && url.pathname === '/import' && ['', '?transfer=1'].includes(url.search)) {
        handoffRequests.push([route.request().method(), route.request().postData(), url.search])
        return route.fulfill({ contentType: 'text/html', headers: { 'cross-origin-opener-policy': 'same-origin' }, body: '<title>Minx import test</title><link rel="icon" href="data:,">' })
      }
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
    captureStarted = true
    const prep = await prepare(logs)
    const downloadLink = prep.getByRole('link', { name: 'Download archive', exact: true })
    await expect(downloadLink).toBeVisible({ timeout: 30_000 })
    await expect(prep.locator('#messages')).toHaveText('4')
    await expect(prep.locator('#photos')).toHaveText('1')
    await expect(prep.locator('#missing')).toHaveText('2')
    await expectResultChoices(prep, liveMinxImport && !group)
    if (group) return
    const notice = await prep.locator('#notice').innerText()
    const visiblePixels = notice.includes('1 image was saved from visible pixels as PNG.')
    assert.equal(visiblePixels, imageOrigin === sourceOrigin, 'The preparation notice must describe the recovery path used')
    const downloadedPath = imageOrigin === cdnOrigin ? await downloadArchive(prep) : null
    if (downloadedPath) {
      await inspectDownload(await readFile(downloadedPath), photo, excludedPhoto, prep, visiblePixels)
      await expect(downloadLink).toBeVisible()
    }

    let viewerDownloads = 0, viewerFilePickers = 0
    prep.on('download', () => { viewerDownloads++ })
    prep.on('filechooser', () => { viewerFilePickers++ })
    const existingTabs = browserContext.pages().length
    openingViewer = true
    await prep.getByText('Open Chat Archive', { exact: true }).click()
    await expectConversation(prep)
    openingViewer = false
    await expect(downloadLink).toBeHidden()
    assert.ok(prep.url().startsWith('chrome-extension://'), 'The archive viewer should remain inside the extension')
    assert.equal(browserContext.pages().length, existingTabs, 'Opening the archive should reuse the preparation tab')
    assert.deepEqual(viewerRequests, [], 'Opening the archive should need no network request')
    assert.equal(viewerDownloads, 0, 'Opening the archive should not download a ZIP')
    assert.equal(viewerFilePickers, 0, 'Opening the archive should not ask for a file')
    if (downloadedPath) {
      await expectConversation(await openOffline(downloadedPath))
    } else {
      const gap = prep.getByRole('article', { name: /^Message 3 from / })
      const [picker] = await Promise.all([
        prep.waitForEvent('filechooser'),
        gap.getByRole('button', { name: 'Add photo', exact: true }).click(),
      ])
      await picker.setFiles({ name: 'my-drawing.png', mimeType: 'image/png', buffer: Buffer.from(photo) })
      await expect(gap.getByText('Restored photo', { exact: true })).toBeVisible()
      await expect(gap.getByRole('img')).toHaveJSProperty('naturalWidth', 120)
      await prep.getByRole('button', { name: 'Save archive', exact: true }).click()
      await expect(prep.getByRole('button', { name: 'Prepare download', exact: true })).toBeEnabled()
    }

    if (imageOrigin === sourceOrigin && liveMinxImport) {
      await prep.close()
      const importPrep = await prepare(logs)
      const importButton = importPrep.getByRole('button', { name: 'Import to Minx', exact: true })
      const main = importPrep.getByRole('main')
      await expect(importButton).toBeEnabled()
      await expect(main.getByText(/100 free credits/i)).toBeVisible()
      await expect(main.getByText(/once per account/i)).toBeVisible()

      let importDownloads = 0, importFilePickers = 0
      importPrep.on('download', () => { importDownloads++ })
      importPrep.on('filechooser', () => { importFilePickers++ })
      const tabsBeforeImport = browserContext.pages().length
      openingViewer = true
      await importButton.click()
      await expect(main.getByRole('heading', { level: 1, name: 'Import to Minx', exact: true })).toBeVisible()
      await expect(main.getByText(/100 free credits/i)).toBeVisible()
      await expect(main.getByText(/once per account/i)).toBeVisible()
      await main.getByRole('spinbutton', { name: 'Character age' }).fill('28')
      await main.getByRole('checkbox', { name: 'Select message 2 from Juniper', exact: true }).check()
      await main.getByRole('checkbox', { name: 'Select photo 1 on message 2', exact: true }).check()
      await main.getByRole('button', { name: 'Review selection', exact: true }).click()
      const handoff = main.getByRole('link', { name: 'Save and open Minx', exact: true })
      await expect(handoff).toBeVisible()
      openingViewer = false
      assert.ok(importPrep.url().startsWith('chrome-extension://'), 'Import selection must open inside the extension')
      assert.equal(browserContext.pages().length, tabsBeforeImport, 'Import selection should reuse the preparation tab')
      assert.deepEqual(viewerRequests, [], 'Archive reading and preparing a transfer should stay offline')
      assert.deepEqual(handoffRequests, [], 'Preparing a transfer should not contact Minx')
      assert.equal(importDownloads, 0, 'Preparing a transfer should not start a download')
      assert.equal(importFilePickers, 0, 'Preparing a transfer should not ask for a file')

      const directOpened = browserContext.waitForEvent('page')
      await main.getByRole('button', { name: 'Open directly in Minx', exact: true }).click()
      const directTab = await directOpened
      await directTab.waitForURL(/^https:\/\/minx\.chat\/import#handoff=[a-f0-9]{32}$/)
      const localTransfer = await directTab.evaluate(async extensionId => {
        const nonce = new URLSearchParams(location.hash.slice(1)).get('handoff')
        history.replaceState(history.state, '', '/import')
        return new Promise((resolve, reject) => {
          chrome.runtime.sendMessage(extensionId, { type: 'minx-archive-handoff-v1', nonce, index: 0 }, reply => {
            if (reply) resolve(reply)
            else reject(new Error(chrome.runtime.lastError?.message ?? 'The extension did not return the transfer.'))
          })
        })
      }, 'edecanbgpienhkpkjfdocdfjffigeakg')
      assert.equal(await directTab.evaluate(() => window.opener), null)
      assert.equal(importDownloads, 0, 'Direct handoff must not download any file')
      assert.deepEqual(handoffRequests, [['GET', null, '']], 'The direct handoff may only navigate to Minx')
      const directBytes = Buffer.from(localTransfer.data, 'base64')
      assert.equal(localTransfer.size, directBytes.length)
      assert.equal(localTransfer.hash, sha(directBytes))
      await directTab.close()
      await importPrep.bringToFront()

      const [download, minxTab] = await Promise.all([
        importPrep.waitForEvent('download'),
        importPrep.waitForEvent('popup'),
        handoff.click(),
      ])
      assert.equal(importDownloads, 1)
      assert.equal(download.suggestedFilename(), 'selected-chat.minx.zip')
      const files = unzipSync(await readFile(await download.path()))
      assert.deepEqual(directBytes, await readFile(await download.path()), 'Direct handoff and local download use the same reviewed bytes')
      const transfer = JSON.parse(Buffer.from(files['import.json']).toString('utf8'))
      assert.deepEqual(transfer.thread.messages, [{ role: 'assistant', text: sourceText[1], photoIds: ['p1'] }])
      assert.equal(transfer.photos.length, 1)
      const mediaPath = 'media/' + transfer.photos[0].sha256
      assert.deepEqual(Object.keys(files).sort(), ['import.json', mediaPath])
      assert.equal(sha(files[mediaPath]), transfer.photos[0].sha256)
      await minxTab.waitForURL(minxTransferUrl)
      assert.equal(await minxTab.evaluate(() => window.opener), null, 'The Minx tab must have no opener')
      assert.deepEqual(handoffRequests, [['GET', null, ''], ['GET', null, '?transfer=1']], 'Both paths should only open the Minx page')
      assert.equal(importFilePickers, 0, 'The handoff should not prompt to choose a file in the extension')
      console.log('The enabled Minx import prepares the selection locally, then downloads the transfer and opens Minx with one click.')
    }

    assert.equal(disallowedCount, 0, 'Unknown or external source request was attempted')
    assert.deepEqual(sourceReads, visiblePixels ? [] : [['GET', 'lantern-sketch.png']], 'Only original-file recovery may request the allowed image once')
    assert.equal(sentCredential, false, 'The saver sent a credential while reading the message photo')
    assert.ok(logs.every(text => !/CANARY_|synthetic-session|kara-prescott|synthetic-archive-fixtures/i.test(text)), 'Page or credential metadata appeared in a log')
    console.log('Installed Candy Chat Saver passed using ' + (visiblePixels ? 'visible pixels' : 'the original file') + '. Four ordered turns, one photo, two gaps and one-click offline opening.')
  })
}

await verifyInstalledHistory()
await run(sourceOrigin)
if (liveMinxImport) await run(sourceOrigin, true)
await run(cdnOrigin)
await verifyLifelike()
