import { randomUUID } from 'node:crypto'
import { readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs'
import { isDeepStrictEqual } from 'node:util'
import ts from 'typescript'
import type { Catalog } from './diff.js'

// JSON.parse checks syntax. The TypeScript tree supplies spans without
// normalizing escape sequences, indentation or unrelated structured messages.
export function jsonObject(raw: string, path: string) {
  const text = raw.replace(/^\uFEFF/, '')
  const value = JSON.parse(text)
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw new Error('Expected a JSON object in ' + path)
  const tree = ts.parseJsonText(path, text)
  function visit(node: ts.Node) {
    if (ts.isObjectLiteralExpression(node)) {
      const names = new Set<string>()
      for (const p of node.properties) {
        if (!ts.isPropertyAssignment(p) || !ts.isStringLiteral(p.name))
          throw new Error('Unsupported JSON property in ' + path)
        const key = p.name.text
        if (names.has(key)) throw new Error('Duplicate key ' + key + ' in ' + path)
        names.add(key)
      }
    }
    ts.forEachChild(node, visit)
  }
  visit(tree)
  const statement = tree.statements[0]
  if (
    !statement ||
    !ts.isExpressionStatement(statement) ||
    !ts.isObjectLiteralExpression(statement.expression)
  )
    throw new Error('Expected a JSON object in ' + path)
  return { value, text, tree, properties: statement.expression.properties }
}

export function editJson(raw: string, path: string, next: Catalog) {
  const { value, text, tree, properties } = jsonObject(raw, path)
  const entries = new Map<string, string>()
  const separators = new Map<string, string>()
  const open = text.indexOf('{') + 1
  const end = text.lastIndexOf('}')
  const first = properties[0]
  const last = properties.at(-1)
  const multi = text.slice(open, first?.getStart(tree) ?? end).includes('\n')
  const newline = text.includes('\r\n') ? '\r\n' : '\n'
  const indent = multi
    ? text
        .slice(open, first?.getStart(tree) ?? end)
        .split('\n')
        .at(-1) || '  '
    : ''
  const head = first
    ? text.slice(open, first.getStart(tree))
    : multi
      ? newline + indent
      : text.slice(open, end)
  const tail = last ? text.slice(last.end, end) : multi ? newline : head
  const join =
    first && properties[1] ? text.slice(first.end, properties[1].getStart(tree)) : ',' + head
  let colon = multi ? ': ' : ':'
  const format = (v: unknown) => JSON.stringify(v, null, indent).replaceAll('\n', newline + indent)
  for (const [i, p] of properties.entries()) {
    if (!ts.isPropertyAssignment(p) || !ts.isStringLiteral(p.name))
      throw new Error('Invalid catalog')
    const key = p.name.text
    const previous = properties[i - 1]
    if (previous) separators.set(key, text.slice(previous.end, p.getStart(tree)))
    const start = p.initializer.getStart(tree)
    colon = text.slice(p.name.end, start)
    if (!Object.hasOwn(next, key)) continue
    entries.set(
      key,
      text.slice(p.getStart(tree), start) +
        (isDeepStrictEqual(value[key], next[key]) ? text.slice(start, p.end) : format(next[key])),
    )
  }
  const original = [...entries.keys()]
  for (const [key, v] of Object.entries(next))
    if (!entries.has(key)) entries.set(key, JSON.stringify(key) + colon + format(v))
  const keys = [...entries.keys()]
  if (original.length && original.every((key, i) => !i || original[i - 1]! < key)) keys.sort()
  const body = keys.length
    ? head +
      keys.map((key, i) => (i ? (separators.get(key) ?? join) : '') + entries.get(key)).join('') +
      tail
    : multi
      ? newline
      : ''
  return raw.slice(0, raw.length - text.length) + text.slice(0, open) + body + text.slice(end)
}

export interface Write {
  path: string
  before: string
  after: string
  mode: number
}

// Prepare every replacement before swapping files. Restore earlier swaps on
// failure, without overwriting a concurrent edit.
export function commitCatalogs(writes: Write[]) {
  const staged = writes.map((w) => ({ ...w, temp: w.path + '.' + randomUUID() + '.tmp' }))
  const done: typeof staged = []
  try {
    for (const w of staged) writeFileSync(w.temp, w.after, { flag: 'wx', mode: w.mode })
    for (const w of staged) {
      if (readFileSync(w.path, 'utf8') !== w.before)
        throw new Error('Catalog changed during apply: ' + w.path)
      renameSync(w.temp, w.path)
      done.push(w)
    }
  } catch (error) {
    const errors: unknown[] = [error]
    for (const w of done.reverse()) {
      try {
        if (readFileSync(w.path, 'utf8') !== w.after)
          throw new Error('Cannot restore modified catalog: ' + w.path)
        writeFileSync(w.temp, w.before, { flag: 'wx', mode: w.mode })
        renameSync(w.temp, w.path)
      } catch (e) {
        errors.push(e)
      }
    }
    if (errors.length > 1)
      throw new AggregateError(
        errors,
        'Apply failed and rollback was incomplete: ' + errors.join(', '),
      )
    throw error
  } finally {
    for (const w of staged) rmSync(w.temp, { force: true })
  }
}
