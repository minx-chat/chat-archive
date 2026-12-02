import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { expect, test, type BrowserContext, type Locator, type Page, type TestInfo } from '@playwright/test'
import { unzipSync } from 'fflate'
import { gardenPhoto, privatePhotoComment } from '../fixtures/garden-photo'

// These are examples of text a member could copy. No provider accounts or services are involved.
test.use({ serviceWorkers: 'block' })

const fileBytes = Buffer.from(
  '\uFEFFRowan: Are the café prints ready?\r\n' +
  'Display alias: The first sketch was a draft.\r\n' +
  'Iris: Keep the PRIVATE-side-note here.\r\n',
  'utf8',
)
const textFile = { name: 'private-cabin-conversation.txt', mimeType: 'text/plain', buffer: fileBytes }
const photo = { name: 'private-garden-raster.png', mimeType: 'image/png', buffer: gardenPhoto() }
const minxImportAction = process.env.VITE_MINX_IMPORT_LIVE === 'true' ? 'Import to Minx' : 'Continue on Minx'

async function localOnly(page: Page, context: BrowserContext) {
  await page.goto('/', { waitUntil: 'networkidle' })
  await page.evaluate(() => document.fonts.ready)
  const attempts: string[] = []
  await context.route(/^https?:/, route => {
    attempts.push(route.request().url())
    return route.abort('internetdisconnected')
  })
  page.on('websocket', socket => attempts.push(socket.url()))
  return attempts
}

async function chooseFile(page: Page, trigger: Locator, file: typeof textFile | string) {
  const chooser = page.waitForEvent('filechooser')
  await trigger.click()
  await (await chooser).setFiles(file)
}

async function downloadZip(page: Page, label: string, filename: string, info: TestInfo) {
  const downloaded = page.waitForEvent('download')
  await page.getByRole('link', { name: label }).click()
  const item = await downloaded
  expect(item.suggestedFilename()).toBe(filename)
  const path = info.outputPath(filename)
  await item.saveAs(path)
  return { path, entries: unzipSync(await readFile(path)) }
}

async function names(page: Page) {
  await page.getByRole('textbox', { name: 'Your name', exact: true }).fill('Rowan')
  await page.getByRole('textbox', { name: 'Character name', exact: true }).fill('Iris')
  await page.getByRole('textbox', { name: 'Conversation title', exact: true }).fill('The café prints')
}

async function fits(page: Page) {
  await expect.poll(() => page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true)
}

