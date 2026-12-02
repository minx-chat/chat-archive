import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import test from 'node:test'
import { unzipSync } from 'fflate'
import { chromeStoreVersion, formatChromeVersion } from '../../scripts/chrome-store-version.mjs'

const manifestPath = 'extension/manifest.json'

function repository(t) {
  const dir = mkdtempSync(join(tmpdir(), 'chrome-version-test-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  const git = (...args) => execFileSync('git', args, { cwd: dir, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim()
  const write = (path, content) => {
    mkdirSync(dirname(join(dir, path)), { recursive: true })
    writeFileSync(join(dir, path), content)
  }
  const manifest = (version, extra = {}) => write(manifestPath, JSON.stringify({ manifest_version: 3, version, ...extra }))
  const commit = (message) => {
    git('add', '.')
    git('-c', 'commit.gpgsign=false', 'commit', '-qm', message)
  }
  git('init', '-q', '-b', 'main')
  git('config', 'user.name', 'Version Test')
  git('config', 'user.email', 'test@example.invalid')
  return { dir, git, write, manifest, commit, version: () => chromeStoreVersion(dir, { release: true }) }
}

test('counts first-parent package revisions within the current semantic base', (t) => {
  const repo = repository(t)
  repo.write('README.md', 'Before extension')
  repo.commit('Initial history')
  repo.manifest('0.2.0')
  repo.commit('First extension')
  repo.manifest('0.3.0')
  assert.equal(repo.version(), '0.3.0', 'pending base bump can be built locally')
  repo.commit('New release base')
  assert.equal(repo.version(), '0.3.0')
  for (const path of ['public/candy-chat-saver/index.html', 'public/candy-chat-saver/install.css', 'src/main.tsx', 'store/screenshots/example.png', 'docs/release.md', 'extension/photo.test.ts', 'extension/nested/test-helper.spec.js', 'src/archive/portable.test.ts', 'tests/release/check.mjs']) repo.write(path, 'test')
  repo.commit('Landing, screenshots, docs and tests')
  assert.equal(repo.version(), '0.3.0')
  repo.manifest('0.3.0', { minimum_chrome_version: '139' })
  repo.commit('New minimum browser')
  assert.equal(repo.version(), '0.3.0.1')
  repo.write(manifestPath, '{\n  "version": "0.3.0",\n  "manifest_version": 3,\n  "minimum_chrome_version": "139"\n}\n')
  repo.commit('Reformat manifest')
  assert.equal(repo.version(), '0.3.0.2')
  const inputs = [
    'extension/popup.js', 'src/archive/portable.ts', 'src/App.tsx', 'src/sources/source-worker.ts', 'src/styles.css',
    'public/brand/logo.svg', 'public/brand/hero.webp', 'public/brand/dm-sans.woff2', 'public/brand/bodoni-moda-italic.woff2',
    'public/brand/runtime-licenses.txt', 'LICENSE', 'package.json', 'package-lock.json', 'tsconfig.json',
    'scripts/build-extension.mjs', 'scripts/chrome-store-version.mjs',
  ]
  for (const [index, path] of inputs.entries()) {
    repo.write(path, 'changed')
    repo.commit('Update ' + path)
    assert.equal(repo.version(), '0.3.0.' + (index + 3))
  }
  assert.equal(repo.version(), chromeStoreVersion(repo.dir), 'the regular build agrees with the release build')
  repo.manifest('1.2.3')
  repo.write('extension/popup.js', 'same commit as base')
  repo.commit('New release')
  assert.equal(repo.version(), '1.2.3')
})

test('merge takes one number for the net package change and none for a docs-only merge', (t) => {
  const repo = repository(t)
  repo.manifest('0.3.0')
  repo.commit('Start')
  repo.git('checkout', '-qb', 'feature')
  for (const contents of ['a', 'b', 'c']) {
    repo.write('extension/popup.js', contents)
    repo.commit(contents)
  }
  repo.git('checkout', '-q', 'main')
  repo.git('merge', '--no-ff', '-qm', 'Merge feature', 'feature')
  assert.equal(repo.version(), '0.3.0.1')
  repo.git('checkout', '-qb', 'docs')
  repo.write('README.md', 'docs')
  repo.commit('Documentation')
  repo.git('checkout', '-q', 'main')
  repo.git('merge', '--no-ff', '-qm', 'Merge docs', 'docs')
  assert.equal(repo.version(), '0.3.0.1')
  repo.git('checkout', '-qb', 'release')
  repo.manifest('0.4.0')
  repo.commit('Introduce new base on branch')
  repo.write('extension/popup.js', 'v4')
  repo.commit('Adjust new release before merge')
  repo.git('checkout', '-q', 'main')
  repo.git('merge', '--no-ff', '-qm', 'Merge release', 'release')
  assert.equal(repo.version(), '0.4.0')
})

test('shallow checkouts fail the release instead of repeating a previous number', (t) => {
  const repo = repository(t)
  repo.manifest('0.3.0')
  repo.commit('Base')
  repo.write('extension/popup.js', 'new')
  repo.commit('First revision')
  const clone = join(repo.dir, 'clone')
  repo.git('clone', '--quiet', '--depth=1', pathToFileURL(repo.dir).href, clone)
  assert.throws(() => chromeStoreVersion(clone, { release: true }), /full Git history/i)
  assert.equal(chromeStoreVersion(clone), '0.3.0')
})

test('rejects both pending and committed bases that go backwards or repeat earlier releases', (t) => {
  const repo = repository(t)
  repo.manifest('0.2.0')
  repo.commit('First base')
  repo.manifest('0.3.0')
  repo.commit('Second base')
  repo.manifest('0.2.0')
  assert.throws(repo.version, /greater than.*0\.3\.0/)
  repo.commit('Reused previous base')
  assert.throws(repo.version, /greater than.*0\.3\.0/)
  repo.manifest('0.2.1')
  assert.throws(repo.version, /greater than.*0\.3\.0/)
  repo.manifest('0.4.0')
  assert.equal(repo.version(), '0.4.0')
  repo.commit('Move past both earlier releases')
  repo.git('rm', '-q', manifestPath)
  repo.commit('Remove extension')
  repo.manifest('0.4.0')
  assert.throws(repo.version, /greater than.*0\.4\.0/)
  repo.manifest('0.10.0')
  assert.equal(repo.version(), '0.10.0', 'compare components numerically')
})

test('enforces the Chrome numeric limits and the tracked three-part base', () => {
  assert.equal(formatChromeVersion('65535.0.65535', 65535), '65535.0.65535.65535')
  assert.equal(formatChromeVersion('0.3.0', 0), '0.3.0')
  for (const base of ['0.0.0', '0.03.0', '65536.0.0', '0.3', '0.3.0.1', '-1.3.0', '1.2.x']) assert.throws(() => formatChromeVersion(base, 1))
  for (const revision of [65536, -1, 1.5, NaN]) assert.throws(() => formatChromeVersion('0.3.0', revision))
})

test('the tested ZIP is reproducible across checkout line endings and timezones', (t) => {
  const repo = repository(t)
  const project = fileURLToPath(new URL('../../', import.meta.url))
  for (const path of ['extension', 'src', 'scripts/build-extension.mjs', 'scripts/chrome-store-version.mjs', 'public/brand', 'package.json', 'tsconfig.json', 'LICENSE', '.gitignore']) {
    mkdirSync(dirname(join(repo.dir, path)), { recursive: true })
    cpSync(join(project, path), join(repo.dir, path), { recursive: true })
  }
  repo.commit('Extension release')
  const base = JSON.parse(readFileSync(join(repo.dir, manifestPath), 'utf8')).version
  repo.write('extension/popup.css', 'body { margin: 1rem; }\n')
  repo.commit('Next extension revision')
  symlinkSync(join(project, 'node_modules'), join(repo.dir, 'node_modules'), process.platform === 'win32' ? 'junction' : 'dir')
  const version = execFileSync(process.execPath, ['scripts/chrome-store-version.mjs', '--version'], { cwd: repo.dir, encoding: 'utf8' }).trim()
  assert.equal(version, base + '.1')
  const html = readFileSync(join(repo.dir, 'extension/popup.html'), 'utf8')
  const builds = []
  for (const [eol, zone] of [['\n', 'America/Chicago'], ['\r\n', 'Pacific/Auckland']]) {
    repo.write('extension/popup.html', html.replace(/\r?\n/g, eol))
    execFileSync(process.execPath, ['scripts/build-extension.mjs'], {
      cwd: repo.dir,
      env: { ...process.env, CWS_RELEASE_BUILD: '1', TZ: zone, VITE_MINX_IMPORT_LIVE: 'true' },
    })
    const zip = readFileSync(join(repo.dir, 'dist/candy-chat-saver.zip'))
    const files = unzipSync(zip)
    const packed = Buffer.from(files['manifest.json'])
    assert.deepEqual(packed, readFileSync(join(repo.dir, 'dist-extension/manifest.json')))
    assert.equal(JSON.parse(packed).version, version)
    for (const asset of ['brand/logo.svg', 'brand/hero.webp', 'brand/DM-Sans-OFL.txt', 'brand/Bodoni-Moda-OFL.txt']) {
      assert.ok(files[asset], asset + ' is bundled locally')
      assert.ok(Buffer.from(files[asset]).equals(readFileSync(join(repo.dir, 'public', asset))), asset + ' matches the checked-in copy')
    }
    const builtAssetNames = Object.keys(files)
    assert.ok(builtAssetNames.some(name => /^assets\/dm-sans-[^/]+\.woff2$/.test(name)))
    assert.ok(builtAssetNames.some(name => /^assets\/bodoni-moda-italic-[^/]+\.woff2$/.test(name)))
    builds.push(zip)
  }
  assert.deepEqual(builds[0], builds[1])
})
