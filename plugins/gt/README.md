# @mojilint/gt

This optional plugin checks General Translation v12 projects.

```sh
npm install --save-dev mojilint @mojilint/gt
```

Create `mojilint.config.mjs` beside `gt.config.json` and `tsconfig.json`.

```js
import { defineConfig } from 'mojilint'
import gt from '@mojilint/gt'

export default defineConfig({ plugins: [gt()] })
```

Run `npx mojilint check mojilint.config.mjs` to check the project or `npx mojilint diff mojilint.config.mjs` to review source changes.

For manual retranslation, use `npx mojilint diff mojilint.config.mjs --patch edit.json`. Fill each blank with the translated string or GT message tree. Preview with `npx mojilint apply edit.json mojilint.config.mjs --dry-run`, then repeat without `--dry-run`. The plugin validates ICU placeholders and JSX structure before writing.

- The plugin resolves imports from GT libraries through TypeScript. It recognizes calls through `useGT`, `getGT`, `useMessages` and `getMessages`, static children of `T`, and variable and formatting components. A raw `msg` declaration still needs translation before display.
- `content` optionally restricts translation declarations to specified directories. Each entry is a directory or a directory ending in `/**`. Generated declarations may need a separate entry.
- Set `restrictImports: true` to confine static GT imports to those directories too. Use `allowedImports` for exact module specifiers that may be imported elsewhere. The declaration rule still applies.
- The default `gt.config.json` must supply `defaultLocale`, `locales` and `files.gt.output` with a `[locale]` placeholder. Set `config: false` for code checks alone.
- Catalog checks compare the saved source with each locale. They validate ICU trees, compare variable names and kinds, and check indexed JSX elements and placeholders. Plural categories may vary by language. The ICU dependency is pinned because placeholder traversal uses its internal export.

The plugin does not run extraction, translate content, or infer the behavior of custom wrappers. Configure trusted wrapper exports separately. Diff uses the same file discovery and accepts a fresh source snapshot via `--source`.
