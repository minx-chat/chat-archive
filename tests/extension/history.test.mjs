import assert from 'node:assert/strict'
import { after, before, test } from 'node:test'
import { chromium } from '@playwright/test'
import { loadEarlierCandyMessages, stopEarlierCandyMessages } from '../../extension/history.js'

let browser
before(async () => { browser = await chromium.launch() })
after(async () => { await browser?.close() })

async function conversation(t, onScroll = '', reverse = false, paid = false) {
  const page = await browser.newPage()
  t.after(() => page.close())
  const rowTag = paid ? 'div' : 'article'
  const rows = Array.from({length:8}, (_, n) => `<${rowTag} class="user-message" id="message_id_${n + 10}"><p>Visible synthetic turn</p></${rowTag}>`).join('')
  const layout = paid
    ? `<main id="messages" data-controller="conversations--scroll-to-bottom"><div>
        <turbo-frame id="messages_turbo_frame"><div id="message_stream_123"><div id="messages-list">${rows}</div>
        <a id="empty-scroll-marker" style="display:block;width:0;height:0"></a></div></turbo-frame>
        <div data-controller="reveal"><button data-action="click->reveal#toggle" onclick="window.activated=true">Details</button></div>
       </div></main>`
    : `<main id="messages-list">${rows}</main>`
  const html = `<style>${paid?'#messages':'#messages-list'}{height:160px;overflow-y:auto;display:flex;flex-direction:${reverse?'column-reverse':'column'}}
    turbo-frame{display:block} .user-message,.user-response{flex:0 0 85px;height:85px}</style>${layout}<script>
      const feed=document.getElementById('messages-list');
      const list=document.getElementById('messages') || feed;
      list.scrollTop=${reverse ? '0' : 'list.scrollHeight'};
      function addRows(){ for(const n of [9,8]) {
        const row=document.createElement('${rowTag}');row.id='message_id_'+n;row.className='user-response';row.textContent='Earlier synthetic turn';
        ${reverse?'feed.append(row)':'feed.prepend(row)'};
      }}
      let armed=false;setTimeout(()=>armed=true,50);
      list.addEventListener('scroll',()=>{if(armed){ ${onScroll} }});
    </script>`
  await page.route('https://candy.ai/**', route => route.fulfill({contentType:'text/html',body:html}))
  await page.goto('https://candy.ai/synthetic-conversation')
  await page.waitForFunction(()=>armed)
  return page
}

for (const reverse of [false,true]) test('loads retained earlier turns and restores the same visible row in '+(reverse?'reverse':'normal')+' layout',async t=>{
  const edge=reverse?'list.scrollTop <= -(list.scrollHeight-list.clientHeight)+2':'list.scrollTop <= 2'
  const page=await conversation(t,`if(!window.added && (${edge})){window.added=true;addRows()}`,reverse)
  const anchor=page.locator(reverse?'#message_id_10':'#message_id_17')
  const start=(await anchor.boundingBox()).y
  const result=await page.evaluate(loadEarlierCandyMessages)
  assert.deepEqual(result,{reason:'settled',initialCount:8,loadedCount:10,addedCount:2})
  assert.ok(Math.abs((await anchor.boundingBox()).y-start)<2)
})

test('waits for the Candy message frame to finish a slow earlier page', async t => {
  const page = await conversation(t, `
    if (!window.loadingEarlier && list.scrollTop <= 2) {
      window.loadingEarlier = true;
      const frame = feed.closest('turbo-frame');
      frame.setAttribute('aria-busy', 'true');
      setTimeout(() => {
        addRows();
        frame.removeAttribute('aria-busy');
      }, 2700);
    }`, false, true)
  assert.deepEqual(await page.evaluate(loadEarlierCandyMessages), { reason: 'settled', initialCount: 8, loadedCount: 10, addedCount: 2 })
})

test('accepts an existing message rerender with the same id and restores that replacement into view', async t => {
  const page = await conversation(t, `
    if (!window.rerendered && list.scrollTop <= 2) {
      window.rerendered = true;
      const row = document.getElementById('message_id_16');
      row.replaceWith(row.cloneNode(true));
      addRows();
    }`)
  const anchor = page.locator('#message_id_16')
  const start = (await anchor.boundingBox()).y
  assert.deepEqual(await page.evaluate(loadEarlierCandyMessages), { reason: 'settled', initialCount: 8, loadedCount: 10, addedCount: 2 })
  assert.ok(Math.abs((await anchor.boundingBox()).y - start) < 2)
})

test('a list which recycles message rows stops without claiming coverage',async t=>{
  const page=await conversation(t,"if(!window.added){window.added=true;list.lastElementChild.remove();addRows()}")
  assert.equal((await page.evaluate(loadEarlierCandyMessages)).reason,'virtualized')
})

