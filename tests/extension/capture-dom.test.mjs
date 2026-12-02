import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { after, before, test } from 'node:test'
import { chromium } from '@playwright/test'
import { captureCandyChat } from '../../extension/capture.js'

const conversation = await readFile(new URL('./candy-conversation.html', import.meta.url), 'utf8')
const writerFixture = await readFile(new URL('../fixtures/candy/source.html', import.meta.url), 'utf8')
const pixel = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aClkAAAAASUVORK5CYII=', 'base64')
let browser, server, origin

before(async () => {
  server = createServer((request, response) => {
    if (request.url === '/') {
      response.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }).end(conversation)
    } else if (request.url.endsWith('MISSING_DRAWING.png')) {
      response.writeHead(404).end()
    } else {
      response.writeHead(200, { 'Content-Type': 'image/png' }).end(pixel)
    }
  })
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve))
  origin = 'http://127.0.0.1:' + server.address().port
  browser = await chromium.launch()
})
after(async () => {
  await browser?.close()
  if (server?.listening) await new Promise(resolve => server.close(resolve))
})

async function inPage(run) {
  const page = await browser.newPage()
  try { await run(page) } finally { await page.close() }
}

test('captures rendered role rows once and exposes only the unlocked, decoded photo', async () => {
  await inPage(async page => {
    await page.goto(origin)
    const snapshot = await page.evaluate(captureCandyChat)
    assert.deepEqual(snapshot.diagnostics, { renderedTurns: 4, skippedRows: 0, photoSlots: 3 })
    assert.equal(snapshot.title, 'Juniper')
    assert.equal(snapshot.solo, true)
    assert.deepEqual(snapshot.turns.map(({ role, name }) => [role, name]), [
      ['user', 'You'], ['assistant', 'Juniper'], ['user', 'You'], ['assistant', 'Juniper'],
    ])
    assert.deepEqual(snapshot.turns.map(t => t.photos.map(p => p.url)), [
      [], [origin + '/synthetic-archive-fixtures/lantern-sketch.png'], [null], [null],
    ])
    assert.ok(!JSON.stringify(snapshot).includes('CANARY'))
  })
})

test('excludes hidden and obscured descendants, controls and covered media', async () => {
  await inPage(async page => {
    await page.goto(origin)
    await page.evaluate(() => {
      const p = document.querySelector('#message_702 p')
      p.insertAdjacentHTML('beforeend', '<span aria-hidden="true">CANARY</span><span style="opacity:0">CANARY</span><span style="position:absolute;left:-99999px">CANARY</span><button>CANARY</button>')
      document.querySelector('#message_702 .premium-photo').insertAdjacentHTML('beforeend',
        '<div style="position:absolute;inset:0;background:black;pointer-events:none">Restricted</div>')
      document.querySelector('#message_702 .premium-photo').style.position = 'relative'
      document.querySelector('#message_id_703').style.display = 'none'
      const extra = document.createElement('article')
      extra.id = 'message_id_999'
      extra.className = 'user-response'
      extra.innerHTML = '<div data-messages--message-alternative-target="content"><div id="creator_vault_offer_9" style="position:relative"><p>CANARY</p><div style="position:absolute;inset:0;background:black">Unlock</div></div></div>'
      document.querySelector('#messages-list').append(extra)
    })
    const snapshot = await page.evaluate(captureCandyChat)
    assert.equal(snapshot.turns.length, 3)
    assert.equal(snapshot.turns[1].text, 'By the blue gate. Here is my sketch.')
    assert.deepEqual(snapshot.turns[1].photos, [{ url: null }])
    assert.ok(!JSON.stringify(snapshot).includes('CANARY'))
  })
})

