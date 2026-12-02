import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { expect, test, type BrowserContext, type Locator, type Page, type TestInfo } from '@playwright/test'
import { unzipSync } from 'fflate'
import { gardenPhoto, privatePhotoComment } from '../fixtures/garden-photo'

const sillyFixture = fileURLToPath(new URL('../../src/sources/fixtures/garden-sillytavern.jsonl', import.meta.url))
const berryFixture = fileURLToPath(new URL('../../src/sources/fixtures/garden-berry.json', import.meta.url))
const upstreamChat = fileURLToPath(new URL('../fixtures/upstream/sillytavern-1.19.1-solo.jsonl', import.meta.url))
const upstreamCard = fileURLToPath(new URL('../fixtures/upstream/sillytavern-1.19.1-fern-atlas.png', import.meta.url))
const image = { name: 'my-private-garden.png', mimeType: 'image/png', buffer: gardenPhoto() }
const digest = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex')
const minxImportLive = process.env.VITE_MINX_IMPORT_LIVE === 'true'
const minxImportAction = minxImportLive ? 'Import to Minx' : 'Continue on Minx'

test.describe('without JavaScript', () => {
  test.use({ javaScriptEnabled: false })

  test('explains supported chat exports and links to the Candy.ai guides', async ({ page }) => {
    await page.goto('/')
    await expect(page.getByRole('heading', { level: 1 })).toHaveText('Chat Archive')
    await expect(page.getByText(/OurDream/)).toBeVisible()
    await page.getByRole('link', { name: /install candy chat saver/i }).click()
    await expect(page.getByRole('heading', { level: 1 })).toContainText('Candy Chat Saver')
    await expect(page.getByRole('link', { name: /full candy\.ai chat walkthrough/i })).toHaveAttribute(
      'href',
      'https://minx.chat/ai-girlfriend/save-candy-ai-chat',
    )
  })
})

async function capture(page: Page, info: TestInfo, name: string) {
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth)).toBe(true)
  const path = info.outputPath(`${name}.png`)
  await page.screenshot({ path, animations: 'disabled', fullPage: true })
  await info.attach(name, { path, contentType: 'image/png' })
}

async function choose(page: Page, trigger: Locator, file: string | typeof image) {
  const picker = page.waitForEvent('filechooser')
  await trigger.click()
  await (await picker).setFiles(file)
}

async function download(page: Page, link: Locator, info: TestInfo, name: string) {
  const pending = page.waitForEvent('download')
  await link.click()
  const item = await pending
  expect(item.suggestedFilename()).toBe(name)
  const path = info.outputPath(name)
  await item.saveAs(path)
  return { path, entries: unzipSync(await readFile(path)) }
}

async function startOffline(page: Page, context: BrowserContext) {
  await page.goto('/')
  await page.evaluate(async () => {
    await navigator.serviceWorker.ready
    if (!navigator.serviceWorker.controller) {
      await new Promise<void>(resolve => navigator.serviceWorker.addEventListener('controllerchange', () => resolve(), { once: true }))
    }
    await document.fonts.ready
  })
  await context.setOffline(true)
  const contactAttempts: string[] = []
  await context.route(/^https?:/, route => {
    contactAttempts.push(route.request().url())
    return route.abort('internetdisconnected')
  })
  context.on('request', request => {
    if (request.serviceWorker() && /^https?:/.test(request.url())) contactAttempts.push(request.url())
  })
  page.on('websocket', socket => contactAttempts.push(socket.url()))
  return contactAttempts
}

