import assert from 'node:assert/strict'
import { test } from 'node:test'
import { cpSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { spawnSync } from 'node:child_process'
import { check, createPatch, diff, diffProject } from '../dist/index.js'

test('memory pairs a unique predecessor without changing the patch', () => {
  const source = { next: 'Start recording this page' }
  const targets = { es: { old: 'Grabar' }, ja: { old: '記録' } }
  const base = { old: 'Start recording' }
  const changes = diff(source, targets, base, { memory: true })
  assert.equal(changes.find((c) => c.key === 'next').memory.kind, 'predecessor')
  assert.deepEqual(createPatch(changes), createPatch(diff(source, targets, base)))
  const competing = diff({ ...source, other: 'Start recording that page' }, targets, base, {
    memory: true,
  })
  assert.ok(competing.every((c) => !c.memory))
})

test('single-key CLI keeps the full ranking but only patches the requested key', (t) => {
  const dir = fixture(t, '')
  const write = (name, data) => writeFileSync(join(dir, name), JSON.stringify(data))
  write('base.json', { old: 'Start recording' })
  write('ja.json', { old: '記録' })
  write('en.json', { next: 'Start recording this page' })
  const run = (...args) => {
    const result = spawnSync(
      process.execPath,
      [
        fileURLToPath(new URL('../dist/cli.js', import.meta.url)),
        'diff',
        '--memory',
        '--base',
        'base.json',
        ...args,
      ],
      { cwd: dir, encoding: 'utf8' },
    )
    assert.equal(result.status, 0, result.stderr)
    return JSON.parse(result.stdout)
  }
  const full = run('--json')
  const key = ['--key', 'next']
  const selected = run(...key, '--json')
  assert.deepEqual(
    selected,
    full.filter((c) => c.key === 'next'),
  )
  assert.equal(selected[0].memory.key, 'old')
  const patch = run(...key, '--patch', '-')
  assert.deepEqual(patch.remove, [])
  assert.deepEqual(patch.translations, { next: { ja: '' } })
  write('en.json', { next: 'Start recording this page', other: 'Start recording that page' })
  assert.equal(run(...key, '--json')[0].memory, undefined)
})

test('explicit identities isolate suggestions before ranking, including unchanged references', () => {
  const source = { next: 'Save document now', editor: 'Save document', other: 'Save document' }
  const targets = { es: { editor: 'Guardar', other: 'Ahorrar' } }
  const editor = [{ identity: 'edit' }]
  const other = [{ identity: 'finance' }]
  const match = (next, prior = editor) =>
    diff(source, targets, undefined, {
      key: 'next',
      memory: true,
      contexts: { next, editor: prior, other },
    })[0].memory
  assert.equal(match([...editor, { role: 'button' }]).key, 'editor')
  assert.equal(match(other).key, 'other')
  assert.equal(match([]), undefined)
  assert.equal(match(editor, []), undefined)
  assert.equal(match([...editor, ...other]), undefined)
  assert.equal(match(editor, [...editor, ...other]), undefined)
  const previous = { editor: source.editor }
  const removed = (contexts) =>
    diff({ next: source.next }, targets, previous, { key: 'next', memory: true, contexts })[0]
      .memory
  assert.equal(removed({ next: editor, editor }).kind, 'predecessor')
  assert.equal(removed({ next: editor, editor: other }), undefined)
  assert.equal(removed({ next: editor }), undefined)
})

test('glossary matches CJK terms in running text and protects Latin word boundaries', () => {
  const glossary = Object.fromEntries(
    ['設定', '保存', 'データ', 'を', '설정', 'MIT', 'GitHub', '設定UI'].map((t) => [
      t,
      { invariant: true },
    ]),
  )
  const terms = (text) =>
    Object.keys(diff({ a: text }, { es: {} }, undefined, { glossary })[0].terms ?? {})
  assert.deepEqual(terms('この設定を保存します'), ['設定', '保存', 'を'])
  assert.deepEqual(terms('请保存设置'), ['保存'])
  assert.deepEqual(terms('설정을'), ['설정'])
  assert.deepEqual(terms('データはGitHubに保存'), ['保存', 'データ', 'GitHub'])
  assert.deepEqual(terms('設定UIでMITの'), ['設定', 'MIT', '設定UI'])
  assert.deepEqual(terms('submit GitHubber 設定UIKit'), ['設定'])
})

test('live references only show missing locales and avoid ambiguous or short matches', () => {
  const reference = (source) =>
    diff(source, { es: { a: 'Uno', b: 'Dos' }, ja: { next: '記録', a: '一' } }, undefined, {
      memory: true,
    }).find((c) => c.key === 'next').memory
  const pair = { a: 'Start recording', next: 'Start recording now' }
  assert.deepEqual(reference(pair).translations, { es: 'Uno' })
  assert.equal(reference(pair).kind, 'reference')
  assert.equal(reference({ ...pair, b: pair.a }), undefined)
  assert.equal(reference({ a: 'Run', next: 'run' }), undefined)
  assert.equal(reference({ a: 'Record', next: 'Record' }), undefined)
  assert.equal(reference({ a: { value: pair.a }, next: pair.next }), undefined)
})

test('glossary matches whole terms and role audit groups distinct declarations', () => {
  const glossary = {
    MIT: { invariant: true },
    'C++': { guidance: 'Language' },
    code: { preferred: { es: 'código', ja: 'コード' } },
  }
  const source = { a: 'Submit C++ CODE', b: 'MIT' }
  const contexts = {
    a: [{ role: 'verb' }, { role: 'noun' }],
    b: [{ role: 'name' }, { role: 'name' }],
  }
  const changes = diff(source, { es: {} }, source, { glossary, contexts, ambiguities: true })
  assert.equal(changes.length, 1)
  assert.deepEqual(changes[0].roles, ['verb', 'noun'])
  assert.deepEqual(
    { ...changes[0].terms },
    {
      'C++': glossary['C++'],
      code: { preferred: { es: 'código' } },
    },
  )
  assert.throws(
    () =>
      diff(source, {}, source, {
        glossary: { MIT: { invariant: true, preferred: { es: 'MIT' } } },
      }),
    /Invalid glossary/,
  )
})

function fixture(t, source) {
  const dir = mkdtempSync(join(tmpdir(), 'mojilint-'))
  t.after(() => rmSync(dir, { recursive: true, force: true }))
  cpSync(new URL('../example/', import.meta.url), dir, { recursive: true })
  writeFileSync(join(dir, 'test.tsx'), source)
  return dir
}
function cli(cwd) {
  const result = spawnSync(
    process.execPath,
    [fileURLToPath(new URL('../dist/cli.js', import.meta.url)), 'check'],
    { cwd, encoding: 'utf8' },
  )
  assert.ifError(result.error)
  return result
}

test('accepts named, namespace and aliased translators and composed display values', (t) => {
  const dir = fixture(
    t,
    `
    import * as copy from './messages'
    const t = copy.translate
    const translated = t('ja','profile').toUpperCase()
    const n = 3
    const profile = <p>{\`\${t('en', 'welcome')}, \${copy.brand()}!\`}</p>
    const page = <><p>{n > 1 && translated}</p><p>{copy.brand() + '!'}</p>{n}</>
  `,
  )
  const result = cli(dir)
  assert.equal(result.status, 0, result.stderr)
})
test('traces immutable sources and rejects shadowing, casts and unclassified branches', (t) => {
  const dir = fixture(
    t,
    `
    import {translate as tr} from './messages'
    const raw='Hello'
    const label=raw.trim().toUpperCase()
    function Header(tr:(key:string)=>string, ready:boolean, name:string) {
      return <p title={label} aria-label={tr('hi')}>{ready ? name : '!'}{raw as string}</p>
    }
    const html = <p>{\`Hi \${tr('en','welcome')}\`}</p>
  `,
  )
  const issues = check(join(dir, 'mojilint.json'))
  assert.deepEqual(issues.map((i) => i.rule).sort(), [
    'literal',
    'literal',
    'unclassified',
    'unclassified',
    'unsafe-cast',
  ])
  assert.ok(issues.some((i) => i.message.includes('label ← raw ← "Hello"')))
})
test('reports visible markup, DOM writes and missing catalog entries through the CLI', (t) => {
  const dir = fixture(
    t,
    `
    const view=<p {...{title:'hidden'}}><img alt="Photo"/>日本語</p>
    document.title = 'Hello'
    document.body.setAttribute('aria-label','Button')
    document.body.textContent = 'Hi'
  `,
  )
  writeFileSync(join(dir, 'ja.json'), JSON.stringify({ profile: '  ' }))
  const result = cli(dir)
  assert.equal(result.status, 1)
  assert.equal(result.stderr.match(/\[missing-translation\]/g)?.length, 2)
  assert.equal(result.stderr.match(/\[literal\]/g)?.length, 5)
  assert.match(result.stderr, /test.tsx:2:\d+ \[unclassified\]/)
})
test('fails on configuration mistakes instead of silently disabling checks', (t) => {
  const dir = fixture(t, '')
  const config = join(dir, 'mojilint.json')
  writeFileSync(config, JSON.stringify({ translators: ['./messages.ts#missing'] }))
  assert.throws(() => check(config), /Cannot resolve trusted export/)
  writeFileSync(config, JSON.stringify({ translaters: [] }))
  assert.equal(cli(dir).status, 2)
})

test('plugins see their own run, report diagnostics and cannot hide nested attributes', (t) => {
  const root = fixture(t, 'const view=<p title="untranslated">Trusted</p>')
  rmSync(join(root, 'Profile.tsx'))
  const plugin = {
    name: 'example',
    setup({ ts, report }) {
      let count = 0
      return {
        visit(node) {
          if (ts.isJsxText(node)) count++
        },
        accepts(node) {
          return ts.isJsxText(node)
        },
        finish() {
          report('test.tsx', 'visited', String(count))
        },
      }
    },
  }
  assert.deepEqual(
    check({ plugins: [plugin] }, root).map((i) => i.rule),
    ['literal', 'example/visited'],
  )
  assert.throws(() => check({ plugins: [plugin, plugin] }, root), /Duplicate plugin/)
})

test('diff tracks stable keys, additions, removals and gaps without comparing languages', () => {
  const old = { title: 'Old', removed: 'Discard', same: { a: 1, b: 2 }, gap: 'Hi' }
  const current = { title: 'New', added: 'Extra', same: { b: 2, a: 1 }, gap: 'Hi' }
  const ja = { title: '古い', removed: '削除', same: '同じ', gap: '  ', stale: 'unused' }
  const es = { same: 'igual', gap: 'Hola' }
  const changes = diff(current, { ja, es }, old)
  assert.deepEqual(
    changes.map((c) => [c.key, c.status, c.missing]),
    [
      ['added', 'added', ['ja', 'es']],
      ['gap', 'missing', ['ja']],
      ['removed', 'removed', []],
      ['stale', 'stale', []],
      ['title', 'changed', ['es']],
    ],
  )
  assert.equal(changes[4].previous, 'Old')
  assert.equal(changes[4].translations.ja, '古い')
  assert.equal(changes[2].translations.ja, '削除')
})

test('diff CLI supports stdin, locale selection and JSON output without a TS project', (t) => {
  const root = fixture(t, '')
  rmSync(join(root, 'tsconfig.json'))
  const result = spawnSync(
    process.execPath,
    [
      fileURLToPath(new URL('../dist/cli.js', import.meta.url)),
      'diff',
      '--source',
      '-',
      '--base',
      'en.json',
      '--locale',
      'ja',
      '--json',
    ],
    {
      cwd: root,
      encoding: 'utf8',
      input: JSON.stringify({ welcome: 'Hello', profile: 'Your profile' }),
    },
  )
  assert.equal(result.status, 0, result.stderr)
  assert.deepEqual(JSON.parse(result.stdout), [
    {
      key: 'welcome',
      status: 'changed',
      source: 'Hello',
      previous: 'Welcome',
      translations: { ja: 'ようこそ' },
      missing: [],
    },
  ])
  assert.throws(() => diffProject('mojilint.json', { locale: 'xx' }, root), /No matching/)
})

test('a plugin can supply non-JSON catalogs without its syntax hooks running', (t) => {
  const root = fixture(t, '')
  writeFileSync(join(root, 'en.txt'), 'key=Welcome')
  writeFileSync(join(root, 'ja.txt'), 'other=ようこそ')
  const plugin = {
    name: 'text',
    setup() {
      throw new Error('unexpected AST scan')
    },
    catalogs() {
      return {
        source: 'en.txt',
        translations: ['ja.txt'],
        decode: (text) => Object.fromEntries([text.split('=')]),
      }
    },
  }
  assert.deepEqual(
    diffProject({ plugins: [plugin] }, {}, root).map((c) => c.status),
    ['missing', 'stale'],
  )
})

test('source context is only attached to selected messages and never changes identity', (t) => {
  const dir = fixture(t, '')
  const messages = { welcome: 'Welcome', profile: 'Your profile' }
  const contexts = {
    welcome: [
      { file: 'home.tsx', line: 10, meaning: 'Greeting', heading: 'Sign in', nearby: ['Password'] },
      { file: 'nav.tsx', line: 3, component: 'Link', attribute: 'title' },
    ],
  }
  const snapshot = join(dir, 'snapshot.json')
  writeFileSync(snapshot, JSON.stringify({ messages, contexts }))
  const run = (key) =>
    diffProject('mojilint.json', { snapshot, base: join(dir, 'en.json'), key }, dir)
  assert.deepEqual(run(), [])
  assert.deepEqual(run('welcome')[0].contexts, contexts.welcome)
  assert.equal(run('welcome')[0].status, 'unchanged')
  assert.equal(run('profile')[0].contexts, undefined)
  assert.throws(() => run('typo'), /Unknown message/)
  messages.profile = 'Account'
  contexts.welcome[0].nearby = ['Other']
  writeFileSync(snapshot, JSON.stringify({ messages, contexts }))
  assert.deepEqual(
    run().map((c) => c.key),
    ['profile'],
  )
  writeFileSync(snapshot, JSON.stringify({ messages, contexts: { welcome: 'bad' } }))
  assert.throws(() => run(), /Invalid context/)
})
