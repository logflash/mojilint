import { readFileSync } from 'node:fs'
import { dirname, relative, resolve } from 'node:path'
import ts from 'typescript'
import { analyze } from './analyze.js'
import { typedVisitor, type TypedPolicy } from './typed.js'
export type { TypedPolicy } from './typed.js'
export { collectMdx, type MdxNode, type MdxPolicy } from './mdx.js'
export { catalogCharacters, missingCharacters } from './characters.js'
import type { Plugin } from './plugin.js'
import type { ReviewOptions } from './review.js'
export type { ReviewOptions, Term, Glossary, Suggestion } from './review.js'
import { diffFiles, type DiffOptions } from './diff.js'
import { applyFiles, type ApplyOptions, type TranslationPatch } from './apply.js'
export {
  createPatch,
  applyFiles,
  type ApplyOptions,
  type TranslationPatch,
  type Edit,
} from './apply.js'
export {
  diff,
  diffFiles,
  type Catalog,
  type CatalogFiles,
  type Contexts,
  type MessageContext,
  type Change,
  type DiffOptions,
} from './diff.js'
export type { Plugin, PluginContext, Hooks } from './plugin.js'

export interface Config {
  review?: ReviewOptions
  typed?: TypedPolicy
  extraFiles?: string[]
  exclude?: string[]
  plugins?: Plugin[]
  project?: string
  translators?: string[]
  invariants?: string[]
  dynamic?: string[]
  attributes?: string[]
  catalogs?: { source: string; translations: string[] }
}

export interface Finding {
  file: string
  line: number
  column: number
  rule: 'literal' | 'unclassified' | 'unsafe-cast' | 'missing-translation' | `${string}/${string}`
  message: string
}

function readObject(path: string): Record<string, unknown> {
  const value = JSON.parse(readFileSync(path, 'utf8'))
  if (!value || Array.isArray(value) || typeof value !== 'object') {
    throw new Error(path + ' must contain a JSON object')
  }
  return value
}

function strings(value: unknown, key: string): asserts value is string[] {
  if (!Array.isArray(value) || !value.every((x) => typeof x === 'string' && x.trim())) {
    throw new Error(key + ' must be an array of nonempty strings')
  }
}

export function defineConfig(config: Config): Config {
  return config
}

function validate(data: Config) {
  if (!data || typeof data !== 'object' || Array.isArray(data))
    throw new Error('Expected a configuration object')
  for (const [key, value] of Object.entries(data)) {
    if (key === 'review') {
      if (
        !value ||
        typeof value !== 'object' ||
        Array.isArray(value) ||
        Object.keys(value).some((k) => !['glossary', 'memory'].includes(k)) ||
        (value.memory !== undefined && typeof value.memory !== 'boolean')
      )
        throw new Error('Expected review.memory or review.glossary')
    } else if (key === 'plugins') {
      if (!Array.isArray(value)) throw new Error('Expected a list of plugins')
    } else if (key === 'typed') {
      if (
        !value ||
        typeof value !== 'object' ||
        !value.module ||
        !value.display ||
        !value.source ||
        !value.origins
      )
        throw new Error('Expected typed.module, display, source and origins')
      for (const [name, paths] of Object.entries(value.origins))
        strings(paths, 'typed.origins.' + name)
      if (!Object.hasOwn(value.origins, value.source))
        throw new Error('Missing source type in typed.origins')
      for (const field of [
        'textMaps',
        'css',
        'scriptFiles',
        'metadataFields',
        'metadataExclusions',
      ] as const)
        if (value[field] !== undefined) strings(value[field], 'typed.' + field)
      for (const [component, props] of Object.entries(value.sourceProps ?? {}))
        strings(props, 'typed.sourceProps.' + component)
      if (data.translators || data.invariants || data.dynamic)
        throw new Error('Use branded return types instead of function lists with typed mode')
    } else if (key === 'project') {
      if (typeof value !== 'string' || !value) throw new Error('Expected a tsconfig path')
    } else if (key === 'catalogs') {
      if (
        !value ||
        typeof value !== 'object' ||
        !('source' in value) ||
        typeof value.source !== 'string' ||
        !('translations' in value)
      ) {
        throw new Error('Expected catalogs.source and catalogs.translations')
      }
      strings(value.translations, 'catalogs.translations')
      if (!value.translations.length) throw new Error('No translation files configured')
    } else if (
      ['translators', 'invariants', 'dynamic', 'attributes', 'extraFiles', 'exclude'].includes(key)
    ) {
      strings(value, key)
    } else throw new Error('Unknown option: ' + key)
  }
  return data
}

function checkCatalogs(root: string, catalogs: NonNullable<Config['catalogs']>): Finding[] {
  const source = readObject(resolve(root, catalogs.source))
  const findings: Finding[] = []
  for (const path of catalogs.translations) {
    const translations = readObject(resolve(root, path))
    for (const key of Object.keys(source)) {
      const value = translations[key]
      if (!Object.hasOwn(translations, key) || typeof value !== 'string' || !value.trim()) {
        findings.push({
          file: path,
          line: 1,
          column: 1,
          rule: 'missing-translation',
          message: 'Missing translation for ' + key,
        })
      }
    }
  }
  return findings
}

