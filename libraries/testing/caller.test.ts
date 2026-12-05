import { describe, expect, test } from 'bun:test'
import { isTestFile, testLane } from './caller'

describe('testing/caller', () => {
  test('classifies the ordinary lane', () => {
    expect(testLane('/repo/src/Button.test.ts')).toBe('unit')
    expect(testLane('/repo/src/Button.test.tsx')).toBe('unit')
    expect(testLane('/repo/src/Button.dom.test.tsx')).toBe('unit')
    expect(testLane('/repo/src/Button.test.js')).toBe('unit')
    expect(testLane('/repo/src/Button.test.jsx')).toBe('unit')
  })

  test('classifies the opt-in visual and end-to-end lanes', () => {
    expect(testLane('/repo/source/visual/Button.screenshot.tsx')).toBe('screenshots')
    expect(testLane('/repo/source/visual/Button.screenshot.ts')).toBe('screenshots')
    expect(testLane('/repo/source/e2e/Checkout.e2e.ts')).toBe('e2e')
    expect(testLane('/repo/source/e2e/Checkout.e2e.tsx')).toBe('e2e')
  })

  test('rejects ordinary source, fixtures, and partial suffixes', () => {
    expect(isTestFile('/repo/src/Button.tsx')).toBe(false)
    expect(isTestFile('/repo/src/Button.spec.ts')).toBe(false)
    expect(isTestFile('/repo/src/Button.spec.jsx')).toBe(false)
    expect(isTestFile('/repo/src/Button.screenshot.ts.txt')).toBe(false)
    expect(isTestFile('/repo/src/Button.test')).toBe(false)
    expect(isTestFile('/repo/src/Button.e2e.ts.bak')).toBe(false)
    expect(isTestFile('/repo/src/screenshot.tsx')).toBe(false)
  })
})