test('repair and reopen a private archive offline, then review only selected dialogue and pictures', async ({ page, context }, info) => {
  const requests = await startOffline(page, context)
  await capture(page, info, 'open')
  await choose(page, page.getByRole('button', { name: 'Open chat export', exact: true }), sillyFixture)

  const first = page.getByRole('article', { name: 'Message 1 from Robin' })
  const second = page.getByRole('article', { name: 'Message 2 from Fern' })
  await expect(first).toContainText('Did you draw a plan for the herb bed?')
  await expect(second).toContainText('I drew the beds as three circles.')
  await expect(second).toContainText('Missing photo')
  await choose(page, second.getByRole('button', { name: 'Add photo', exact: true }), image)
  await expect(second.getByText('Restored photo', { exact: true })).toBeVisible()
  await choose(page, first.getByRole('button', { name: 'Add photo here' }), image)
  await expect(first.getByText('Added photo', { exact: true })).toBeVisible()

  // The inactive reply owns its own unfilled slot. Repairs to the active reply must not bleed into it.
  await second.getByRole('combobox').selectOption('0')
  await expect(second).toContainText('I tried two squares.')
  await expect(second.getByText('Missing photo', { exact: true })).toBeVisible()
  await second.getByRole('combobox').selectOption('1')
  await expect(second.getByText('Restored photo', { exact: true })).toBeVisible()
  await capture(page, info, 'repaired')

  await page.getByRole('button', { name: 'Save archive', exact: true }).click()
  await page.getByRole('button', { name: 'Prepare download' }).click()
  const saved = await download(page, page.getByRole('link', { name: 'Download archive' }), info, 'conversation.chatarchive.zip')
  const source = Object.keys(saved.entries).filter(p => p.startsWith('originals/'))
  expect(source).toHaveLength(1)
  expect(Buffer.from(saved.entries[source[0]])).toEqual(await readFile(sillyFixture))
  const media = Object.keys(saved.entries).filter(p => p.startsWith('media/'))
  expect(media).toEqual([`media/${digest(image.buffer)}`])
  expect(Buffer.from(saved.entries[media[0]])).toEqual(image.buffer)
  const manifest = JSON.parse(Buffer.from(saved.entries['manifest.json']).toString('utf8'))
  expect(manifest.placements).toHaveLength(2)
  expect(new Set(manifest.placements.map((p: { id: string }) => p.id)).size).toBe(2)

  // New tab has no in-memory transcript. Navigation and a second file read must work offline.
  const reopened = await context.newPage()
  await reopened.goto('/')
  await choose(reopened, reopened.getByRole('button', { name: 'Open saved archive', exact: true }), saved.path)
  const restoredFirst = reopened.getByRole('article', { name: 'Message 1 from Robin' })
  const restoredSecond = reopened.getByRole('article', { name: 'Message 2 from Fern' })
  await expect(restoredFirst).toContainText('Added photo')
  await expect(restoredSecond).toContainText('Restored photo')
  await expect(restoredSecond.getByRole('img')).toHaveJSProperty('naturalWidth', 120)
  await expect(reopened.getByRole('status').first()).toContainText('Archive checked')
  const offer = reopened.getByRole('complementary', { name: 'Minx import offer' })
  if (minxImportLive) {
    await expect(offer).toHaveText('Get 100 free credits after your first successful chat import. Once per account.')
  } else {
    await expect(offer).toHaveCount(0)
  }
  await reopened.getByRole('button', { name: minxImportAction, exact: true }).click()
  await reopened.getByRole('spinbutton', { name: 'Character age' }).fill('28')
  await expect(reopened.getByRole('button', { name: 'Review selection' })).toBeDisabled()
  await reopened.getByRole('checkbox', { name: 'Select message 2 from Fern' }).check()
  await reopened.getByRole('checkbox', { name: 'Select photo 1 on message 2' }).check()
  await reopened.getByRole('button', { name: 'Review selection' }).click()
  await expect(reopened.getByRole('heading', { name: 'Review your transfer' })).toBeVisible()
  await capture(reopened, info, 'selected-transfer')
  const transfer = await download(reopened, reopened.getByRole('link', { name: 'Save Minx transfer' }), info, 'selected-chat.minx.zip')
  const handoff = reopened.getByRole('link', { name: 'Open Minx import', exact: true })
  if (minxImportLive) {
    await expect(handoff).toBeVisible()
    await expect(handoff).toHaveAttribute('href', 'https://minx.chat/import?transfer=1')
  } else {
    await expect(handoff).toHaveCount(0)
  }
  const body = Buffer.from(transfer.entries['import.json']).toString('utf8')
  const payload = JSON.parse(body)
  expect(payload.thread.messages).toEqual([{ role: 'assistant', text: 'I drew the beds as three circles.', photoIds: ['p1'] }])
  expect(payload.photos).toHaveLength(1)
  const onlyPhoto = `media/${payload.photos[0].sha256}`
  expect(Object.keys(transfer.entries).sort()).toEqual(['import.json', onlyPhoto])
  expect(digest(transfer.entries[onlyPhoto])).toBe(payload.photos[0].sha256)
  expect(Buffer.from(transfer.entries[onlyPhoto]).includes(Buffer.from(privatePhotoComment))).toBe(false)
  for (const excluded of ['my-private-garden.png', 'squares.png', 'circles.png', 'garden-sillytavern', 'I tried two squares.', 'Save a corner for mint.', 'Did you draw a plan']) expect(body).not.toContain(excluded)
  expect(requests).toEqual([])
})

