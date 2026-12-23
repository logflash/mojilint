import assert from 'node:assert/strict'
import { test } from 'node:test'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { check, collectMdx, catalogCharacters, missingCharacters } from '../dist/index.js'

test('branded text rules use the configured project types, sources, component props and CSS', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'mojilint-types-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const put = (file, text) => writeFileSync(join(root, file), text)
  put(
    'tsconfig.json',
    JSON.stringify({
      compilerOptions: { strict: true, jsx: 'preserve', types: [] },
      include: ['*.ts', '*.tsx'],
    }),
  )
  put(
    'types.ts',
    `
    export type Key = string & {readonly key:unique symbol}
    export type Label = string & {readonly label:unique symbol}
    export type Fixed = string & {readonly fixed:unique symbol}
    export type Visible = Label|Fixed
    export declare function translate(value:Key):Label
    export declare const key: Key
    export declare const user: Fixed
  `,
  )
  const valid = [
    "import {translate,key,user,type Label} from './types'",
    'const translated=translate(key)',
    'const View=()=> <div title={translated}>{user} {translated}</div>',
    'const copy=<Message source={key}/>',
    'document.title=translated',
    'const bare="Text"',
    'const el=document.createElement("div")',
    'declare function Message(props:{source:string}): JSX.Element',
  ]
  const customFields = ['const meta={pageSummary:bare}', 'const field=<Widget promptText={bare}/>']
  const invalid = [
    ...customFields,
    'const Bad=()=>bare',
    'const labels=<Widget captions={{heading:bare}}/>',
    'const bypass=bare as Label',
    'const buried=bare as unknown as {name:Label}',
    'const output=<span>{key}</span>',
    'const wrong=<Message source={bare}/>',
    'const props=<span {...{title:bare}}/>',
    'document.title=bare',
    'const setter=el.setAttribute.bind(el);setter("title",bare)',
    'el.style.setProperty("content",bare)',
    'const metadata={property:"og:title",content:bare}',
    'translate(bare)',
    'const raw=<div><b>Text</b></div>',
  ]
  put('view.tsx', [...valid, ...invalid].join('\n'))
  put('styles.css', '.tag::before { content:"Help" } .icon::after {content:"→"}')
  const typed = {
    module: 'types.ts',
    display: 'Visible',
    source: 'Key',
    origins: { Key: [], Label: [], Fixed: [] },
    sourceProps: { Message: ['source'] },
    textMaps: ['captions'],
    metadataFields: ['pageSummary'],
    css: ['*.css'],
  }
  const issues = check({ typed, attributes: ['promptText'] }, root)
  const defaults = check({ typed: { ...typed, metadataFields: [] } }, root)
  assert.ok(
    !defaults.some((i) => i.file === 'view.tsx' && i.line <= valid.length + customFields.length),
  )
  assert.throws(
    () => check({ typed: { ...typed, origins: { Key: [], Label: [] } } }, root),
    /Missing display type/,
  )
  assert.deepEqual(
    issues.filter((i) => i.rule === 'typed/css').map((i) => i.file),
    ['styles.css'],
  )
  assert.deepEqual(
    new Set(issues.filter((i) => i.rule === 'typed/display').map((i) => i.line)),
    new Set(invalid.map((_, i) => valid.length + i + 1)),
    JSON.stringify(issues),
  )
  assert.throws(
    () => check({ typed: { ...typed, display: 'DoesNotExist' } }, root),
    /Missing text type/,
  )
})

test('MDX policy rejects unsupported inline text and dynamic attributes', () => {
  const text = { type: 'text', value: 'Hello' }
  const component = {
    type: 'mdxJsxFlowElement',
    name: 'Card',
    attributes: [{ type: 'mdxJsxAttribute', name: 'title', value: 'Welcome' }],
  }
  const extract = (node) => [
    ...collectMdx(node, 'example.mdx', {
      headingDepths: [2],
      translatedAttribute: (_, attr) => attr === 'title',
    }),
  ]
  assert.deepEqual(
    extract({ type: 'root', children: [component, { type: 'paragraph', children: [text] }] }),
    ['Welcome', 'Hello'],
  )
  for (const node of [
    { type: 'heading', depth: 3, children: [text] },
    { type: 'html' },
    { type: 'mdxTextExpression' },
    { ...component, name: 'div' },
    { ...component, attributes: [{ type: 'mdxJsxExpressionAttribute' }] },
    {
      ...component,
      attributes: [
        {
          type: 'mdxJsxAttribute',
          name: 'title',
          value: { type: 'mdxJsxAttributeValueExpression' },
        },
      ],
    },
  ]) {
    assert.throws(() => extract(node), /example.mdx/)
  }
})

test('character coverage supports nested catalogs, combining marks and supplementary code points', () => {
  const chars = catalogCharacters(
    { example: ['a', 'e\u0301', 'é', '🚀'] },
    { extra: '語', nonAscii: true },
  )
  assert.deepEqual(chars, ['é', '語', '🚀'])
  assert.deepEqual(missingCharacters(chars, [233, 0x1f680]), ['語'])
})
