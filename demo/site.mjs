import { readFileSync } from 'node:fs'
import { captureWorkflow } from './workflow.mjs'

export const assets = new Map([
  ['/style.css', 'text/css'],
  ['/demo.js', 'text/javascript'],
  ['/mark.svg', 'image/svg+xml'],
  ['/fonts/OFL.txt', 'text/plain'],
  ['/fonts/ibm-plex-sans-400-latin.woff2', 'font/woff2'],
  ['/fonts/source-serif-4-600-latin.woff2', 'font/woff2'],
  ['/fonts/jetbrains-mono-400-latin.woff2', 'font/woff2'],
])

export function createRenderer() {
  const data = JSON.stringify(captureWorkflow()).replaceAll('<', '\\u003c')
  const template = new URL('./index.html', import.meta.url)
  return () => readFileSync(template, 'utf8').replace('{{data}}', () => data)
}