test('repairing photos keeps a local Minx draft and leaves new content unselected', async ({ page, context }, info) => {
  const requests = await startOffline(page, context)
  const openExport = page.getByRole('button', { name: 'Open chat export', exact: true })
  const draft = page.getByRole('button', { name: minxImportAction, exact: true })
  const back = page.getByRole('button', { name: 'Back to archive', exact: true })
  const first = page.getByRole('article', { name: 'Message 1 from Robin' })
  const second = page.getByRole('article', { name: 'Message 2 from Fern' })
  const selectedFirst = page.getByRole('checkbox', { name: 'Select message 1 from Robin', exact: true })
  const selectedSecond = page.getByRole('checkbox', { name: 'Select message 2 from Fern', exact: true })
  const firstPhoto = page.getByRole('checkbox', { name: 'Select photo 1 on message 1', exact: true })
  const secondPhoto = page.getByRole('checkbox', { name: 'Select photo 1 on message 2', exact: true })
  const age = page.getByRole('spinbutton', { name: 'Character age', exact: true })
  const title = page.getByRole('textbox', { name: 'Conversation title', exact: true })
  const optional = page.getByText('Optional description and continuity note', { exact: true })
  const description = page.getByRole('textbox', { name: 'Character description', exact: true })
  const recap = page.getByRole('textbox', { name: 'Continuity note', exact: true })

  await choose(page, openExport, sillyFixture)
  await choose(page, first.getByRole('button', { name: 'Add photo here', exact: true }), image)
  await draft.click()
  await expect(age).toBeInViewport()
  await expect(title).toBeVisible()
  await expect(page.getByRole('textbox', { name: /continuity note/i })).toBeHidden()
  await expect(description).toBeHidden()
  await expect(selectedFirst).not.toBeChecked()
  await expect(firstPhoto).toBeDisabled()
  if (info.project.name === 'mobile') {
    await expect(page.getByRole('button', { name: 'Select all messages', exact: true })).toBeInViewport()
  }
  await page.getByRole('textbox', { name: 'Character name', exact: true }).fill('Fern Linden')
  await age.fill('28')
  await title.fill('The herb beds')
  await title.press('Tab')
  await expect(optional).toBeFocused()
  await optional.press('Enter')
  await expect(description).toBeVisible()
  await description.fill('Fictional gardener')
  await recap.fill('Grow mint in the corner.')
  await selectedFirst.check()
  await selectedSecond.check()
  await firstPhoto.check()
  await page.getByRole('button', { name: 'Review selection', exact: true }).click()
  await expect(page.getByRole('heading', { name: 'Review your transfer' })).toBeVisible()
  await expect(page.getByText('Fictional gardener', { exact: true })).toBeVisible()
  await expect(page.getByText('Grow mint in the corner.', { exact: true })).toBeVisible()
  await page.getByRole('button', { name: 'Edit selection', exact: true }).click()
  await expect(description).toHaveValue('Fictional gardener')
  await expect(recap).toHaveValue('Grow mint in the corner.')
  await back.click()
  await choose(page, second.getByRole('button', { name: 'Add photo', exact: true }), image)
  await expect(second.getByText('Restored photo', { exact: true })).toBeVisible()
  const resume = second.getByRole('button', { name: 'Resume Minx import', exact: true })
  if (minxImportLive) {
    await expect(second.getByRole('button', { name: 'Replace', exact: true })).toBeFocused()
    await expect(resume).toBeInViewport({ ratio: 1 })
    await page.keyboard.press('Tab')
    await expect(resume).toBeFocused()
    await page.keyboard.press('Enter')
    await expect(page.getByRole('heading', { name: minxImportAction, exact: true })).toBeFocused()
    await expect(page.getByRole('textbox', { name: 'Character name', exact: true })).toHaveValue('Fern Linden')
    await expect(secondPhoto).not.toBeChecked()
    await back.click()
  } else {
    await expect(resume).toHaveCount(0)
  }

  await page.getByRole('button', { name: 'Save archive', exact: true }).click()
  await page.getByRole('button', { name: 'Prepare download', exact: true }).click()
  const saved = await download(page, page.getByRole('link', { name: 'Download archive' }), info, 'conversation.chatarchive.zip')
  await choose(page, page.getByRole('button', { name: 'Open saved archive', exact: true }), saved.path)
  await expect(page.getByRole('status').first()).toContainText('Archive checked')
  await draft.click()

  await expect(page.getByRole('textbox', { name: 'Character name', exact: true })).toHaveValue('Fern Linden')
  await expect(age).toHaveValue('28')
  await expect(description).toBeVisible()
  await expect(description).toHaveValue('Fictional gardener')
  await expect(title).toHaveValue('The herb beds')
  await expect(recap).toBeVisible()
  await expect(recap).toHaveValue('Grow mint in the corner.')
  await expect(selectedFirst).toBeChecked()
  await expect(selectedSecond).toBeChecked()
  await expect(firstPhoto).toBeChecked()
  await expect(secondPhoto).toBeEnabled()
  await expect(secondPhoto).not.toBeChecked()

  await secondPhoto.check()
  await back.click()
  await choose(page, first.getByRole('button', { name: 'Replace', exact: true }), { ...image, name: 'replacement.png' })
  await expect(first.getByText('replacement.png', { exact: true })).toBeVisible()
  await second.getByRole('combobox').selectOption('0')
  await draft.click()
  await expect(selectedFirst).toBeChecked()
  await expect(firstPhoto).not.toBeChecked()
  await expect(selectedSecond).not.toBeChecked()
  await expect(secondPhoto).toHaveCount(0)

  await page.getByRole('navigation', { name: 'Archive navigation' }).getByRole('button', { name: 'Clear session' }).click()
  await page.getByRole('dialog', { name: 'Clear this session?' }).getByRole('button', { name: 'Clear session' }).click()
  await choose(page, openExport, sillyFixture)
  await draft.click()
  await expect(page.getByRole('textbox', { name: 'Character name', exact: true })).toHaveValue('Fern')
  await expect(age).toHaveValue('')
  await expect(description).toBeHidden()
  await expect(recap).toBeHidden()
  await expect(selectedFirst).not.toBeChecked()
  await expect(selectedSecond).not.toBeChecked()
  expect(requests).toEqual([])
})