test('Candy.ai text file retains exact original bytes while corrected messages and a repaired photo reach a selected transfer', async ({ page, context }, info) => {
  const requests = await localOnly(page, context)
  const guide = page.locator('details').filter({ has: page.getByText('Candy.ai', { exact: true }) })
  await guide.locator('summary').click()
  await guide.getByRole('button', { name: 'Paste or open a chat' }).click()
  await expect(page.getByLabel('Copied transcript', { exact: true })).toBeVisible()
  await names(page)
  await chooseFile(page, page.getByRole('button', { name: 'Choose text file', exact: true }), textFile)
  await page.getByRole('button', { name: 'Preview messages' }).click()

  await expect(page.getByRole('combobox', { name: 'Speaker for message 1', exact: true })).toHaveValue('user')
  const unknown = page.getByRole('combobox', { name: 'Speaker for message 2', exact: true })
  await expect(unknown).not.toHaveValue(/^(user|assistant)$/)
  await expect(page.getByRole('textbox', { name: 'Text for message 2', exact: true })).toHaveValue('The first sketch was a draft.')
  await expect(page.getByRole('combobox', { name: 'Speaker for message 3', exact: true })).toHaveValue('assistant')
  await unknown.selectOption('assistant')
  const corrected = 'The café map is ready.'
  const markup = '![Garden](https://images.example.invalid/PRIVATE-garden)'
  await page.getByRole('textbox', { name: 'Text for message 2', exact: true }).fill(corrected + markup)
  const oneToOne = page.getByRole('checkbox', { name: 'This was a one-to-one conversation' })
  await expect(oneToOne).not.toBeChecked()
  await oneToOne.check()
  await fits(page)
  await page.getByRole('button', { name: 'Open conversation', exact: true }).click()

  const first = page.getByRole('article', { name: 'Message 1 from Rowan', exact: true })
  const second = page.getByRole('article', { name: 'Message 2 from Iris', exact: true })
  await expect(first).toContainText('Are the café prints ready?')
  await expect(first.getByText('Missing photo', { exact: true })).toHaveCount(0)
  await expect(second).toContainText(corrected)
  await expect(second.getByText('Missing photo', { exact: true })).toBeVisible()
  await chooseFile(page, second.getByRole('button', { name: 'Add photo', exact: true }), photo)
  await expect(second.getByRole('img')).toHaveJSProperty('naturalWidth', 120)

  await page.getByRole('button', { name: 'Save archive', exact: true }).click()
  await page.getByRole('button', { name: 'Prepare download', exact: true }).click()
  const saved = await downloadZip(page, 'Download archive', 'conversation.chatarchive.zip', info)
  const originals = Object.keys(saved.entries).filter(path => path.startsWith('originals/'))
  expect(originals).toHaveLength(1)
  expect(Buffer.from(saved.entries[originals[0]])).toEqual(fileBytes)
  const manifest = JSON.parse(Buffer.from(saved.entries['manifest.json']).toString('utf8'))
  expect(manifest.chat.turns[1]).toMatchObject({ role: 'assistant', name: 'Iris', text: corrected + markup })
  expect(manifest.originals[0].name).toBe(textFile.name)
  expect(manifest.placements).toHaveLength(1)
  await chooseFile(page, page.getByRole('button', { name: 'Open saved archive', exact: true }), saved.path)
  await expect(page.getByRole('status').first()).toContainText('Archive checked')
  await expect(second.getByRole('img')).toHaveJSProperty('naturalWidth', 120)

  await page.getByRole('button', { name: minxImportAction, exact: true }).click()
  await page.getByRole('spinbutton', { name: 'Character age' }).fill('28')
  await page.getByRole('checkbox', { name: 'Select message 2 from Iris' }).check()
  await page.getByRole('checkbox', { name: 'Select photo 1 on message 2' }).check()
  await page.getByRole('button', { name: 'Review selection' }).click()
  await expect(page.getByRole('heading', { name: 'Review your transfer' })).toBeVisible()
  const selected = await downloadZip(page, 'Save Minx transfer', 'selected-chat.minx.zip', info)
  const outgoing = Buffer.from(selected.entries['import.json']).toString('utf8')
  const transfer = JSON.parse(outgoing)
  expect(transfer.thread.messages).toEqual([{ role: 'assistant', text: corrected, photoIds: ['p1'] }])
  expect(transfer.photos).toHaveLength(1)
  const imagePath = 'media/' + transfer.photos[0].sha256
  expect(Object.keys(selected.entries).sort()).toEqual(['import.json', imagePath])
  expect(createHash('sha256').update(selected.entries[imagePath]).digest('hex')).toBe(transfer.photos[0].sha256)
  expect(Buffer.from(selected.entries[imagePath]).includes(Buffer.from(privatePhotoComment))).toBe(false)
  for (const privateText of ['PRIVATE-', 'The first sketch was a draft.', 'Are the café prints ready?', textFile.name, photo.name]) {
    expect(outgoing).not.toContain(privateText)
  }
  expect(requests).toEqual([])
})

test('OurDream pasted dialogue keeps speaker order, original line endings and ordinary photo mentions as text', async ({ page, context }, info) => {
  const requests = await localOnly(page, context)
  await page.getByRole('button', { name: 'OurDream', exact: true }).click()
  await names(page)
  const transcript = page.getByRole('textbox', { name: 'Copied transcript', exact: true })
  const parts = ['Iris: Can you make a photo of the ridge?\r\nIris: I would like an autumn print.', '\r\nRowan: We can draw one together.']
  let copied = ''
  for (const part of parts) {
    await transcript.evaluate((node, text) => {
      const field = node as HTMLTextAreaElement
      field.setSelectionRange(field.value.length, field.value.length)
      const clipboardData = new DataTransfer()
      clipboardData.setData('text/plain', text)
      field.dispatchEvent(new ClipboardEvent('paste', { bubbles: true, cancelable: true, clipboardData }))
    }, part)
    copied += part
    await expect(transcript).toHaveValue(copied.replaceAll('\r\n', '\n'))
  }
  await page.getByRole('button', { name: 'Preview messages' }).click()
  await expect(page.getByRole('combobox', { name: 'Speaker for message 1', exact: true })).toHaveValue('assistant')
  await expect(page.getByRole('combobox', { name: 'Speaker for message 2', exact: true })).toHaveValue('assistant')
  await expect(page.getByRole('combobox', { name: 'Speaker for message 3', exact: true })).toHaveValue('user')
  await page.getByRole('button', { name: 'Open conversation' }).click()
  await expect(page.getByRole('article', { name: 'Message 1 from Iris' })).toContainText('make a photo')
  await expect(page.getByRole('article', { name: 'Message 2 from Iris' })).toContainText('autumn print')
  await expect(page.getByRole('article', { name: 'Message 3 from Rowan' })).toContainText('together')
  await expect(page.getByText('Missing photo', { exact: true })).toHaveCount(0)
  await expect(page.getByRole('button', { name: minxImportAction, exact: true })).toBeDisabled()
  await fits(page)
  await page.getByRole('button', { name: 'Save archive', exact: true }).click()
  await page.getByRole('button', { name: 'Prepare download', exact: true }).click()
  const saved = await downloadZip(page, 'Download archive', 'conversation.chatarchive.zip', info)
  const originals = Object.keys(saved.entries).filter(path => path.startsWith('originals/'))
  expect(originals).toHaveLength(1)
  expect(Buffer.from(saved.entries[originals[0]])).toEqual(Buffer.from(copied, 'utf8'))
  expect(requests).toEqual([])
})

