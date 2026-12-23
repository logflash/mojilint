import { spawnSync } from 'node:child_process'
import { copyFileSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import assert from 'node:assert/strict'

const cli = fileURLToPath(new URL('../bin/mojilint.js', import.meta.url))

// Capture the real CLI once. Browser interactions only replay these files and transcripts.
export function captureWorkflow() {
  const cwd = mkdtempSync(join(tmpdir(), 'mojilint-demo-'))
  const read = (name) => readFileSync(join(cwd, name), 'utf8').trimEnd()
  const write = (name, value) =>
    writeFileSync(join(cwd, name), JSON.stringify(value, null, 2) + '\n')
  const copy = (path, name) => copyFileSync(new URL(path, import.meta.url), join(cwd, name))
  const run = (args, expected = 0) => {
    const result = spawnSync(process.execPath, [cli, ...args], { cwd, encoding: 'utf8' })
    if (result.error) throw result.error
    const command = 'mojilint ' + args.join(' ')
    const output = (result.stdout + result.stderr).trimEnd()
    assert.equal(result.status, expected, command + '\n' + output)
    return { command, output, exit: result.status }
  }
  try {
    for (const name of ['Profile.tsx', 'messages.ts', 'tsconfig.json', 'mojilint.json'])
      copy('./examples/' + name, name)
    for (const name of ['es.json', 'ja.json']) copy('./content/' + name, name)
    const previous = { save: 'Save changes', cancel: 'Cancel' }
    write('en.json', previous)
    const original = read('Profile.tsx')
    const issue = run(['check'], 1)
    assert.match(issue.output, /Profile\.tsx:4:18 \[literal\]/)
    copy('./examples/Localized.tsx', 'Profile.tsx')
    const fixed = read('Profile.tsx')
    const clean = run(['check'])

    copyFileSync(join(cwd, 'en.json'), join(cwd, 'previous-en.json'))
    copy('./content/en.json', 'en.json')
    const diff = run(['diff', '--base', 'previous-en.json', '--patch', 'edit.json'])
    const blank = read('edit.json')
    const patch = JSON.parse(blank)
    assert.deepEqual(patch.translations, { save: { es: '', ja: '' } })
    // A translator supplies these two values, preserving the CLI's revision.
    const translations = { es: 'Guardar todos los cambios', ja: 'すべての変更を保存' }
    patch.translations.save = translations
    write('edit.json', patch)
    const filled = read('edit.json')
    const catalogs = () => ({ 'es.json': read('es.json'), 'ja.json': read('ja.json') })
    const before = catalogs()
    const preview = run(['apply', 'edit.json', '--dry-run'])
    assert.deepEqual(catalogs(), before)
    const apply = run(['apply', 'edit.json'])
    const after = catalogs()
    for (const [locale, save] of Object.entries(translations)) {
      const file = locale + '.json'
      assert.deepEqual(JSON.parse(after[file]), { ...JSON.parse(before[file]), save })
    }
    const verify = run(['check'])
    return {
      config: read('mojilint.json'),
      check: [
        { files: { 'Profile.tsx': original }, run: issue, next: 'Edit source & recheck' },
        { files: { 'Profile.tsx': fixed }, run: clean, next: 'Continue to Diff' },
      ],
      diff: [
        {
          files: { 'previous-en.json': read('previous-en.json'), 'en.json': read('en.json') },
          run: diff,
          next: 'View edit.json',
        },
        { files: { 'edit.json': blank }, run: diff, next: 'Continue to Apply' },
      ],
      apply: [
        {
          files: { 'edit.json': blank },
          note: 'The translator fills in the two empty strings.',
          next: 'Show manual edits',
        },
        {
          files: { 'edit.json': filled },
          note: 'Only the Spanish and Japanese values changed.',
          next: 'Run dry run',
        },
        { files: before, run: preview, next: 'Apply patch' },
        { files: after, run: apply, next: 'Run check' },
        { files: after, run: verify, next: 'Start over' },
      ],
    }
  } finally {
    rmSync(cwd, { recursive: true, force: true })
  }
}
