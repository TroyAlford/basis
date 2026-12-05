import { describe, expect, test as bunTest } from 'bun:test'
import { assertRegistrationLane, preparedLane } from './lane'
import { nextScreenshot, test } from './test'

/*
 * Lane ownership and Basis registration are ordinary unit concerns. The native
 * preload-ordering proof lives in the screenshot lane, where one real browser
 * serves every assertion.
 */

describe('test lane ownership', () => {
  bunTest('defaults ordinary invocations to the unit lane', () => {
    expect(preparedLane()).toBe('unit')
  })

  bunTest('rejects a screenshot file in the unit lane with the owning command', () => {
    expect(() => assertRegistrationLane('/repo/Button.screenshot.tsx'))
      .toThrow('bun basis test screenshots')
  })

  bunTest('rejects an end-to-end file in the unit lane with the owning command', () => {
    expect(() => assertRegistrationLane('/repo/Checkout.e2e.ts'))
      .toThrow('bun basis test e2e')
  })
})

describe('Basis test registration', () => {
  test('allocates screenshot identities per execution and hint', () => {
    const first = nextScreenshot()
    expect(first.file).toBe(import.meta.path)
    expect(first.key.endsWith(' 1')).toBe(true)

    const second = nextScreenshot()
    expect(second.file).toBe(import.meta.path)
    expect(second.key.endsWith(' 2')).toBe(true)

    const hinted = nextScreenshot('hover')
    expect(hinted.file).toBe(import.meta.path)
    expect(hinted.key.endsWith(': hover 1')).toBe(true)
  })
})
