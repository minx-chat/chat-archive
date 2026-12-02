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

test('retains offscreen photo gaps under covered or locked ancestors and declines URL verification', async () => {
  await inPage(async page => {
    for (const marker of ['covered', 'state-locked']) {
      await page.goto(origin)
      const source = await page.locator('#message_id_702').evaluate((row, kind) => {
        row.style.marginTop = '150vh'
        const bubble = row.querySelector('#message_702')
        if (kind === 'covered') {
          row.classList.add('covered')
        } else {
          bubble.setAttribute('data-lifelike--message-context-menu-target', 'anchor')
          bubble.classList.add('font-roboto')
          bubble.querySelector('.premium-photo').setAttribute('data-message-scroll-target', 'premiumPhoto')
          bubble.setAttribute('data-state', 'locked')
        }
        const image = bubble.querySelector('.premium-photo > img')
        return { url: image.currentSrc, decoded: image.naturalWidth > 0, offscreen: image.getBoundingClientRect().top > innerHeight }
      }, marker)
      assert.equal(source.decoded, true)
      assert.equal(source.offscreen, true)
      const snapshot = await page.evaluate(captureCandyChat)
      assert.equal(snapshot.turns.length, 4)
      assert.deepEqual(snapshot.turns[1], { role: 'assistant', name: 'Juniper', text: '', photos: [{ url: null }] })
      assert.equal(await page.evaluate(captureCandyChat, source.url), false)
    }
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

test('distinguishes an unrendered chat, an empty chat and unsupported message rows', async () => {
  await inPage(async page => {
    await page.setContent('<main role="dialog" aria-modal="true">Chat frame<div id="messages" hidden></div></main>')
    assert.equal((await page.evaluate(captureCandyChat)).errorCode, 'chat-not-rendered')

    await page.setContent('<main id="messages" style="min-height:1px"></main>')
    assert.equal((await page.evaluate(captureCandyChat)).errorCode, 'no-messages')

    await page.setContent('<main id="messages"><article id="message_id_1" class="user-message"><span>Unknown format</span></article></main>')
    const snapshot = await page.evaluate(captureCandyChat)
    assert.equal(snapshot.errorCode, 'unsupported-messages')
    assert.equal(snapshot.diagnostics.skippedRows, 1)
  })
})

test('captures visible messages through a boxless wrapper and rejects a real overflow clip', async () => {
  await inPage(async page => {
    await page.setContent(`
      <div id="chat-layout" style="display:contents;overflow:hidden">
        <main id="messages">
          <div id="messages-list">
            <article id="message_id_1" class="user-response"><p>Visible conversation.</p></article>
            <article id="message_id_2" class="user-response" hidden><p>Hidden message.</p></article>
            <article id="message_id_3" class="user-response" data-locked="true"><p>Locked message.</p></article>
          </div>
        </main>
      </div>`)
    const layout = page.locator('#chat-layout')
    assert.equal(await layout.evaluate(el => el.getClientRects().length), 0)
    assert.deepEqual((await page.evaluate(captureCandyChat)).turns.map(turn => turn.text), ['Visible conversation.'])

    await layout.evaluate(el => { el.style.display = 'block'; el.style.height = '0' })
    assert.equal(await layout.evaluate(el => el.getClientRects().length), 1)
    assert.deepEqual((await page.evaluate(captureCandyChat)).turns, [])
  })
})

test('reads Lifelike dialogue only inside each direct message anchor', async () => {
  await inPage(async page => {
    await page.setContent(`
      <h1 id="conversation-name-header-older"></h1><h1 id="conversation-name-header-active">Juniper</h1>
      <main id="messages"><div id="message_stream_8"><div id="messages-list">
        <div class="user-message" id="message_id_1"><p>CANARY preface</p>
          <div data-lifelike--message-context-menu-target="anchor"><div class="font-roboto"><p>Can you see the moon?</p></div>
          <div role="menu"><div class="font-roboto"><p>CANARY reaction</p></div></div></div>
          <dialog><p>CANARY modal</p></dialog></div>
        <div class="user-response" id="message_id_2"><div id="message_2" data-lifelike--message-context-menu-target="anchor" data-messages--lifelike--reaction-picker-target="bubble">
          <div class="font-roboto"><p>Yes, above the gate.</p></div></div><p>CANARY menu copy</p></div>
        <div class="user-response" id="message_id_3"><div hidden data-lifelike--message-context-menu-target="anchor"><div class="font-roboto"><p>CANARY hidden original</p></div></div><p>CANARY adjacent copy</p></div>
      </div></div></main>`)
    const snapshot = await page.evaluate(captureCandyChat)
    assert.equal(snapshot.title, 'Juniper')
    assert.deepEqual(snapshot.turns.map(({ role, text }) => [role, text]), [
      ['user', 'Can you see the moon?'], ['assistant', 'Yes, above the gate.'],
    ])
    assert.ok(!JSON.stringify(snapshot).includes('CANARY'))
  })
})

test('captures all 37 paid-layout fixture turns and just the three rendered message photos', async () => {
  const html = await readFile(new URL('./candy-lifelike.html', import.meta.url), 'utf8')
  await inPage(async page => {
    // Fulfill all requests locally. Only the origins and the markup resemble Candy.
    await page.route('**/*', route => route.request().isNavigationRequest()
      ? route.fulfill({ contentType: 'text/html', body: html })
      : route.fulfill({ contentType: 'image/png', body: pixel }))
    await page.goto('https://candy.ai/fictional-archive-fixture')
    const snapshot = await page.evaluate(captureCandyChat)
    assert.equal(snapshot.title, 'Juniper')
    assert.equal(snapshot.solo, true)
    assert.deepEqual(snapshot.diagnostics, { renderedTurns: 37, skippedRows: 0, photoSlots: 3 })
    const userRows = new Set([1, 5, 9, 13, 18, 22, 26, 31, 35])
    assert.deepEqual(snapshot.turns.map(t => t.role), Array.from({ length: 37 }, (_, i) => userRows.has(i + 1) ? 'user' : 'assistant'))
    assert.equal(snapshot.turns.filter(t => t.text).length, 34)
    assert.equal(snapshot.turns[0].text, 'Did the ribbon map survive the rain?')
    assert.equal(snapshot.turns[2].text, 'Only the red ink ran.')
    assert.equal(snapshot.turns[36].text, 'I will leave the ribbon map by the door.')
    const photos = snapshot.turns.flatMap((turn, i) => turn.photos.map(photo => [i + 1, turn.text, photo.url]))
    const prefix = 'https://private-cdn.candy.ai/synthetic-archive-fixtures/'
    assert.deepEqual(photos, [[7, '', prefix + 'blue-gate.png?signature=fixture-only-blue'],
      [19, '', prefix + 'paper-shade.png?signature=fixture-only-paper'], [32, '', prefix + 'lit-path.png?signature=fixture-only-path']])
    assert.ok(!JSON.stringify(snapshot).includes('CANARY'))
    assert.equal(await page.evaluate(captureCandyChat, photos[0][2]), true)
    const lookalike = 'https://private-cdn.candy.ai.example.invalid/CANARY.png'
    await page.locator('#message_807 .premium-photo > img').evaluate(async (img, url) => { img.src = url; await img.decode() }, lookalike)
    assert.equal(await page.evaluate(captureCandyChat, lookalike), false)
    assert.deepEqual((await page.evaluate(captureCandyChat)).turns[6].photos, [{ url: null }])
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
    const blocked = await page.evaluate(captureCandyChat)
    assert.equal(blocked.errorCode, 'chat-obstructed')
    assert.deepEqual(blocked.turns, [])
  })
})

function lifelikeRow(id, html, role = 'user-response') {
  return '<div id="message_id_' + id + '" class="' + role + '"><div data-lifelike--message-context-menu-target="anchor">' + html + '</div></div>'
}

function voicePlayer(id, expanded, transcript, extra = '') {
  return '<div data-controller="lifelike--voice-note-player"><audio preload="none" data-src="CANARY_AUDIO_SOURCE"></audio>' +
    '<button data-action="click->lifelike--voice-note-player#toggleTranscript" aria-expanded="' + expanded +
    '" aria-controls="transcript-panel-' + id + '">Transcript</button><div id="transcript-panel-' + id + '">' +
    '<p id="voice-note-transcript-' + id + '" ' + extra + '>' + transcript + '</p></div></div>'
}

const videoPlayer = '<div data-controller="chat-video-player"><video width="120" height="70" preload="none" data-src="CANARY_VIDEO_SOURCE"></video></div>'

test('preserves the order of 51 fictional paid-layout turns with video and an already expanded voice transcript', async () => {
  await inPage(async page => {
    const turns = Array.from({ length: 51 }, (_, i) => {
      if (i === 8) return lifelikeRow(i, videoPlayer)
      if (i === 35) return lifelikeRow(i, voicePlayer(i, true, 'Look behind the <em>blue</em> gate.'))
      return lifelikeRow(i, '<div class="font-roboto"><p>Message ' + i + '</p></div>', i % 2 ? 'user-response' : 'user-message')
    })
    await page.setContent('<h1 id="conversation-name-header-fixture">Juniper</h1><main id="messages-list">' + turns.join('') + '</main>')
    await page.evaluate(() => {
      for (const property of ['src', 'currentSrc']) Object.defineProperty(HTMLMediaElement.prototype, property,
        { get() { throw new Error('Media source must stay unread') } })
    })
    const snapshot = await page.evaluate(captureCandyChat)
    assert.deepEqual(snapshot.diagnostics, { renderedTurns: 51, skippedRows: 0, photoSlots: 0 })
    assert.deepEqual(snapshot.turns.map(turn => turn.text), Array.from({ length: 51 }, (_, i) =>
      i === 8 ? '[Video]' : i === 35 ? '[Voice note]\nLook behind the blue gate.' : 'Message ' + i))
    assert.ok(!JSON.stringify(snapshot).includes('CANARY'))
  })
})

test('omits concealed players and keeps hidden, collapsed or clipped transcripts out of voice markers', async () => {
  await inPage(async page => {
    const rows = [
      voicePlayer(1, false, 'CANARY collapsed'),
      voicePlayer(2, true, 'CANARY hidden', 'hidden'),
      voicePlayer(3, true, 'CANARY overflow beyond the visible preview', 'style="width:24px;overflow:hidden;white-space:nowrap;text-overflow:ellipsis"'),
      voicePlayer(4, true, 'CANARY clamped', 'style="display:-webkit-box;-webkit-box-orient:vertical;-webkit-line-clamp:1"'),
      '<div class="covered">' + videoPlayer + '</div>',
      '<div data-state="locked">' + voicePlayer(6, true, 'CANARY locked') + '</div>',
      '<div id="creator_vault_offer_7">' + videoPlayer + '</div>',
      '<div role="menu">' + voicePlayer(8, true, 'CANARY menu') + '</div>',
      '<div class="font-roboto"><p>Visible caption.</p></div>' + videoPlayer +
        '<div class="font-roboto"><p>Afterwards.</p><p id="voice-note-transcript-orphan">CANARY orphan</p></div>',
    ]
    await page.setContent('<main id="messages-list">' + rows.map((row, i) => lifelikeRow(i, row)).join('') + '</main>')
    await page.evaluate(() => {
      for (const p of document.querySelectorAll('p[id^="voice-note-transcript-"]')) {
        for (const node of p.childNodes) if (node.nodeType === Node.TEXT_NODE)
          Object.defineProperty(node, 'nodeValue', { get() { throw new Error('Concealed transcript read') } })
      }
    })
    const snapshot = await page.evaluate(captureCandyChat)
    assert.deepEqual(snapshot.turns.map(t => t.text), [
      '[Voice note]', '[Voice note]', '[Voice note]', '[Voice note]', 'Visible caption.\n\n[Video]\n\nAfterwards.',
    ])
    assert.ok(!JSON.stringify(snapshot).includes('CANARY'))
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
