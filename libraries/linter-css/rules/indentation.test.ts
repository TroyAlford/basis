import { describe, expect, test } from 'bun:test'
import { createConfig } from '../index'
import { lintStyles, stylesModule } from '../testUtils'
import { ruleName } from './indentation'

describe('basis/indentation', () => {
  test('rejects and fixes misaligned block contents, selectors and closing braces', async () => {
    const input = [
      ' .table.component {',
      '  color: red;',
      '      > .controls {',
      '     > .search,',
      '          > .settings {',
      '          min-width: 0;',
      '       }',
      '    }',
      ' }',
    ].join('\n')
    const expected = [
      '  .table.component {',
      '    color: red;',
      '    > .controls {',
      '      > .search,',
      '      > .settings {',
      '        min-width: 0;',
      '      }',
      '    }',
      '  }',
    ].join('\n')

    const config = createConfig()
    const before = await lintStyles(input, { config })
    expect(before.warnings.some(warning => warning.rule === ruleName)).toBe(true)
    const after = await lintStyles(input, { config, fix: true })
    expect(after.fixed).toBe(stylesModule(expected))
    expect(after.warnings).toHaveLength(0)
    expect((await lintStyles(expected, { config, fix: true })).fixed).toBe(stylesModule(expected))
  })

  test('preserves inline CSS and the content of interpolation expressions and values', async () => {
    const input = [
      '  .panel.component {',
      '   color: ${tokens.primary};',
      '    ${rules}',
      '    content: "  { literal }  ";',
      '      &:hover { color: red; }',
      '  }',
    ].join('\n')
    const expected = [
      '  .panel.component {',
      '    color: ${tokens.primary};',
      '    ${rules}',
      '    content: "  { literal }  ";',
      '    &:hover { color: red; }',
      '  }',
    ].join('\n')
    const config = createConfig()
    const after = await lintStyles(input, { config, fix: true })
    expect(after.fixed).toBe(stylesModule(expected))
    expect(after.warnings).toHaveLength(0)
  })
  test('aligns a continued relative selector without touching its interpolated attribute', async () => {
    const input = [
      '  .table.component {',
      '    &[data-breakpoint="${Breakpoint.Mobile}"]',
      '           > .scroll {',
      '      overflow: auto;',
      '    }',
      '  }',
    ].join('\n')
    const expected = input.replace('           > .scroll', '      > .scroll')
    const after = await lintStyles(input, { config: createConfig(), fix: true })
    expect(after.fixed).toBe(stylesModule(expected))
    expect(after.warnings).toHaveLength(0)
  })

  test('preserves quoted TypeScript expressions while aligning selector lists', async () => {
    const input = [
      '  .panel.component {',
      '    [data-state="${condition ? "a" : "b"}"][data-label="${label ?? "$&"}"],',
      '          > .body {',
      '      color: red;',
      '    }',
      '  }',
    ].join('\n')
    const expected = input.replace('          > .body', '    > .body')
    const config = createConfig()
    const after = await lintStyles(input, { config, fix: true })
    expect(after.fixed).toBe(stylesModule(expected))
    expect(after.warnings).toHaveLength(0)
    expect((await lintStyles(expected, { config, fix: true })).fixed).toBe(stylesModule(expected))
  })

  test('preserves the native attribute suffix matcher while aligning selectors', async () => {
    const input = [
      '  .panel.component {',
      '    [data-file$=".png"],',
      '          > .body {',
      '      color: red;',
      '    }',
      '  }',
    ].join('\n')
    const expected = input.replace('          > .body', '    > .body')
    const after = await lintStyles(input, { config: createConfig(), fix: true })
    expect(after.fixed).toBe(stylesModule(expected))
    expect(after.warnings).toHaveLength(0)
  })

  test('formats embedded CSS templates at the surrounding indentation', async () => {
    const input = [
      '  .panel.component {',
      '    ${css`',
      '       &:hover {',
      '        color: red;',
      '        content: "$&";',
      '       }',
      '    `}',
      '  }',
    ].join('\n')
    const expected = [
      '  .panel.component {',
      '    ${css`',
      '    &:hover {',
      '      color: red;',
      '      content: "$&";',
      '    }',
      '    `}',
      '  }',
    ].join('\n')
    const after = await lintStyles(input, { config: createConfig(), fix: true })
    expect(after.fixed).toBe(stylesModule(expected))
    expect(after.warnings).toHaveLength(0)
  })

})
