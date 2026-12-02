import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { expect } from '@playwright/test'
import { unzipSync } from 'fflate'
import { inInstalledBrowser } from './installed-browser.mjs'

const privateOrigin = 'https://private-cdn.candy.ai'
const assetsOrigin = 'https://assets.candy.ai'
const sourceUrl = 'https://candy.ai/ai-girlfriend/kara-prescott'
const assetPrefix = '/synthetic-archive-fixtures/'
const photos = [
  { turn: 7, file: 'blue-gate.png', signature: 'fixture-only-blue', color: '#3269ac' },
  { turn: 19, file: 'paper-shade.png', signature: 'fixture-only-paper', color: '#bd8653' },
  { turn: 32, file: 'lit-path.png', signature: 'fixture-only-path', color: '#8f9142' },
]
const userTurns = new Set([1, 5, 9, 13, 18, 22, 26, 31, 35])
const forbidden = /signature=|fixture-only-|CANARY_|synthetic-archive-fixtures|kara-prescott|private-cdn\.candy\.ai|assets\.candy\.ai|https?:\/\//i
const sha = bytes => createHash('sha256').update(bytes).digest('hex')

async function answerFixturePermission(prep, permission) {
  const request = { origins: [privateOrigin + '/*'] }
  const pageUrl = new URL(prep.url())
  assert.equal(pageUrl.protocol, 'chrome-extension:')
  permission.corsOrigin = pageUrl.protocol + '//' + pageUrl.host
  assert.equal(await prep.evaluate(value => chrome.permissions.contains(value), request), false)
  const retry = prep.getByRole('button', { name: 'Try missing photos again', exact: true })
  await expect(retry).toHaveAccessibleDescription('Allow access to photos on private-cdn.candy.ai.')

  // Answer only this extension page's question after the initial unmodified
  // capture. Chromium grants no host permission. The isolated fixture server
  // can read the answer and expose its three generated files through CORS.
  await prep.exposeFunction('answerFixturePhotoRequest', (exactHost, userActivated) => {
    permission.requests++
    permission.approved = exactHost && userActivated && permission.requests === 1
    return permission.approved
  })
  await prep.evaluate(origin => {
    const matches = value => value && Object.keys(value).length === 1 &&
      Array.isArray(value.origins) && value.origins.length === 1 && value.origins[0] === origin
    const originalContains = chrome.permissions.contains.bind(chrome.permissions)
    let approved = false
    chrome.permissions.request = async value => {
      approved = await window.answerFixturePhotoRequest(Boolean(matches(value)), navigator.userActivation.isActive)
      return approved
    }
    chrome.permissions.contains = value => approved && matches(value) ? Promise.resolve(true) : originalContains(value)
  }, request.origins[0])
  await retry.click()
  await expect.poll(() => permission.approved).toBe(true)
  assert.equal(permission.requests, 1)
  assert.equal(await prep.evaluate(async value => (await chrome.permissions.getAll()).origins.includes(value), request.origins[0]), false)
}

function inspectArchive(bytes, expected, rasters) {
  const files = unzipSync(bytes)
  const manifest = JSON.parse(Buffer.from(files['manifest.json']).toString())
  assert.equal(manifest.chat.title, 'Juniper')
  assert.equal(manifest.chat.solo, true)
  assert.equal(manifest.chat.turns.length, 37)
  assert.deepEqual(manifest.chat.turns.map(({ role, name, text, photos }) =>
    ({ role, name, text, photoCount: photos.length })), expected)
  assert.equal(manifest.originals.length, 1)
  const [original] = manifest.originals
  assert.equal(original.name, 'candy-conversation.json')
  assert.equal(original.sha256, sha(files[original.path]))
  assert.deepEqual(JSON.parse(Buffer.from(files[original.path]).toString()), { title: 'Juniper', turns: expected })
  assert.equal(manifest.placements.length, 3)
  const inventory = ['manifest.json', original.path]
  for (const [i, { turn }] of photos.entries()) {
    const sourceTurn = manifest.chat.turns[turn - 1]
    const placement = manifest.placements.find(item => item.turnId === sourceTurn.id)
    assert.ok(placement, 'The image must be attached to its source message')
    assert.equal(placement.refId, sourceTurn.photos[0].id)
    assert.equal(placement.ordinal, 0)
    const hash = sha(rasters[i])
    assert.equal(placement.file.sha256, hash)
    const path = 'media/' + hash
    assert.ok(Buffer.from(files[path]).equals(rasters[i]), 'Recovered image must match its source bytes')
    inventory.push(path)
  }
  assert.deepEqual(Object.keys(files).sort(), inventory.sort())
  // Scan binary entries, JSON and filenames, even though the normal fixture
  // raster writer emits no metadata. Keep private locators out of test output.
  for (const [name, data] of Object.entries(files)) {
    assert.ok(!forbidden.test(name) && !forbidden.test(Buffer.from(data).toString('latin1')),
      'The archive contains a source locator or private fixture marker')
  }
}

