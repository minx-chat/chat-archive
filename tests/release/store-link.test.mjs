import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'
import { publishStoreLink } from '../../scripts/store-link.mjs'

const guide = await readFile(new URL('../../public/candy-chat-saver/index.html', import.meta.url), 'utf8')

test('the installation guide adds a Store link only for a confirmed public item and always offers the ZIP', () => {
  assert.doesNotMatch(guide, /chromewebstore\.google\.com\/detail\//)
  const item = 'abcdefghijklmnopabcdefghijklmnop'
  const linked = publishStoreLink(guide, item)
  assert.ok(linked.includes(`class="primary" href="https://chromewebstore.google.com/detail/${item}"`))
  assert.match(linked, /href="\.\.\/candy-chat-saver\.zip" download/)
  assert.match(linked, /Add to Chrome/)
  assert.throws(() => publishStoreLink(guide, 'invalid'))
})
