import assert from 'node:assert/strict'
import { test } from 'node:test'
import { mkdtempSync, writeFileSync, mkdirSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { applyProject, check, defineConfig, diffProject } from 'mojilint'
import gt from '../dist/index.js'

test('diff discovers GT catalogs and preserves removed translations without guessing hash pairs', (t) => {
  const { root, put } = project(t)
  put('next.json', { newKey: 'Hello' })
  const changes = diffProject(
    { plugins: [gt()] },
    { source: join(root, 'next.json'), base: join(root, 'en.json') },
    root,
  )
  assert.deepEqual(
    changes.map((c) => c.status),
    ['added', 'removed'],
  )
  assert.deepEqual(changes[0].missing, ['ja'])
  assert.equal(changes[1].translations.ja, 'ようこそ')
})

function project(t) {
  const root = mkdtempSync(join(tmpdir(), 'mojilint-gt-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const put = (file, data) =>
    writeFileSync(join(root, file), typeof data === 'string' ? data : JSON.stringify(data))
  put('tsconfig.json', {
    compilerOptions: { jsx: 'preserve', types: [], strict: true },
    include: ['**/*.ts', '**/*.tsx'],
  })
  put(
    'gt.d.ts',
    `declare module 'gt-react' {
    interface Translate {
      (message:TemplateStringsArray): string
      (options:{context:string}): (message:TemplateStringsArray)=>string
    }
    export function useGT(): Translate
    export function useMessages(): (message:unknown)=>string
    export function getGT(): Promise<Translate>
    export function T(props:unknown):unknown
    export function Var(props:unknown):unknown
    export function DateTime(props:unknown):unknown
    export function Num(props:unknown):unknown
    export function msg(message:TemplateStringsArray):unknown
  }`,
  )
  mkdirSync(join(root, 'content'))
  put('gt.config.json', {
    defaultLocale: 'en',
    locales: ['ja'],
    files: { gt: { output: '[locale].json' } },
  })
  put('en.json', { welcome: 'Welcome' })
  put('ja.json', { welcome: 'ようこそ' })
  return { root, put, run: (options) => check(defineConfig({ plugins: [gt(options)] }), root) }
}

test('restricts GT imports to content with explicit module exceptions', (t) => {
  const { put, run } = project(t)
  put('app.ts', "import { useGT } from 'gt-react'")
  const policy = { content: ['content'], restrictImports: true }
  assert.deepEqual(
    run(policy).map((issue) => issue.rule),
    ['gt/source-location'],
  )
  assert.deepEqual(run({ ...policy, allowedImports: ['gt-react'] }), [])
  assert.throws(() => gt({ restrictImports: true }), /content directory/)
})

test('resolves imported aliases, namespaces, awaited functions and translated JSX', (t) => {
  const { run, put } = project(t)
  put(
    'app.tsx',
    `
 import * as R from 'gt-react'
 import {T as Text, Var, useGT as labels} from 'gt-react'
 async function App(user:string, birth:Date){
   const alias=labels()
   const translate=await R.getGT()
   const m=R.useMessages()
   const source=R.msg\`Hello\`
   return <><Text>Welcome <b>back</b> <Var>{user}</Var></Text>
     <p title={translate\`Title\`}>{alias({context:'Start a program'})\`Run\`}{m(source)}</p>
     <R.Num>{42}</R.Num><R.DateTime>{birth}</R.DateTime></>
 }`,
  )
  assert.deepEqual(run(), [])
})

test('keeps raw messages, shadowed calls, attributes and unchecked expressions visible', (t) => {
  const { run, put } = project(t)
  put(
    'app.tsx',
    `
 import { T, useGT, msg } from 'gt-react'
 function App(useGT:()=> (text:string)=>string,name:string) {
   const gt=useGT()
   return <><p>{gt\`raw\`}</p><T>Hello <b title="unsafe">{name}</b></T>
    <p>{msg\`raw\`}</p><p>{name as string}</p></>
 }`,
  )
  assert.deepEqual(
    run()
      .map((i) => i.rule)
      .sort(),
    ['literal', 'unclassified', 'unclassified', 'unclassified', 'unsafe-cast'],
  )
})

test('confines sources to configured directories without restricting message lookups', (t) => {
  const { run, put } = project(t)
  put('content/messages.ts', "import {msg} from 'gt-react'; export const label=msg\`Hi\`")
  put(
    'app.tsx',
    `
 import {label} from './content/messages'
 import {msg, T, useGT, useMessages} from 'gt-react'
 const bad=msg\`Bad\`
 const page=<><T>Bad</T><p>{useGT()({context:'Start a program'})\`Run\`}{useMessages()(label)}</p></>`,
  )
  assert.deepEqual(
    run({ content: ['content/**'] }).map((i) => i.rule),
    Array(3).fill('gt/source-location'),
  )
})

test('checks ICU variables and JSX structure while accepting locale-specific plurals', (t) => {
  const { run, put } = project(t)
  const plural = (key) => [[key, 'plural', { other: [0, ' results'] }]]
  const spans = (key) => [{ t: 'span', i: 1, c: [{ i: 2, v: 'v', k: key }, ' items'] }]
  put('en.json', {
    result: [['n', 'plural', { one: [0, ' result'], other: [0, ' results'] }]],
    name: spans('who'),
    missing: 'Hi',
    changed: plural('n'),
    malformed: plural('n'),
    empty: 'hello',
  })
  put('ja.json', {
    result: plural('n'),
    name: spans('person'),
    changed: plural('count'),
    malformed: [['n', 'plural', {}]],
    extra: 'x',
    empty: ' ',
  })
  const issues = run()
  assert.deepEqual(issues.map((i) => i.rule).sort(), [
    'gt/invalid-message',
    'gt/invalid-message',
    'gt/message-mismatch',
    'gt/message-mismatch',
    'gt/missing-translation',
    'gt/stale-translation',
  ])
  assert.ok(issues.every((i) => i.file === 'ja.json'))
  assert.deepEqual(run({ config: false }), [])
})

test('apply checks ICU and JSX structure before writing any translations', (t) => {
  const { root, put, run } = project(t)
  const plural = (key) => [[key, 'plural', { other: [0, ' results'] }]]
  const spans = (key) => [{ t: 'span', i: 1, c: [{ i: 2, v: 'v', k: key }, ' items'] }]
  put('en.json', { total: plural('count'), who: spans('name') })
  put('ja.json', {})
  const apply = (total, who) =>
    applyProject(
      { translations: { total: { ja: total }, who: { ja: who } } },
      { plugins: [gt()] },
      {},
      root,
    )
  assert.throws(() => apply(plural('n'), spans('name')), /placeholders/)
  assert.throws(() => apply(plural('count'), spans('other')), /placeholders/)
  assert.throws(() => apply([['count', 'plural', {}]], spans('name')))
  assert.equal(run().length, 2)
  assert.equal(apply(plural('count'), spans('name')).length, 2)
  assert.deepEqual(run(), [])
})

test('loads a plugin from a CLI config relative to its own directory', (t) => {
  const { root, put } = project(t)
  put('app.tsx', "import {T} from 'gt-react'; const el=<T>Hello</T>")
  put(
    'mojilint.config.js',
    `import gt from '${new URL('../dist/index.js', import.meta.url).href}';export default {plugins:[gt()]}`,
  )
  put('package.json', { type: 'module' })
  const cli = fileURLToPath(new URL('../../../dist/cli.js', import.meta.url))
  const result = spawnSync(process.execPath, [cli, 'check', join(root, 'mojilint.config.js')], {
    encoding: 'utf8',
  })
  assert.equal(result.status, 0, result.stderr)
})
