import { build } from 'esbuild'
import { copyFileSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from 'node:fs'
mkdirSync('dist', { recursive: true })
const result = await build({
  entryPoints: ['web/src/app.jsx'],
  outdir: 'dist',
  bundle: true,
  format: 'esm',
  splitting: true,
  chunkNames: 'chunk-[hash]',
  minify: true,
  metafile: true,
  loader: { '.woff2': 'file' },
  assetNames: '[name]-[hash]',
  target: 'chrome120',
  define: { 'process.env.NODE_ENV': '"production"' },
})
const assets = ['index.html', 'icon.svg', 'icon.png']
for (const name of assets) copyFileSync('web/' + name, 'dist/' + name)
const dependencies = new Set(['node_modules/yaml'])
for (const input of Object.keys(result.metafile.inputs)) {
  const m = input.match(/^(.*node_modules\/(?:@[^/]+\/)?[^/]+)/)
  if (m) dependencies.add(m[1])
}
const notices = [
  'EpochAtlas · third-party notices',
  'The Electron and Chromium licenses accompany the desktop runtime.',
]
for (const folder of [...dependencies].sort()) {
  const { name, version, license } = JSON.parse(readFileSync(folder + '/package.json'))
  const text = readdirSync(folder).find((file) => /^(licen[sc]e|copying)(\.\w+)?$/i.test(file))
  notices.push(name + ' ' + version + ' · ' + license, text ? readFileSync(folder + '/' + text, 'utf8') : '')
}
writeFileSync('dist/NOTICES.txt', notices.join('\n\n'))
export const outputs = [
  ...Object.keys(result.metafile.outputs),
  ...assets.map((name) => 'dist/' + name),
  'dist/NOTICES.txt',
]
