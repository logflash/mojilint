import { copyFileSync, mkdirSync, writeFileSync } from 'node:fs'
import { assets, createRenderer } from './site.mjs'

const output = new URL('../demo-dist/', import.meta.url)
const render = createRenderer()
mkdirSync(new URL('fonts/', output), { recursive: true })
for (const path of assets.keys()) {
  copyFileSync(new URL('.' + path, import.meta.url), new URL('.' + path, output))
}
writeFileSync(new URL('index.html', output), render())
