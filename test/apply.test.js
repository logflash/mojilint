import assert from 'node:assert/strict'
import { test } from 'node:test'
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { spawnSync } from 'node:child_process'
import { fileURLToPath } from 'node:url'
import { applyProject, createPatch, diffProject, applyFiles } from '../dist/index.js'
import { commitCatalogs } from '../dist/catalog-write.js'

function fixture(t) {
  const root = mkdtempSync(join(tmpdir(), 'mojilint-apply-'))
  t.after(() => rmSync(root, { recursive: true, force: true }))
  const put = (file, value) =>
    writeFileSync(join(root, file), typeof value === 'string' ? value : JSON.stringify(value))
  const read = (file) => readFileSync(join(root, file), 'utf8')
  const files = { source: 'en.json', translations: ['es.json', 'ja.json'] }
  put('mojilint.json', { catalogs: files })
  put('en.json', { a: 'Old', keep: 'Keep' })
  put('es.json', '\uFEFF{\r\n\t"a": "Viejo",\r\n\t"keep": "\\u0041"\r\n}\r\n')
  put('ja.json', '{"a":"古い","keep":"保つ"}')
  const cli = (args, input) =>
    spawnSync(
      process.execPath,
      [fileURLToPath(new URL('../dist/cli.js', import.meta.url)), ...args],
      { cwd: root, input, encoding: 'utf8' },
    )
  return { root, put, read, files, cli }
}

test('diff creates a small patch and apply previews and replaces hash keys from a snapshot', (t) => {
  const { cli, read, put } = fixture(t)
  const snapshot = JSON.stringify({
    messages: { b: 'New', keep: 'Keep' },
    contexts: { b: [{ file: 'story.md', meaning: 'Hint' }] },
  })
  const args = ['diff', '--snapshot', '-', '--base', 'en.json', '--patch', 'edit.json']
  const result = cli(args, snapshot)
  assert.equal(result.status, 0, result.stderr)
  assert.match(result.stdout, /Hint/)
  const patch = JSON.parse(read('edit.json'))
  assert.deepEqual(patch.translations, { b: { es: '', ja: '' } })
  assert.deepEqual(patch.remove, ['a'])
  assert.doesNotMatch(read('edit.json'), /Hint|Keep|Viejo/)
  patch.translations.b = { es: 'Nuevo', ja: '新しい' }
  put('edit.json', patch)
  assert.equal(cli(args, snapshot).status, 2)
  const before = ['en.json', 'es.json', 'ja.json'].map(read)
  const apply = ['apply', 'edit.json', '--snapshot', '-', '--json']
  const preview = cli([...apply, '--dry-run'], snapshot)
  assert.equal(preview.status, 0, preview.stderr)
  assert.equal(JSON.parse(preview.stdout).length, 4)
  assert.deepEqual(['en.json', 'es.json', 'ja.json'].map(read), before)
  const applied = cli(apply, snapshot)
  assert.equal(applied.status, 0, applied.stderr)
  assert.equal(applied.stdout, preview.stdout)
  assert.equal(read('es.json'), '\uFEFF{\r\n\t"b": "Nuevo",\r\n\t"keep": "\\u0041"\r\n}\r\n')
  assert.equal(read('ja.json'), '{"b":"新しい","keep":"保つ"}')
  assert.equal(read('en.json'), before[0])
  assert.match(cli(apply, snapshot).stderr, /Stale/)
  assert.equal(cli(['diff', '--snapshot', '-', '--json'], snapshot).stdout.trim(), '[]')
})

test('stable keys require a fresh revision, unrelated edits survive', (t) => {
  const { root, put, read } = fixture(t)
  const patch = createPatch(diffProject('mojilint.json', { key: 'a' }, root))
  patch.translations.a = { ja: '更新' }
  const run = () => applyProject(patch, 'mojilint.json', {}, root)
  put('en.json', { a: 'Changed', keep: 'Keep' })
  assert.throws(run, /Stale/)
  put('en.json', { a: 'Old', keep: 'Keep' })
  put('ja.json', { a: '変更', keep: '維持' })
  assert.throws(run, /Stale/)
  put('ja.json', { a: '古い', keep: '維持' })
  assert.equal(run()[0].action, 'update')
  assert.deepEqual(JSON.parse(read('ja.json')), { a: '更新', keep: '維持' })
})

test('rejects invalid patches and duplicate keys before writing anything', (t) => {
  const { root, put, read, files } = fixture(t)
  const before = read('es.json')
  const source = { new: 'New', keep: 'Keep' }
  const run = (patch) => applyFiles(files, root, patch, { source })
  for (const patch of [
    { remove: ['a'], translations: { new: { es: 'Hola', ja: ' ' } } },
    { remove: ['keep'] },
    { remove: ['bad'] },
    { remove: ['a', 'a'] },
    { remove: ['a'], translations: { a: { ja: 'x' } } },
    { translations: { typo: { es: 'x' } } },
    { translations: { new: { fr: 'Salut' } } },
    { translations: { keep: { es: 'conflict' } } },
    { translations: { new: { es: ['bad'] } } },
    { translations: { new: {} } },
    { remove: ['a'], typo: true },
  ])
    assert.throws(() => run(patch))
  put('patch.json', '{"translations":{"new":{"ja":"A","ja":"B"}}}')
  assert.throws(() => run(join(root, 'patch.json')), /Duplicate/)
  put('ja.json', '{"a":"A","a":"B"}')
  assert.throws(() => run({ remove: ['a'] }), /Duplicate/)
  assert.equal(read('es.json'), before)
  assert.throws(
    () => applyFiles({ ...files, translations: ['en.json'] }, root, { remove: [] }),
    /Unsafe/,
  )
})

test('stdin patches work with empty catalogs and special JSON keys', (t) => {
  const { put, read, cli } = fixture(t)
  put('en.json', '{"__proto__":"Hello","constructor":"World"}')
  put('ja.json', '{}')
  const result = cli(
    ['apply', '-'],
    '{"translations":{"__proto__":{"ja":"やあ"},"constructor":{"ja":"世界"}}}',
  )
  assert.equal(result.status, 0, result.stderr)
  assert.equal(read('ja.json'), '{"__proto__":"やあ","constructor":"世界"}')
})

test('custom formats require a round-tripping encoder', (t) => {
  const { root, files, put, read } = fixture(t)
  put('es.json', 'x=Hola')
  const custom = {
    ...files,
    translations: { es: 'es.json' },
    decode: (text) => Object.fromEntries(text.split(',').map((item) => item.split('='))),
  }
  const run = () =>
    applyFiles(
      custom,
      root,
      { translations: { y: { es: 'Adiós' } } },
      { source: { x: 'Hello', y: 'Bye' } },
    )
  assert.throws(run, /encode/)
  custom.encode = () => 'x=Hola'
  assert.throws(run, /round trip/)
  custom.encode = (data) =>
    Object.entries(data)
      .map((pair) => pair.join('='))
      .join(',')
  run()
  assert.equal(read('es.json'), 'x=Hola,y=Adiós')
})

test('a concurrent change to the second catalog rolls back the first', (t) => {
  const { root, read } = fixture(t)
  const files = readdirSync(root)
  const original = read('es.json')
  const writes = ['es.json', 'ja.json'].map((file) => ({
    path: join(root, file),
    before: original,
    after: '{}',
    mode: 0o644,
  }))
  assert.throws(() => commitCatalogs(writes), /changed during apply/)
  assert.equal(read('es.json'), original)
  assert.deepEqual(readdirSync(root), files)
})
