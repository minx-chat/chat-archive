import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { expect } from '@playwright/test'
import { unzipSync } from 'fflate'
import { inInstalledBrowser } from './installed-browser.mjs'

const conversationUrl = 'https://candy.ai/ai-girlfriend/fixture-history'
const older = [
  'Have you seen the seed box?', 'I left it by the greenhouse.',
  'Can we plant the blue flowers?', 'There is room along the path.',
]
const current = [
  'I brought the watering can.', 'The shed is open now.',
  'I will leave the tools on the shelf.', 'I saved space for them.',
]

function rows(messages, firstId) {
  return messages.map((text, index) =>
    `<article id="message_id_${firstId + index}" class="${index % 2 ? 'user-response' : 'user-message'}"><p>${text}</p></article>`,
  ).join('')
}

const html = `<!doctype html><title>Synthetic paged Candy chat</title>
  <style>
    #messages-list { width: 26rem; height: 160px; overflow-y: auto; overflow-anchor: none }
    article { display: flow-root; height: 96px }
  </style>
  <h1 id="conversation-name-header-fixture">Juniper</h1>
  <main id="messages-list">${rows(current, 705)}</main>
  <script>
    const list = document.querySelector('#messages-list');
    const pages = ${JSON.stringify([rows(older.slice(2), 703), rows(older.slice(0, 2), 701)])};
    let loading = false;
    list.scrollTop = list.scrollHeight;
    list.addEventListener('scroll', () => {
      if (list.scrollTop > 2 || loading || !pages.length) return;
      loading = true;
      setTimeout(() => {
        // The site can prepend a page while staying at the oldest edge.
        list.insertAdjacentHTML('afterbegin', pages.shift());
        loading = false;
      }, 120);
    });
  </script>`

export async function verifyInstalledHistory() {
  await inInstalledBrowser(async ({ sourcePage, prepare, downloadArchive }) => {
    await sourcePage.route(conversationUrl, route => route.fulfill({ contentType: 'text/html', body: html }))
    const list = sourcePage.locator('#messages-list')
    const entries = list.getByRole('article')
    const anchor = sourcePage.locator('#message_id_708')
    for (const loadedOnly of [false, true]) {
      await sourcePage.goto(conversationUrl)
      await expect(entries).toHaveCount(current.length)
      const startY = (await anchor.boundingBox()).y
      const startTop = await list.evaluate(element => element.scrollTop)
      assert.ok(startTop > 0, 'The fixture starts at the latest messages')

      const expected = loadedOnly ? current : [...older, ...current]
      const prep = await prepare([], { loadedOnly })
      await expect(prep.locator('#messages'), loadedOnly
        ? 'Turning off history loading should save only the already loaded messages'
        : 'Prepare archive should automatically load all earlier batches').toHaveText(String(expected.length), { timeout: 15_000 })
      await expect(entries).toHaveCount(expected.length)
      const content = await readFile(await downloadArchive(prep))
      const manifest = JSON.parse(Buffer.from(unzipSync(content)['manifest.json']).toString('utf8'))
      assert.deepEqual(manifest.chat.turns.map(turn => turn.text), expected, 'The archive should keep chronological order')
      assert.ok(Math.abs((await anchor.boundingBox()).y - startY) < 2, 'Preparation should keep the original message in view')
      await prep.close()
    }
    console.log('Installed history flow loaded two earlier batches by default, kept message order, restored the original view, and respected opting out.')
  })
}
