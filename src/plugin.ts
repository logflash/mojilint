import type ts from 'typescript'
import type { CatalogFiles } from './diff.js'

export interface PluginContext {
  root: string
  program: ts.Program
  checker: ts.TypeChecker
  ts: typeof ts
  report(location: ts.Node | string, rule: string, message: string): void
}

/** Hooks are synchronous and scoped to a single check. */
export interface Hooks {
  visit?(node: ts.Node): void
  /** Approve a particular value at a display boundary. Descendants are still visited. */
  accepts?(node: ts.Node): boolean
  finish?(): void
}

export interface Plugin {
  name: string
  catalogs?(root: string): CatalogFiles | undefined
  setup(context: PluginContext): Hooks
}
