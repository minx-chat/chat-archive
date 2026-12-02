import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'

// Open tabs can still request an earlier version's lazy imports after a service worker update.
const immutable = /^[A-Za-z0-9_-]+-[A-Za-z0-9_-]{8,}\.(?:js|css)$/
const commit = /^[a-f0-9]{40}$/
const checksum = /^[a-f0-9]{64}$/
const digest = bytes => createHash('sha256').update(bytes).digest('hex')

export async function preparePagesAssets(dist, legacySite, publishedSite, revision) {
  assert.match(revision, commit)
  const directory = join(dist, 'assets')
  const assets = new Map()
  async function include(name, bytes) {
    const hash = digest(bytes)
    if (assets.has(name)) {
      assert.equal(assets.get(name), hash, 'An immutable asset changed: ' + name)
      return
    }
    await writeFile(join(directory, name), bytes)
    assets.set(name, hash)
  }

  for (const name of await readdir(directory)) {
    if (immutable.test(name)) assets.set(name, digest(await readFile(join(directory, name))))
  }
  assert.ok(assets.size, 'The build contains no versioned viewer bundles')
  for (const name of await readdir(join(legacySite, 'assets'))) {
    if (immutable.test(name)) await include(name, await readFile(join(legacySite, 'assets', name)))
  }

  const get = path => {
    const url = new URL(path, publishedSite)
    url.searchParams.set('build', revision)
    return fetch(url, { redirect: 'error', signal: AbortSignal.timeout(30_000) })
  }
  const response = await get('viewer-assets.json')
  if (response.status === 404) {
    // The final branch deployment is the only known site that predates the index.
    const worker = await get('sw.js')
    assert.equal(worker.status, 200, 'Could not identify the branch-published site')
    assert.ok(
      (await readFile(join(legacySite, 'sw.js'))).equals(Buffer.from(await worker.arrayBuffer())),
      'Published asset index missing from an unrecognized deployment'
    )
  } else {
    assert.equal(response.status, 200, 'Could not read the published asset index')
    const previous = await response.json()
    assert.equal(previous.version, 1)
    assert.match(previous.revision, commit)
    assert.ok(previous.assets && !Array.isArray(previous.assets) && typeof previous.assets === 'object')
    const entries = Object.entries(previous.assets)
    assert.ok(entries.length, 'Published asset index is empty')
    for (let offset = 0; offset < entries.length; offset += 8) {
      await Promise.all(entries.slice(offset, offset + 8).map(async ([name, hash]) => {
        assert.match(name, immutable)
        assert.match(hash, checksum)
        if (assets.has(name)) {
          assert.equal(assets.get(name), hash, 'Published bundle hash mismatch: ' + name)
          return
        }
        const asset = await get('assets/' + name)
        assert.equal(asset.status, 200, 'Missing published bundle: ' + name)
        const bytes = Buffer.from(await asset.arrayBuffer())
        assert.equal(digest(bytes), hash, 'Published bundle hash mismatch: ' + name)
        await include(name, bytes)
      }))
    }
  }

  // The service worker's offline list was generated before these archived assets were added.
  const index = { version: 1, revision, assets: Object.fromEntries([...assets].sort(([a], [b]) => a.localeCompare(b))) }
  await writeFile(join(dist, 'viewer-assets.json'), JSON.stringify(index) + '\n')
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await preparePagesAssets(...process.argv.slice(2))
}