export async function verifyLifelike() {
  const html = await readFile(new URL('./candy-lifelike.html', import.meta.url), 'utf8')
  await inInstalledBrowser(async ({ browserContext, sourcePage, prepare, downloadArchive, openOffline, viewerOrigin }) => {
    const encoded = await sourcePage.evaluate(colors => colors.map((color, i) => {
      const canvas = document.createElement('canvas')
      canvas.width = 96 + i
      canvas.height = 64 + i
      const context = canvas.getContext('2d')
      context.fillStyle = color
      context.fillRect(0, 0, canvas.width, canvas.height)
      return canvas.toDataURL().split(',')[1]
    }), [...photos.map(photo => photo.color), '#555555'])
    const rasters = encoded.map(value => Buffer.from(value, 'base64'))
    let capturing = false, extraRequests = 0, sentCredential = false, sentReferrer = false
    const reads = [], logs = []
    const permission = { approved: false, requests: 0, corsOrigin: '' }
    browserContext.on('console', message => logs.push(message.text()))
    browserContext.on('weberror', error => logs.push(error.error().message))
    await browserContext.addCookies([new URL(sourceUrl).origin, privateOrigin].map(url => ({
      url, name: 'fixture-session', value: 'CANARY_COOKIE_DO_NOT_EXPORT', httpOnly: true, secure: true,
    })))
    await browserContext.route(/^https?:/, async route => {
      const request = route.request()
      const url = new URL(request.url())
      if (url.origin === viewerOrigin) return route.continue()
      if (!capturing && url.href === sourceUrl) return route.fulfill({ contentType: 'text/html', body: html })
      if (!capturing && url.origin === new URL(sourceUrl).origin && url.pathname === '/favicon.ico') {
        return route.fulfill({ status: 204 })
      }
      if (!capturing && url.origin === assetsOrigin && ['CANARY_TOOLBAR.png', 'CANARY_SIDEBAR.png'].some(
        name => url.pathname === assetPrefix + name && !url.search)) {
        return route.fulfill({ contentType: 'image/png', body: rasters[3] })
      }
      const index = photos.findIndex(photo => url.origin === privateOrigin &&
        url.pathname === assetPrefix + photo.file && url.search === '?signature=' + photo.signature)
      if (index >= 0 && request.method() === 'GET') {
        if (capturing) {
          reads.push(index)
          const headers = await request.allHeaders()
          sentCredential ||= Boolean(headers.cookie || headers.authorization)
          sentReferrer ||= Boolean(headers.referer)
        }
        // Set an explicit origin: Playwright synthesizes permissive CORS
        // headers for intercepted responses when this header is absent.
        const allowedOrigin = permission.approved ? permission.corsOrigin : new URL(sourceUrl).origin
        return route.fulfill({ contentType: 'image/png', body: rasters[index],
          headers: { 'access-control-allow-origin': allowedOrigin } })
      }
      extraRequests++
      return route.abort('blockedbyclient')
    })

    await sourcePage.goto(sourceUrl, { waitUntil: 'networkidle' })
    const rows = sourcePage.locator('#messages-list > div')
    await expect(rows).toHaveCount(37)
    // Read only the fixture's authored paragraph. The independent role and
    // picture positions also catch dropped empty rows or accidentally read UI.
    const paragraphs = await rows.evaluateAll(rows => rows.map(row =>
      row.querySelector('.font-roboto > p')?.textContent.trim() ?? ''))
    const expected = paragraphs.map((text, i) => ({
      role: userTurns.has(i + 1) ? 'user' : 'assistant', name: userTurns.has(i + 1) ? 'You' : 'Juniper',
      text, photoCount: photos.some(photo => photo.turn === i + 1) ? 1 : 0,
    }))
    assert.equal(expected.filter(turn => turn.text && turn.role === 'user').length, 9)
    assert.equal(expected.filter(turn => turn.text && turn.role === 'assistant').length, 25)
    for (const [i, { turn }] of photos.entries()) {
      assert.equal(paragraphs[turn - 1], '')
      await expect(rows.nth(turn - 1).locator('.premium-photo > img')).toHaveJSProperty('naturalWidth', 96 + i)
    }
    await sourcePage.evaluate(() => {
      const dialog = document.createElement('dialog')
      dialog.id = 'fixture-blocking-dialog'
      dialog.textContent = 'Test conversation prompt'
      document.body.append(dialog)
      dialog.showModal()
    })
    capturing = true
    const prep = await prepare(logs)
    const cdp = await browserContext.newCDPSession(prep)
    cdp.on('Runtime.consoleAPICalled', event => logs.push(JSON.stringify(event.args)))
    await cdp.send('Runtime.enable')
    await expect(prep.getByRole('alert')).toContainText('Close the open prompt in the original Candy.ai tab')
    await expect(prep.locator('#coverage')).toBeEmpty()
    await expect(prep.getByRole('link', { name: 'Download archive' })).toBeHidden()
    assert.equal(reads.length, 0, 'The saver must not request a photo behind a modal')

    await sourcePage.evaluate(() => {
      document.getElementById('fixture-blocking-dialog').remove()
      const list = document.getElementById('messages-list')
      const fragment = document.createDocumentFragment()
      while (list.firstChild) fragment.append(list.firstChild)
      document.addEventListener('restore-fixture-chat', () => list.append(fragment), { once: true })
    })
    await prep.getByRole('button', { name: 'Try again', exact: true }).click()
    await expect(prep.getByRole('status')).toHaveText('Waiting for Candy.ai to load the messages…')
    await sourcePage.evaluate(() => document.dispatchEvent(new Event('restore-fixture-chat')))
    await expect(prep.locator('#messages')).toHaveText('37', { timeout: 30_000 })
    await expect(prep.locator('#missing')).toHaveText('3')
    await expect(prep.locator('#photos')).toHaveText('0')
    assert.equal(reads.length, 0, 'Signed photo URLs must not be requested before private-host consent')
    assert.ok(!/fixture-only-|signature=|synthetic-archive-fixtures/i.test(await prep.locator('body').innerText()),
      'The permission screen exposed a private photo locator')
    await answerFixturePermission(prep, permission)
    await expect(prep.locator('#photos')).toHaveText('3', { timeout: 30_000 })
    await expect(prep.locator('#missing')).toHaveText('0')
    const file = await downloadArchive(prep)
    inspectArchive(await readFile(file), expected, rasters)
    const page = await openOffline(file)
    const turns = page.getByRole('article', { name: /^Message \d+ from / })
    await expect(turns).toHaveCount(37)
    for (const [i, { name, text }] of expected.entries()) {
      await expect(turns.nth(i)).toHaveAccessibleName('Message ' + (i + 1) + ' from ' + name)
      if (text) await expect(turns.nth(i).getByText(text, { exact: true })).toBeVisible()
    }
    for (const [i, { turn }] of photos.entries()) {
      const article = turns.nth(turn - 1)
      await article.scrollIntoViewIfNeeded()
      await expect(article.getByText('Restored photo', { exact: true })).toBeVisible()
      await expect(article.getByRole('img')).toHaveJSProperty('naturalWidth', 96 + i)
      await expect(article.getByRole('img')).toHaveJSProperty('naturalHeight', 64 + i)
    }
    await expect(page.getByText('Missing photo', { exact: true })).toHaveCount(0)
    assert.equal(extraRequests, 0, 'The saver requested an unrelated or invalid URL')
    assert.equal(sentCredential || sentReferrer, false, 'A photo request included credentials or a referrer')
    assert.deepEqual(reads, [0, 1, 2])
    assert.ok(logs.every(value => !/CANARY_|fixture-only-|signature=|synthetic-archive-fixtures/i.test(value)),
      'A source URL or credential reached the browser console or an extension log')
    console.log('Installed Lifelike capture passed: 37 ordered turns, 3 correctly placed original photos, zero gaps and offline reopening. The fixture simulated one exact-host permission decision.')
  })
}
