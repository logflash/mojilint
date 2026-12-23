# Mojilint

**Catch untranslated text before it ships.**

Mojilint traces user-facing text in TypeScript and JSX back to its source, flagging strings that bypass translation while allowing _invariant_ text (e.g., brand names).

It uses the TypeScript compiler to follow imports, aliases and expressions. The core works with any i18n library and depends only on TypeScript.

## Installation

Use Node.js 20 or later. Install Mojilint in your TypeScript project.

```sh
npm install --save-dev mojilint
```

Create a `mojilint.json` file beside your `tsconfig.json`. Start with `{}` for the default checks, then [configure your translation functions](#configure-a-project).

```sh
npx mojilint check
```

For General Translation v12, install `@mojilint/gt` as a dev dependency too and follow the [plugin example](#plugins).

## Try the example from source

From the repository root with pnpm 10:

```sh
pnpm install --frozen-lockfile
pnpm -r --include-workspace-root test
pnpm example
```

In [example/Profile.tsx](example/Profile.tsx), replace `{welcome}` with `Hello` and run `pnpm example` again. The diagnostic includes the file, position, rule, and source of the text.

## Configure a project

Run `mojilint check [path/to/mojilint.json]` using the built CLI. With no argument it reads `mojilint.json` in the current directory. Paths are relative to that config.

```json
{
  "project": "tsconfig.json",
  "translators": ["./messages.ts#translate"],
  "invariants": ["./messages.ts#brand"],
  "dynamic": ["./messages.ts#displayName"],
  "attributes": ["tooltip"],
  "catalogs": { "source": "en.json", "translations": ["ja.json"] }
}
```

All fields are optional. The selected TypeScript project determines which files are checked. The three lists of functions document why their results are trusted. Use a local file and an exported function name separated by `#`. Imported aliases work. An unrelated function with the same name does not inherit trust. Keep these functions narrow since Mojilint trusts their outputs without analyzing their implementations.

`attributes` extends the built-in set of user-facing JSX attributes. The optional catalog check requires a nonempty string in every translation file for each key in the flat source JSON file.

The CLI exits with 0 for success, 1 for findings, and 2 for invalid input. The JavaScript API exports `check(configPath)`, which returns an array of findings and throws for invalid configuration.

## Enforce branded text

Use `typed` in place of the three trusted function lists if your app already distinguishes untranslated source strings from displayable text. For example, `types.ts` could export three distinct branded strings and `type Visible = Translated | Fixed`.

```json
{
  "typed": {
    "module": "src/types.ts",
    "source": "Source",
    "display": "Visible",
    "origins": {
      "Source": ["src/content.ts"],
      "Translated": ["src/translate.ts"],
      "Fixed": ["src/brands.ts"]
    },
    "sourceProps": { "Message": ["source"] },
    "textMaps": ["captions"],
    "css": ["src/**/*.css"]
  }
}
```

List each brand in `origins` with the files allowed to assert that type. Use an empty list to forbid assertions. A `Message` component here accepts a raw source through its `source` prop, but ordinary display positions require displayable values. Every property of a `captions` object is checked as text. The CSS patterns enable checks for generated text. Use project-relative paths with forward slashes. See [TypedPolicy](src/typed.ts) for narrowly scoped script, element and metadata exceptions.

Use top-level `attributes` for custom JSX props and `typed.metadataFields` for additional object keys that contain display text, such as a page summary.

## Review source changes

```sh
mojilint diff
mojilint diff example/mojilint.json --locale ja --json
mojilint diff --base previous-en.json
mojilint diff --source - --base en.json < next-en.json
mojilint diff --snapshot snapshot.json --base en.json --key run
```

Diff is read-only. It needs catalogs but no TypeScript project or Git history. By default it reports missing or blank translations and stale target keys. Give it a previous source catalog with `--base` to include added, removed and changed messages. The output includes the existing translations for review. It cannot tell whether a translator already reviewed a changed source. A changed hash appears as a removal and an addition, with no guessed pairing.

Config paths are relative to the config file. CLI overrides are relative to the working directory. A single dash reads standard input. Use `--json` for an array of changes. The command exits successfully even when there are changes.

The API `diff(source, translationsByLocale, previousSource?)` compares top-level keys and treats structured values as opaque messages. For nested or non-JSON formats, supply a plugin with `catalogs(root)` returning `{source, translations, decode}`. The translations can be a locale-to-file map or an array of filenames such as `ja.json`. The optional decoder receives the file text and path and returns a keyed object.

An extractor can pass a snapshot file or pipe it through `--snapshot -`. Use `--key` to inspect a message even when unchanged.

```json
{
  "messages": { "run": "Run" },
  "contexts": {
    "run": [{ "file": "Editor.tsx", "line": 8, "component": "Button", "meaning": "Execute code" }]
  }
}
```

Each key can have several locations. Optional hints include `heading`, `attribute`, `nearby` (an array of strings) and `snippet`. They help reviewers interpret the text without changing message identity. Use distinct message keys for distinct meanings.

## Review wording

Use `mojilint diff --memory` to see a close match from the previous source or the current catalogs. To enable this for every review and include relevant terminology, add this field to your config.

```json
{
  "review": {
    "memory": true,
    "glossary": {
      "Acme": { "invariant": true },
      "Save": { "preferred": { "es": "Guardar" }, "guidance": "For saving edits" }
    }
  }
}
```

Mojilint compares character pairs in plain strings and skips short or ambiguous matches. A removed key and its likely successor appear together when each is the other's best match. JSON retains both rows. Suggestions leave patch values empty and require no separate database.

Use `--key` to narrow the output and patch while preserving the full diff's ranking. Glossary terms match within continuous Chinese, Japanese and Korean text. Latin terms retain word boundaries, so `MIT` matches in `MITの` and skips `submit`.

Extractors can give each snapshot location a `role` such as `toolbar.save` and an optional `identity` describing the meaning used to generate its key. Memory pairs keys with the same explicit identity or two keys without identities. Conflicting identities suppress suggestions. Include locations for retired keys in the snapshot to preserve their explicit identities during review.

Run `mojilint diff --snapshot snapshot.json --ambiguities` to list keys shared across roles, including unchanged messages. Split a key in the source only when its meanings require different translations.

## Apply translations

Generate a patch while reviewing the diff. Fill in the empty values in `edit.json`, preview it, then apply it.

```sh
mojilint diff --base previous-en.json --patch edit.json
mojilint apply edit.json --dry-run
mojilint apply edit.json
mojilint check
```

The patch includes only the affected keys. Leave the generated `revision` and `remove` list intact. The revision covers the current source and existing translations for those keys. If one changes, regenerate the patch and review the conflict. Unrelated edits are preserved. A new hash and a retired hash are handled independently.

Use `--key` to edit one message. `--patch` creates a new file and refuses to overwrite one. Use `--patch -` for just the template on stdout. Generate patches across all locales, then omit any locale you want to defer from a translation entry. Blank values are rejected. For a changed source under a stable key, review each translation and fill in the old wording if it still fits.

For a custom config use `mojilint apply edit.json mojilint.config.mjs`. If you used `--source` or `--snapshot`, supply the same current source to apply. Mojilint only writes target catalogs. Refresh your saved source through your extractor. `--json` reports the edits and `--dry-run` validates them without writing.

For small manual edits you can omit the revision when filling missing translations or deleting keys absent from the current source.

```json
{
  "remove": ["oldKey"],
  "translations": { "newKey": { "es": "Abrir", "ja": "開く" } }
}
```

Call `createPatch(changes)` on the full result of `diffProject`, then `applyProject(patch, config, { dryRun: true })` with a patch object or filename. The default writer edits top-level JSON catalogs. Custom providers must pair `decode` with `encode(catalog, original, path)`. Structured messages require a provider with `validateTranslation(source, translation)` that throws on invalid values. All edits are validated before replacing any files. A failed replacement triggers rollback of previous replacements. Multi-file writes cannot guarantee recovery after a process crash.

## Content and fonts

`collectMdx` takes a parsed MDX tree and a [content policy](src/mdx.ts). The host chooses the parser, component rules and message IDs. `catalogCharacters` collects normalized characters from nested string values. Pass the result and the code points from your font reader to `missingCharacters` to find gaps in coverage.

## Plugins

An executable config exports a default object. Pass its path explicitly, for example `mojilint check mojilint.config.js`. JavaScript works on all supported Node versions. TypeScript configs require a Node version or loader with TypeScript support. Only load trusted configurations.

```js
import { defineConfig } from 'mojilint'
import gt from '@mojilint/gt'

export default defineConfig({
  plugins: [gt({ config: './gt.config.json', content: ['src/content/**'] })],
})
```

See [the optional GT plugin](plugins/gt/README.md) and [the plugin interface](src/plugin.ts). Each plugin supplies a unique name and a synchronous `setup` function. It receives TypeScript, the program, the type checker, the config directory and a diagnostics reporter. Its optional hooks visit each syntax node, approve individual display values and finalize findings. Approving a value leaves its descendants subject to analysis. Diff calls only the catalog provider.

## Scope

This initial version checks JSX children, common display attributes, selected DOM writes and canvas text. It follows constant aliases, conditional branches, concatenation, template literals and common string transformations. It accepts numeric values and punctuation. An expression whose origin cannot be established can produce a diagnostic even if it is safe.

Run the TypeScript checker alongside Mojilint. Static checks cannot prove linguistic correctness or cover every string generated at runtime. MDX needs a host extractor, and structured catalog checks depend on the selected plugin.
