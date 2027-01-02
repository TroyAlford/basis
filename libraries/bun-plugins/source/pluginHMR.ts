import { parse } from '@babel/parser'
import traverse from '@babel/traverse'
import type { BunPlugin, JavaScriptLoader } from 'bun'
import { realpathSync } from 'node:fs'
import * as path from 'node:path'
import { browserImports } from './pluginBrowserImports'
import { servingMode } from './servingMode'

/**
 * Production HMR plugin for Basis applications.
 *
 * React Fast Refresh is development-only: the production `react-refresh` entry
 * throws on import, and production React does not expose the internals refresh
 * needs. Bun still enables HMR for the HTML route, so this plugin takes over the
 * client transform in production:
 *
 * - JSX is compiled to the production `react/jsx-runtime` before Bun sees it, so
 *   Bun does not inject `jsxDEV` or React Refresh.
 * - Top-level class components are registered under stable ids so a module
 *   replacement keeps the component type (and mounted instance state).
 * - Style modules and component modules self-accept; every other module falls
 *   back to Bun's full reload.
 *
 * Instance function fields (for example `onClick = () => …`) are closures owned
 * by each mounted instance and cannot be replaced by copying the prototype.
 * Classes that declare them are treated as unstable, so React remounts the
 * subtree and the new handlers take effect; this deliberately trades local
 * state for handler correctness.
 */
const REGISTER = '__basisHMRRegister'
const RUNTIME = 'basis/react/hmr'
const STYLE_MODULE = /\.styles\.[jt]sx?$/

const LOADER_BY_EXTENSION: Record<string, JavaScriptLoader> = {
  js: 'js',
  jsx: 'jsx',
  ts: 'ts',
  tsx: 'tsx',
}

/** Path segment that owns installed dependencies rather than first-party source. */
const INSTALLED_SEGMENT = 'node_modules'

/** Basis's own source is framework code even when installed under node_modules. */
const BASIS_ROOT = path.resolve(import.meta.dir, '..', '..', '..')

/**
 * Whether a module belongs to an installed dependency rather than first-party
 * source.
 *
 * Bun resolves workspace packages through `node_modules` symlinks, so the
 * lexical path alone cannot distinguish a first-party package from a third-party
 * dependency. Resolve the real path and classify by its owning directory.
 * @param filePath - Absolute module path supplied by Bun.
 * @param basisRoot - Basis package root; defaults to the running package.
 * @returns Whether the module is owned by `node_modules`.
 */
export function isInstalledDependency(filePath: string, basisRoot = BASIS_ROOT): boolean {
  let resolved = filePath
  try {
    resolved = realpathSync(filePath)
  } catch {
    // Virtual or not-yet-written modules keep their declared path.
  }
  const normalized = resolved.replace(/\\/g, '/')
  const relative = path.relative(basisRoot, resolved)
  const withinBasis = relative !== '' && !relative.startsWith('..') && !path.isAbsolute(relative)
  if (withinBasis) {
    return relative.replace(/\\/g, '/').split('/').includes(INSTALLED_SEGMENT)
  }
  return normalized.split('/').includes(INSTALLED_SEGMENT)
}

/** A source edit positioned by absolute offsets. */
interface Edit {
  /** End offset. */
  readonly end: number,
  /** Start offset. */
  readonly start: number,
  /** The replacement text. */
  readonly text: string,
}

/** A transpiler per loader, reused across modules. */
const transpilers = new Map<JavaScriptLoader, Bun.Transpiler>()

/**
 * The Bun transpiler for one loader, configured for the production React JSX
 * runtime without importing Bun's development-only refresh transform.
 * @param loader - The source loader.
 * @returns The cached transpiler.
 */
function transpilerFor(loader: JavaScriptLoader): Bun.Transpiler {
  const cached = transpilers.get(loader)
  if (cached) return cached

  const transpiler = new Bun.Transpiler({
    autoImportJSX: true,
    loader,
    tsconfig: {
      compilerOptions: {
        jsx: 'react-jsx',
        jsxImportSource: 'react',
      },
    },
  })
  transpilers.set(loader, transpiler)
  return transpiler
}

/**
 * The registration statements inserted after one class declaration.
 * @param name - The class binding name.
 * @param id - The stable component id.
 * @param unstable - Whether the class declares runtime-private members.
 * @returns The source text for the registration boundary.
 */
function registrationSource(name: string, id: string, unstable: boolean): string {
  return [
    `\n${name} = ${REGISTER}(${JSON.stringify(id)}, ${name}${unstable ? ', true' : ''});`,
    `\nif (!Object.hasOwn(${name}, "displayName")) ${name}.displayName = ${JSON.stringify(name)};`,
  ].join('')
}

/**
 * Apply non-overlapping source edits from the end backwards so earlier offsets
 * remain valid.
 * @param source - The original source.
 * @param edits - The edits to apply.
 * @returns The edited source.
 */
function applyEdits(source: string, edits: readonly Edit[]): string {
  let result = source
  for (const edit of [...edits].sort((left, right) => right.start - left.start)) {
    result = `${result.slice(0, edit.start)}${edit.text}${result.slice(edit.end)}`
  }
  return result
}

/**
 * Rewrite a module for production HMR.
 *
 * The transform always pre-compiles JSX to the production runtime, even when the
 * module declares no components, so Bun's dev server never sees JSX and never
 * injects its development-only refresh transform. Modules with class components
 * are registered; style modules self-accept so their stylesheet reconciles in
 * place.
 * @param source - The module source.
 * @param filePath - Absolute path to the module.
 * @param cwd - Working directory used to derive stable component ids.
 * @returns The rewritten module, or `null` when Bun should handle it unchanged.
 */
