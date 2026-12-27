import { describe, expect, mock, test } from 'bun:test'
import * as React from 'react'
import { render } from '../../testing/render'
import { Simulate } from '../../testing/Simulate'
import { waitFor } from '../../testing/waitFor'
import { Keyboard } from '../../types/Keyboard'
import { AutoComplete } from './AutoComplete'

describe('AutoComplete', () => {
  const optionProps = {
    getOptionLabel: (option: string): string => option,
    getOptionValue: (option: string): string => option,
    minimumQueryLength: 100,
    onSearch: (): Promise<string[]> => Promise.resolve([]),
  }

  describe('editor contract', () => {
    test('keeps the search query separate from the editor value in uncontrolled mode', async () => {
      const onChange = mock()
      const { instance, node } = await render(
        <AutoComplete {...optionProps} initialValue="apple" onChange={onChange} />,
      )

      const input = node.querySelector('input') as HTMLInputElement
      expect(input.value).toBe('apple')

      await Simulate.change(input, 'ap')

      expect(input.value).toBe('ap')
      expect(onChange).not.toHaveBeenCalled()
      expect((instance as AutoComplete<string>).current).toBe('apple')
    })

    test('does not report typed queries in controlled mode', async () => {
      const onChange = mock()
      const { node, update } = await render(
        <AutoComplete {...optionProps} value="apple" onChange={onChange} />,
      )

      const input = node.querySelector('input') as HTMLInputElement
      await Simulate.change(input, 'ap')

      expect(input.value).toBe('ap')
      expect(onChange).not.toHaveBeenCalled()

      await update(<AutoComplete {...optionProps} value="apricot" onChange={onChange} />)
      expect(input.value).toBe('apricot')
    })

    test('applies className only to its root', async () => {
      const { node } = await render(
        <AutoComplete {...optionProps} className="consumer-class" />,
      )

      expect(node).toHaveClass('auto-complete', 'component', 'consumer-class')
      const textEditor = node.querySelector('.text-editor')
      expect(textEditor).not.toBeNull()
      expect(textEditor).not.toHaveClass('consumer-class')
    })

    test('supports object option values with renderMenuItem', async () => {
      interface Reference {
        entity: string,
        id: string,
        name: string,
      }
      const references: Reference[] = [
        { entity: 'Note', id: '1', name: 'Apple' },
        { entity: 'Note', id: '2', name: 'Apricot' },
      ]
      const onChange = mock()
      const onSearch = mock(() => Promise.resolve(references))
      const onSelect = mock()
      const { instance, node } = await render(
        <AutoComplete<Reference>
          getOptionValue={reference => reference.name}
          initialValue={references[0]}
          renderMenuItem={reference => <span>{reference.name}</span>}
          onChange={onChange}
          onSearch={onSearch}
          onSelect={onSelect}
        />,
      )
      const input = node.querySelector('input') as HTMLInputElement

      expect(input.value).toBe('Apple')

      await Simulate.change(input, 'Ap')
      await waitFor(() => node.querySelectorAll('[role="option"]').length === 2)
      expect(node.textContent).toContain('Apple')
      expect(node.textContent).toContain('Apricot')
      expect(node.textContent).not.toContain('[object Object]')
      expect(onChange).not.toHaveBeenCalled()
      expect((instance as AutoComplete<Reference>).current).toBe(references[0])

      await Simulate.pressKey(input, Keyboard.ArrowDown)
      await Simulate.pressKey(input, Keyboard.ArrowDown)
      await Simulate.pressKey(input, Keyboard.Enter)
      await waitFor(() => onSelect.mock.calls.length > 0)

      expect(onChange).toHaveBeenCalledWith(references[1], '', expect.any(Object))
      expect(onSelect).toHaveBeenCalledWith('Apricot', references[1])
      expect((instance as AutoComplete<Reference>).current).toBe(references[1])
      expect(input.value).toBe('Apricot')
    })

    test('commits a selected option through the editor value contract', async () => {
      const onChange = mock()
      const onSearch = mock(() => Promise.resolve(['alpha', 'beta']))
      const onSelect = mock()
      const { instance, node } = await render(
        <AutoComplete
          getOptionLabel={option => option}
          getOptionValue={option => option}
          onChange={onChange}
          onSearch={onSearch}
          onSelect={onSelect}
        />,
      )
      const input = node.querySelector('input') as HTMLInputElement

      await Simulate.change(input, 'a')
      await waitFor(() => node.querySelectorAll('[role="option"]').length === 2)
      expect(onChange).not.toHaveBeenCalled()
      expect((instance as AutoComplete<string>).current).toBeUndefined()

      await Simulate.pressKey(input, Keyboard.ArrowDown)
      await Simulate.pressKey(input, Keyboard.Enter)
      await waitFor(() => onChange.mock.calls.length > 0 && onSelect.mock.calls.length > 0)

      expect(onChange).toHaveBeenCalledWith('alpha', '', expect.any(Object))
      expect(onSelect).toHaveBeenCalledWith('alpha', 'alpha')
      expect((instance as AutoComplete<string>).current).toBe('alpha')
      expect(input.value).toBe('alpha')
    })
  })

  describe('search ownership', () => {
    test('invalidates an in-flight search before the next debounce expires', async () => {
      const first = Promise.withResolvers<string[]>()
      const onSearch = mock((query: string) => (query === 'first' ? first.promise : Promise.resolve(['current'])))
      const { node } = await render(<AutoComplete {...optionProps} minimumQueryLength={2} onSearch={onSearch} />)
      const input = node.querySelector('input') as HTMLInputElement
      await Simulate.change(input, 'first')
      await waitFor(() => onSearch.mock.calls.length === 1)
      await Simulate.change(input, 'second')
      first.resolve(['stale'])
      await new Promise<void>(resolve => setImmediate(resolve))
      expect(node.textContent).not.toContain('stale')
      await waitFor(() => node.textContent?.includes('current'))
      expect(node.textContent).not.toContain('stale')
    })

    test('invalidates a pending result when the query falls below the minimum', async () => {
      const pending = Promise.withResolvers<string[]>()
      const onSearch = mock(() => pending.promise)
      const { node } = await render(<AutoComplete {...optionProps} minimumQueryLength={3} onSearch={onSearch} />)
      const input = node.querySelector('input') as HTMLInputElement
      await Simulate.change(input, 'first')
      await waitFor(() => onSearch.mock.calls.length === 1)
      await Simulate.change(input, 'a')
      pending.resolve(['stale'])
      await new Promise<void>(resolve => setImmediate(resolve))
      expect(input).toHaveAttribute('aria-expanded', 'false')
      expect(node).toHaveAttribute('data-loading', 'false')
    })

    test('calls onSearch with correct query', async () => {
      const onSearch = mock(() => Promise.resolve(['result']))
      const onOpen = mock()

      const { node } = await render(
        <AutoComplete
          getOptionLabel={option => String(option)}
          getOptionValue={option => String(option)}
          onOpen={onOpen}
          onSearch={onSearch}
        />,
      )

      const input = node.querySelector('input') as HTMLInputElement
      await Simulate.change(input, 'test')

      // Wait for debounce and search
      await waitFor(() => onSearch.mock.calls.length > 0)

      expect(onSearch).toHaveBeenCalledWith('test')
    })

    test('handles search errors gracefully', async () => {
      const onSearch = mock(() => Promise.reject(new Error('Search failed')))
      const onOpen = mock()

      const { node } = await render(
        <AutoComplete
          getOptionLabel={option => String(option)}
          getOptionValue={option => String(option)}
          onOpen={onOpen}
          onSearch={onSearch}
        />,
      )

      const input = node.querySelector('input') as HTMLInputElement
      await Simulate.change(input, 'test')

      // Wait for search to be called
      await waitFor(() => onSearch.mock.calls.length > 0)

      // Component should handle the error without crashing
      expect(onSearch).toHaveBeenCalledWith('test')
    })

    test('debounces rapid input changes', async () => {
      const onSearch = mock(() => Promise.resolve(['result']))
      const onOpen = mock()

      const { node } = await render(
        <AutoComplete
          getOptionLabel={option => String(option)}
          getOptionValue={option => String(option)}
          onOpen={onOpen}
          onSearch={onSearch}
        />,
      )

      const input = node.querySelector('input') as HTMLInputElement

      // Rapidly type multiple characters using Simulate.change
      await Simulate.change(input, 't')
      await Simulate.change(input, 'te')
      await Simulate.change(input, 'tes')
      await Simulate.change(input, 'test')

      await waitFor(() => onSearch.mock.calls.length > 0)

      // Should only call onSearch once after debounce with final value
      expect(onSearch).toHaveBeenCalledTimes(1)
      expect(onSearch).toHaveBeenCalledWith('test')
    })

    test('respects minimumQueryLength', async () => {
      const onSearch = mock(() => Promise.resolve(['result']))
      const onOpen = mock()

      const { node } = await render(
        <AutoComplete
          getOptionLabel={option => String(option)}
          getOptionValue={option => String(option)}
          minimumQueryLength={3}
          onOpen={onOpen}
          onSearch={onSearch}
        />,
      )

      const input = node.querySelector('input') as HTMLInputElement

      // Type less than minimum
      await Simulate.change(input, 'te')

      // Short queries keep the dropdown closed and do not search.
      expect(onSearch).not.toHaveBeenCalled()
      expect(input.getAttribute('aria-expanded')).toBe('false')

      // Type enough characters
      await Simulate.change(input, 'test')

      await waitFor(() => onSearch.mock.calls.length > 0)

      // Now should call onSearch
      expect(onSearch).toHaveBeenCalledTimes(1)
      expect(onSearch).toHaveBeenCalledWith('test')
    })
  })

  describe('popup content state', () => {
    test('emits the shared error status', async () => {
      const onSearch = mock(() => Promise.reject(new Error('Search failed')))
      const { node } = await render(
        <AutoComplete
          open
          getOptionLabel={option => String(option)}
          getOptionValue={option => String(option)}
          onSearch={onSearch}
        />,
      )

      const input = node.querySelector('input') as HTMLInputElement
      await Simulate.change(input, 'test')

      const content = await waitFor(
        () => node.querySelector(`[data-state="${AutoComplete.Status.Error}"]`),
      )

      expect(content).not.toBeNull()
    })

    test('emits the shared not-found status', async () => {
      const onSearch = mock(() => Promise.resolve([]))
      const { node } = await render(
        <AutoComplete
          open
          getOptionLabel={option => String(option)}
          getOptionValue={option => String(option)}
          onSearch={onSearch}
        />,
      )

      const input = node.querySelector('input') as HTMLInputElement
      await Simulate.change(input, 'test')

      const content = await waitFor(
        () => node.querySelector(`[data-state="${AutoComplete.Status.NotFound}"]`),
      )

      expect(content).not.toBeNull()
    })
  })

  describe('combobox semantics', () => {
    /**
     * Render an uncontrolled AutoComplete and drive it open through a search.
     * @param results - The search results to return.
     * @param getOptionDisabled - Optional per-option disabled predicate.
     * @returns The rendered node, the focused input, and the select spy.
     */
    const renderOpen = async (
      results: string[],
      getOptionDisabled?: (option: string) => boolean,
    ) => {
      const onSearch = mock(() => Promise.resolve(results))
      const onSelect = mock()
      const view = await render(
        <AutoComplete
          getOptionDisabled={getOptionDisabled}
          getOptionLabel={option => String(option)}
          getOptionValue={option => String(option)}
          onSearch={onSearch}
          onSelect={onSelect}
        />,
      )
      // The render helper mounts detached; attach so focus/activeElement behave.
      document.body.appendChild(view.root)

      const input = view.node.querySelector('input') as HTMLInputElement
      await Simulate.change(input, 'a')
      await waitFor(
        () => view.node.querySelectorAll('[role="option"]').length === results.length,
      )
      input.focus()

      return { ...view, input, onSearch, onSelect }
    }

    /**
     * The rendered option elements.
     * @param node - The component root node.
     * @returns The option elements.
     */
    const optionElements = (node: HTMLElement): HTMLElement[] => (
      Array.from(node.querySelectorAll<HTMLElement>('[role="option"]'))
    )

    test('exposes a combobox input that controls a listbox of options', async () => {
      const { input, node } = await renderOpen(['alpha', 'beta'])

      expect(input.getAttribute('role')).toBe('combobox')
      expect(input.getAttribute('aria-expanded')).toBe('true')
      expect(input.getAttribute('aria-autocomplete')).toBe('list')

      const listbox = node.querySelector('[role="listbox"]')
      expect(listbox).not.toBeNull()
      expect(input.getAttribute('aria-controls')).toBe(listbox?.id)

      const options = optionElements(node)
      expect(options).toHaveLength(2)
      for (const option of options) {
        expect(option.getAttribute('aria-selected')).not.toBeNull()
        expect(option.getAttribute('tabindex')).toBe('-1')
      }
    })

    test('reports a collapsed combobox while closed', async () => {
      const onSearch = mock(() => Promise.resolve([]))
      const { node } = await render(
        <AutoComplete
          getOptionLabel={option => String(option)}
          getOptionValue={option => String(option)}
          onSearch={onSearch}
        />,
      )

      const input = node.querySelector('input') as HTMLInputElement
      expect(input.getAttribute('role')).toBe('combobox')
      expect(input.getAttribute('aria-expanded')).toBe('false')
      expect(node.querySelector('[role="listbox"]')).toBeNull()
    })

    test('moves aria-activedescendant while DOM focus stays on the combobox', async () => {
      const { input, node } = await renderOpen(['alpha', 'beta'])
      const options = optionElements(node)

      expect(document.activeElement).toBe(input)
      expect(input.getAttribute('aria-activedescendant')).toBeNull()

      await Simulate.pressKey(input, Keyboard.ArrowDown)
      await waitFor(() => input.getAttribute('aria-activedescendant') === options[0]?.id)
      expect(document.activeElement).toBe(input)
      expect(options[0]?.getAttribute('aria-selected')).toBe('true')

      await Simulate.pressKey(input, Keyboard.ArrowDown)
      await waitFor(() => input.getAttribute('aria-activedescendant') === options[1]?.id)
      expect(document.activeElement).toBe(input)

      await Simulate.pressKey(input, Keyboard.ArrowUp)
      await waitFor(() => input.getAttribute('aria-activedescendant') === options[0]?.id)
      expect(document.activeElement).toBe(input)
    })

    test('activates the active option with Enter and keeps focus on the combobox', async () => {
      const { input, node, onSelect } = await renderOpen(['alpha', 'beta'])

      await Simulate.pressKey(input, Keyboard.ArrowDown)
      await Simulate.pressKey(input, Keyboard.Enter)
      await waitFor(() => onSelect.mock.calls.length > 0)

      expect(onSelect).toHaveBeenCalledWith('alpha', 'alpha')
      expect(document.activeElement).toBe(input)
      expect(node.querySelector('[role="listbox"]')).toBeNull()
    })

    test('reopens retained options with the picked option active', async () => {
      const { input, node, onSearch } = await renderOpen(['apple', 'apples', 'appler'])

      await Simulate.pressKey(input, Keyboard.ArrowDown)
      await Simulate.pressKey(input, Keyboard.Enter)
      await waitFor(() => node.querySelector('[role="listbox"]') === null)

      expect(onSearch).toHaveBeenCalledTimes(1)
      expect(input.value).toBe('apple')

      input.click()
      await waitFor(() => node.querySelector('[role="listbox"]') !== null)

      const options = optionElements(node)
      expect(onSearch).toHaveBeenCalledTimes(1)
      expect(options).toHaveLength(3)
      expect(options[0]?.getAttribute('aria-selected')).toBe('true')
      expect(input.getAttribute('aria-activedescendant')).toBe(options[0]?.id)

      await Simulate.pressKey(input, Keyboard.ArrowDown)
      await waitFor(() => input.getAttribute('aria-activedescendant') === options[1]?.id)
      expect(options[1]?.getAttribute('aria-selected')).toBe('true')

      await Simulate.pressKey(input, Keyboard.ArrowUp)
      await waitFor(() => input.getAttribute('aria-activedescendant') === options[0]?.id)
    })

    test('closes on Escape and keeps focus on the combobox', async () => {
      const { input, node } = await renderOpen(['alpha'])

      await Simulate.pressKey(input, Keyboard.Escape)
      await waitFor(() => node.querySelector('[role="listbox"]') === null)

      expect(document.activeElement).toBe(input)
    })

    test('does not activate a disabled option with Enter', async () => {
      const { input, node, onSelect } = await renderOpen(
        ['alpha', 'beta'],
        option => option === 'alpha',
      )
      const options = optionElements(node)

      // A disabled option can become active, but Enter must not select it.
      await Simulate.pressKey(input, Keyboard.ArrowDown)
      await waitFor(() => input.getAttribute('aria-activedescendant') === options[0]?.id)
      expect(options[0]?.getAttribute('aria-disabled')).toBe('true')

      await Simulate.pressKey(input, Keyboard.Enter)
      expect(onSelect).not.toHaveBeenCalled()
      expect(node.querySelector('[role="listbox"]')).not.toBeNull()

      // Moving on to the enabled option allows Enter to activate it.
      await Simulate.pressKey(input, Keyboard.ArrowDown)
      await waitFor(() => input.getAttribute('aria-activedescendant') === options[1]?.id)
      await Simulate.pressKey(input, Keyboard.Enter)
      await waitFor(() => onSelect.mock.calls.length > 0)
      expect(onSelect).toHaveBeenCalledWith('beta', 'beta')
    })

    test('gives each instance distinct, non-sequential listbox ids', async () => {
      const first = await renderOpen(['alpha'])
      const firstId = first.node.querySelector('[role="listbox"]')?.id ?? ''
      const second = await renderOpen(['beta'])
      const secondId = second.node.querySelector('[role="listbox"]')?.id ?? ''

      await waitFor(() => first.input.getAttribute('aria-expanded') === 'false')
      expect(firstId).not.toBe('')
      expect(secondId).not.toBe('')
      expect(firstId).not.toBe(secondId)
      expect(firstId).not.toMatch(/^basis:auto-complete:\d+:listbox$/)
    })
  })
})
