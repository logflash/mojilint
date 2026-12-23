import { readFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { assets, createRenderer } from './site.mjs'

const html = createRenderer()
const host = process.env.DEMO_HOST || 'localhost'

createServer((req, res) => {
  const path = req.url.split('?')[0]
  res.setHeader('X-Robots-Tag', 'noindex, nofollow')
  res.setHeader('Cache-Control', 'no-store')
  const type = assets.get(path)
  if (type) {
    const file = new URL('.' + path, import.meta.url)
    return readFileSyncSafe(file, type, res)
  }
  if (['/en', '/es', '/ja'].includes(path)) return res.writeHead(302, { Location: '/' }).end()
  if (path !== '/') return res.writeHead(404).end()
  res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' }).end(html())
}).listen(4243, host, () => console.log('Mojilint at http://' + host + ':4243/'))

function readFileSyncSafe(file, type, res) {
  try {
    const asset = readFileSync(file)
    res.writeHead(200, { 'Content-Type': type }).end(asset)
  } catch {
    res.writeHead(404).end()
  }
}
