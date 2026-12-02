import { execFileSync } from 'node:child_process'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'

const manifestPath = 'extension/manifest.json'
const project = fileURLToPath(new URL('../', import.meta.url))

// Keep this list aligned with the files bundled or copied by build-extension.mjs.
const packageInputs = [
  'extension', 'src',
  'scripts/build-extension.mjs', 'scripts/chrome-store-version.mjs',
  'public/brand/logo.svg', 'public/brand/hero.webp', 'public/brand/dm-sans.woff2', 'public/brand/bodoni-moda-italic.woff2',
  'public/brand/DM-Sans-OFL.txt', 'public/brand/Bodoni-Moda-OFL.txt',
  'public/brand/runtime-licenses.txt', 'LICENSE', 'package.json', 'package-lock.json', 'tsconfig.json',
  ':(exclude)src/main.tsx',
  ':(exclude,glob)**/*.test.*', ':(exclude,glob)**/*.spec.*', ':(exclude,glob)**/*.md',
  ':(exclude,glob)**/tests/**', ':(exclude,glob)**/__tests__/**',
  ':(exclude,glob)**/fixtures/**', ':(exclude,glob)**/docs/**',
]

export function formatChromeVersion(base, revision) {
  const parts = typeof base === 'string' ? base.split('.') : []
  if (parts.length !== 3 || parts.some(part => !/^(0|[1-9][0-9]{0,4})$/.test(part) || Number(part) > 65535) || base === '0.0.0') {
    throw new Error('The extension manifest must have a nonzero three-part Chrome version with components from 0 to 65535 and no leading zeros.')
  }
  if (!Number.isInteger(revision) || revision < 0 || revision > 65535) {
    throw new Error('The extension revision must be from 0 to 65535. Increase the three-part manifest version for another release.')
  }
  return revision === 0 ? base : `${base}.${revision}`
}

function git(directory, ...args) {
  return execFileSync('git', args, { cwd: directory, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trimEnd()
}

function baseNumber(version) {
  // Three 16-bit components fit exactly in a JavaScript number.
  return version.split('.').reduce((total, part) => total * 65536 + Number(part), 0)
}

export function chromeStoreVersion(directory = project, { release = false } = {}) {
  const base = JSON.parse(readFileSync(join(directory, manifestPath), 'utf8')).version
  formatChromeVersion(base, 0)

  let checkout
  try {
    checkout = git(directory, 'rev-parse', '--show-prefix', '--is-shallow-repository', '--verify', 'HEAD').split(/\r?\n/)
  } catch {
    // Source distributions can be built locally without Git metadata.
  }
  if (checkout?.[0] !== '' || checkout[1] !== 'false' || !checkout[2]) {
    if (release) throw new Error('Computing the Chrome Web Store version requires full Git history for this project. Use fetch-depth: 0.')
    return base
  }
  const head = checkout[2]
  const changes = git(directory, 'rev-list', '--first-parent', head, '--', manifestPath)
  let introduction
  let inCurrentBase = true
  for (const commit of changes.split(/\r?\n/).filter(Boolean)) {
    // A manifest can be deleted and later reintroduced in the same repository.
    if (!git(directory, 'ls-tree', commit, '--', manifestPath)) {
      inCurrentBase = false
      continue
    }
    const historical = JSON.parse(git(directory, 'show', `${commit}:${manifestPath}`)).version
    if (inCurrentBase && historical === base) {
      introduction = commit
      continue
    }
    inCurrentBase = false
    formatChromeVersion(historical, 0)
    if (baseNumber(base) <= baseNumber(historical)) {
      throw new Error(`The extension base ${base} must be greater than previous release base ${historical}.`)
    }
  }

  // A new base in the working tree is ready to build before its first commit.
  if (!introduction) return base
  const count = git(directory, 'rev-list', '--count', '--first-parent', `${introduction}..${head}`, '--', ...packageInputs)
  return formatChromeVersion(base, Number(count))
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    if (process.argv.length !== 3 || process.argv[2] !== '--version') throw new Error('Usage: node scripts/chrome-store-version.mjs --version')
    console.log(chromeStoreVersion(project, { release: true }))
  } catch (error) {
    console.error(error.message)
    process.exitCode = 1
  }
}
