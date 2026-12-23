// The caller provides a parsed MDX tree. No MDX parser or UI framework is required.
interface Position {
  position?: { start: { line: number } }
}
interface Attribute extends Position {
  type: string
  name?: string
  value?: unknown
}
export interface MdxNode extends Position {
  type: string
  name?: string | null
  value?: unknown
  depth?: number
  attributes?: readonly Attribute[]
  children?: readonly MdxNode[]
}
export interface MdxPolicy {
  headingDepths?: number[]
  translatedAttribute: (component: string, attribute: string) => boolean
  stringArrays?: Record<string, string[]>
  skipComponents?: string[]
  onComponent?: (node: MdxNode) => void
}

function staticStrings(value: object) {
  const { data } = value as {
    data?: {
      estree?: {
        body?: {
          expression?: { type: string; elements?: ({ type: string; value: unknown } | null)[] }
        }[]
      }
    }
  }
  const expr = data?.estree?.body?.[0]?.expression
  return (
    expr?.type === 'ArrayExpression' &&
    Array.isArray(expr.elements) &&
    expr.elements.every((item) => item?.type === 'Literal' && typeof item.value === 'string')
  )
}

export function collectMdx(tree: MdxNode, file: string, policy: MdxPolicy) {
  const messages = new Set<string>()
  function fail(node: Position, message: string): never {
    throw new Error(file + ':' + (node.position?.start.line ?? 1) + ' ' + message)
  }
  function leaves(node: MdxNode) {
    if (
      (node.type === 'text' || node.type === 'inlineCode') &&
      typeof node.value === 'string' &&
      node.value.trim()
    )
      messages.add(node.value.trim())
    for (const child of node.children ?? []) leaves(child)
  }
  function visit(node: MdxNode) {
    if (node.name && policy.skipComponents?.includes(node.name)) return
    if (
      ['mdxjsEsm', 'mdxFlowExpression', 'mdxTextExpression', 'html', 'image', 'code'].includes(
        node.type,
      )
    )
      fail(node, 'Use a translated component for ' + node.type)
    if (node.type === 'heading') {
      if (policy.headingDepths && !policy.headingDepths.includes(node.depth ?? 0))
        fail(node, 'Unsupported translated heading level')
      const children = node.children ?? []
      if (children.some((child) => child.type !== 'text'))
        fail(node, 'Translated headings require plain text')
      const message = children.map((child) => child.value).join('')
      if (message.trim()) messages.add(message)
    }
    if (node.type === 'paragraph' || node.type === 'listItem') leaves(node)
    if (node.type === 'mdxJsxFlowElement' || node.type === 'mdxJsxTextElement') {
      const name = node.name
      if (!name || !/^[A-Z]/.test(name)) fail(node, 'Use a translated MDX component')
      policy.onComponent?.(node)
      for (const attr of node.attributes ?? []) {
        if (attr.type !== 'mdxJsxAttribute' || !attr.name) fail(attr, 'Unsupported MDX spread')
        const value = attr.value
        if (
          value &&
          typeof value === 'object' &&
          !(policy.stringArrays?.[name]?.includes(attr.name) && staticStrings(value))
        )
          fail(attr, 'Unsupported expression for ' + name + '.' + attr.name)
        if (!policy.translatedAttribute(name, attr.name)) continue
        if (typeof value !== 'string') fail(attr, attr.name + ' must be a quoted string')
        if (value.trim()) messages.add(value)
      }
    }
    for (const child of node.children ?? []) visit(child)
  }
  visit(tree)
  return messages
}