test('checks a URL again before a retry and declines stale, covered or profile photos', async () => {
  await inPage(async page => {
    await page.goto(origin)
    const url = origin + '/synthetic-archive-fixtures/lantern-sketch.png'
    assert.equal(await page.evaluate(captureCandyChat, url), true)
    assert.equal(await page.evaluate(captureCandyChat, origin + '/synthetic-archive-fixtures/CANARY_PROFILE_AVATAR.png'), false)
    await page.locator('#message_702 img').evaluate(img => { img.style.filter = 'blur(12px)' })
    assert.equal(await page.evaluate(captureCandyChat, url), false)
    await page.locator('#message_702').evaluate(el => { el.remove() })
    assert.equal(await page.evaluate(captureCandyChat, url), false)
  })
})

test('recognizes the anonymous public nested greeting and excludes the sibling profile carousel', async () => {
  await inPage(async page => {
    await page.setContent('<h1 id="conversation-name-header-">Juniper</h1><main id="messages"><div id="messages-list"><div class="user-response no-user-greeting"><div id="message_id_" class="user-response" data-message-options-target="messageBubbleContainer" data-message-role="assistant"><div id="message_" data-message-options-target="message"><p>Hello from the garden.</p><img width="24" height="24" alt="Voice"></div></div></div></div></main><aside id="pfp-carousel"><img alt="CANARY"/></aside>')
    const snapshot = await page.evaluate(captureCandyChat)
    assert.deepEqual(snapshot.turns, [{ role: 'assistant', name: 'Juniper', text: 'Hello from the garden.', photos: [] }])
    assert.equal(snapshot.solo, false)
  })
})

test('uses the visible order in standard reverse-flex rows and leaves an unverified group local', async () => {
  await inPage(async page => {
    await page.setContent(`
      <h1 id="conversation-name-header-group">Juniper, Rowan</h1><main id="messages" style="display:flex;flex-direction:column-reverse">
      <div class="user-message" data-message-options-target="messageBubbleContainer"><div id="message_2" data-message-options-target="message"><p>Second</p></div></div>
      <div data-message-options-target="messageBubbleContainer" data-message-role="assistant"><div id="message_1" data-message-options-target="message"><p>First</p></div></div>
      </main>`)
    const snapshot = await page.evaluate(captureCandyChat)
    assert.deepEqual(snapshot.turns.map(({ name, text }) => [name, text]), [['Character', 'First'], ['You', 'Second']])
    assert.equal(snapshot.solo, false)
    await page.evaluate(() => {
      const dialog = document.createElement('dialog')
      dialog.textContent = 'Please sign in'
      document.body.append(dialog)
      dialog.showModal()
    })
    assert.deepEqual((await page.evaluate(captureCandyChat)).turns, [])
  })
})

test('uses visible content only on the pinned writer fixture and never reads hidden breadcrumb metadata', async () => {
  await inPage(async page => {
    await page.setContent(writerFixture)
    const snapshot = await page.evaluate(captureCandyChat)
    assert.equal(snapshot.turns.length, 4)
    assert.equal(snapshot.turns[1].name, 'Character')
    assert.equal(snapshot.turns[1].text, 'The harbor postcard belongs on the first page.\n\nLook for the little green boat.')
    assert.deepEqual(snapshot.turns[1].photos, [{ url: null }])
    assert.deepEqual(snapshot.turns[3].photos, [])
    assert.equal(snapshot.solo, false)
  })
})

test('returns only a fixed error for an over-limit capture', async () => {
  await inPage(async page => {
    await page.setContent('<div id="messages"><div id="message_id_1" class="user-response"><p>Test</p>' +
      '<div class="premium-photo relative" style="width:2px;height:2px"></div>'.repeat(1001) + '</div></div>')
    assert.deepEqual(await page.evaluate(captureCandyChat), { errorCode: 'capture-limit' })
    await page.setContent('<div id="messages">' + Array.from({length: 5001}, (_, i) =>
      '<div id="message_id_' + i + '" class="user-response"><p>Test</p></div>').join('') + '</div>')
    assert.deepEqual(await page.evaluate(captureCandyChat), { errorCode: 'capture-limit' })
  })
})