test('repairs lead to the next missing photo only on request and wrap between pages', async ({ page, context }) => {
  const requests = await startOffline(page, context)
  const transcript = page.getByRole('region', { name: 'Transcript' })
  const turns = Array.from({ length: 104 }, (_, index) => ({
    name: index % 2 === 0 ? 'Robin' : 'Fern',
    is_user: index % 2 === 0,
    mes: 'A fictional note about garden flowers.',
    ...([6, 95, 102].includes(index) ? { extra: { image: `garden/sketch-${index + 1}.png` } } : {}),
  }))
  const jsonl = [{ character_name: 'Fern', user_name: 'Robin', chat_metadata: {} }, ...turns]
    .map(row => JSON.stringify(row)).join('\n')
  await choose(page, page.getByRole('button', { name: 'Open chat export', exact: true }), {
    name: 'garden-photo-repair.jsonl', mimeType: 'application/json', buffer: Buffer.from(jsonl),
  })

  const firstRepair = transcript.getByRole('article', { name: 'Message 96 from Fern', exact: true })
  const secondRepair = transcript.getByRole('article', { name: 'Message 103 from Robin', exact: true })
  const lastRepair = transcript.getByRole('article', { name: 'Message 7 from Robin', exact: true })
  const add = (message: Locator) => message.getByRole('button', { name: 'Add photo', exact: true })
  const replace = (message: Locator) => message.getByRole('button', { name: 'Replace', exact: true })
  const advance = (message: Locator) => message.getByRole('button', { name: 'Next missing photo', exact: true })

  const tallPhoto = await page.evaluate(() => {
    const canvas = document.createElement('canvas')
    canvas.width = 480
    canvas.height = 960
    const drawing = canvas.getContext('2d')!
    drawing.fillStyle = '#526b48'
    drawing.fillRect(0, 0, canvas.width, canvas.height)
    return canvas.toDataURL('image/png').split(',')[1]
  })
  await add(firstRepair).evaluate(button => {
    button.scrollIntoView({ block: 'center' })
    window.scrollBy(0, button.getBoundingClientRect().bottom - window.innerHeight + 40)
  })
  await choose(page, add(firstRepair), { ...image, name: 'portrait.png', buffer: Buffer.from(tallPhoto, 'base64') })
  await expect(firstRepair.getByRole('img')).toHaveJSProperty('naturalHeight', 960)
  await expect(replace(firstRepair)).toBeFocused()
  await expect(advance(firstRepair)).toBeInViewport({ ratio: 1 })
  await expect(secondRepair).toHaveCount(0)
  await page.keyboard.press('Tab')
  await expect(advance(firstRepair)).toBeFocused()
  await page.keyboard.press('Enter')
  await expect(add(secondRepair)).toBeFocused()
  await expect(add(secondRepair)).toBeInViewport()
  await expect(transcript.getByText('Page 2 of 2', { exact: true })).toBeVisible()

  await choose(page, add(secondRepair), image)
  await expect(replace(secondRepair)).toBeFocused()
  await advance(secondRepair).click()
  await expect(add(lastRepair)).toBeFocused()
  await expect(add(lastRepair)).toBeInViewport()
  await expect(transcript.getByText('Page 1 of 2', { exact: true })).toBeVisible()

  await choose(page, add(lastRepair), image)
  await expect(replace(lastRepair)).toBeFocused()
  await expect(lastRepair.getByRole('status')).toHaveText('Photo restored. No missing photos left in the displayed replies.')
  await expect(transcript.getByRole('button', { name: 'Next missing photo', exact: true })).toHaveCount(0)
  await expect(transcript.getByText('104 messages · 0 missing photos', { exact: true })).toBeVisible()
  await expect(page.getByRole('button', { name: 'Save archive', exact: true })).toBeEnabled()
  const startImport = lastRepair.getByRole('button', { name: 'Review for Minx', exact: true })
  if (minxImportLive) {
    await expect(startImport).toBeInViewport({ ratio: 1 })
    await startImport.click()
    await expect(page.getByRole('heading', { name: minxImportAction, exact: true })).toBeFocused()
  } else {
    await expect(startImport).toHaveCount(0)
  }
  expect(requests).toEqual([])
})

