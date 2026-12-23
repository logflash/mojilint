import { createHash } from 'node:crypto'
import { existsSync, lstatSync, readFileSync, realpathSync } from 'node:fs'
import { resolve } from 'node:path'
import { isDeepStrictEqual } from 'node:util'
import { commitCatalogs, editJson, jsonObject, type Write } from './catalog-write.js'
import {
  blank,
  decodeCatalog,
  readSource,
  targetPaths,
  type Catalog,
  type CatalogFiles,
  type Change,
} from './diff.js'

export interface TranslationPatch {
  revision?: string
  remove?: string[]
  translations?: Record<string, Catalog>
}
export interface ApplyOptions {
  dryRun?: boolean
  source?: string | Catalog
  snapshot?: string
}
export interface Edit {
  key: string
  locale: string
  action: 'add' | 'update' | 'remove'
  before?: unknown
  after?: unknown
}

function revision(items: Pick<Change, 'key' | 'source' | 'translations'>[]) {
  const data = items
    .map(({ key, source, translations }) => [key, source, translations] as const)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
  return createHash('sha256').update(JSON.stringify(data)).digest('base64url')
}

/** The fingerprint covers only touched messages, never translator hints. */
export function createPatch(changes: Change[]): TranslationPatch {
  const remove: string[] = []
  const translations: Record<string, Catalog> = Object.create(null)
  const selected: Change[] = []
  for (const c of changes) {
    if (c.status === 'removed' || c.status === 'stale') {
      if (!Object.keys(c.translations).length) continue
      remove.push(c.key)
    } else {
      const missing =
        c.status === 'changed' || c.status === 'unchanged'
          ? [...new Set([...Object.keys(c.translations), ...c.missing])]
          : c.missing
      if (!missing.length) continue
      translations[c.key] = Object.fromEntries(missing.map((locale) => [locale, '']))
    }
    selected.push(c)
  }
  return { revision: revision(selected), remove, translations }
}

function record(value: unknown): value is Catalog {
  return !!value && typeof value === 'object' && !Array.isArray(value)
}
function parsePatch(input: TranslationPatch | string) {
  const patch: unknown =
    typeof input === 'string'
      ? jsonObject(readFileSync(input === '-' ? 0 : input, 'utf8'), input).value
      : input
  if (
    !record(patch) ||
    (!Object.hasOwn(patch, 'remove') && !Object.hasOwn(patch, 'translations')) ||
    Object.keys(patch).some((k) => !['remove', 'translations', 'revision'].includes(k))
  )
    throw new Error('Expected a translation patch with remove or translations')
  const { remove = [], translations = {}, revision } = patch
  if (
    !Array.isArray(remove) ||
    !remove.every((k) => typeof k === 'string') ||
    new Set(remove).size !== remove.length
  )
    throw new Error('Expected unique keys in remove')
  if (!record(translations) || (revision !== undefined && typeof revision !== 'string'))
    throw new Error('Invalid translations or revision')
  for (const [key, locales] of Object.entries(translations)) {
    if (!record(locales) || !Object.keys(locales).length || remove.includes(key))
      throw new Error('Invalid or conflicting edits for ' + key)
  }
  return {
    remove: remove as string[],
    translations: translations as Record<string, Catalog>,
    revision,
  }
}

export function applyFiles(
  files: CatalogFiles,
  root: string,
  input: TranslationPatch | string,
  options: ApplyOptions = {},
): Edit[] {
  if (input === '-' && (options.snapshot === '-' || options.source === '-'))
    throw new Error('Only one input can use stdin')
  if (options.source !== undefined && options.snapshot !== undefined)
    throw new Error('Use either source or snapshot')
  if (!!files.decode !== !!files.encode)
    throw new Error('Custom formats require both decode and encode to apply')
  const patch = parsePatch(input)
  const source =
    typeof options.source === 'object'
      ? options.source
      : readSource(files, root, { source: options.source, snapshot: options.snapshot }).source
  const paths = targetPaths(files, root)
  const seen = new Set<string>()
  for (const file of [
    resolve(root, files.source),
    options.snapshot,
    typeof options.source === 'string' ? options.source : undefined,
    typeof input === 'string' ? input : undefined,
  ]) {
    if (file && file !== '-') seen.add(existsSync(file) ? realpathSync(file) : resolve(file))
  }
  const catalogs = [...paths].map(([locale, path]) => {
    const stat = lstatSync(path)
    const real = realpathSync(path)
    if (!stat.isFile() || stat.nlink !== 1 || seen.has(path) || seen.has(real))
      throw new Error('Unsafe or duplicate catalog path: ' + path)
    seen.add(real)
    const before = readFileSync(path, 'utf8')
    const current = decodeCatalog(files, before, path)
    return { locale, path, before, mode: stat.mode, current, next: { ...current } }
  })
  const keys = [...patch.remove, ...Object.keys(patch.translations)]
  if (patch.revision !== undefined) {
    const current = keys.map((key) => ({
      key,
      source: Object.hasOwn(source, key) ? source[key] : undefined,
      translations: Object.fromEntries(
        catalogs
          .filter((c) => Object.hasOwn(c.current, key))
          .map((c) => [c.locale, c.current[key]]),
      ),
    }))
    if (revision(current) !== patch.revision)
      throw new Error('Stale patch: rerun diff and review the affected messages')
  }
  const edits: Edit[] = []
  for (const key of patch.remove) {
    if (Object.hasOwn(source, key)) throw new Error('Cannot remove a live source key: ' + key)
    let found = false
    for (const { locale, current, next } of catalogs) {
      if (!Object.hasOwn(current, key)) continue
      found = true
      edits.push({ key, locale, action: 'remove', before: current[key] })
      delete next[key]
    }
    if (!found) throw new Error('Unknown removal: ' + key)
  }
  for (const [key, values] of Object.entries(patch.translations)) {
    if (!Object.hasOwn(source, key)) throw new Error('Unknown source key: ' + key)
    for (const [locale, after] of Object.entries(values)) {
      const target = catalogs.find((c) => c.locale === locale)
      if (!target) throw new Error('Unknown locale: ' + locale)
      const exists = Object.hasOwn(target.current, key)
      const before = exists ? target.current[key] : undefined
      if (blank(after)) throw new Error('Missing translation: ' + key + ' ' + locale)
      if (files.validateTranslation) {
        try {
          files.validateTranslation(source[key], after)
        } catch (error) {
          throw new Error(key + ' ' + locale + ': ' + String(error))
        }
      } else if (typeof after !== 'string' || typeof source[key] !== 'string')
        throw new Error('Structured messages require a validator: ' + key)
      if (isDeepStrictEqual(before, after)) continue
      if (!blank(before) && !patch.revision)
        throw new Error('Existing translation requires a patch from diff: ' + key + ' ' + locale)
      Object.defineProperty(target.next, key, {
        value: after,
        enumerable: true,
        configurable: true,
        writable: true,
      })
      edits.push({
        key,
        locale,
        action: exists ? 'update' : 'add',
        ...(exists ? { before } : {}),
        after,
      })
    }
  }
  const writes: Write[] = []
  for (const { path, mode, before, current, next } of catalogs) {
    if (isDeepStrictEqual(current, next)) continue
    const after = files.encode ? files.encode(next, before, path) : editJson(before, path, next)
    if (!isDeepStrictEqual(decodeCatalog(files, after, path), next))
      throw new Error('Catalog did not round trip: ' + path)
    writes.push({ path, mode, before, after })
  }
  if (!options.dryRun) commitCatalogs(writes)
  return edits
}
