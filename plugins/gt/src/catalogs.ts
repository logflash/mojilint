import { readFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { isMessageTree, validateMessageTree } from '@generaltranslation/icu'
import { forEachPlaceholder } from '@generaltranslation/icu/internal'
import type { PluginContext } from 'mojilint'

function read(file: string) {
  const data = JSON.parse(readFileSync(file, 'utf8'))
  if (!data || typeof data !== 'object' || Array.isArray(data))
    throw new Error('Expected JSON object in ' + file)
  return data
}

function signature(value: unknown): string {
  if (typeof value === 'string') {
    if (!value.trim()) throw new Error('empty message')
    return 'string'
  }
  if (isMessageTree(value)) {
    const fields = new Set<string>()
    forEachPlaceholder(value, ([key, kind]) => fields.add(JSON.stringify([key, kind])))
    return 'icu:' + JSON.stringify([...fields].sort())
  }
  // GT JSX uses indexed tag and variable objects. ICU uses positional tuples.
  const fields: string[] = []
  function jsx(node: unknown): void {
    if (typeof node === 'string') return
    if (Array.isArray(node)) {
      node.forEach(jsx)
      return
    }
    if (node && typeof node === 'object') {
      if ('v' in node && typeof node.v === 'string' && 'k' in node && typeof node.k === 'string') {
        fields.push(JSON.stringify([node.k, node.v]))
        return
      }
      if ('t' in node && typeof node.t === 'string') {
        fields.push(JSON.stringify([node.t, 'i' in node ? node.i : null]))
        if ('c' in node) jsx(node.c)
        return
      }
    }
    throw new Error('invalid JSX node')
  }
  if (
    (Array.isArray(value) && value.some((x) => x && typeof x === 'object' && !Array.isArray(x))) ||
    (value && typeof value === 'object' && !Array.isArray(value))
  ) {
    jsx(value)
    return 'jsx:' + JSON.stringify(fields.sort())
  }
  throw new Error(validateMessageTree(value)?.message ?? 'invalid message')
}

export function catalogFiles(root: string, config: string) {
  const path = resolve(root, config)
  const { defaultLocale, locales, files } = read(path)
  const pattern = files?.gt?.output
  if (
    typeof defaultLocale !== 'string' ||
    !defaultLocale ||
    !Array.isArray(locales) ||
    !locales.every((l) => typeof l === 'string' && l) ||
    typeof pattern !== 'string' ||
    !pattern.includes('[locale]')
  ) {
    throw new Error('Expected defaultLocale, locales and files.gt.output with [locale] in ' + path)
  }
  const filename = (locale: string) =>
    resolve(dirname(path), pattern.replaceAll('[locale]', locale))
  return {
    source: filename(defaultLocale),
    validateTranslation(source: unknown, translation: unknown) {
      if (signature(source) !== signature(translation))
        throw new Error('Message structure or placeholders do not match')
    },
    translations: Object.fromEntries(
      [...new Set<string>(locales)].filter((l) => l !== defaultLocale).map((l) => [l, filename(l)]),
    ),
  }
}

export function checkCatalogs(
  { root, report }: Pick<PluginContext, 'root' | 'report'>,
  config: string,
) {
  const { source, translations } = catalogFiles(root, config)
  const base = read(source)
  function inspect(file: string, key: string, value: unknown) {
    try {
      return signature(value)
    } catch (error) {
      report(
        file,
        'invalid-message',
        key + ' ' + (error instanceof Error ? error.message : String(error)),
      )
      return undefined
    }
  }
  const expected = new Map(
    Object.entries(base).map(([key, value]) => [key, inspect(source, key, value)]),
  )
  for (const file of Object.values(translations)) {
    const target = read(file)
    for (const [key, wanted] of expected) {
      if (!Object.hasOwn(target, key)) {
        report(file, 'missing-translation', key)
        continue
      }
      const actual = inspect(file, key, target[key])
      if (actual && wanted && actual !== wanted)
        report(file, 'message-mismatch', key + ' expected ' + wanted + ', found ' + actual)
    }
    for (const key of Object.keys(target))
      if (!expected.has(key)) report(file, 'stale-translation', key)
  }
}
