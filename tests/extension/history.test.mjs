import assert from 'node:assert/strict'
import { after, before, test } from 'node:test'
import { chromium } from '@playwright/test'
import { loadEarlierCandyMessages, stopEarlierCandyMessages } from '../../extension/history.js'

let browser
before(async () => { browser = await chromium.launch() })
after(async () => { await browser?.close() })

async function conversation(t, onScroll = '', reverse = false) {
  const page = await browser.newPage()
  t.after(() => page.close())
  const rows = Array.from({length:8}, (_, n) => `<article class="user-message" id="message_id_${n + 10}"><p>Visible synthetic turn</p></article>`).join('')
  const html = `<style>#messages-list{height:160px;overflow-y:auto;display:flex;flex-direction:${reverse?'column-reverse':'column'}}
    article{flex:0 0 85px}</style><main id="messages-list">${rows}</main><script>
      const list=document.getElementById('messages-list');
      list.scrollTop=${reverse ? '0' : 'list.scrollHeight'};
      function addRows(){ for(const n of [9,8]) {
        const row=document.createElement('article');row.id='message_id_'+n;row.className='user-response';row.textContent='Earlier synthetic turn';
        ${reverse?'list.append(row)':'list.prepend(row)'};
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
