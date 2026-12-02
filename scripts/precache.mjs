import { createHash } from 'node:crypto'
import { readdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { publishStoreLink } from './store-link.mjs'

const directory = new URL('../dist/', import.meta.url)
const guide = new URL('candy-chat-saver/index.html', directory)
const sourceGuide = await readFile(guide, 'utf8')
const guideWithAvailableOffers = sourceGuide.replace(
  /^[ \t]*<!-- minx-import-live-start -->\r?\n([\s\S]*?)^[ \t]*<!-- minx-import-live-end -->\r?\n/gm,
  (_block, offer) => process.env.VITE_MINX_IMPORT_LIVE === 'true' ? offer : '',
)
if (guideWithAvailableOffers.includes('<!-- minx-import-live-')) {
  throw new Error('The Candy Chat Saver guide contains an unmatched Minx import offer marker.')
}
const publishedGuide = process.env.CWS_PUBLIC_ITEM_ID
  ? publishStoreLink(guideWithAvailableOffers, process.env.CWS_PUBLIC_ITEM_ID)
  : guideWithAvailableOffers
await writeFile(guide, publishedGuide)

async function files(dir, prefix = '') {
  const result = []
  for (const item of await readdir(dir, { withFileTypes: true })) {
    if (item.name.startsWith('.') || item.name === 'sw.js') continue
    const name = prefix + item.name
    if (item.isDirectory()) result.push(...await files(new URL(item.name + '/', dir), name + '/'))
    else result.push(name)
  }
  return result
}
const paths = (await files(directory)).sort()
const digest = createHash('sha256')
for (const path of paths) digest.update(path).update(await readFile(new URL(path, directory)))
const version = 'archive-' + digest.digest('hex').slice(0, 16)
await writeFile(new URL('sw.js', directory), `
const scope = self.registration.scope;
const prefix = 'minx-archive-shell:' + scope + ':';
const key = prefix + ${JSON.stringify(version)};
const urls = ${JSON.stringify(paths)}.map(path => new URL(path, scope).href);
const home = new URL('index.html', scope).href;
self.addEventListener('install', event => event.waitUntil(caches.open(key).then(cache => cache.addAll(urls)).then(() => self.skipWaiting())));
self.addEventListener('activate', event => event.waitUntil(caches.keys().then(keys => Promise.all(keys.filter(k => k.startsWith(prefix) && k !== key).map(k => caches.delete(k)))).then(() => self.clients.claim())));
self.addEventListener('fetch', event => {
  const r = event.request;
  if (r.method !== 'GET') return;
  if (r.mode === 'navigate' && new URL(r.url).pathname === new URL(scope).pathname) {
    event.respondWith(caches.open(key).then(cache => cache.match(home)).then(found => found || Response.error()));
  } else if (urls.includes(r.url)) {
    event.respondWith(caches.open(key).then(cache => cache.match(r.url)).then(found => found || Response.error()));
  }
});
`)

