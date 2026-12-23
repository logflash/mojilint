import { isDeepStrictEqual } from 'node:util'
import { readFileSync } from 'node:fs'
import { basename, extname, resolve } from 'node:path'

export type Catalog = Record<string, unknown>
/** Evidence for translators, never part of message identity. */
export interface MessageContext {
  file: string
  line?: number
  meaning?: string
  component?: string
  attribute?: string
  heading?: string
  nearby?: string[]
  snippet?: string
}
export type Contexts = Record<string, MessageContext[]>
export interface CatalogFiles {
  source: string
  translations: string[] | Record<string, string>
  /** Convert an arbitrary file format into stable message keys. */
  decode?: (text: string, path: string) => Catalog
}
export interface Change {
  key: string
  status: 'added' | 'changed' | 'removed' | 'missing' | 'stale' | 'unchanged'
  contexts?: MessageContext[]
  source?: unknown
  previous?: unknown
  translations: Catalog
  missing: string[]
}

function blank(value: unknown) {
  return value == null || (typeof value === 'string' && !value.trim())
}

/** Compare message identities, without interpreting any library's message format. */
export function diff(
  source: Catalog,
  translations: Record<string, Catalog>,
  previous?: Catalog,
  options: { contexts?: Contexts; key?: string } = {},
): Change[] {
  const locales = Object.entries(translations)
  const keys = new Set([...Object.keys(source), ...Object.keys(previous ?? {})])
  for (const [, target] of locales) for (const key of Object.keys(target)) keys.add(key)
  if (options.key !== undefined && !keys.has(options.key))
    throw new Error('Unknown message key: ' + options.key)
  const changes: Change[] = []
  for (const key of [...keys].sort()) {
    if (options.key !== undefined && key !== options.key) continue
    const current = Object.hasOwn(source, key)
    const before = previous !== undefined && Object.hasOwn(previous, key)
    const existing = locales.filter(([, target]) => Object.hasOwn(target, key))
    const missing = current
      ? locales
          .filter(([, target]) => !Object.hasOwn(target, key) || blank(target[key]))
          .map(([locale]) => locale)
      : []
    let status: Change['status']
    if (!current) status = before ? 'removed' : 'stale'
    else if (previous && !before) status = 'added'
    else if (before && !isDeepStrictEqual(previous[key], source[key])) status = 'changed'
    else if (missing.length) status = 'missing'
    else if (options.key !== undefined) status = 'unchanged'
    else continue
    const contexts =
      options.contexts && Object.hasOwn(options.contexts, key) ? options.contexts[key] : undefined
    changes.push({
      key,
      status,
      ...(contexts?.length ? { contexts } : {}),
      ...(current ? { source: source[key] } : {}),
      ...(before ? { previous: previous[key] } : {}),
      translations: Object.fromEntries(existing.map(([locale, target]) => [locale, target[key]])),
      missing,
    })
  }
  return changes
}

export interface DiffOptions {
  base?: string
  source?: string
  snapshot?: string
  key?: string
  locale?: string
}

export function diffFiles(files: CatalogFiles, root: string, options: DiffOptions = {}): Change[] {
  function load(path: string): Catalog {
    const text = readFileSync(path === '-' ? 0 : path, 'utf8').replace(/^\uFEFF/, '')
    const value = files.decode ? files.decode(text, path) : JSON.parse(text)
    if (!value || typeof value !== 'object' || Array.isArray(value))
      throw new Error('Expected a catalog object in ' + path)
    return value
  }
  const targets = new Map<string, Catalog>()
  const entries = Array.isArray(files.translations)
    ? files.translations.map((path) => [basename(path, extname(path)), path] as const)
    : Object.entries(files.translations)
  for (const [locale, path] of entries) {
    if (options.locale && locale !== options.locale) continue
    if (targets.has(locale)) throw new Error('Duplicate translation filename: ' + locale)
    targets.set(locale, load(resolve(root, path)))
  }
  if (!targets.size) throw new Error('No matching translation catalogs')
  if (options.source && options.snapshot) throw new Error('Use either --source or --snapshot')
  if ((options.source ?? options.snapshot) === '-' && options.base === '-')
    throw new Error('Only one catalog can use stdin')
  let source: Catalog
  let contexts: Contexts | undefined
  if (options.snapshot) {
    const snapshot = JSON.parse(
      readFileSync(options.snapshot === '-' ? 0 : options.snapshot, 'utf8').replace(/^\uFEFF/, ''),
    )
    if (
      !snapshot?.messages ||
      typeof snapshot.messages !== 'object' ||
      Array.isArray(snapshot.messages) ||
      !snapshot.contexts ||
      typeof snapshot.contexts !== 'object' ||
      Array.isArray(snapshot.contexts)
    ) {
      throw new Error('Expected a snapshot with messages and contexts')
    }
    for (const [key, entries] of Object.entries(snapshot.contexts)) {
      if (
        !Array.isArray(entries) ||
        !entries.every(
          (entry) =>
            entry &&
            typeof entry.file === 'string' &&
            (entry.nearby === undefined ||
              (Array.isArray(entry.nearby) &&
                entry.nearby.every((s: unknown) => typeof s === 'string'))),
        )
      ) {
        throw new Error('Invalid context for ' + key)
      }
    }
    source = snapshot.messages
    contexts = snapshot.contexts
  } else source = load(options.source ?? resolve(root, files.source))
  return diff(source, Object.fromEntries(targets), options.base ? load(options.base) : undefined, {
    contexts,
    key: options.key,
  })
}
