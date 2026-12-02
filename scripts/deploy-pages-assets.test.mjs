import assert from 'node:assert/strict'
import { once } from 'node:events'
import { mkdtemp, mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { preparePagesAssets } from './deploy-pages-assets.mjs'

const revision = 'a'.repeat(40)
const oldAsset = 'App-eaBKph23.js'
const firstAsset = 'App-f2gbyTsn.css'
const nextAsset = 'App-DEf9zC_w.js'

async function createFixture(t) {
  const root = await mkdtemp(join(tmpdir(), 'minx-deploy-pages-'))
  t.after(() => rm(root, { recursive: true, force: true }))
  async function build(name, asset) {
    const directory = join(root, name)
    await mkdir(join(directory, 'assets'), { recursive: true })
    await Promise.all([
      writeFile(join(directory, 'assets', asset), asset),
      writeFile(join(directory, 'assets', 'archive.js'), name),
      writeFile(join(directory, 'sw.js'), 'precache ' + asset)
    ])
    return directory
  }
  const legacy = await build('legacy', oldAsset)
  const dist = await build('dist', firstAsset)
  const responses = new Map([['sw.js', await readFile(join(legacy, 'sw.js'))]])
  const requests = []
  const server = createServer((req, res) => {
    const path = new URL(req.url, 'http://localhost')
    requests.push(path)
    const body = responses.get(path.pathname.slice('/chat-archive/'.length))
    res.writeHead(body === undefined ? 404 : 200)
    res.end(body)
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  t.after(() => new Promise(resolve => {
    server.close(resolve)
    server.closeAllConnections()
  }))
  const publish = (directory = dist, sha = revision) =>
    preparePagesAssets(directory, legacy, 'http://127.0.0.1:' + server.address().port + '/chat-archive/', sha)
  return { build, dist, publish, requests, responses }
}

test('branch migration and subsequent deployments preserve old lazy imports outside the current offline cache', async t => {
  const { build, dist, publish, requests, responses } = await createFixture(t)
  await publish()
  const initialIndex = await readFile(join(dist, 'viewer-assets.json'), 'utf8')
  const initial = JSON.parse(initialIndex)
  assert.equal(initial.revision, revision)
  assert.deepEqual(Object.keys(initial.assets).sort(), [oldAsset, firstAsset].sort())
  assert.equal(await readFile(join(dist, 'assets', 'archive.js'), 'utf8'), 'dist')
  assert.equal(await readFile(join(dist, 'sw.js'), 'utf8'), 'precache ' + firstAsset)
  assert.deepEqual(requests.map(url => url.pathname), ['/chat-archive/viewer-assets.json', '/chat-archive/sw.js'])

  responses.set('viewer-assets.json', initialIndex)
  responses.set('assets/' + firstAsset, firstAsset)
  requests.length = 0
  const next = await build('next', nextAsset)
  await publish(next, 'b'.repeat(40))
  const finished = JSON.parse(await readFile(join(next, 'viewer-assets.json'), 'utf8'))
  assert.equal(finished.revision, 'b'.repeat(40))
  assert.deepEqual(Object.keys(finished.assets).sort(), [oldAsset, firstAsset, nextAsset].sort())
  assert.equal(await readFile(join(next, 'assets', firstAsset), 'utf8'), firstAsset)
  assert.equal(await readFile(join(next, 'sw.js'), 'utf8'), 'precache ' + nextAsset)
  assert.equal(await readFile(join(next, 'assets', 'archive.js'), 'utf8'), 'next')
  assert.deepEqual(requests.map(url => url.pathname), ['/chat-archive/viewer-assets.json', '/chat-archive/assets/' + firstAsset])
  assert.ok(requests.every(url => url.searchParams.get('build') === finished.revision))
})

test('a missing index on an unknown deployment fails closed', async t => {
  const { dist, publish, responses } = await createFixture(t)
  responses.set('sw.js', 'a newer worker')
  await assert.rejects(publish(), /index missing/)
  assert.ok(!(await readdir(dist)).includes('viewer-assets.json'))
})

test('only versioned bundle names and matching bytes can be restored', async t => {
  const { dist, publish, requests, responses } = await createFixture(t)
  const index = (name, hash) => JSON.stringify({ version: 1, revision, assets: { [name]: hash } })
  responses.set('viewer-assets.json', index('../candy-chat-saver.zip', '0'.repeat(64)))
  await assert.rejects(publish(), /match/)
  assert.equal(requests.length, 1)
  responses.set('viewer-assets.json', index(nextAsset, '0'.repeat(64)))
  responses.set('assets/' + nextAsset, 'corrupt bundle')
  await assert.rejects(publish(), /hash mismatch/)
  assert.ok(!(await readdir(join(dist, 'assets'))).includes(nextAsset))
})