test('putting the last group-chat photo back keeps the archive local', async ({ page, context }) => {
  const requests = await startOffline(page, context)
  const rows = [
    { character_name: 'Fern', user_name: 'Robin', chat_metadata: {} },
    { name: 'Robin', is_user: true, mes: 'Where should we plant the mint?' },
    { name: 'Fern', is_user: false, mes: 'Here is a sketch.', extra: { image: 'garden/sketch.png' } },
    { name: 'Briar', is_user: false, mes: 'The gate is a good spot.' },
  ]
  await choose(page, page.getByRole('button', { name: 'Open chat export', exact: true }), {
    name: 'garden-group.jsonl', mimeType: 'application/json', buffer: Buffer.from(rows.map(row => JSON.stringify(row)).join('\n')),
  })
  const reply = page.getByRole('article', { name: 'Message 2 from Fern', exact: true })
  await choose(page, reply.getByRole('button', { name: 'Add photo', exact: true }), image)
  await expect(reply.getByRole('status')).toHaveText('Photo restored. No missing photos left in the displayed replies.')
  await expect(reply.getByRole('button', { name: 'Replace', exact: true })).toBeFocused()
  await expect(reply.getByRole('button', { name: /Review for Minx|Resume Minx import/ })).toHaveCount(0)
  await expect(page.getByRole('button', { name: minxImportAction, exact: true })).toBeDisabled()
  await expect(page.getByRole('button', { name: 'Save archive', exact: true })).toBeEnabled()
  expect(requests).toEqual([])
})

