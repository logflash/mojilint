/** Extract the distinct normalized characters in the string values of a catalog. */
export function catalogCharacters(
  catalog: unknown,
  options: { extra?: string; nonAscii?: boolean } = {},
) {
  const characters = new Set<string>()
  function visit(value: unknown) {
    if (typeof value === 'string') {
      for (const char of value.normalize('NFC')) {
        if (!options.nonAscii || char.codePointAt(0)! > 127) characters.add(char)
      }
    } else if (value && typeof value === 'object') {
      for (const child of Object.values(value)) visit(child)
    }
  }
  visit(options.extra)
  visit(catalog)
  return [...characters].sort((a, b) => a.codePointAt(0)! - b.codePointAt(0)!)
}

export function missingCharacters(required: Iterable<string>, codepoints: Iterable<number>) {
  const supported = new Set(codepoints)
  return [...required].filter((char) => !supported.has(char.codePointAt(0)!))
}
