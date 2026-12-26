import type { BunPlugin } from 'bun'
import * as sass from 'sass'
import { stylesheetPlugin } from './stylesheetPlugin'

interface PluginSASSOptions {
  /**
   * Whether to minify the CSS output
   * @default true in production, false otherwise
   */
  minify?: boolean,
}

/**
 * A Bun build plugin that compiles SASS/SCSS files into CSS.
 * The plugin automatically handles .scss file imports in your JavaScript/TypeScript code.
 * The CSS is always inlined in a style tag.
 * @param options Configuration options for the plugin
 * @returns A Bun build plugin that handles SASS/SCSS compilation
 * @example Basic usage in Bun build configuration
 * ```typescript
 * import { build } from "bun";
 * import { pluginSASS } from "./pluginSASS";
 *
 * await build({
 *   entrypoints: ['./src/index.ts'],
 *   plugins: [pluginSASS()]
 * });
 * ```
 */
export function pluginSASS(options: PluginSASSOptions = {}): BunPlugin {
  return stylesheetPlugin({
    compile: (filename, minify) => sass.compile(filename, { style: minify ? 'compressed' : 'expanded' }).css,
    filter: /\.scss$/,
    name: 'scss',
    ...options,
  })
}
