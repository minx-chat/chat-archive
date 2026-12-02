import assert from 'node:assert/strict'
import { test } from 'node:test'
import { chromium } from '@playwright/test'
import { readRenderedCandyPhoto } from '../../extension/photo.js'

test('reads an exposed photo and rejects covered or locked pixels on the image or its ancestors', async () => {
  const browser = await chromium.launch()
  try {
    const page = await browser.newPage()
    const chat = 'https://candy.ai/synthetic-chat'
    const photo = 'https://candy.ai/synthetic-photo.png'
    const raster = await page.evaluate(() => document.createElement('canvas').toDataURL().split(',')[1])
    const body = '<div id="chat-layout" style="display:contents;overflow:hidden"><main id="messages-list"><article class="user-response" id="message_id_7"><div class="premium-photo relative"><img src="/synthetic-photo.png"></div></article></main></div>'
    await page.route('**/*', route => {
      if (route.request().url() === chat) return route.fulfill({ contentType: 'text/html', body })
      if (route.request().url() === photo) return route.fulfill({ contentType: 'image/png', body: Buffer.from(raster, 'base64') })
      return route.abort()
    })
    await page.goto(chat)
    await page.locator('img').evaluate(image => image.decode())
    assert.equal((await page.evaluate(readRenderedCandyPhoto, photo))?.mime, 'image/png')
    const layout = page.locator('#chat-layout')
    await layout.evaluate(el => { el.style.display = 'block'; el.style.height = '0' })
    assert.equal(await page.evaluate(readRenderedCandyPhoto, photo), null)
    await layout.evaluate(el => { el.style.display = 'contents'; el.style.removeProperty('height') })
    for (const selector of ['img', '.premium-photo', 'article', 'main', '#chat-layout']) {
      const node = page.locator(selector)
      await node.evaluate(element => element.classList.add('covered'))
      assert.equal((await page.evaluate(readRenderedCandyPhoto, photo))?.mime, undefined, 'covered ' + selector)
      await node.evaluate(element => { element.classList.remove('covered'); element.dataset.state = 'locked' })
      assert.equal((await page.evaluate(readRenderedCandyPhoto, photo))?.mime, undefined, 'locked ' + selector)
      await node.evaluate(element => delete element.dataset.state)
    }
    await page.locator('main').evaluate(element => { element.classList.add('covered'); element.style.marginTop = '200vh' })
    assert.equal(await page.evaluate(readRenderedCandyPhoto, photo), null)
  } finally {
    await browser.close()
  }
})
