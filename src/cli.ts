#!/usr/bin/env node
import { dirname, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { parseArgs } from 'node:util'
import { writeFileSync } from 'node:fs'
import { applyProject, check, createPatch, diffProject, type Change } from './index.js'

function describe(change: Change) {
  const prior = change.memory
  const lines = [
    prior?.kind === 'predecessor'
      ? 'modified ' + prior.key + ' → ' + change.key
      : change.status + ' ' + change.key,
  ]
  if (prior) {
    lines.push(
      '  ' +
        (prior.kind === 'predecessor' ? 'previous' : 'reference ' + prior.key) +
        ' (' +
        prior.similarity +
        '%) ' +
        JSON.stringify(prior.source),
    )
    for (const [locale, text] of Object.entries(prior.translations))
      lines.push('    ' + locale + ' ' + JSON.stringify(text))
  }
  if (change.roles) lines.push('  review shared wording: ' + change.roles.join(', '))
  for (const [term, rule] of Object.entries(change.terms ?? {})) {
    lines.push(
      '  term ' +
        JSON.stringify(term) +
        ' ' +
        [
          rule.invariant ? 'keep unchanged' : '',
          ...Object.entries(rule.preferred ?? {}).map(([l, t]) => l + ' ' + JSON.stringify(t)),
          rule.guidance,
        ]
          .filter(Boolean)
          .join(' · '),
    )
  }
  const identity = change.contexts?.find((c) => c.identity)?.identity
  if (identity) lines.push('  context ' + JSON.stringify(identity))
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
    'Usage: mojilint check [config]\n       mojilint diff [config] [--base file] [--source file | --snapshot file] [--key id] [--locale code] [--memory] [--ambiguities] [--json] [--patch file]\n       mojilint apply <patch> [config] [--source file | --snapshot file] [--dry-run] [--json]'
  if (command === '--help') {
    console.log(usage)
    return
  }
  if (command !== 'check' && command !== 'diff' && command !== 'apply') throw new Error(usage)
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
      patch: { type: 'string' },
      memory: { type: 'boolean' },
      ambiguities: { type: 'boolean' },
      'dry-run': { type: 'boolean' },
    },
  })
  const patch = command === 'apply' ? positionals.shift() : undefined
  if (
    positionals.length > 1 ||
    (command === 'check' && Object.keys(values).length) ||
    (command === 'apply' &&
      (!patch ||
        values.base ||
        values.locale ||
        values.key ||
        values.patch ||
        values.memory ||
        values.ambiguities)) ||
    (command !== 'apply' && values['dry-run']) ||
    (values.patch && (values.locale || values.ambiguities))
  )
    throw new Error(usage)
  const path = resolve(positionals[0] ?? 'mojilint.json')
  const input = /\.[cm]?[jt]s$/.test(path) ? (await import(pathToFileURL(path).href)).default : path
  if (!input) throw new Error('Expected a default export from ' + path)
  if (patch) {
    const dryRun = values['dry-run']
    const edits = applyProject(
      patch,
      input,
      { source: values.source, snapshot: values.snapshot, dryRun },
      dirname(path),
    )
    if (values.json) console.log(JSON.stringify(edits, null, 2))
    else {
      for (const e of edits)
        console.log(
          [
            e.action,
            e.locale,
            e.key,
            ...('before' in e ? [JSON.stringify(e.before)] : []),
            ...('after' in e ? [JSON.stringify(e.after)] : []),
          ].join(' '),
        )
      const count = edits.length + (edits.length === 1 ? ' edit' : ' edits')
      console.log(dryRun ? 'Dry run, ' + count + '. No files written.' : 'Applied ' + count + '.')
    }
    return
  }
  if (command === 'diff') {
    const changes = diffProject(input, values, dirname(path))
    if (values.patch) {
      const template = JSON.stringify(createPatch(changes), null, 2)
      if (values.patch === '-') {
        console.log(template)
        return
      }
      writeFileSync(values.patch, template + '\n', { flag: 'wx' })
    }
    const grouped = new Set(
      changes.flatMap((c) => (c.memory?.kind === 'predecessor' ? [c.memory.key] : [])),
    )
    console.log(
      values.json
        ? JSON.stringify(changes, null, 2)
        : changes
            .filter((c) => !grouped.has(c.key))
            .map((c) =>
              values.ambiguities
                ? c.key + ' ' + JSON.stringify(c.source) + ' · ' + c.roles?.join(', ')
                : describe(c),
            )
            .join('\n') || (values.ambiguities ? 'No shared roles.' : 'No translation changes.'),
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
