#!/usr/bin/env node
import { dirname, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { parseArgs } from 'node:util'
import { check, diffProject, type Change } from './index.js'

function describe(change: Change) {
  const lines = [change.status + ' ' + change.key]
  for (const context of change.contexts ?? []) {
    const location = context.file + (context.line ? ':' + context.line : '')
    const role = [context.component, context.attribute].filter(Boolean).join(' > ')
    lines.push('  ' + [location, role].filter(Boolean).join('  '))
    if (context.meaning) lines.push('    meaning ' + JSON.stringify(context.meaning))
    if (context.heading) lines.push('    heading ' + JSON.stringify(context.heading))
    for (const text of context.nearby ?? []) lines.push('    nearby ' + JSON.stringify(text))
    if (context.snippet) lines.push('    code ' + JSON.stringify(context.snippet))
  }
  if ('previous' in change && change.status !== 'unchanged' && change.status !== 'missing')
    lines.push('  previous ' + JSON.stringify(change.previous))
  if ('source' in change) lines.push('  source ' + JSON.stringify(change.source))
  for (const [locale, value] of Object.entries(change.translations))
    lines.push('  ' + locale + ' ' + JSON.stringify(value))
  if (change.missing.length) lines.push('  missing ' + change.missing.join(', '))
  return lines.join('\n')
}

async function main() {
  const [command, ...args] = process.argv.slice(2)
  const usage =
    'Usage: mojilint check [config]\n       mojilint diff [config] [--base file] [--source file | --snapshot file] [--key id] [--locale code] [--json]'
  if (command === '--help') {
    console.log(usage)
    return
  }
  if (command !== 'check' && command !== 'diff') throw new Error(usage)
  const { values, positionals } = parseArgs({
    args,
    allowPositionals: true,
    options: {
      base: { type: 'string' },
      source: { type: 'string' },
      snapshot: { type: 'string' },
      key: { type: 'string' },
      locale: { type: 'string' },
      json: { type: 'boolean' },
    },
  })
  if (positionals.length > 1 || (command === 'check' && Object.keys(values).length))
    throw new Error(usage)
  const path = resolve(positionals[0] ?? 'mojilint.json')
  const input = /\.[cm]?[jt]s$/.test(path) ? (await import(pathToFileURL(path).href)).default : path
  if (!input) throw new Error('Expected a default export from ' + path)
  if (command === 'diff') {
    const changes = diffProject(input, values, dirname(path))
    console.log(
      values.json
        ? JSON.stringify(changes, null, 2)
        : changes.map(describe).join('\n') || 'No translation changes.',
    )
    return
  }
  const issues = check(input, dirname(path))
  for (const issue of issues)
    console.error(`${issue.file}:${issue.line}:${issue.column} [${issue.rule}] ${issue.message}`)
  if (issues.length) process.exitCode = 1
  else console.log('Mojilint found no unclassified text.')
}
main().catch((error) => {
  console.error(error instanceof Error ? error.message : String(error))
  process.exitCode = 2
})
