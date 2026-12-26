import type { BunPlugin } from 'bun'
import { relative } from 'node:path'

interface StylesheetOptions {
  compile: (filename: string, minify: boolean) => string | Promise<string>,
  filter: RegExp,
  minify?: boolean,
  name: string,
}

/**
 * Inline compiled CSS into a browser stylesheet and watch its source.
 * @param options - Compiler and loader options.
 * @returns The Bun stylesheet plugin.
 */
export function stylesheetPlugin(options: StylesheetOptions): BunPlugin {
  const { compile, filter, minify = Bun.env.NODE_ENV === 'production', name } = options
  return {
    name,
    setup(build) {
      build.onLoad({ filter }, async ({ path }) => {
        if (build.config.target !== 'browser') return { contents: '', loader: 'js' }
        const css = await compile(path, minify)
        return {
          contents: `
            const style = document.createElement('style');
            style.dataset.path = ${JSON.stringify(relative(process.cwd(), path))};
            style.textContent = ${JSON.stringify(css)};
            document.head.appendChild(style);
          `,
          loader: 'js',
          watchFiles: [path],
        }
      })
    },
  }
}