test('long mobile transfers keep review and the next step within reach', async ({ page, context }, info) => {
  test.skip(info.project.name !== 'mobile' || !minxImportLive, 'The phone layout and live Minx handoff are under test')
  const destination = 'https://minx.chat/import?transfer=1'
  const minxRequests: string[] = []
  await context.route('https://minx.chat/**', route => {
    minxRequests.push(route.request().url())
    return route.fulfill({ contentType: 'text/html', body: '<title>Minx import test</title>' })
  })
  await page.goto('/')
  const turns = Array.from({ length: 50 }, (_, index) => ({
    name: index % 2 === 0 ? 'Robin' : 'Fern',
    is_user: index % 2 === 0,
    is_system: false,
    mes: 'Fictional journal note about winter flowers. '.repeat(5).trim(),
  }))
  const jsonl = [{ character_name: 'Fern', user_name: 'Robin', create_date: 'fixture' }, ...turns]
    .map(row => JSON.stringify(row)).join('\n')
  await choose(page, page.getByRole('button', { name: 'Open chat export', exact: true }), {
    name: 'long-fictional-chat.jsonl', mimeType: 'application/json', buffer: Buffer.from(jsonl),
  })
  await page.getByRole('button', { name: 'Import to Minx', exact: true }).click()
  await page.getByRole('spinbutton', { name: 'Character age' }).fill('30')
  await page.getByRole('button', { name: 'Select all messages' }).click()
  const review = page.getByRole('button', { name: 'Review selection', exact: true })
  await expect(review).toBeInViewport()
  await page.getByRole('checkbox', { name: 'Select message 25 from Robin', exact: true }).scrollIntoViewIfNeeded()
  await expect(review).toBeInViewport()
  await review.click()

  const saveAndOpen = page.getByRole('link', { name: 'Save and open Minx', exact: true })
  await expect(saveAndOpen).toBeInViewport()
  const downloadOnly = page.getByRole('link', { name: 'Save Minx transfer only', exact: true })
  await expect(downloadOnly).toBeInViewport()
  expect(minxRequests).toEqual([])
  const [newTab, transfer] = await Promise.all([
    page.waitForEvent('popup'),
    download(page, saveAndOpen, info, 'selected-chat.minx.zip'),
  ])
  await newTab.waitForURL(destination)
  expect(await newTab.evaluate(() => window.opener)).toBeNull()
  expect(minxRequests).toEqual([destination])
  expect(JSON.parse(Buffer.from(transfer.entries['import.json']).toString()).thread.messages).toHaveLength(50)
  await expect(page.getByRole('link', { name: 'Open Minx import', exact: true })).toBeInViewport()
  await expect(downloadOnly).toBeInViewport()
})

