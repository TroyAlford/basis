import type { BunPlugin } from 'bun'
import less from 'less'
import * as path from 'node:path'
import { stylesheetPlugin } from './stylesheetPlugin'

interface PluginLESSOptions {
  /**
   * Whether to minify the CSS output
   * @default true in production, false otherwise
   */
  minify?: boolean,
}

/**
 * A Bun build plugin that compiles LESS files into CSS.
 * The plugin automatically handles .less file imports in your JavaScript/TypeScript code.
 * The CSS is always inlined in a style tag.
 * @param options Configuration options for the plugin
 * @returns A Bun build plugin that handles LESS compilation
 * @example Basic usage in Bun build configuration
 * ```typescript
 * import { build } from "bun";
 * import { pluginLESS } from "./pluginLESS";
 *
 * await build({
 *   entrypoints: ['./src/index.ts'],
 *   plugins: [pluginLESS()]
 * });
 * ```
 */
export function pluginLESS(options: PluginLESSOptions = {}): BunPlugin {
  return stylesheetPlugin({
    compile: async (filename, minify) => {
      const source = await Bun.file(filename).text()
      const result = await less.render(source, {
        compress: minify,
        filename,
        javascriptEnabled: true,
        paths: [path.resolve(process.cwd(), 'node_modules')],
      })
      return result.css
    },
    filter: /\.less$/,
    name: 'less',
    ...options,
  })
}
