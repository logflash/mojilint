import assert from 'node:assert/strict'
import { test } from 'node:test'
import { cpSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { spawnSync } from 'node:child_process'
import { check, diff, diffProject } from '../dist/index.js'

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
