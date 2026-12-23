import type { Catalog, Change, Contexts, MessageContext } from './diff.js'

export interface Term {
  invariant?: boolean
  preferred?: Record<string, string>
  guidance?: string
}
export type Glossary = Record<string, Term>
export interface ReviewOptions {
  memory?: boolean
  glossary?: Glossary
}
export interface Suggestion {
  kind: 'predecessor' | 'reference'
  key: string
  source: string
  translations: Catalog
  similarity: number
}

function normalize(text: string) {
  return text.normalize('NFC').toLowerCase().replace(/\s+/gu, ' ').trim()
}

// Permit adjacent CJK text on either side, including around Latin product names.
const cjk = /[\p{sc=Han}\p{scx=Hiragana}\p{scx=Katakana}\p{sc=Hangul}]/u
const word = /[\p{L}\p{M}\p{N}_]/u
function glossaryRules(glossary: Glossary) {
  if (!glossary || typeof glossary !== 'object' || Array.isArray(glossary))
    throw new Error('Expected a glossary object')
  return Object.entries(glossary).map(([term, rule]) => {
    const valid = (s: unknown) => typeof s === 'string' && s.trim().length > 0
    if (
      !valid(term) ||
      !rule ||
      typeof rule !== 'object' ||
      Object.keys(rule).some((k) => !['preferred', 'invariant', 'guidance'].includes(k)) ||
      (!rule.invariant && !rule.preferred && !rule.guidance) ||
      (rule.invariant !== undefined && typeof rule.invariant !== 'boolean') ||
      (rule.guidance !== undefined && !valid(rule.guidance)) ||
      (rule.preferred !== undefined &&
        (rule.invariant ||
          !rule.preferred ||
          typeof rule.preferred !== 'object' ||
          Array.isArray(rule.preferred) ||
          !Object.keys(rule.preferred).length ||
          !Object.values(rule.preferred).every(valid)))
    )
      throw new Error('Invalid glossary entry: ' + term)
    const escaped = normalize(term).replace(/[.*+?^$\x7b\x7d()|[\]\\]/g, '\\$&')
    const chars = Array.from(normalize(term))
    const left = cjk.test(chars[0]!) ? '' : `(?:(?<!${word.source})|(?<=${cjk.source}))`
    const right = cjk.test(chars.at(-1)!) ? '' : `(?:(?!${word.source})|(?=${cjk.source}))`
    const pattern = new RegExp(left + escaped + right, 'u')
    return { term, rule, pattern }
  })
}

// Compare Unicode character pairs, including repeated pairs. Use the same
// score in both directions so competing matches can veto a proposed pairing.
function features(text: string) {
  const chars = Array.from(normalize(text))
  const pairs = new Map<string, number>()
  for (let i = 1; i < chars.length; i++) {
    const pair = chars[i - 1]! + chars[i]!
    pairs.set(pair, (pairs.get(pair) ?? 0) + 1)
  }
  return { pairs, size: chars.length - 1 }
}
type Features = ReturnType<typeof features>
function similarity(a: Features, b: Features) {
  if (Math.min(a.size, b.size) < 4 || 2 * Math.min(a.size, b.size) < 0.72 * (a.size + b.size))
    return 0
  let common = 0
  for (const [pair, n] of a.pairs) common += Math.min(n, b.pairs.get(pair) ?? 0)
  return (2 * common) / (a.size + b.size)
}
interface Match {
  key: string
  score: number
  second: number
}
function rank(map: Map<string, Match>, from: string, to: string, score: number) {
  const best = map.get(from)
  if (!best || score > best.score) map.set(from, { key: to, score, second: best?.score ?? 0 })
  else best.second = Math.max(best.second, score)
}
function strong(match?: Match): match is Match {
  return !!match && match.score >= 0.72 && match.score - match.second >= 0.06
}

function identity(contexts: MessageContext[] | undefined) {
  const ids = new Set(contexts?.map((c) => c.identity).filter((id) => id?.trim()))
  return ids.size > 1 ? null : ids.values().next().value
}

export function suggest(
  changes: Change[],
  source: Catalog,
  targets: Record<string, Catalog>,
  contexts?: Contexts,
) {
  const candidates = new Map<
    string,
    { value: string; features: Features; removed: boolean; identity: string | undefined }
  >()
  const changed = new Set(
    changes.filter((c) => c.status === 'changed' || c.status === 'added').map((c) => c.key),
  )
  function candidate(key: string, value: unknown, removed: boolean) {
    if (typeof value !== 'string' || changed.has(key)) return
    const id = identity(contexts && Object.hasOwn(contexts, key) ? contexts[key] : undefined)
    if (id !== null)
      candidates.set(key, { value, features: features(value), removed, identity: id })
  }
  const requests = changes.filter(
    (c) =>
      typeof c.source === 'string' &&
      c.missing.length &&
      (c.status === 'added' || c.status === 'missing'),
  )
  if (!requests.length) return
  for (const c of changes) if (c.status === 'removed') candidate(c.key, c.previous, true)
  for (const [key, value] of Object.entries(source)) candidate(key, value, false)
  const best = new Map<string, Match>(),
    reverse = new Map<string, Match>()
  function available(key: string, locale: string) {
    const catalog = targets[locale]!
    return Object.hasOwn(catalog, key) && typeof catalog[key] === 'string' && catalog[key].trim()
  }
  for (const c of requests) {
    const id = identity(c.contexts)
    if (id === null) continue
    const current = features(c.source as string)
    for (const [key, prior] of candidates) {
      if (
        id !== prior.identity ||
        key === c.key ||
        prior.value === c.source ||
        !c.missing.some((l) => available(key, l))
      )
        continue
      const score = similarity(current, prior.features)
      if (score < 0.66) continue
      rank(best, c.key, key, score)
      if (prior.removed) rank(reverse, key, c.key, score)
    }
  }
  for (const c of requests) {
    const match = best.get(c.key)
    if (!strong(match)) continue
    const prior = candidates.get(match.key)!
    const back = reverse.get(match.key)
    if (prior.removed && (!strong(back) || back.key !== c.key)) continue
    const locales = prior.removed ? Object.keys(targets) : c.missing
    c.memory = {
      kind: prior.removed ? 'predecessor' : 'reference',
      key: match.key,
      source: prior.value,
      similarity: Math.round(100 * match.score),
      translations: Object.fromEntries(
        locales.filter((l) => available(match.key, l)).map((l) => [l, targets[l]![match.key]]),
      ),
    }
  }
}

export function roles(contexts: MessageContext[] | undefined) {
  return [...new Set(contexts?.map((c) => c.role).filter((r): r is string => !!r))]
}

export function annotate(
  changes: Change[],
  targets: Record<string, Catalog>,
  options: ReviewOptions,
) {
  const rules = glossaryRules(options.glossary ?? {})
  for (const c of changes) {
    if (typeof c.source !== 'string') continue
    const text = normalize(c.source)
    const matches: Glossary = Object.create(null)
    for (const { term, rule, pattern } of rules) {
      if (!pattern.test(text)) continue
      const { preferred, ...rest } = rule
      const selected = Object.entries(preferred ?? {}).filter(([locale]) =>
        Object.hasOwn(targets, locale),
      )
      if (selected.length || rest.guidance || rest.invariant)
        matches[term] = selected.length
          ? { ...rest, preferred: Object.fromEntries(selected) }
          : rest
    }
    if (Object.keys(matches).length) c.terms = matches
    const usages = roles(c.contexts)
    if (usages.length > 1) c.roles = usages
  }
  return changes
}