test('read the Berry fixture in conversation order and recover from a bad file', async ({ page, context }) => {
  const requests = await startOffline(page, context)
  await choose(page, page.getByRole('button', { name: 'Open chat export', exact: true }), {
    name: 'broken.json', mimeType: 'application/json', buffer: Buffer.from('{"chatMessages":['),
  })
  await expect(page.getByRole('alert')).toBeVisible()
  await choose(page, page.getByRole('button', { name: 'Open chat export', exact: true }), berryFixture)
  await expect(page.getByRole('article', { name: 'Message 1 from Robin' })).toContainText('Where should we plant the rosemary?')
  await expect(page.getByRole('article', { name: 'Message 2 from Fern' })).toContainText('The rosemary goes near the gate.')
  await expect(page.getByRole('article', { name: 'Message 3 from Fern' })).toContainText('Missing photo')
  await expect(page.getByRole('article')).toHaveCount(3)
  expect(requests).toEqual([])
})

test.describe('without a service worker', () => {
  test.use({ serviceWorkers: 'block' })

  test('opening a file makes no network requests, even for remote photo references', async ({ page, context }) => {
    await page.goto('/', { waitUntil: 'networkidle' })
    await page.evaluate(() => document.fonts.ready)
    const requests: string[] = []
    await context.route(/^https?:/, route => { requests.push(route.request().url()); return route.abort() })
    page.on('websocket', socket => requests.push(socket.url()))
    const original = await readFile(sillyFixture, 'utf8')
    const remotePhoto = original.replaceAll('garden/circles.png', 'https://photo.example.invalid/private-garden.png')
    await choose(page, page.getByRole('button', { name: 'Open chat export', exact: true }), {
      name: 'remote-reference.jsonl', mimeType: 'application/json', buffer: Buffer.from(remotePhoto),
    })
    await expect(page.getByRole('article', { name: 'Message 2 from Fern' })).toContainText('Missing photo')
    await expect(page.getByRole('img', { name: /restored/i })).toHaveCount(0)
    expect(requests).toEqual([])
  })
})

test('open the actual SillyTavern 1.19.1 browser downloads and pair the separate character card', async ({ page, context }) => {
  expect(digest(await readFile(upstreamChat))).toBe('993fbf8c77091f064fa7e2530ad9e2b3e108d07aa44504bc83af7de7f69f6935')
  expect(digest(await readFile(upstreamCard))).toBe('475931d142d1ec53f8120208e19f888fb479b425393c889d6000cb9ec780d5fe')
  const requests = await startOffline(page, context)
  await choose(page, page.getByRole('button', { name: 'Open chat export', exact: true }), upstreamChat)
  const first = page.getByRole('article', { name: 'Message 1 from Fern Atlas' })
  const second = page.getByRole('article', { name: 'Message 2 from Rowan' })
  await expect(first).toContainText('Would you like to see the garden plan?')
  await expect(first.getByRole('combobox')).toHaveValue('0')
  await first.getByRole('combobox').selectOption('1')
  await expect(first).toContainText('We could start with mint.')
  await expect(second).toContainText('Here is my sketch of the three herb beds.')
  await expect(second.getByText('Missing photo', { exact: true })).toBeVisible()
  await choose(page, page.getByRole('button', { name: 'Add character card' }), upstreamCard)
  const confirm = page.getByRole('dialog', { name: 'Pair character card?' })
  await expect(confirm).toContainText('A fictional adult herb gardener who draws planting maps.')
  await expect(confirm.getByRole('img', { name: 'Character card portrait' })).toHaveJSProperty('naturalWidth', 120)
  await confirm.getByRole('button', { name: 'Pair card' }).click()
  await expect(page.getByRole('article')).toHaveCount(2)
  await expect(second.getByText('Missing photo', { exact: true })).toBeVisible()
  await expect(page.getByText('CARD_FIXTURE_PRIVATE_INSTRUCTION')).toHaveCount(0)
  await page.getByRole('button', { name: minxImportAction, exact: true }).click()
  const description = page.getByRole('textbox', { name: 'Character description', exact: true })
  await expect(description).toBeVisible()
  await expect(description).toHaveValue('A fictional adult herb gardener who draws planting maps.')
  expect(requests).toEqual([])
})
