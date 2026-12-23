import { isDeepStrictEqual } from 'node:util'
import { readFileSync } from 'node:fs'
import { basename, extname, resolve } from 'node:path'
import {
  annotate,
  roles,
  suggest,
  type Glossary,
  type Suggestion,
  type ReviewOptions,
} from './review.js'

export type Catalog = Record<string, unknown>
/** Evidence for translators, never part of message identity. */
export interface MessageContext {
  role?: string
  identity?: string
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
  /** Encode updated catalogs when decode uses a custom format. */
  encode?: (catalog: Catalog, original: string, path: string) => string
  /** Throw if a proposed translation does not match its source. */
  validateTranslation?: (source: unknown, translation: unknown) => void
}
export interface Change {
  memory?: Suggestion
  terms?: Glossary
  roles?: string[]
  key: string
  status: 'added' | 'changed' | 'removed' | 'missing' | 'stale' | 'unchanged'
  contexts?: MessageContext[]
  source?: unknown
  previous?: unknown
  translations: Catalog
  missing: string[]
}

export function blank(value: unknown) {
  return value == null || (typeof value === 'string' && !value.trim())
}

/** Compare message identities, without interpreting any library's message format. */
export function diff(
  source: Catalog,
  translations: Record<string, Catalog>,
  previous?: Catalog,
  options: ReviewOptions & { contexts?: Contexts; key?: string; ambiguities?: boolean } = {},
): Change[] {
  const locales = Object.entries(translations)
  const keys = new Set([...Object.keys(source), ...Object.keys(previous ?? {})])
  for (const [, target] of locales) for (const key of Object.keys(target)) keys.add(key)
  if (options.key !== undefined && !keys.has(options.key))
    throw new Error('Unknown message key: ' + options.key)
  const changes: Change[] = []
  for (const key of [...keys].sort()) {
    if (!options.memory && options.key !== undefined && key !== options.key) continue
    const current = Object.hasOwn(source, key)
    const contexts =
      options.contexts && Object.hasOwn(options.contexts, key) ? options.contexts[key] : undefined
    if (
      options.ambiguities &&
      (!current || typeof source[key] !== 'string' || roles(contexts).length < 2)
    )
      continue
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
    else if (options.key === key || options.ambiguities) status = 'unchanged'
    else continue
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
  // Rank against the full diff so narrowing the output cannot hide a competing match.
  if (options.memory && !options.ambiguities)
    suggest(changes, source, translations, options.contexts)
  const selected =
    options.key === undefined ? changes : changes.filter((c) => c.key === options.key)
  return annotate(selected, translations, options)
}

export interface DiffOptions extends ReviewOptions {
  ambiguities?: boolean
  base?: string
  source?: string
  snapshot?: string
  key?: string
  locale?: string
}

export function decodeCatalog(files: CatalogFiles, raw: string, path: string): Catalog {
  const text = raw.replace(/^\uFEFF/, '')
  const value = files.decode ? files.decode(text, path) : JSON.parse(text)
  if (!value || typeof value !== 'object' || Array.isArray(value))
    throw new Error('Expected a catalog object in ' + path)
  return value
}
export function targetPaths(files: CatalogFiles, root: string, only?: string) {
  const targets = new Map<string, string>()
  const entries = Array.isArray(files.translations)
    ? files.translations.map((path) => [basename(path, extname(path)), path] as const)
    : Object.entries(files.translations)
  for (const [locale, path] of entries) {
    if (only && locale !== only) continue
    if (targets.has(locale)) throw new Error('Duplicate translation filename: ' + locale)
    targets.set(locale, resolve(root, path))
  }
  if (!targets.size) throw new Error('No matching translation catalogs')
  return targets
}

function load(files: CatalogFiles, path: string) {
  return decodeCatalog(files, readFileSync(path === '-' ? 0 : path, 'utf8'), path)
}

export function readSource(files: CatalogFiles, root: string, options: DiffOptions) {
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
            (entry.role === undefined || typeof entry.role === 'string') &&
            (entry.identity === undefined || typeof entry.identity === 'string') &&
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
  } else source = load(files, options.source ?? resolve(root, files.source))
  return { source, contexts }
}

export function diffFiles(files: CatalogFiles, root: string, options: DiffOptions = {}): Change[] {
  const targets = [...targetPaths(files, root, options.locale)].map(([locale, path]) => [
    locale,
    load(files, path),
  ])
  const { source, contexts } = readSource(files, root, options)
  if (options.ambiguities && !contexts)
    throw new Error('Use --snapshot with role annotations to review ambiguities')
  return diff(
    source,
    Object.fromEntries(targets),
    options.base ? load(files, options.base) : undefined,
    {
      contexts,
      memory: options.memory,
      glossary: options.glossary,
      ambiguities: options.ambiguities,
      key: options.key,
    },
  )
}
