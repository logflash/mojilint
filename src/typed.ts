import ts from 'typescript'
import { readFileSync } from 'node:fs'
import { resolve, relative } from 'node:path'
import type { Finding } from './index.js'

/** Exported types describe the application's own text provenance model. */
export interface TypedPolicy {
  module: string
  display: string
  source: string
  origins: Record<string, string[]>
  sourceProps?: Record<string, string[]>
  textMaps?: string[]
  trustedElements?: { file: string; expression: string; type: string }[]
  scriptFiles?: string[]
  metadataFields?: string[]
  metadataExclusions?: string[]
  css?: string[]
}

type Reporter = (location: ts.Node | string, rule: Finding['rule'], message: string) => void
function literal(node: ts.Node | undefined) {
  return node && ts.isStringLiteralLike(node) ? node.text : undefined
}
function keyOf(node: ts.Node | undefined) {
  return node && ts.isIdentifier(node) ? node.text : literal(node)
}
function attributeValue(node: ts.JsxAttribute) {
  return node.initializer && ts.isJsxExpression(node.initializer)
    ? node.initializer.expression
    : node.initializer
}
function isAssignment(kind: ts.SyntaxKind) {
  return kind >= ts.SyntaxKind.FirstAssignment && kind <= ts.SyntaxKind.LastAssignment
}

const defaultVisible = [
  'children',
  'title',
  'alt',
  'placeholder',
  'aria-label',
  'aria-description',
  'aria-valuetext',
  'aria-roledescription',
  'aria-placeholder',
  'srcDoc',
  'text',
  'label',
  'defaultValue',
  'innerText',
  'textContent',
  'nodeValue',
  'ariaLabel',
  'ariaDescription',
  'ariaValueText',
  'innerHTML',
  'outerHTML',
  'outerText',
  'dangerouslySetInnerHTML',
  '__html',
]
const formFields = new Set(['input', 'button', 'textarea'])
const setters = new Set(['setAttribute', 'setAttributeNS'])
const methods = new Set([
  'append',
  'prepend',
  'before',
  'after',
  'replaceWith',
  'replaceChildren',
  'createTextNode',
  'insertAdjacentText',
  'insertAdjacentHTML',
  'write',
  'writeln',
  'fillText',
  'strokeText',
  'alert',
  'prompt',
  'confirm',
])
const metadata = new Set([
  'description',
  'og:description',
  'og:title',
  'twitter:description',
  'twitter:title',
])
const flags = ts.TypeFlags