export function transformProductionModule(
  source: string,
  filePath: string,
  cwd: string,
): { contents: string, loader: JavaScriptLoader } | null {
  const extension = path.extname(filePath).slice(1)
  const loader = LOADER_BY_EXTENSION[extension] ?? 'js'
  const isStyle = STYLE_MODULE.test(filePath)
  const isJsx = extension === 'jsx' || extension === 'tsx'

  const ast = parse(source, {
    plugins: isJsx ? ['jsx', 'typescript'] : ['typescript'],
    sourceType: 'module',
  })

  const id = path.relative(cwd, filePath).split(path.sep).join('/')
  const processed = new Set<string>()
  const edits: Edit[] = []

  traverse(ast, {
    ClassDeclaration(path_) {
      const { node, parentPath } = path_
      if (!node.id) return

      const atProgramScope = parentPath?.isProgram()
        || ((parentPath?.isExportNamedDeclaration() || parentPath?.isExportDefaultDeclaration())
          && parentPath.parentPath?.isProgram())
      if (!atProgramScope) return

      const name = node.id.name
      if (processed.has(name)) return
      processed.add(name)

      /*
       * Private class members carry a per-class brand. A new class's private
       * methods cannot run against an instance of the old class, so those
       * components cannot be merged in place. Registration marks them unstable:
       * the runtime returns the new class and React remounts that subtree.
       */
      const unstable = node.body.body.some(member => {
        if ('key' in member && member.key?.type === 'PrivateName') return true
        if (!('value' in member)) return false
        return member.value?.type === 'ArrowFunctionExpression'
          || member.value?.type === 'FunctionExpression'
      })
      const registration = registrationSource(name, `${id}:${name}`, unstable)

      if (parentPath?.isExportDefaultDeclaration()) {
        /*
         * `export default class App` exports the class value, not a live binding,
         * so assigning the stable class back to `App` would leave the default
         * export pointing at the newly evaluated class. Drop the `export default`
         * prefix, then re-export the stable binding after registration.
         */
        edits.push({ end: node.start ?? 0, start: parentPath.node.start ?? 0, text: '' })
        edits.push({
          end: node.end ?? 0,
          start: node.end ?? 0,
          text: `${registration}\nexport default ${name};`,
        })
        return
      }

      if (parentPath?.isExportNamedDeclaration()) {
        /*
         * Named class exports are live bindings; insert the registration after
         * the export declaration so the binding and the export both update.
         */
        const end = parentPath.node.end ?? node.end ?? 0
        edits.push({ end, start: end, text: registration })
        return
      }

      const end = node.end ?? 0
      edits.push({ end, start: end, text: registration })
    },
  })

  const hasClasses = processed.size > 0
  if (!hasClasses && !isStyle && !isJsx) return null

  let rewritten = applyEdits(source, edits)
  if (hasClasses) {
    rewritten = `import { register as ${REGISTER} } from ${JSON.stringify(RUNTIME)};\n${rewritten}`
  }

  if (hasClasses || isStyle) {
    rewritten += '\nif (import.meta.hot) import.meta.hot.accept();\n'
  }

  /*
   * Bun.Transpiler resolves `import.meta.hot` against its own build context and
   * dead-code-eliminates it when it is not running the dev server. Shield every
   * occurrence while TypeScript/JSX is stripped, then restore it so the accept
   * boundary survives the production build.
   */
  const hot = `__BASIS_IMPORT_META_HOT_${Math.random().toString(36).slice(2)}__`
  const contents = transpilerFor(loader)
    .transformSync(rewritten.replaceAll('import.meta.hot', hot))
    .replaceAll(hot, 'import.meta.hot')

  return { contents, loader: 'js' }
}

/**
 * Options for the production HMR plugin.
 */
export interface PluginHMROptions {
  /**
   * Run the class-component HMR transform outside production. Vendor-backed
   * preview deployments use this to keep class state with a production React
   * vendor build instead of React Refresh.
   */
  force?: boolean,
}

/**
 * A Bun plugin that replaces React Fast Refresh with Basis's production class
 * component HMR. It is inert outside the browser target, or outside production
 * mode unless {@link PluginHMROptions.force} is set.
 * @param options - Plugin options.
 * @param options.force - Run the transform outside production.
 * @returns The plugin.
 */
export const pluginHMR = ({ force = false }: PluginHMROptions = {}): BunPlugin => ({
  name: 'basis-production-hmr',
  setup(build) {
    if (build.config.target !== 'browser') return
    if (!force && servingMode() !== 'production') return

    /*
     * Bun's live HTML server selects development React even for production previews.
     * Vendor-backed builds resolve these imports before the loader runs.
     */
    const runtime = new Bun.Transpiler({ define: { 'process.env.NODE_ENV': '"production"' }, loader: 'js' })
    build.onLoad({ filter: /\/node_modules\/(?:react|react-dom|scheduler)\/[^/]+\.js$/ }, async args => ({
      contents: runtime.transformSync(await Bun.file(args.path).text()),
      loader: 'js',
    }))

    build.onLoad({ filter: /\.[jt]sx?$/ }, async args => {
      if (isInstalledDependency(args.path) || /\.d\.[jt]s$/.test(args.path)) return undefined

      const original = await Bun.file(args.path).text()
      const source = browserImports(original, args.path)
      const transformed = transformProductionModule(source, args.path, process.cwd())
      if (transformed) return transformed
      if (source === original) return undefined
      return { contents: source, loader: LOADER_BY_EXTENSION[path.extname(args.path).slice(1)] ?? 'js' }
    })
  },
})