function settings(input: string | Config, cwd: string) {
  const root = typeof input === 'string' ? dirname(resolve(cwd, input)) : resolve(cwd)
  const config = validate(typeof input === 'string' ? readObject(resolve(cwd, input)) : input)
  const names = new Set<string>()
  for (const plugin of config.plugins ?? []) {
    if (!plugin?.name || typeof plugin.setup !== 'function')
      throw new Error('Invalid plugin. Use an executable configuration for plugins.')
    if (names.has(plugin.name)) throw new Error('Duplicate plugin: ' + plugin.name)
    names.add(plugin.name)
  }
  return { root, config }
}

function catalogs(input: string | Config, cwd: string) {
  const { root, config } = settings(input, cwd)
  const providers = [
    config.catalogs,
    ...(config.plugins ?? []).map((p) => p.catalogs?.(root)),
  ].filter((p) => p !== undefined)
  if (providers.length !== 1 || !providers[0])
    throw new Error('Expected exactly one catalog provider')
  return { root, files: providers[0], review: config.review }
}

export function diffProject(
  input: string | Config = 'mojilint.json',
  options: DiffOptions = {},
  cwd = process.cwd(),
) {
  const { root, files, review } = catalogs(input, cwd)
  return diffFiles(files, root, { ...review, ...options })
}

export function applyProject(
  patch: TranslationPatch | string,
  input: string | Config = 'mojilint.json',
  options: ApplyOptions = {},
  cwd = process.cwd(),
) {
  const { root, files } = catalogs(input, cwd)
  return applyFiles(files, root, patch, options)
}

export function check(input: string | Config = 'mojilint.json', cwd = process.cwd()): Finding[] {
  const { root, config } = settings(input, cwd)
  const project = resolve(root, config.project ?? 'tsconfig.json')
  const fail = (diagnostic: ts.Diagnostic): never => {
    throw new Error(ts.flattenDiagnosticMessageText(diagnostic.messageText, '\n'))
  }
  const parsed = ts.getParsedCommandLineOfConfigFile(
    project,
    { noEmit: true, ...(config.extraFiles?.length ? { allowJs: true } : {}) },
    {
      ...ts.sys,
      onUnRecoverableConfigFileDiagnostic: fail,
    },
  )
  if (!parsed) throw new Error('Could not read ' + project)
  if (parsed.errors[0]) fail(parsed.errors[0])
  const files = new Set(parsed.fileNames)
  for (const file of config.extraFiles ?? []) files.add(resolve(root, file))
  const program = ts.createProgram([...files], parsed.options)
  const excluded = (config.exclude ?? []).map((path) => resolve(root, path).replaceAll('\\', '/'))
  const syntax = program.getSyntacticDiagnostics()[0]
  if (syntax) fail(syntax)
  const findings = config.catalogs ? checkCatalogs(root, config.catalogs) : []
  const checker = program.getTypeChecker()
  function report(location: ts.Node | string, rule: Finding['rule'], message: string) {
    if (typeof location === 'string') {
      findings.push({
        file: relative(root, resolve(root, location)).replaceAll('\\', '/'),
        line: 1,
        column: 1,
        rule,
        message,
      })
      return
    }
    const file = location.getSourceFile()
    const { line, character } = file.getLineAndCharacterOfPosition(location.getStart(file))
    findings.push({
      file: relative(root, file.fileName).replaceAll('\\', '/'),
      line: line + 1,
      column: character + 1,
      rule,
      message,
    })
  }
  const hooks = (config.plugins ?? []).map((plugin) => {
    return plugin.setup({
      root,
      program,
      checker,
      ts,
      report: (location, rule, message) => report(location, `${plugin.name}/${rule}`, message),
    })
  })
  const trusted = new Set<ts.Symbol>()
  for (const ref of [
    ...(config.translators ?? []),
    ...(config.invariants ?? []),
    ...(config.dynamic ?? []),
  ]) {
    const [path, name] = ref.split('#')
    const file = path && program.getSourceFile(resolve(root, path))
    const mod = file && checker.getSymbolAtLocation(file)
    const symbol = mod && checker.getExportsOfModule(mod).find((s) => s.name === name)
    if (!symbol || ref.split('#').length !== 2)
      throw new Error('Cannot resolve trusted export ' + ref)
    const target = symbol.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(symbol) : symbol
    if (!checker.getTypeOfSymbolAtLocation(target, file).getCallSignatures().length) {
      throw new Error('Trusted export must be callable: ' + ref)
    }
    trusted.add(target)
  }
  const typed =
    config.typed &&
    typedVisitor(
      program,
      root,
      config.typed,
      config.attributes ?? [],
      (node) => hooks.some((h) => h.accepts?.(node)),
      report,
    )
  for (const path of files) {
    const file = program.getSourceFile(path)
    if (!file) throw new Error('Could not read ' + path)
    if (
      file.isDeclarationFile ||
      excluded.some((prefix) => file.fileName === prefix || file.fileName.startsWith(prefix + '/'))
    )
      continue
    analyze(file, checker, trusted, config.attributes ?? [], hooks, report, typed)
  }
  for (const hook of hooks) hook.finish?.()
  return findings
}