export function typedVisitor(
  program: ts.Program,
  root: string,
  policy: TypedPolicy,
  extra: string[],
  accepts: (node: ts.Node) => boolean,
  emit: Reporter,
) {
  const visible = new Set([...defaultVisible, ...extra])
  const textMaps = new Set(policy.textMaps)
  const metadataFields = new Set(['title', '__html', ...(policy.metadataFields ?? [])])
  const textAttributes = new Set([...visible, 'value'].map((name) => name.toLowerCase()))
  function textProp(name: string, tag: string) {
    if (name === 'value') return formFields.has(tag)
    if (name === 'content') return tag === 'meta' || tag === 'style'
    return visible.has(name) || textAttributes.has(name.toLowerCase())
  }

  const checker = program.getTypeChecker()
  const types = program.getSourceFile(resolve(root, policy.module))
  const mod = types && checker.getSymbolAtLocation(types)
  if (!mod) throw new Error('Cannot resolve text type module ' + policy.module)
  const exports = checker.getExportsOfModule(mod)
  function named(name: string) {
    const symbol = exports.find((s) => s.name === name)
    if (!symbol) throw new Error('Missing text type ' + name + ' in ' + policy.module)
    const type = checker.getDeclaredTypeOfSymbol(symbol)
    if (type.flags & (flags.Any | flags.Unknown | flags.Never | flags.String))
      throw new Error('Expected a distinct text type for ' + name)
    return type
  }
  const display = named(policy.display)
  const source = named(policy.source)
  const displayOrigins = new Map(
    Object.entries(policy.origins).map(([brand, allowed]) => [named(brand), allowed] as const),
  )
  if (checker.isTypeAssignableTo(source, display))
    throw new Error('Source text must require translation before display')
  for (const part of display.isUnion() ? display.types : [display]) {
    if (!displayOrigins.has(part))
      throw new Error('Missing display type in typed.origins: ' + checker.typeToString(part))
  }
  function sourcePath(node: ts.Node) {
    return relative(root, node.getSourceFile().fileName).replaceAll('\\', '/')
  }
  function trustedElement(node: ts.AsExpression | ts.TypeAssertion) {
    return policy.trustedElements?.some(
      (rule) =>
        rule.file === sourcePath(node) &&
        node.expression.getText() === rule.expression &&
        node.type.getText() === rule.type,
    )
  }
  function report(node: ts.Node, why = 'unclassified display text') {
    emit(node, 'typed/display', why + ' ' + node.getText().trim().slice(0, 88))
  }
  function checkProperties(node: ts.Node, tag = '', type = checker.getTypeAtLocation(node)) {
    for (const part of type.isUnion() ? type.types : [type]) {
      if (
        part.flags & (flags.Any | flags.Unknown | flags.TypeParameter) ||
        checker.getIndexTypeOfType(part, ts.IndexKind.String)
      )
        report(node, 'unchecked text props')
      for (const prop of checker.getPropertiesOfType(part)) {
        const value = checker.getTypeOfSymbolAtLocation(prop, node)
        if (textMaps.has(prop.name) && !textMaps.has(tag)) checkProperties(node, prop.name, value)
        if ((textMaps.has(tag) || textProp(prop.name, tag)) && !safe(value))
          report(node, 'unchecked ' + prop.name)
      }
    }
  }
  function checkRenderResult(node: ts.Node) {
    for (const sig of checker.getTypeAtLocation(node).getCallSignatures()) {
      const type = sig.getReturnType()
      if (
        (type.isUnion() ? type.types : [type]).some(
          (t) => t.flags & flags.StringLike && !safe(t),
        ) &&
        sig.declaration &&
        !sig.declaration.getSourceFile().isDeclarationFile
      )
        report(node, 'component returns unclassified text')
    }
  }
  function checkComponent(node: ts.FunctionLikeDeclaration) {
    const body = node.body
    if (!body) return
    if (!ts.isBlock(body)) return inspect(body)
    function returns(n: ts.Node) {
      if (ts.isFunctionLike(n)) return
      if (ts.isReturnStatement(n)) inspect(n.expression)
      else ts.forEachChild(n, returns)
    }
    returns(body)
  }
  if (policy.css?.length)
    for (const file of ts.sys.readDirectory(root, ['.css'], undefined, policy.css)) {
      const css = readFileSync(file, 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')
      for (const match of css.matchAll(/(?:^|[;{])\s*content\s*:\s*([^;}]+)/gi)) {
        const value = match[1]!
        if (
          !/^(none|normal|inherit|initial|unset|revert)$/i.test(value.trim()) &&
          /\\|\p{L}/u.test(value)
        )
          emit(
            file,
            'typed/css',
            'Move CSS text into a localized component: ' + value.trim().slice(0, 88),
          )
      }
    }
  function safe(type: ts.Type): boolean {
    if (type.isUnion()) return type.types.every(safe)
    if (type.flags & (flags.Any | flags.Unknown | flags.TypeParameter | flags.Never)) return false
    if (
      type.flags &
      (flags.Null |
        flags.Undefined |
        flags.BooleanLike |
        flags.NumberLike |
        flags.BigIntLike |
        flags.Void)
    )
      return true
    if (type.isStringLiteral() && !/\p{L}/u.test(type.value)) return true
    if (checker.isTypeAssignableTo(type, display)) return true
    if (checker.isArrayType(type) || checker.isTupleType(type))
      return checker.getTypeArguments(type as ts.TypeReference).every(safe)
    return !!(type.getProperty('props') && type.getProperty('type') && type.getProperty('key'))
  }
  function inspect(node: ts.Node | undefined): void {
    if (!node || accepts(node)) return
    if (ts.isAsExpression(node) || ts.isTypeAssertionExpression(node)) {
      const target = checker.getTypeAtLocation(node)
      if (trustedElement(node)) return
      if (
        !(target.flags & (flags.Any | flags.Never)) &&
        checker.isTypeAssignableTo(target, display)
      )
        return
      if (!safe(target)) return report(node)
      return inspect(node.expression)
    }
    if (ts.isJsxExpression(node) || ts.isParenthesizedExpression(node))
      return inspect(node.expression)
    if (ts.isJsxElement(node) || ts.isJsxSelfClosingElement(node) || ts.isJsxFragment(node)) return
    if (ts.isStringLiteralLike(node) && ts.isJsxAttribute(node.parent) && /&#\d+;/.test(node.text))
      return report(node)
    if (ts.isStringLiteralLike(node) && !/\p{L}/u.test(node.text)) return
    if (ts.isJsxText(node)) {
      if (/(?:\p{L}|&#\d+;)/u.test(node.text.replaceAll('&nbsp;', ''))) report(node)
      return
    }
    if (ts.isConditionalExpression(node)) {
      inspect(node.whenTrue)
      inspect(node.whenFalse)
      return
    }
    if (ts.isBinaryExpression(node)) {
      if (node.operatorToken.kind === ts.SyntaxKind.AmpersandAmpersandToken)
        return inspect(node.right)
      if (
        [
          ts.SyntaxKind.BarBarToken,
          ts.SyntaxKind.QuestionQuestionToken,
          ts.SyntaxKind.PlusToken,
        ].includes(node.operatorToken.kind)
      ) {
        inspect(node.left)
        inspect(node.right)
        return
      }
    }
    if (ts.isTemplateExpression(node)) {
      if (
        [node.head, ...node.templateSpans.map((p) => p.literal)].some((p) => /\p{L}/u.test(p.text))
      )
        report(node)
      for (const p of node.templateSpans) inspect(p.expression)
      return
    }
    if (!safe(checker.getTypeAtLocation(node))) report(node)
  }
  // Follow imported and local aliases, including a bound DOM method.
  function callName(fn: ts.Expression, seen = new Set<ts.Symbol>()): string | undefined {
    if (ts.isPropertyAccessExpression(fn)) return fn.name.text
    if (ts.isElementAccessExpression(fn)) return literal(fn.argumentExpression)
    if (
      ts.isCallExpression(fn) &&
      ts.isPropertyAccessExpression(fn.expression) &&
      fn.expression.name.text === 'bind'
    )
      return callName(fn.expression.expression, seen)
    if (!ts.isIdentifier(fn)) return undefined
    const symbol = checker.getSymbolAtLocation(fn)
    if (!symbol || seen.has(symbol)) return fn.text
    seen.add(symbol)
    if (symbol.flags & ts.SymbolFlags.Alias) return checker.getAliasedSymbol(symbol).name
    const decl = symbol.valueDeclaration
    if (decl && ts.isVariableDeclaration(decl) && decl.initializer)
      return callName(decl.initializer, seen) ?? fn.text
    return fn.text
  }
  function checkAssertion(
    node: ts.AsExpression | ts.TypeAssertion | ts.VariableDeclaration,
    untyped = false,
  ) {
    if (node.type?.getText() === 'const') return // Const assertions preserve provenance.
    const target = checker.getTypeAtLocation(node)
    if (target.flags & (flags.Never | flags.Any)) {
      if (!untyped) report(node, 'unsafe assertion')
      return
    }
    if (!untyped) {
      if (ts.isVariableDeclaration(node)) return
      const input = checker.getTypeAtLocation(node.expression)
      if (target.isStringLiteral() && safe(target) && !safe(input))
        report(node, 'unchecked literal assertion')
      if (
        target.getProperty('props') &&
        target.getProperty('key') &&
        !input.getProperty('props') &&
        !trustedElement(node)
      )
        report(node, 'unchecked element assertion')
    }
    const seen = new Set()
    function checkType(type: ts.Type, depth = 0): void {
      if (seen.has(type) || type.flags & (flags.Any | flags.Unknown | flags.Never)) return
      if (depth > 12) return report(node, 'cannot verify deeply nested text assertion')
      seen.add(type)
      if (type.isUnion()) return type.types.forEach((part) => checkType(part, depth + 1))
      for (const [brand, allowed] of displayOrigins) {
        if (checker.isTypeAssignableTo(type, brand)) {
          if (
            untyped ||
            !allowed.includes(sourcePath(node)) ||
            (!ts.isVariableDeclaration(node) && ts.isStringLiteralLike(node.expression))
          )
            report(node, 'unauthorized text assertion')
          return
        }
      }
      if (checker.isArrayType(type) || checker.isTupleType(type))
        checker.getTypeArguments(type as ts.TypeReference).forEach((t) => checkType(t, depth + 1))
      else if (
        type.flags & flags.Object &&
        (type as ts.ObjectType).objectFlags & (ts.ObjectFlags.Anonymous | ts.ObjectFlags.Mapped)
      ) {
        for (const prop of type.getProperties())
          checkType(checker.getTypeOfSymbolAtLocation(prop, node), depth + 1)
        for (const info of checker.getIndexInfosOfType(type)) checkType(info.type, depth + 1)
      }
    }
    checkType(target)
  }
  function visit(node: ts.Node) {
    if (ts.isAsExpression(node) || ts.isTypeAssertionExpression(node)) checkAssertion(node)
    if (ts.isVariableDeclaration(node) && node.initializer && node.type) {
      if (checker.getTypeAtLocation(node.initializer).flags & flags.Any) checkAssertion(node, true)
    }
    if (ts.isNewExpression(node) && node.expression.getText() === 'Text')
      inspect(node.arguments?.[0])
    if (ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) {
      // A component may be referenced by an alias or an object property.
      checkRenderResult(node.tagName)
    }
    if (
      ts.isFunctionDeclaration(node) ||
      ts.isArrowFunction(node) ||
      ts.isFunctionExpression(node) ||
      ts.isMethodDeclaration(node)
    ) {
      const name =
        node.name?.getText() ??
        (ts.isVariableDeclaration(node.parent) ? node.parent.name.getText() : '')
      if (
        /^[A-Z]/.test(name) ||
        ts.isExportAssignment(node.parent) ||
        name === 'render' ||
        (ts.isCallExpression(node.parent) &&
          ['memo', 'forwardRef'].includes(callName(node.parent.expression) ?? ''))
      )
        checkComponent(node)
    }
    if (ts.isJsxText(node)) inspect(node)
    if (ts.isJsxExpression(node) && !ts.isJsxAttribute(node.parent)) {
      const tag = ts.isJsxElement(node.parent) && node.parent.openingElement.tagName.getText()
      if (tag !== 'script' || !policy.scriptFiles?.includes(sourcePath(node))) inspect(node)
    }
    if (ts.isJsxAttribute(node)) {
      const tag = node.parent.parent.tagName.getText()
      const name = node.name.getText()
      if (
        tag === 'meta' &&
        name === 'content' &&
        node.parent.properties.some(
          (p) => ts.isJsxAttribute(p) && metadata.has(literal(p.initializer) ?? ''),
        )
      )
        inspect(node.initializer)
      const value = attributeValue(node)
      if ((name === 'style' || textMaps.has(name)) && value) checkProperties(value, name)
      if (policy.sourceProps?.[tag]?.includes(name) && value) {
        const type = checker.getTypeAtLocation(value)
        if (type.flags & flags.Any || !checker.isTypeAssignableTo(type, source))
          report(value, 'expected a source message')
      } else if (name !== 'content' && textProp(name, tag)) inspect(node.initializer)
    }
    if (ts.isJsxSpreadAttribute(node))
      checkProperties(node.expression, node.parent.parent.tagName.getText())
    if (ts.isBinaryExpression(node) && isAssignment(node.operatorToken.kind)) {
      const lhs = node.left
      const key = ts.isPropertyAccessExpression(lhs)
        ? lhs.name.text
        : ts.isElementAccessExpression(lhs)
          ? ts.isStringLiteralLike(lhs.argumentExpression)
            ? lhs.argumentExpression.text
            : undefined
          : null
      if (
        visible.has(key ?? '') ||
        key === 'value' ||
        (key === 'data' &&
          checker
            .getTypeAtLocation(
              (lhs as ts.PropertyAccessExpression | ts.ElementAccessExpression).expression,
            )
            .getProperty('nodeType')) ||
        (key === 'content' &&
          checker
            .getTypeAtLocation(
              (lhs as ts.PropertyAccessExpression | ts.ElementAccessExpression).expression,
            )
            .getProperty('cssText'))
      )
        inspect(node.right)
      if (
        ts.isElementAccessExpression(lhs) &&
        key === undefined &&
        checker
          .getTypeAtLocation(
            (lhs as ts.PropertyAccessExpression | ts.ElementAccessExpression).expression,
          )
          .getProperty('nodeType')
      )
        report(node, 'unchecked DOM property')
    }
    if (ts.isCallExpression(node)) {
      const fn = node.expression
      const explicitReceiver = ts.isPropertyAccessExpression(fn) && fn.name.text === 'call'
      const name = callName(explicitReceiver ? fn.expression : fn) ?? ''
      const args = explicitReceiver ? node.arguments.slice(1) : node.arguments
      if (name === 'setProperty' && literal(args[0]) === 'content') inspect(args[1])
      if (args[0] && ['memo', 'forwardRef', 'createElement'].includes(name))
        checkRenderResult(args[0])
      if (
        name === 'assign' &&
        args[0] &&
        checker.getTypeAtLocation(args[0]).getProperty('nodeType')
      ) {
        for (const props of args.slice(1)) checkProperties(props, 'input')
      }
      const signature = checker.getResolvedSignature(node)
      const param = signature?.parameters[0]
      if (param && args[0] && checker.getTypeOfSymbolAtLocation(param, node) === source) {
        const argType = checker.getTypeAtLocation(args[0])
        if (argType.flags & flags.Any || !checker.isTypeAssignableTo(argType, source))
          report(args[0], 'expected a source message')
      }
      if (
        (name === 'createElement' &&
          (!ts.isPropertyAccessExpression(fn) || fn.expression.getText() !== 'document')) ||
        name === 'cloneElement' ||
        name === 'createPortal'
      ) {
        if (name === 'createPortal') inspect(args[0])
        else {
          if (args[1]) checkProperties(args[1], literal(args[0]))
          args.slice(2).forEach(inspect)
        }
      }
      if (setters.has(name)) {
        const i = name === 'setAttribute' ? 0 : 1
        const attr = args[i]
        if (attr && (!ts.isStringLiteralLike(attr) || textAttributes.has(attr.text.toLowerCase())))
          inspect(args[i + 1])
      }
      if (methods.has(name)) {
        if (name.startsWith('insertAdjacent')) inspect(args[1])
        else if (
          ['fillText', 'strokeText', 'createTextNode', 'alert', 'confirm', 'prompt'].includes(name)
        )
          inspect(args[0])
        else
          for (const arg of args)
            if (!checker.getTypeAtLocation(arg).getProperty('nodeType')) inspect(arg)
      }
    }
    if (
      (ts.isPropertyAssignment(node) || ts.isShorthandPropertyAssignment(node)) &&
      !policy.metadataExclusions?.some(
        (path) => sourcePath(node) === path || sourcePath(node).startsWith(path + '/'),
      )
    ) {
      const key = keyOf(node.name)
      const value = ts.isPropertyAssignment(node) ? node.initializer : node.name
      if (key && metadataFields.has(key)) inspect(value)
      if (
        key === 'content' &&
        node.parent.properties.some(
          (p) =>
            ts.isPropertyAssignment(p) &&
            ['name', 'property'].includes(keyOf(p.name) ?? '') &&
            metadata.has(literal(p.initializer) ?? ''),
        )
      )
        inspect(value)
    }
  }
  return visit
}
