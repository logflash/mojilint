import ts from 'typescript'
import type { Finding } from './index.js'
import type { Hooks } from './plugin.js'

const attributes = [
  'title',
  'alt',
  'placeholder',
  'aria-label',
  'aria-description',
  'aria-valuetext',
  'aria-roledescription',
  'aria-placeholder',
  'children',
  'label',
  'defaultValue',
  'srcDoc',
  'dangerouslySetInnerHTML',
]
const properties = new Set([
  'textContent',
  'innerText',
  'outerText',
  'title',
  'ariaLabel',
  'ariaDescription',
  'alt',
  'placeholder',
  'innerHTML',
  'outerHTML',
])
const transforms = new Set([
  'trim',
  'trimStart',
  'trimEnd',
  'toUpperCase',
  'toLowerCase',
  'toLocaleLowerCase',
  'toLocaleUpperCase',
])
const scalar =
  ts.TypeFlags.NumberLike |
  ts.TypeFlags.BooleanLike |
  ts.TypeFlags.BigIntLike |
  ts.TypeFlags.Null |
  ts.TypeFlags.Undefined |
  ts.TypeFlags.Void

type Reason = { rule: Finding['rule']; trace: string }
const unknown = (trace: string): Reason => ({ rule: 'unclassified', trace })

export function analyze(
  file: ts.SourceFile,
  checker: ts.TypeChecker,
  trusted: Set<ts.Symbol>,
  extra: string[],
  hooks: Hooks[],
  report: (node: ts.Node, rule: Finding['rule'], message: string) => void,
  typed?: (node: ts.Node) => void,
) {
  const visible = new Set([...attributes, ...extra])
  function symbolFor(node: ts.Node) {
    const symbol = checker.getSymbolAtLocation(node)
    return symbol && symbol.flags & ts.SymbolFlags.Alias ? checker.getAliasedSymbol(symbol) : symbol
  }

  function initializer(node: ts.Node) {
    const decl = symbolFor(node)?.valueDeclaration
    if (
      decl &&
      ts.isVariableDeclaration(decl) &&
      ts.isIdentifier(decl.name) &&
      ts.isVariableDeclarationList(decl.parent) &&
      decl.parent.flags & ts.NodeFlags.Const
    ) {
      return decl.initializer
    }
  }

  function trustedCall(fn: ts.Expression, seen = new Set<ts.Node>()): boolean {
    if (seen.has(fn)) return false
    seen.add(fn)
    const symbol = symbolFor(fn)
    if (symbol && trusted.has(symbol)) return true
    const value = ts.isIdentifier(fn) && initializer(fn)
    return !!value && trustedCall(value, seen)
  }

  // Follow only immutable aliases. Unknown calls and mutable strings fail closed.
  function reason(node: ts.Node, path = new Set<ts.Node>()): Reason | undefined {
    if (path.has(node)) return unknown('cyclic reference')
    if (hooks.some((hook) => hook.accepts?.(node))) return
    const next = new Set(path).add(node)
    const inspect = (n: ts.Node) => reason(n, next)
    if (ts.isJsxExpression(node)) return node.expression && inspect(node.expression)
    if (ts.isJsxElement(node) || ts.isJsxSelfClosingElement(node) || ts.isJsxFragment(node)) return
    if (
      ts.isParenthesizedExpression(node) ||
      ts.isNonNullExpression(node) ||
      ts.isSatisfiesExpression(node)
    )
      return inspect(node.expression)
    if (ts.isAsExpression(node) || ts.isTypeAssertionExpression(node)) {
      const problem = inspect(node.expression)
      return problem && { rule: 'unsafe-cast', trace: problem.trace }
    }
    if (ts.isStringLiteralLike(node) || ts.isTemplateLiteralToken(node) || ts.isJsxText(node)) {
      const text = node.text.replaceAll('&nbsp;', ' ')
      if (/[\p{L}\p{M}]|&#/u.test(text))
        return { rule: 'literal', trace: JSON.stringify(text.trim().slice(0, 70)) }
      return
    }
    if (ts.isIdentifier(node)) {
      const value = initializer(node)
      if (value) {
        const problem = inspect(value)
        return problem && { ...problem, trace: node.text + ' ← ' + problem.trace }
      }
    }
    if (ts.isCallExpression(node)) {
      const fn = node.expression
      if (trustedCall(fn)) return
      if (
        ts.isPropertyAccessExpression(fn) &&
        transforms.has(fn.name.text) &&
        checker.getTypeAtLocation(fn.expression).flags & ts.TypeFlags.StringLike
      ) {
        return inspect(fn.expression)
      }
    }
    if (ts.isConditionalExpression(node)) return inspect(node.whenTrue) ?? inspect(node.whenFalse)
    if (ts.isBinaryExpression(node)) {
      const op = node.operatorToken.kind
      if (op === ts.SyntaxKind.AmpersandAmpersandToken) return inspect(node.right)
      if (
        [
          ts.SyntaxKind.PlusToken,
          ts.SyntaxKind.BarBarToken,
          ts.SyntaxKind.QuestionQuestionToken,
        ].includes(op)
      )
        return inspect(node.left) ?? inspect(node.right)
    }
    if (ts.isTemplateExpression(node)) {
      const first = inspect(node.head)
      if (first) return first
      for (const part of node.templateSpans) {
        const problem = inspect(part.expression) ?? inspect(part.literal)
        if (problem) return problem
      }
      return
    }
    if (ts.isArrayLiteralExpression(node)) {
      for (const item of node.elements) {
        const problem = inspect(item)
        if (problem) return problem
      }
      return
    }
    const type = checker.getTypeAtLocation(node)
    if ((type.isUnion() ? type.types : [type]).every((t) => t.flags & scalar)) return
    return unknown(node.getText().slice(0, 70))
  }

  function check(node: ts.Node | undefined, sink: string) {
    if (!node) return
    const problem = reason(node)
    if (problem) report(node, problem.rule, sink + ' ← ' + problem.trace)
  }

  function visit(node: ts.Node) {
    for (const hook of hooks) hook.visit?.(node)
    if (typed) {
      typed(node)
      ts.forEachChild(node, visit)
      return
    }
    if (ts.isJsxElement(node) || ts.isJsxFragment(node)) {
      for (const child of node.children) check(child, 'JSX child')
    }
    if (ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) {
      const tag = node.tagName.getText()
      for (const prop of node.attributes.properties) {
        if (ts.isJsxSpreadAttribute(prop)) {
          const type = checker.getTypeAtLocation(prop.expression)
          if (
            type.flags & (ts.TypeFlags.Any | ts.TypeFlags.Unknown) ||
            type.getStringIndexType() ||
            type.getProperties().some((p) => visible.has(p.name))
          ) {
            report(prop, 'unclassified', 'Unchecked display attributes in spread')
          }
          continue
        }
        const name = prop.name.getText()
        if (
          visible.has(name) ||
          (name === 'value' && ['input', 'button', 'textarea'].includes(tag)) ||
          (tag === 'meta' && name === 'content')
        )
          check(prop.initializer, tag + '.' + name)
      }
    }
    if (
      ts.isBinaryExpression(node) &&
      node.operatorToken.kind === ts.SyntaxKind.EqualsToken &&
      ts.isPropertyAccessExpression(node.left) &&
      properties.has(node.left.name.text)
    ) {
      check(node.right, node.left.name.text)
    }
    if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression)) {
      const name = node.expression.name.text
      const [first, second] = node.arguments
      if (
        name === 'setAttribute' &&
        first &&
        ts.isStringLiteralLike(first) &&
        visible.has(first.text)
      )
        check(second, first.text)
      if (name === 'createTextNode' || name === 'fillText' || name === 'strokeText')
        check(first, name)
      if (name === 'insertAdjacentText') check(second, name)
    }
    ts.forEachChild(node, visit)
  }
  visit(file)
}
