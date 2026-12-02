import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { expect } from '@playwright/test'
import { inInstalledBrowser } from './installed-browser.mjs'
import { verifyLifelike } from './lifelike-acceptance.mjs'
import { unzipSync } from 'fflate'
import { gardenPhoto } from '../fixtures/garden-photo.ts'

// Run the shipped extension from a fresh local browser profile. Candy.ai requests
// are fulfilled from fictional fixtures, and all other external requests are blocked.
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
  await inInstalledBrowser(async ({ browserContext, sourcePage, prepare, downloadArchive, openOffline, viewerOrigin }) => {
    const originalHtml = await readFile(new URL('./candy-conversation.html', import.meta.url), 'utf8')
    const photoPath = assetPath + 'lantern-sketch.png'
    const html = originalHtml.replace('src="' + photoPath + '"', 'src="' + imageOrigin + photoPath + '"')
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
    const logs = [], sourceReads = [], viewerReferers = []
    const viewerUrl = 'https://minx-chat.github.io/chat-archive/'
    let disallowedCount = 0, sentCredential = false
    let captureStarted = false
    browserContext.on('console', message => logs.push(message.text()))
    browserContext.on('weberror', error => logs.push(error.error().message))
    await browserContext.addCookies([sourceOrigin, cdnOrigin].map(url => ({
      url, name: 'synthetic-session', value: 'CANARY_COOKIE_DO_NOT_EXPORT', httpOnly: true, secure: true,
    })))
    await browserContext.route(/^https?:/, async route => {
      const url = new URL(route.request().url())
      if (url.origin === viewerOrigin) return route.continue()
      if (url.href === viewerUrl) {
        viewerReferers.push((await route.request().allHeaders()).referer ?? null)
        return route.fulfill({ contentType: 'text/html', body: '<title>Chat Archive test viewer</title>' })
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
    const notice = await prep.locator('#notice').innerText()
    const visiblePixels = notice.includes('1 image was saved from visible pixels as PNG.')
    assert.equal(visiblePixels, imageOrigin === sourceOrigin, 'The preparation notice must describe the recovery path used')
    const downloadedPath = await downloadArchive(prep)
    await inspectDownload(await readFile(downloadedPath), photo, excludedPhoto, prep, visiblePixels)
    await expect(prep.getByRole('status')).toContainText('Select Open Chat Archive')
    assert.deepEqual(viewerReferers, [], 'Downloading an archive does not open the viewer')
    const openViewer = prep.getByRole('link', { name: 'Open Chat Archive', exact: true })
    await expect(openViewer).toBeVisible()
    const [viewerTab] = await Promise.all([browserContext.waitForEvent('page'), openViewer.click()])
    await viewerTab.waitForURL(viewerUrl)
    await expect(viewerTab).toHaveTitle('Chat Archive test viewer')
    assert.deepEqual(viewerReferers, [null], 'The viewer request does not reveal the archive preparation URL')
    await expect(downloadLink).toBeVisible()
    await viewerTab.close()
    const readerPage = await openOffline(downloadedPath)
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
  })
}

await run(sourceOrigin)
await run(cdnOrigin)
await verifyLifelike()
