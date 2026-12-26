import { expect } from 'bun:test'
import { existsSync, mkdirSync, readdirSync, symlinkSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import type { Page } from 'playwright'
import type { ServerHandle } from './server'
import { tempDirectory } from './tempDirectory'

const repoRoot = join(import.meta.dir, '..', '..')

/**
 * Prepare a production application under the testing preload's temporary root.
 * @param mode - The serving or HMR behavior being exercised.
 * @returns The application directory.
 */
export function applicationFixture(mode: 'native' | 'production' | 'hmr' | 'isolated' | 'workspace'): string {
  const directory = tempDirectory(`basis-${mode}-`)
  const hmr = mode !== 'production' && mode !== 'native'
  const heading = mode === 'native' ? 'Native' : mode === 'production' ? 'Production' : 'Application'
  const title = {
    hmr: 'Production HMR',
    isolated: 'Production HMR',
    native: 'Native Production',
    production: 'Production Runtime',
    workspace: 'Workspace HMR',
  }[mode]
  if (mode === 'workspace') {
    const modules = join(directory, 'node_modules')
    mkdirSync(modules, { recursive: true })
    for (const name of readdirSync(join(repoRoot, 'node_modules'))) {
      if (name === '.bin' || name === 'widget') continue
      symlinkSync(join(repoRoot, 'node_modules', name), join(modules, name), 'dir')
    }
    if (!existsSync(join(modules, 'basis'))) symlinkSync(repoRoot, join(modules, 'basis'), 'dir')

    const widget = join(directory, 'packages', 'widget')
    mkdirSync(widget, { recursive: true })
    writeFileSync(join(widget, 'package.json'), JSON.stringify({
      main: 'index.tsx',
      name: 'widget',
      private: true,
      type: 'module',
    }))
    writeFileSync(join(widget, 'index.tsx'), `
  import { Component } from ${JSON.stringify(join(repoRoot, 'libraries', 'react', 'index.ts'))}
  import * as React from 'react'

  export class Widget extends Component {
    static displayName = 'Widget'
    state = { count: 0 }
    increment() { this.setState({ count: this.state.count + 1 }) }
    content() {
      return (
        <div data-testid="widget">
          <span>Widget {this.state.count}</span>
          <button onClick={() => this.increment()}>widget+</button>
        </div>
      )
    }
  }
    `.trim())
    symlinkSync(widget, join(modules, 'widget'), 'dir')
  } else {
    symlinkSync(join(repoRoot, 'node_modules'), join(directory, 'node_modules'), 'dir')
  }

  const plugin = mode === 'isolated' ? './serve-plugin.ts' : 'basis/serve'
  writeFileSync(join(directory, 'bunfig.toml'), `[serve.static]\nplugins = ["${plugin}"]\n`)
  if (mode === 'isolated') {
    writeFileSync(join(directory, 'serve-plugin.ts'), `
import type { BunPlugin } from 'bun'
import { pluginHMR, pluginMarkdown, pluginSASS } from 'basis/serve'

const plugin: BunPlugin = {
    name: 'basis-hmr-test',
    setup(build) {
      for (const composed of [pluginSASS(), pluginMarkdown(), pluginHMR()]) composed.setup(build)
    },
}

export default plugin
    `.trim())
  }
  writeFileSync(join(directory, 'serve.ts'), `
import { Server } from ${JSON.stringify(join(repoRoot, 'libraries', 'server', 'source', 'Server.ts'))}

new Server().root(import.meta.dir).main('./Application.tsx').title('${title}').start(${hmr ? '{ hmr: true }' : ''})
  `.trim())

  const componentModule = JSON.stringify(join(repoRoot, 'libraries', 'react', 'index.ts'))
  if (mode === 'workspace') {
    writeFileSync(join(directory, 'Application.tsx'), `
import { Component } from ${componentModule}
import * as React from 'react'
import { Widget } from 'widget'

export class Application extends Component {
    static displayName = 'Application'
    componentDidMount() {
      super.componentDidMount()
      globalThis.__basisHydrated = true
    }
    content() {
      return <main><h1>Workspace</h1><Widget /></main>
    }
}
    `.trim())
    return directory
  }
  writeFileSync(join(directory, 'Application.tsx'), `
import { Component } from ${componentModule}
import * as React from 'react'

export class Application extends Component {
  static displayName = "Application"
  state = { count: 0 }
  componentDidMount() {
    super.componentDidMount()
    globalThis.__basisHydrated = true
  }
  increment() { this.setState({ count: this.state.count + 1 }) }
  content() {
    return <div>
      <h1>${heading} {this.state.count}</h1>
      <button onClick={() => this.increment()}>increment</button>
    </div>
  }
}
  `.trim())
  return directory
}

/**
 * Exercise a hydrated counter and check browser errors during the same visit.
 * @param app - Running application.
 * @param heading - Initial heading text.
 * @param update - Optional hot replacement assertions.
 */
export async function visitCounter(
  app: ServerHandle,
  heading: string,
  update?: (page: Page) => Promise<void>,
): Promise<void> {
  const errors: string[] = []
  const sockets: string[] = []
  const requests: string[] = []
  await app.visit('/', {
    init: page => {
      page.on('console', message => {
        if (message.type() === 'error') errors.push(message.text())
      })
      page.on('pageerror', error => { errors.push(error.message) })
      page.on('websocket', socket => { sockets.push(socket.url()) })
      page.on('request', request => {
        if (request.url().includes('/_bun/')) requests.push(request.url())
      })
    },
  }, async page => {
    await page.waitForSelector('h1')
    await page.waitForFunction(() => (globalThis as { __basisHydrated?: boolean }).__basisHydrated === true)
    expect(await page.textContent('h1')).toBe(`${heading} 0`)
    await page.click('button')
    await page.waitForFunction(title => document.querySelector('h1')?.textContent === `${title} 1`, heading)
    await update?.(page)
  })
  expect(errors.filter(error => /hydrat|refresh|jsxdev/i.test(error))).toEqual([])
  if (!update) {
    expect(sockets).toEqual([])
    expect(requests).toEqual([])
  }
}
