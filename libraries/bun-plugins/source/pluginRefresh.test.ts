import type { PluginBuilder } from 'bun'
import { describe, expect, test } from 'bun:test'
import { browserImports } from './pluginBrowserImports'
import { classNames, pluginRefresh, transformModule } from './pluginRefresh'
import { setServingMode } from './servingMode'

describe('classNames', () => {
  test('finds top-level class declarations, exported or not', () => {
    const source = `
import * as React from 'react'
class Local extends React.Component {}
export class Exported extends React.Component {}
export default class Defaulted extends React.Component {}
    `.trim()

    expect(classNames(source)).toEqual(['Local', 'Exported', 'Defaulted'])
  })

  test('ignores nested classes and class expressions that are not module bindings', () => {
    const source = `
class Outer extends React.Component {
  static Divider = class MenuDivider {}
  method() {
    class Inner {}
    return Inner
  }
}
    `.trim()

    expect(classNames(source)).toEqual(['Outer'])
  })

  test('ignores modules with no class declarations', () => {
    expect(classNames('const value = 1\nexport function fn() { return value }')).toEqual([])
  })
})

describe('transformModule', () => {
  test('registers top-level classes and accepts the module', () => {
    const result = transformModule('export class Button extends Component {}', '/app/Button.tsx', '/app')

    expect(result?.contents).toContain('import { register } from "react-refresh/runtime"')
    expect(result?.contents).toContain('register(Button, "Button.tsx:Button")')
    expect(result?.contents).toContain('if (!Object.hasOwn(Button, "displayName")) Button.displayName = "Button"')
    expect(result?.contents).toContain('import.meta.hot.accept()')
    expect(result?.loader).toBe('tsx')
  })

  test('accepts a style module even though it declares no classes', () => {
    const result = transformModule("style('x', 'a{}')", '/app/Button.styles.ts', '/app')

    expect(result?.contents).toContain('import.meta.hot.accept()')
    expect(result?.contents).not.toContain('react-refresh')
    expect(result?.loader).toBe('ts')
  })

  test('leaves a class-free, non-style module untouched', () => {
    expect(transformModule('export const x = 1', '/app/util.ts', '/app')).toBeNull()
  })
})

describe('browser imports', () => {
  test('keeps explicit components distinct from icons with the same names', () => {
    const source = browserImports([
      "import { Menu, Table, Tag } from 'basis/react'",
      "import { Menu as MenuIcon } from 'basis/react/icons'",
    ].join('\n'), 'client.tsx')
    expect(source).toContain('/components/Menu/Menu')
    expect(source).toContain('/components/Table/Table')
    expect(source).toContain('/components/Tag/Tag')
    expect(source).toContain('/icons/Menu.tsx')
  })
})

describe('pluginRefresh', () => {
  /**
   * Run plugin setup against a stub builder and report whether it registered a loader.
   * @param nodeEnv - The NODE_ENV value to run under.
   * @returns Whether `onLoad` was registered.
   */
  function registersLoader(nodeEnv: string | undefined): boolean {
    const previous = process.env.NODE_ENV
    if (nodeEnv === undefined) delete process.env.NODE_ENV
    else process.env.NODE_ENV = nodeEnv

    try {
      let registered = false
      const build = {
        config: { target: 'browser' },
        onLoad: () => { registered = true },
      } as unknown as PluginBuilder
      pluginRefresh().setup(build)
      return registered
    } finally {
      if (previous === undefined) delete process.env.NODE_ENV
      else process.env.NODE_ENV = previous
    }
  }

  test('does not inject React Refresh into a production build', () => {
    expect(registersLoader('production')).toBe(false)
  })

  test('registers the loader in a development build', () => {
    expect(registersLoader(undefined)).toBe(true)
  })

  test('follows the active Server serving mode over ambient NODE_ENV', () => {
    setServingMode('production')
    try {
      expect(registersLoader('test')).toBe(false)
    } finally {
      setServingMode(null)
    }

    setServingMode('development')
    try {
      expect(registersLoader('production')).toBe(true)
    } finally {
      setServingMode(null)
    }
  })
})
