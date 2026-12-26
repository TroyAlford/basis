import { beforeEach, describe, expect, mock, test } from 'bun:test'
import * as React from 'react'
import { render } from '../../testing/render'
import { Simulate } from '../../testing/Simulate'
import { Keyboard } from '../../types/Keyboard'
import { NumberEditor } from './NumberEditor'

describe('NumberEditor', () => {
  const getInput = (node: Element) => node.querySelector('input') as HTMLInputElement

  // Shared mocks
  let onChange: ReturnType<typeof mock>
  let onKeyDown: ReturnType<typeof mock>

  beforeEach(() => {
    onChange = mock()
    onKeyDown = mock()
  })

  describe('readOnly behavior', () => {
    test.each([
      { description: 'large numbers', expected: '1,234,567', value: 1234567 },
      { description: 'zero', expected: '0', value: 0 },
      { description: 'single digit', expected: '5', value: 5 },
      { description: '3 digits', expected: '123', value: 123 },
      { description: '4 digits', expected: '1,234', value: 1234 },
      { description: 'very large numbers', expected: '1,234,567,890', value: 1234567890 },
      { description: 'negative numbers', expected: '-1,234,567', value: -1234567 },
      { description: 'small negative numbers', expected: '-5', value: -5 },
    ])('formats $description in readOnly mode', async ({ expected, value }) => {
      const { node } = await render(<NumberEditor readOnly value={value} onChange={onChange} />)

      const input = node.querySelector('input')
      expect(input).toBeNull()
      expect(node.textContent).toBe(expected)
    })

    test.each([
      { description: 'null value', expected: '', value: null },
      { description: 'undefined value', expected: '', value: undefined },
    ])('handles $description in readOnly mode', async ({ expected, value }) => {
      const { node } = await render(<NumberEditor readOnly value={value} onChange={onChange} />)

      const input = node.querySelector('input')
      expect(input).toBeNull()
      expect(node.textContent).toBe(expected)
    })
  })

  describe('value changes and parsing', () => {
    test.each([
      // { description: 'comma-separated input', expected: 1234, input: '1,234' },
      { description: 'single digit', expected: 5, input: '5' },
      // { description: 'multiple commas', expected: 1234567, input: '1,234,567' },
      { description: 'zero input', expected: 0, input: '0' },
      { description: 'plain number', expected: 123, input: '123' },
    ])('parses $description correctly', async ({ expected, input }) => {
      const { node } = await render(<NumberEditor onChange={onChange} />)
      const numberInput = getInput(node)

      await expect(Simulate.change(numberInput, input)).toRaise(onChange, expected)
    })

    test('parses empty input as zero when starting with non-zero value', async () => {
      const { node } = await render(<NumberEditor initialValue={123} onChange={onChange} />)
      const numberInput = getInput(node)

      await expect(Simulate.change(numberInput, '')).toRaise(onChange, 0)
    })

    test('does not call onChange when value does not change', async () => {
      const { node } = await render(<NumberEditor initialValue={0} onChange={onChange} />)
      const numberInput = getInput(node)

      // Change to empty string, which should parse to 0 (same as current value)
      await Simulate.change(numberInput, '')

      // onChange should not be called because the value didn't actually change
      expect(onChange).not.toHaveBeenCalled()
    })
  })

  describe('step functionality', () => {
    test('increments value by step on ArrowUp', async () => {
      const { node } = await render(
        <NumberEditor
          initialValue={10}
          step={5}
          onChange={onChange}
          onKeyDown={onKeyDown}
        />,
      )
      const numberInput = getInput(node)

      await Simulate.keyDown(numberInput, Keyboard.ArrowUp, onKeyDown)
      expect(onChange).toHaveBeenCalledWith(15, '', expect.any(Object))
    })

    test('decrements value by step on ArrowDown', async () => {
      const { node } = await render(
        <NumberEditor
          initialValue={10}
          step={5}
          onChange={onChange}
          onKeyDown={onKeyDown}
        />,
      )
      const numberInput = getInput(node)

      await Simulate.keyDown(numberInput, Keyboard.ArrowDown, onKeyDown)
      expect(onChange).toHaveBeenCalledWith(5, '', expect.any(Object))
    })

    test('handles step with decimal values', async () => {
      const { node } = await render(
        <NumberEditor
          initialValue={1.5}
          step={0.5}
          onChange={onChange}
          onKeyDown={onKeyDown}
        />,
      )
      const numberInput = getInput(node)

      await Simulate.keyDown(numberInput, Keyboard.ArrowUp, onKeyDown)
      expect(onChange).toHaveBeenCalledWith(2, '', expect.any(Object))
    })

    test('handles step with negative values', async () => {
      const { node } = await render(
        <NumberEditor
          initialValue={-3}
          step={2}
          onChange={onChange}
          onKeyDown={onKeyDown}
        />,
      )
      const numberInput = getInput(node)

      await Simulate.keyDown(numberInput, Keyboard.ArrowUp, onKeyDown)
      expect(onChange).toHaveBeenCalledWith(-1, '', expect.any(Object))
    })

    test('handles arrow keys with default step of 1 when step is not provided', async () => {
      const { node } = await render(<NumberEditor initialValue={10} onChange={onChange} onKeyDown={onKeyDown} />)
      const numberInput = getInput(node)

      await Simulate.keyDown(numberInput, Keyboard.ArrowUp, onKeyDown)
      expect(onChange).toHaveBeenCalledWith(11, '', expect.any(Object))
    })

    test('handles null/undefined current value with step', async () => {
      const { node } = await render(<NumberEditor step={5} onChange={onChange} onKeyDown={onKeyDown} />)
      const numberInput = getInput(node)

      await Simulate.keyDown(numberInput, Keyboard.ArrowUp, onKeyDown)
      expect(onChange).toHaveBeenCalledWith(5, '', expect.any(Object))
    })

    test('calls onKeyDown prop when arrow keys are pressed', async () => {
      const { node } = await render(<NumberEditor step={5} onChange={onChange} onKeyDown={onKeyDown} />)
      const numberInput = getInput(node)

      await Simulate.keyDown(numberInput, Keyboard.ArrowUp, onKeyDown)
      expect(onKeyDown).toHaveBeenCalled()
    })

    test('does not apply step when onKeyDown prevents default', async () => {
      const preventDefaultOnKeyDown = mock((event: React.KeyboardEvent<HTMLElement>) => {
        event.preventDefault()
        event.defaultPrevented = true
      })

      const { node } = await render(
        <NumberEditor
          initialValue={10}
          step={5}
          onChange={onChange}
          onKeyDown={preventDefaultOnKeyDown}
        />,
      )
      const numberInput = getInput(node)

      await Simulate.keyDown(numberInput, Keyboard.ArrowUp, preventDefaultOnKeyDown)

      // onChange should not be called because step was not applied
      expect(onChange).not.toHaveBeenCalled()
      expect(preventDefaultOnKeyDown).toHaveBeenCalled()
    })

    test('applies step when onKeyDown does not prevent default', async () => {
      const allowDefaultOnKeyDown = mock(() => true)

      const { node } = await render(
        <NumberEditor
          initialValue={10}
          step={5}
          onChange={onChange}
          onKeyDown={allowDefaultOnKeyDown}
        />,
      )
      const numberInput = getInput(node)

      await Simulate.keyDown(numberInput, Keyboard.ArrowUp, allowDefaultOnKeyDown)

      // onChange should be called because step was applied
      expect(onChange).toHaveBeenCalledWith(15, '', expect.any(Object))
      expect(allowDefaultOnKeyDown).toHaveBeenCalled()
    })

  })

  describe('min/max constraints', () => {
    test('clamps value to max on input', async () => {
      const { node } = await render(<NumberEditor max={10} onChange={onChange} />)
      const numberInput = getInput(node)

      await expect(Simulate.change(numberInput, '15')).toRaise(onChange, 10)
    })

    test('clamps value to min on input', async () => {
      const { node } = await render(<NumberEditor min={0} onChange={onChange} />)
      const numberInput = getInput(node)

      await expect(Simulate.change(numberInput, '-5')).toRaise(onChange, 0)
    })

    test('allows value within min/max range', async () => {
      const { node } = await render(<NumberEditor max={10} min={0} onChange={onChange} />)
      const numberInput = getInput(node)

      await expect(Simulate.change(numberInput, '5')).toRaise(onChange, 5)
    })

    test('clamps to max when incrementing with arrow up', async () => {
      const { node } = await render(
        <NumberEditor
          initialValue={8}
          max={10}
          step={5}
          onChange={onChange}
          onKeyDown={onKeyDown}
        />,
      )
      const numberInput = getInput(node)

      await Simulate.keyDown(numberInput, Keyboard.ArrowUp, onKeyDown)
      expect(onChange).toHaveBeenCalledWith(10, '', expect.any(Object))
    })

    test('clamps to min when decrementing with arrow down', async () => {
      const { node } = await render(
        <NumberEditor
          initialValue={2}
          min={0}
          step={5}
          onChange={onChange}
          onKeyDown={onKeyDown}
        />,
      )
      const numberInput = getInput(node)

      await Simulate.keyDown(numberInput, Keyboard.ArrowDown, onKeyDown)
      expect(onChange).toHaveBeenCalledWith(0, '', expect.any(Object))
    })

    test('works with decimal min/max values', async () => {
      const { node } = await render(<NumberEditor max={1} min={0} onChange={onChange} />)
      const numberInput = getInput(node)

      await expect(Simulate.change(numberInput, '1.5')).toRaise(onChange, 1)
      await expect(Simulate.change(numberInput, '-0.5')).toRaise(onChange, 0)
      await expect(Simulate.change(numberInput, '0.5')).toRaise(onChange, 0.5)
    })

    test('works with negative min/max range', async () => {
      const { node } = await render(<NumberEditor max={-1} min={-10} onChange={onChange} />)
      const numberInput = getInput(node)

      await expect(Simulate.change(numberInput, '-5')).toRaise(onChange, -5)
      await expect(Simulate.change(numberInput, '-15')).toRaise(onChange, -10)
      await expect(Simulate.change(numberInput, '0')).toRaise(onChange, -1)
    })

    test('allows value at exact min boundary', async () => {
      const { node } = await render(<NumberEditor min={0} onChange={onChange} />)
      const numberInput = getInput(node)

      await expect(Simulate.change(numberInput, '0')).toRaise(onChange, 0)
    })

    test('allows value at exact max boundary', async () => {
      const { node } = await render(<NumberEditor max={10} onChange={onChange} />)
      const numberInput = getInput(node)

      await expect(Simulate.change(numberInput, '10')).toRaise(onChange, 10)
    })

    test('works with only min specified', async () => {
      const { node } = await render(<NumberEditor min={0} onChange={onChange} />)
      const numberInput = getInput(node)

      await expect(Simulate.change(numberInput, '1000')).toRaise(onChange, 1000)
      await expect(Simulate.change(numberInput, '-5')).toRaise(onChange, 0)
    })

    test('works with only max specified', async () => {
      const { node } = await render(<NumberEditor max={10} onChange={onChange} />)
      const numberInput = getInput(node)

      await expect(Simulate.change(numberInput, '-1000')).toRaise(onChange, -1000)
      await expect(Simulate.change(numberInput, '15')).toRaise(onChange, 10)
    })

    test('handles edge case where min equals max', async () => {
      const { node } = await render(<NumberEditor max={5} min={5} onChange={onChange} />)
      const numberInput = getInput(node)

      await expect(Simulate.change(numberInput, '3')).toRaise(onChange, 5)
      await expect(Simulate.change(numberInput, '5')).toRaise(onChange, 5)
      await expect(Simulate.change(numberInput, '7')).toRaise(onChange, 5)
    })

    test('defaults to Infinity/-Infinity when min/max not provided', async () => {
      const { node } = await render(<NumberEditor onChange={onChange} />)
      const numberInput = getInput(node)

      await expect(Simulate.change(numberInput, '999999')).toRaise(onChange, 999999)
      await expect(Simulate.change(numberInput, '-999999')).toRaise(onChange, -999999)
    })

    test('does not call onChange when clamped value equals current value', async () => {
      const { node } = await render(<NumberEditor initialValue={0} min={0} onChange={onChange} />)
      const numberInput = getInput(node)

      // Try to set to -5, which should clamp to 0 (same as current)
      await Simulate.change(numberInput, '-5')
      expect(onChange).not.toHaveBeenCalled()
    })

    test('does not call onChange when arrow down would clamp to current value', async () => {
      const { node } = await render(
        <NumberEditor
          initialValue={0}
          min={0}
          step={1}
          onChange={onChange}
          onKeyDown={onKeyDown}
        />,
      )
      const numberInput = getInput(node)

      await Simulate.keyDown(numberInput, Keyboard.ArrowDown, onKeyDown)
      expect(onChange).not.toHaveBeenCalled()
    })

    test('does not call onChange when arrow up would clamp to current value', async () => {
      const { node } = await render(
        <NumberEditor
          initialValue={10}
          max={10}
          step={1}
          onChange={onChange}
          onKeyDown={onKeyDown}
        />,
      )
      const numberInput = getInput(node)

      await Simulate.keyDown(numberInput, Keyboard.ArrowUp, onKeyDown)
      expect(onChange).not.toHaveBeenCalled()
    })
  })

  test('applies mixins to the numeric input and its surrounding content', async () => {
    const { node } = await render(
      <NumberEditor label="Amount" placeholder="Enter a number" prefix="$" suffix="USD" onChange={onChange} />,
    )
    const input = getInput(node)
    expect(input).toHaveAttribute('aria-label', 'Amount')
    expect(input).toHaveAttribute('placeholder', 'Enter a number')
    expect(node.textContent).toBe('$USD')
  })

  describe('default props', () => {
    test('has correct default props', () => {
      expect(NumberEditor.defaultProps).toBeDefined()
    })

    test('renders with default props', async () => {
      const { node } = await render(<NumberEditor onChange={onChange} />)
      const input = getInput(node)
      expect(input).toBeTruthy()
      expect(input.type).toBe('text')
    })
  })

  // TODO: we will reimplement this in a future release.
  test('sanitizes and formats numeric text independently of editing', () => {
    expect(NumberEditor.sanitize(' --12,34a56.78.90 ')).toBe('-123456.7890')
    for (const [value, expected] of [
      ['', ''], ['  ', ''], ['.', '.'], ['.0', '.0'], ['1234.', '1,234.'],
      ['1234.0', '1,234.0'], ['--1234.56.78', '-1,234.5678'], [-123456789.12345678, '-123,456,789.12345678'],
    ] as const) {
      expect(NumberEditor.formatNumber(value)).toBe(expected)
    }
  })

  test('reports the sanitized text around a real caret and selection', () => {
    const input = document.createElement('input')
    input.value = '1,234.56'
    input.setSelectionRange(2, 2)
    expect(NumberEditor.getCursorPosition(input)).toEqual({ prefix: '1', selected: '', suffix: '234.56' })
    input.setSelectionRange(2, 5)
    expect(NumberEditor.getCursorPosition(input)).toEqual({ prefix: '1', selected: '234', suffix: '.56' })
  })
})