test('if restoring the viewport drops the newly loaded rows, reports the remaining count',async t=>{
  const page=await conversation(t,`if(!window.added && list.scrollTop<=2){window.added=true;addRows()}
    else if(window.added && list.scrollTop>450) {list.querySelector('#message_id_9')?.remove();list.querySelector('#message_id_8')?.remove()}`)
  assert.deepEqual(await page.evaluate(loadEarlierCandyMessages),{reason:'virtualized',initialCount:8,loadedCount:8,addedCount:0})
})

test('switching chats or replacing the conversation container aborts the operation',async t=>{
  for(const hook of ["history.replaceState({},'', '/another-conversation')","list.replaceWith(list.cloneNode(true))"]) {
    const page=await conversation(t,hook)
    assert.deepEqual(await page.evaluate(loadEarlierCandyMessages),{reason:'changed',initialCount:8,loadedCount:0,addedCount:0})
  }
})

test('trusted user intervention stops the operation and leaves the viewport under user control',async t=>{
  const page=await conversation(t,'window.moved=true')
  const op=page.evaluate(loadEarlierCandyMessages)
  await page.waitForFunction(()=>window.moved)
  await page.keyboard.press('Escape')
  assert.equal((await op).reason,'interrupted')
})

test('only the matching export can cancel a scroll, and simultaneous exports do not move the chat',async t=>{
  const page=await conversation(t,'window.moved=true')
  const original=await page.locator('#messages-list').evaluate(list=>list.scrollTop)
  const op=page.evaluate(loadEarlierCandyMessages,'first-export')
  await page.waitForFunction(()=>window.moved)
  assert.equal((await page.evaluate(loadEarlierCandyMessages,'second-export')).reason,'busy')
  assert.equal(await page.evaluate(stopEarlierCandyMessages,'second-export'),false)
  assert.equal(await page.evaluate(stopEarlierCandyMessages,'first-export'),true)
  assert.equal((await op).reason,'interrupted')
  assert.equal(await page.locator('#messages-list').evaluate(list=>list.scrollTop),original)
  assert.equal(await page.evaluate(stopEarlierCandyMessages,'first-export'),false)
})

test('never scrolls the page or an unrelated element when the conversation has no scroll container',async t=>{
  const page=await conversation(t)
  await page.locator('#messages-list').evaluate(el=>{el.style.overflow='visible';el.style.height='auto'})
  const result=await page.evaluate(loadEarlierCandyMessages)
  assert.equal(result.reason,'unsupported')
  assert.equal(await page.evaluate(()=>window.scrollY),0)
})

test('a site-wide scrolling panel with unrelated visible content falls back to manual scrolling',async t=>{
  const page=await conversation(t)
  await page.locator('#messages-list').evaluate(list=>{
    const panel=document.createElement('section'), sidebar=document.createElement('aside')
    panel.style.cssText='height:160px;overflow-y:auto'
    sidebar.textContent='Unrelated sidebar'
    document.body.prepend(panel); panel.append(sidebar,list)
    list.style.cssText='overflow:visible;height:auto'
  })
  assert.equal((await page.evaluate(loadEarlierCandyMessages)).reason,'unsupported')
})

test('paid Candy scroller retains earlier rows and restores the anchor beside its untouched disclosure',async t=>{
  const page=await conversation(t,'if(!window.added && list.scrollTop<=2){window.added=true;addRows()}',false,true)
  const anchor=page.locator('#message_id_17')
  const start=(await anchor.boundingBox()).y
  assert.deepEqual(await page.evaluate(loadEarlierCandyMessages),{reason:'settled',initialCount:8,loadedCount:10,addedCount:2})
  assert.ok(Math.abs((await anchor.boundingBox()).y-start)<2)
  assert.equal(await page.evaluate(()=>Boolean(window.activated)),false)
})

test('the paid scroller yields to user input without opening the disclosure',async t=>{
  const page=await conversation(t,'window.moved=true',false,true)
  const result=page.evaluate(loadEarlierCandyMessages)
  await page.waitForFunction(()=>window.moved)
  await page.keyboard.press('Escape')
  assert.equal((await result).reason,'interrupted')
  assert.equal(await page.evaluate(()=>Boolean(window.activated)),false)
})

test('the paid layout still rejects unrelated panels, extra navigation and a reveal marker outside the Candy scroller',async t=>{
  for(const change of ['sidebar','inside disclosure','navigation role','outside scroller']) {
    const page=await conversation(t,'',false,true)
    await page.evaluate(change=>{
      const viewport=document.querySelector('#messages'), footer=viewport.querySelector('[data-controller="reveal"]')
      if(change==='outside scroller') viewport.removeAttribute('data-controller')
      else if(change==='navigation role') footer.setAttribute('role','navigation')
      else {
        const unrelated=document.createElement(change==='sidebar'?'aside':'nav')
        unrelated.textContent='Unrelated content'
        const parent=change==='sidebar'?footer.parentElement:footer
        parent.append(unrelated)
      }
    },change)
    assert.equal((await page.evaluate(loadEarlierCandyMessages)).reason,'unsupported',change)
  }
})
