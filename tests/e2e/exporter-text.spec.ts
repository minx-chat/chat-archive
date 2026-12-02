import { readFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { expect, test, type BrowserContext, type Page } from '@playwright/test'
import { gardenPhoto } from '../fixtures/garden-photo'

test.use({ serviceWorkers: 'block' })

const candyName = 'candy_chat__Juniper__start-2026-07-11__export-2026-08-11.txt'
const candyPath = fileURLToPath(new URL('../fixtures/candy/' + candyName, import.meta.url))

async function openOffline(page: Page, context: BrowserContext) {
  await page.goto('/', { waitUntil: 'networkidle' })
  await page.evaluate(() => document.fonts.ready)
  const requests: string[] = []
  await context.route(/^https?:/, route => {
    requests.push(route.request().url())
    return route.abort('internetdisconnected')
  })
  page.on('websocket', socket => requests.push(socket.url()))
  await context.setOffline(true)
  return requests
}

for (const method of ['drop', 'picker']) {
  test(`Candy Turbo writer output opens by ${method} and restores its photo to the correct reply offline`, async ({ page, context }) => {
    const requests = await openOffline(page, context)
    if (method === 'drop') {
      const dataTransfer = await page.evaluateHandle(({ name, bytes }) => {
        const data = new DataTransfer()
        data.items.add(new File([Uint8Array.from(bytes)], name, { type: 'text/plain' }))
        return data
      }, { name: candyName, bytes: [...await readFile(candyPath)] })
      await page.locator('section[aria-labelledby="ca-hero-title"]').dispatchEvent('drop', { dataTransfer })
      await dataTransfer.dispose()
    } else {
      const chooser = page.waitForEvent('filechooser')
      await page.getByRole('button', { name: 'Open chat export', exact: true }).click()
      await (await chooser).setFiles(candyPath)
    }
    const turns = page.getByRole('article', { name: /^Message \d+ from / })
    await expect(turns).toHaveCount(4)
    const second = page.getByRole('article', { name: 'Message 2 from Juniper' })
    await expect(second).toContainText('Look for the little green boat.')
    await expect(second.getByText('Missing photo', { exact: true })).toBeVisible()
    const chooser = page.waitForEvent('filechooser')
    await second.getByRole('button', { name: 'Add photo', exact: true }).click()
    await (await chooser).setFiles({ name: 'postcard.png', mimeType: 'image/png', buffer: gardenPhoto() })
    await expect(second.getByText('Restored photo', { exact: true })).toBeVisible()
    await expect(page.getByText('Missing photo', { exact: true })).toHaveCount(0)
    await expect(page.getByRole('article', { name: 'Message 4 from Juniper' })).toContainText('A short film of the printmaker')
    expect(requests).toEqual([])
  })
}

test('an unidentified TXT from the main picker opens the speaker review with the original visible', async ({ page, context }) => {
  const requests = await openOffline(page, context)
  const text = 'Rowan: A newly copied line.'
  const chooser = page.waitForEvent('filechooser')
  await page.getByRole('button', { name: 'Open chat export', exact: true }).click()
  await (await chooser).setFiles({ name: 'nonexport.txt', mimeType: 'text/plain', buffer: Buffer.from(text) })
  await expect(page.locator('textarea').first()).toHaveValue(text)
  await expect(page.getByRole('article')).toHaveCount(0)
  expect(requests).toEqual([])
})
