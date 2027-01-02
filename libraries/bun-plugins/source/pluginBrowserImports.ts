import { parse } from '@babel/parser'
import type { BunPlugin, JavaScriptLoader } from 'bun'
import { readFileSync } from 'node:fs'
import * as path from 'node:path'

interface Binding {
  module: string,
  name: string,
}

const libraries = path.resolve(import.meta.dir, '../..')
const entries = new Map([
  ['basis/react', 'react/index.ts'],
  ['basis/react/icons', 'react/icons.ts'],
  ['basis/utilities', 'utilities/index.ts'],
])
const exportsByFile = new Map<string, Map<string, Binding>>()

/**
 * Read the public exports once, including the icon barrel and renamed exports.
 * @param file - Absolute path to a public entry or a re-exported module.
 * @returns Exported names and their defining modules.
 */
function bindings(file: string): Map<string, Binding> {
  const cached = exportsByFile.get(file)
  if (cached) return cached
  const result = new Map<string, Binding>()
  exportsByFile.set(file, result)
  const ast = parse(readFileSync(file, 'utf8'), { plugins: ['typescript', 'jsx'], sourceType: 'module' })
  for (const node of ast.program.body) {
    if (node.type === 'ExportAllDeclaration' && node.exportKind !== 'type') {
      const child = Bun.resolveSync(node.source.value, path.dirname(file))
      // Explicit exports win over star exports, even when an icon shares a component name.
      for (const [name, binding] of bindings(child)) {
        if (!result.has(name)) result.set(name, binding)
      }
    }
    if (node.type !== 'ExportNamedDeclaration' || node.exportKind === 'type') continue
    if (node.declaration?.type === 'ClassDeclaration' && node.declaration.id) {
      const { name } = node.declaration.id
      result.set(name, { module: file, name })
    }
    if (!node.source) continue
    for (const specifier of node.specifiers) {
      if (specifier.type !== 'ExportSpecifier' || specifier.exportKind === 'type') continue
      if (specifier.exported.type !== 'Identifier') continue
      result.set(specifier.exported.name, {
        module: path.resolve(path.dirname(file), node.source.value),
        name: specifier.local.name,
      })
    }
  }
  return result
}

/**
 * Resolve named imports before Bun visits unused style modules or discovers vendors.
 * @param source - Application module source.
 * @param file - Module path used to select TypeScript or JSX syntax.
 * @returns Source with supported named imports resolved.
 */
export function browserImports(source: string, file: string): string {
  if (!source.includes('basis/react') && !source.includes('basis/utilities')) return source
  const ast = parse(source, {
    plugins: file.endsWith('.ts') ? ['typescript'] : ['typescript', 'jsx'],
    sourceType: 'module',
  })
  let output = source
  for (const node of ast.program.body.reverse()) {
    if (node.type !== 'ImportDeclaration' || node.importKind === 'type' || !node.specifiers.length) continue
    const entry = entries.get(node.source.value)
    if (!entry || node.start == null || node.end == null) continue
    const exports = bindings(path.join(libraries, entry))
    const imports: string[] = []
    let hasValues = false
    for (const specifier of node.specifiers) {
      if (specifier.type !== 'ImportSpecifier' || specifier.imported.type !== 'Identifier') break
      if (specifier.start == null || specifier.end == null) break
      if (specifier.importKind === 'type') {
        imports.push(`import { ${source.slice(specifier.start, specifier.end)} } from '${node.source.value}'`)
        continue
      }
      hasValues = true
      const binding = exports.get(specifier.imported.name)
      if (!binding) break
      imports.push(`import { ${binding.name} as ${specifier.local.name} } from ${JSON.stringify(binding.module)}`)
    }
    if (!hasValues || imports.length !== node.specifiers.length) continue
    if (entry === 'react/index.ts') {
      imports.unshift(`import ${JSON.stringify(path.join(libraries, 'react/global.styles.ts'))}`)
    }
    output = output.slice(0, node.start) + imports.join(';\n') + ';' + output.slice(node.end)
  }
  return output
}

/**
 * Fallback for browser builds and modules without an active refresh transform.
 * @returns Browser import plugin.
 */
export function pluginBrowserImports(): BunPlugin {
  return {
    name: 'basis-browser-imports',
    setup(build) {
      if (build.config.target !== 'browser') return
      build.onLoad({ filter: /\.[jt]sx?$/ }, async ({ path: file }) => {
        if (file.includes('/node_modules/') || /\.d\.[jt]s$/.test(file)) return undefined
        const source = await Bun.file(file).text()
        const contents = browserImports(source, file)
        if (contents === source) return undefined
        return { contents, loader: path.extname(file).slice(1) as JavaScriptLoader }
      })
    },
  }
}
