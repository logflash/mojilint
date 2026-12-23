import type { Plugin, PluginContext } from 'mojilint'
import type ts from 'typescript'
import { resolve, relative, sep, isAbsolute } from 'node:path'
import { catalogFiles, checkCatalogs } from './catalogs.js'

export interface Options {
  /** Set false for projects without local GTJSON files. */
  config?: string | false
  /** Allowed declaration directories, relative to the Mojilint config. */
  content?: string[]
  restrictImports?: boolean
  allowedImports?: string[]
}

const packages = new Set([
  'gt-react',
  'gt-i18n',
  'gt-tanstack-start',
  'gt-next',
  'gt-next/client',
  'gt-next/server',
])
const factories = new Set(['useGT', 'getGT', 'useMessages', 'getMessages'])
const formatted = new Set(['Num', 'Currency', 'DateTime', 'RelativeTime', 'Ordinal'])
const sources = new Set(['msg', 'part'])

function bindings({ checker, program, ts }: PluginContext) {
  const names = new Map<ts.Symbol, string>()
  function unalias(symbol: ts.Symbol) {
    return symbol.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(symbol) : symbol
  }
  for (const file of program.getSourceFiles()) {
    if (file.isDeclarationFile) continue
    for (const statement of file.statements) {
      if (!ts.isImportDeclaration(statement) && !ts.isExportDeclaration(statement)) continue
      const spec = statement.moduleSpecifier
      if (!spec || !ts.isStringLiteral(spec) || !packages.has(spec.text)) continue
      const module = checker.getSymbolAtLocation(spec)
      if (!module) throw new Error('Cannot resolve ' + spec.text + ' in ' + file.fileName)
      for (const exported of checker.getExportsOfModule(module)) {
        const target = unalias(exported)
        if (target.declarations?.length) names.set(target, exported.name)
      }
    }
  }
  function origin(node: ts.Node): ts.Node {
    const seen = new Set<ts.Node>()
    while (!seen.has(node)) {
      seen.add(node)
      if (ts.isParenthesizedExpression(node) || ts.isAwaitExpression(node)) {
        node = node.expression
        continue
      }
      if (!ts.isIdentifier(node)) break
      const symbol = checker.getSymbolAtLocation(node)
      const decl = symbol && unalias(symbol).valueDeclaration
      if (
        !decl ||
        !ts.isVariableDeclaration(decl) ||
        !decl.initializer ||
        !ts.isIdentifier(decl.name) ||
        !ts.isVariableDeclarationList(decl.parent) ||
        !(decl.parent.flags & ts.NodeFlags.Const) ||
        names.has(unalias(symbol!))
      )
        break
      node = decl.initializer
    }
    return node
  }
  function name(node: ts.Node) {
    const symbol = checker.getSymbolAtLocation(origin(node))
    return (symbol && names.get(unalias(symbol))) || ''
  }
  function factory(node: ts.Node) {
    const fn = origin(node)
    if (!ts.isCallExpression(fn)) return ''
    const id = name(fn.expression)
    return factories.has(id) ? id : ''
  }
  function translatedTag(tag: ts.Expression) {
    const callee = origin(tag)
    const id = factory(callee) || (ts.isCallExpression(callee) && factory(callee.expression))
    return id === 'useGT' || id === 'getGT'
  }
  return { name, factory, translatedTag }
}

export default function gt(options: Options = {}): Plugin {
  if (options.restrictImports && !options.content?.length)
    throw new Error('restrictImports requires at least one content directory')
  return {
    name: 'gt',
    catalogs: (root) =>
      options.config === false ? undefined : catalogFiles(root, options.config ?? 'gt.config.json'),
    setup(ctx) {
      const { ts, root, report } = ctx
      if (options.config !== false) checkCatalogs(ctx, options.config ?? 'gt.config.json')
      const { name, factory, translatedTag } = bindings(ctx)
      const dirs = options.content?.map((path) => resolve(root, path.replace(/[/\\]\*\*$/, '')))
      function declaration(node: ts.Node) {
        if (
          !dirs ||
          dirs.some((dir) => {
            const path = relative(dir, node.getSourceFile().fileName)
            return !isAbsolute(path) && path !== '..' && !path.startsWith('..' + sep)
          })
        )
          return
        report(
          node,
          'source-location',
          'Move this translation declaration into a configured content directory',
        )
      }
      function translatedChild(node: ts.Node) {
        if (!ts.isJsxText(node) && !ts.isJsxExpression(node)) return false
        let parent: ts.Node = node.parent
        while (ts.isJsxElement(parent) || ts.isJsxFragment(parent)) {
          if (ts.isJsxElement(parent)) {
            const tag = name(parent.openingElement.tagName)
            if (tag === 'Var' || formatted.has(tag)) {
              return (
                ts.isJsxExpression(node) &&
                !!node.expression &&
                !ts.isStringLiteralLike(node.expression)
              )
            }
            if (tag === 'T') {
              return (
                ts.isJsxText(node) || (!!node.expression && ts.isStringLiteralLike(node.expression))
              )
            }
          }
          parent = parent.parent
        }
        return false
      }
      return {
        visit(node) {
          if (
            options.restrictImports &&
            ts.isImportDeclaration(node) &&
            ts.isStringLiteral(node.moduleSpecifier)
          ) {
            const spec = node.moduleSpecifier.text
            if (
              !options.allowedImports?.includes(spec) &&
              [...packages].some((pkg) => spec === pkg || spec.startsWith(pkg + '/'))
            )
              declaration(node)
          }
          if (ts.isJsxOpeningElement(node) && name(node.tagName) === 'T') declaration(node)
          if (
            ts.isTaggedTemplateExpression(node) &&
            (sources.has(name(node.tag)) || translatedTag(node.tag))
          )
            declaration(node)
          if (ts.isCallExpression(node)) {
            if (sources.has(name(node.expression))) declaration(node)
          }
        },
        accepts(node) {
          if (translatedChild(node)) return true
          if (ts.isTaggedTemplateExpression(node)) return translatedTag(node.tag)
          if (ts.isCallExpression(node)) {
            const fn = factory(node.expression)
            return fn === 'useMessages' || fn === 'getMessages'
          }
          return false
        },
      }
    },
  }
}