test('manual entry creates one explicitly assigned message without source labels', async ({ page, context }) => {
  const requests = await localOnly(page, context)
  await page.getByRole('button', { name: 'Enter messages manually', exact: true }).click()
  await names(page)
  await page.getByRole('button', { name: 'Add a message', exact: true }).click()
  await page.getByRole('combobox', { name: 'Speaker for message 1', exact: true }).selectOption('assistant')
  await page.getByRole('textbox', { name: 'Text for message 1', exact: true }).fill('Meet at the gallery at noon.')
  await page.getByRole('button', { name: 'Open conversation', exact: true }).click()
  await expect(page.getByRole('article')).toHaveCount(1)
  await expect(page.getByRole('article', { name: 'Message 1 from Iris' })).toContainText('Meet at the gallery at noon.')
  expect(requests).toEqual([])
})

for (const entry of ['Open chat export', 'OurDream']) {
  test(`OurDream exporter download through ${entry} keeps source labels and requires speaker confirmation`, async ({ page, context }) => {
    const requests = await localOnly(page, context)
    const source = fileURLToPath(new URL('../fixtures/ourdream/ourdream_chat_export.txt', import.meta.url))
    expect(createHash('sha256').update(await readFile(source)).digest('hex')).toBe('42977670a133ad3837d12d276d2d5b92961372f3abf2c806a2e900956b08bb41')
    if (entry === 'OurDream') await page.getByRole('button', { name: entry, exact: true }).click()
    const pickerLabel = entry === 'OurDream' ? 'Choose text file' : entry
    await chooseFile(page, page.getByRole('button', { name: pickerLabel, exact: true }), source)
    await expect(page.getByRole('heading', { name: 'Confirm the speakers' })).toBeVisible()
    await expect(page.getByRole('article', { name: /^Message \d+ from / })).toHaveCount(5)
    await expect(page.getByRole('button', { name: minxImportAction, exact: true })).toBeDisabled()
    const remarks = [
      '[Narrative]: A pencil rests beside the compass.',
      'Yes. Use the dotted line for the footpath.',
      '[Inner Dialogue]: I should label the eastern bank.',
    ]
    for (const [index, line] of remarks.entries()) {
      await expect(page.getByRole('article', { name: `Message ${index + 2} from Character` })).toContainText(line)
    }
    await page.getByRole('textbox', { name: 'Your name', exact: true }).fill('Rowan')
    await page.getByRole('textbox', { name: 'Character name', exact: true }).fill('Iris')
    await page.getByRole('checkbox', { name: 'This was a one-to-one conversation' }).check()
    await page.getByRole('button', { name: 'Confirm speakers', exact: true }).click()
    await expect(page.getByRole('button', { name: minxImportAction, exact: true })).toBeEnabled()
    await expect(page.getByRole('article', { name: 'Message 5 from Rowan' })).toContainText("I'll bring a photo of the bridge tomorrow.")
    await expect(page.getByRole('article', { name: 'Message 2 from Iris' })).toContainText(remarks[0])
    await expect(page.getByText('Missing photo', { exact: true })).toHaveCount(0)
    expect(requests).toEqual([])
  })
}
