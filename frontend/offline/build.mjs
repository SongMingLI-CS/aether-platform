// Package a separate /offline/ entry. Do not put a worker in Electron or the root SPA.
import { createHash } from 'node:crypto'
import { readFile, writeFile, readdir } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import { join } from 'node:path'

const out = fileURLToPath(new URL('../dist-offline/offline/', import.meta.url))
const source = file => readFile(new URL(file, import.meta.url), 'utf8')
const sha = buffer => createHash('sha256').update(buffer).digest('hex')
const assets = (await readdir(join(out, 'assets'))).sort()
if (!assets.some(v => v.startsWith('GraphView-')) ||
    !assets.every(v => /^(?:index|GraphView)-[\w-]+\.(?:js|css)$/.test(v))) {
  throw new Error('Review the new frontend assets before caching them for offline use')
}

// Keep the offline entry compatible with script-src 'self' and reuse the
// ordinary app's early theme initialization without a second settings reader.
const app = await readFile(join(out, 'index.html'), 'utf8')
const early = [...app.matchAll(/<script>([\s\S]*?)<\/script>/g)]
if (early.length !== 1 || !early[0][1].includes('aether.settings.v1')) {
  throw new Error('Review changes to the app bootstrap before packaging')
}
await writeFile(join(out, 'theme.js'), early[0][1].trim() + '\n')
await writeFile(join(out, 'app.html'), app.replace(early[0][0], '<script src="./theme.js"></script>'))
for (const file of ['index.html', 'setup.js']) await writeFile(join(out, file), await source(file))
const manifest = {}
for (const file of ['index.html', 'setup.js', 'theme.js', 'app.html', ...assets.map(v => 'assets/' + v)]) {
  manifest[file] = sha(await readFile(join(out, file)))
}
const worker = await source('worker.js')
const entries = JSON.stringify(manifest)
const version = sha(entries + worker)
await writeFile(join(out, 'sw.js'), 'const manifest = ' + entries +
  '\nconst version = "' + version + '"\n' + worker)
console.log('Built offline entry', version, Object.keys(manifest).length, 'static files')
