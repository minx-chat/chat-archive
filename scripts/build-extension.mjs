import { build, normalizePath } from 'vite'
import { zipSync } from 'fflate'
import { copyFile, mkdir, readFile, readdir, writeFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { join } from 'node:path'
import { chromeStoreVersion } from './chrome-store-version.mjs'

const project = fileURLToPath(new URL('../', import.meta.url))
const source = join(project, 'extension')
const unpacked = join(project, 'dist-extension')
const site = join(project, 'dist')
const brand = join(project, 'public', 'brand')
const manifest = JSON.parse(await readFile(join(source, 'manifest.json'), 'utf8'))
manifest.version = chromeStoreVersion(project, { release: process.env.CWS_RELEASE_BUILD === '1' })
const pages = (await readdir(source)).filter(name => name.endsWith('.html'))
const inputs = Object.fromEntries(pages.map(name => [name.slice(0, -5), join(source, name)]))
if (manifest.background?.service_worker) {
  const worker = manifest.background.service_worker
  inputs[worker.replace(/\.js$/, '')] = join(source, worker)
}
await build({
  configFile: false,
  root: source,
  base: './',
  publicDir: false,
  envFile: false,
  resolve: { alias: {
    '/brand': normalizePath(brand),
    // Load the packaged worker directly under the extension's worker-src 'self' policy.
    './source-worker?worker&inline': './source-worker?worker',
  } },
  // Vite retains checkout line endings around its injected HTML tags.
  plugins: [{
    name: 'extension-html-line-endings',
    transformIndexHtml: { order: 'pre', handler: html => html.replace(/\r\n/g, '\n') },
  }],
  build: {
    target: 'chrome120',
    assetsInlineLimit: 0,
    outDir: unpacked,
    emptyOutDir: true,
    rollupOptions: { input: inputs, output: { entryFileNames: '[name].js' } },
  },
})

await mkdir(join(unpacked, 'icons'), { recursive: true })
for (const size of [16, 32, 48, 128]) {
  const icon = 'minx-' + size + '.png'
  await copyFile(join(source, 'icons', icon), join(unpacked, 'icons', icon))
}
await mkdir(join(unpacked, 'brand'), { recursive: true })
for (const file of ['logo.svg', 'hero.webp', 'DM-Sans-OFL.txt', 'Bodoni-Moda-OFL.txt']) {
  await copyFile(join(brand, file), join(unpacked, 'brand', file))
}
await writeFile(join(unpacked, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n')
await copyFile(join(project, 'LICENSE'), join(unpacked, 'LICENSE.txt'))
await copyFile(join(brand, 'runtime-licenses.txt'), join(unpacked, 'runtime-licenses.txt'))
await writeFile(join(unpacked, 'brand.txt'), 'The Minx name and kitty mark are Minx brand assets. Minx reserves its rights in those assets.\n')

const entries = {}
async function collect(directory, prefix = '') {
  for (const item of (await readdir(directory, { withFileTypes: true })).sort((a, b) => a.name.localeCompare(b.name, 'en'))) {
    if (item.isDirectory()) await collect(join(directory, item.name), prefix + item.name + '/')
    else if (item.isFile()) entries[prefix + item.name] = await readFile(join(directory, item.name))
    else throw new Error('Unexpected file in extension output.')
  }
}
await collect(unpacked)
await mkdir(site, { recursive: true })
const zip = zipSync(entries, { level: 6, mtime: new Date(2000, 0, 1) })
await writeFile(join(site, 'candy-chat-saver.zip'), zip)
console.log('Built the unpacked extension and dist/candy-chat-saver.zip (' + zip.length.toLocaleString() + ' bytes).')
