import * as React from 'react'
import { isNil } from '../../../utilities/functions/isNil'
import { match } from '../../../utilities/functions/match'
import { noop } from '../../../utilities/functions/noop'
import type { IAccessible } from '../../mixins/Accessible'
import type { IFocusable } from '../../mixins/Focusable'
import type { IPlaceholder } from '../../mixins/Placeholder'
import type { IPopup } from '../../mixins/Popup'
import type { IPrefixSuffix } from '../../mixins/PrefixSuffix'
import { Keyboard } from '../../types/Keyboard'
import { createId } from '../../utilities/createId'
import { focusBoundary } from '../../utilities/focusBoundary'
import { LatestOperation } from '../../utilities/LatestOperation'
import { nextIndex } from '../../utilities/nextIndex'
import type { EditorProps } from '../Editor/Editor'
import { Editor } from '../Editor/Editor'
import { Menu } from '../Menu/Menu'
import type { MenuItem } from '../Menu/MenuItem'
import { PopupMenu } from '../PopupMenu/PopupMenu'
import { TextEditor } from '../TextEditor/TextEditor'
import { AutoCompleteStatus } from './AutoCompleteStatus'

import './AutoComplete.styles.ts'

/** Props for the AutoComplete component. */
interface Props<T = unknown>
  extends IAccessible, IPrefixSuffix, IPlaceholder, IFocusable, Omit<IPopup, 'arrow'> {
  /** Whether to automatically focus the input on mount. Defaults to `false`. */
  autoFocus?: boolean,
  /** Whether to close the dropdown when an option is selected. Defaults to `true`. */
  closeOnSelect?: boolean,
  /** Function to get the disabled state of an option. */
  getOptionDisabled?: (option: T) => boolean,
  /** Function to get the unique key for an option. */
  getOptionKey?: (option: T) => string,
  /** Function to get the display label for an option. */
  getOptionLabel?: (option: T) => React.ReactNode,
  /** Function to get the value for an option. */
  getOptionValue: (option: T) => string,
  /** Minimum length of search query before triggering search. Defaults to `0`. */
  minimumQueryLength?: number,
  /** A callback function that is called when the dropdown is closed. */
  onClose?: () => void,
  /** A callback function that is called when the dropdown is opened. */
  onOpen?: () => void,
  /** A callback function that is called when the search query changes. */
  onSearch: (query: string) => Promise<T[]>,
  /** A callback function that is called when an option is selected. */
  onSelect?: (value: string, option: T) => void,
  /** Whether the dropdown is open. */
  open?: boolean,
  /** Custom render function for options. */
  optionRender?: (option: T) => React.ReactNode,
  /** Custom renderer for a menu option, useful when T is not a primitive. */
  renderMenuItem?: (option: T) => React.ReactNode,
  /** Content to display when loading. */
  whenLoading?: React.ReactNode,
  /** Content to display when no results are found. */
  whenNotFound?: React.ReactNode,
}

interface State<T = unknown> {
  /** Index of the active option, or -1 when none is active. */
  activeIndex: number,
  /** Current error, if any. */
  error: Error | null,
  /** Whether a search is currently in progress. */
  loading: boolean,
  /** Whether the dropdown is open. */
  open: boolean,
  /** Available options from search. */
  options: T[],
  /** Current search query (transient, not the editor value). */
  search?: string,
}

/** Generic autocomplete component that combines TextEditor with PopupMenu for async search functionality. */
export class AutoComplete<T = unknown> extends Editor<T, HTMLDivElement, Props<T>, State<T>> {
  static Status = AutoCompleteStatus

  static displayName = 'AutoComplete'

  static get defaultProps() {
    return {
      ...super.defaultProps,
      autoFocus: false,
      closeOnSelect: true,
      minLength: 0,
      onClose: noop,
      onOpen: noop,
    }
  }

  readonly #id = `basis:auto-complete:${createId()}`

  private input = React.createRef<TextEditor>()
  private debounceTimeout?: ReturnType<typeof setTimeout>
  readonly #operation = new LatestOperation()

  get attributes() {
    const attributes = { ...super.attributes } as Record<string, unknown>
    delete attributes.onClose
    delete attributes.onSelect

    return {
      ...attributes,
      'data-loading': this.state.loading,
      'data-open': this.isOpen,
      'onBlur': focusBoundary(this.handleClose),
    }
  }

  get defaultState(): State<T> & Editor<T>['state'] {
    return {
      ...super.defaultState,
      activeIndex: -1,
      error: null,
      loading: false,
      open: this.props.open ?? false,
      options: [],
    }
  }

  /**
   * The text shown in the input: the active query, else the current value's text.
   * @returns The current search input text.
   */
  private get query(): string {
    if (this.state.search !== undefined) return this.state.search
    const current = this.current
    return current === undefined || current === null ? '' : this.props.getOptionValue(current)
  }

  /**
   * The index of the current value within the retained option list, if present.
   * @returns The selected option index, or -1.
   */
  private get selectedOptionIndex(): number {
    const current = this.current
    if (current === undefined || current === null) return -1
    const value = this.props.getOptionValue(current)
    return this.state.options.findIndex(option => (
      option === current || this.props.getOptionValue(option) === value
    ))
  }

  get isOpen(): boolean {
    return isNil(this.props.open)
      ? !!this.state.open
      : !!this.props.open
  }

  /**
   * Unique id for this component's listbox.
   * @returns The listbox id.
   */
  get listboxId(): string { return `${this.#id}:listbox` }

  /**
   * The id of the active option, for the combobox input's
   * `aria-activedescendant`.
   * @returns The active option id, or undefined when no option is active.
   */
  get activeDescendantId(): string | undefined {
    const { activeIndex, options } = this.state
    return this.isOpen && activeIndex >= 0 && options.length > 0
      ? this.optionId(activeIndex)
      : undefined
  }

  get tag(): keyof React.JSX.IntrinsicElements { return 'div' }

  /**
   * The unique id for an option at an index.
   * @param index - The option index.
   * @returns The option id.
   */
  optionId(index: number): string { return `${this.#id}:option:${index}` }

  override componentWillUnmount(): void {
    super.componentWillUnmount()
    this.#cancelSearch()
  }

  override componentDidUpdate(
    prevProps: Props<T> & EditorProps<T>,
    prevState: State<T> & Editor<T>['state'],
  ): void {
    super.componentDidUpdate(prevProps, prevState)
    if (prevProps.value !== this.props.value) {
      this.#cancelSearch()
      this.setState({ loading: false, search: undefined })
    }
  }

  #cancelSearch(): void {
    clearTimeout(this.debounceTimeout)
    this.#operation.invalidate()
  }

  private handleClose = (): void => {
    this.#cancelSearch()
    this.setState({ activeIndex: -1, loading: false, open: false }, () => this.props.onClose())
  }

  private handleInputChange = async (search: string): Promise<void> => {
    clearTimeout(this.debounceTimeout)
    const current = this.#operation.start()
    const short = search.length < (this.props.minimumQueryLength ?? 0)
    await this.setState({
      activeIndex: -1,
      error: null,
      loading: false,
      search,
      ...(short ? { open: false, options: [] } : {}),
    })
    if (short || !current()) return
    this.debounceTimeout = setTimeout(async () => {
      if (!current()) return
      await this.setState({ loading: true })
      if (!current()) return
      try {
        const options = await this.props.onSearch(search)
        if (!current()) return
        await this.setState({ activeIndex: -1, loading: false, open: true, options })
        if (current()) this.props.onOpen()
      } catch (error) {
        if (current()) {
          await this.setState({ error: error instanceof Error ? error : null, loading: false })
        }
      }
    }, 250)
  }

  private openMenu = (): void => {
    if (this.isOpen || this.query.length < (this.props.minimumQueryLength ?? 0)) return
    const selectedIndex = this.selectedOptionIndex
    this.setState({
      activeIndex: selectedIndex >= 0 ? selectedIndex : -1,
      open: true,
    }, () => this.props.onOpen())
  }

  protected handleTextEditorKeyDown = (event: React.KeyboardEvent<HTMLElement>): boolean => {
    if (event.defaultPrevented) return

    match(event.key)
      .when(Keyboard.ArrowDown).then(() => {
        event.preventDefault()
        this.moveActiveOption(1)
      })
      .when(Keyboard.ArrowUp).then(() => {
        event.preventDefault()
        this.moveActiveOption(-1)
      })
      .when(Keyboard.Enter).then(() => {
        if (this.state.activeIndex < 0) return
        event.preventDefault()
        this.activateActiveOption()
      })
      .when(Keyboard.Escape).then(() => {
        event.preventDefault()
        this.handleClose()
      })
  }

  protected handleMenuKeyDown = (event: React.KeyboardEvent<HTMLElement>): boolean => (
    match(event.key)
      .when(Keyboard.Escape).then(() => {
        event.preventDefault()
        this.handleClose()
        return true
      })
      .else(false)
  )

  /**
   * Move the active option, keeping DOM focus on the combobox input.
   * @param delta - `1` for the next option, `-1` for the previous.
   */
  private moveActiveOption = (delta: number): void => {
    const count = this.state.options.length
    if (count === 0) return

    this.setActiveIndex(nextIndex(this.state.activeIndex, count, delta))
  }

  /**
   * Activate the currently active option, if any.
   *
   * A disabled option may become active, but is never activated, matching the
   * disabled guard that `Menu.Item` applies to pointer/menu-item activation.
   */
  private activateActiveOption = (): void => {
    const { activeIndex, options } = this.state
    const option = options[activeIndex]
    if (option === undefined) return
    if (this.props.getOptionDisabled?.(option) ?? false) return

    this.handleSelect(option)
  }

  /**
   * Track the active option for `aria-activedescendant`.
   * @param index - The option index, or -1 when none is active.
   */
  private setActiveIndex = (index: number): void => {
    void this.setState({ activeIndex: index })
  }

  private handleSelect = (option: T): void => {
    const value = this.props.getOptionValue(option)
    this.#cancelSearch()

    void this.setState({ activeIndex: -1, loading: false, search: value }, () => {
      void this.handleChange(option)
      this.props.onSelect?.(value, option)
      if (this.props.closeOnSelect) {
        this.handleClose()
      }
    })
  }

  /**
   * Render one menu option, preferring custom renderers over label/value text.
   * @param option - The option to render.
   * @returns The menu item content.
   */
  private renderOption(option: T): React.ReactNode {
    if (this.props.optionRender) return this.props.optionRender(option)
    if (this.props.renderMenuItem) return this.props.renderMenuItem(option)
    if (this.props.getOptionLabel) return this.props.getOptionLabel(option)
    if (typeof option === 'string' || typeof option === 'number') return String(option)
    return this.props.getOptionValue(option)
  }

  private handleOptionActivate = (_event: React.SyntheticEvent, item: MenuItem<{ data: T }>): void => {
    this.handleSelect(item.props.data)
  }

  private handleOptionFocus = (event: React.FocusEvent<HTMLElement>): void => {
    const prefix = `${this.#id}:option:`
    if (!event.currentTarget.id.startsWith(prefix)) return
    const index = Number(event.currentTarget.id.slice(prefix.length))
    if (Number.isInteger(index)) this.setActiveIndex(index)
  }

  content(): React.ReactNode {
    const {
      autoFocus,
      disabled,
      getOptionDisabled,
      getOptionKey,
      invalid,
      label,
      placeholder,
      prefix,
      readOnly,
      suffix,
      whenLoading: loadingContent,
      whenNotFound: notFoundContent,
    } = this.props

    const { error, loading, options } = this.state
    const hasOptions = (options ?? []).length > 0

    const menuItems = (options ?? []).map((option, index) => {
      const key = getOptionKey?.(option) ?? String(index)
      const optionDisabled = getOptionDisabled?.(option) ?? false

      return (
        <Menu.Item
          key={key}
          data={option}
          disabled={optionDisabled}
          id={this.optionId(index)}
          role="option"
          selected={index === this.state.activeIndex}
          tabIndex={-1}
          onActivate={this.handleOptionActivate}
          onFocus={this.handleOptionFocus}
        >
          {this.renderOption(option)}
        </Menu.Item>
      )
    })

    let content: React.ReactNode

    if (loading) {
      content = loadingContent ?? <div data-state={AutoCompleteStatus.Loading}>Loading...</div>
    } else if (error) {
      content = <div data-state={AutoCompleteStatus.Error}>Error: {error.message}</div>
    } else if (!hasOptions) {
      content = notFoundContent ?? <div data-state={AutoCompleteStatus.NotFound}>No results found</div>
    } else {
      content = menuItems
    }

    return (
      <>
        <TextEditor
          ref={this.input}
          selectOnFocus
          autoFocus={autoFocus}
          disabled={disabled}
          invalid={invalid}
          label={label}
          placeholder={placeholder}
          prefix={prefix}
          readOnly={readOnly}
          suffix={suffix}
          value={this.query}
          inputAttributes={{
            'aria-activedescendant': this.activeDescendantId,
            'aria-autocomplete': 'list',
            'aria-controls': this.isOpen && hasOptions ? this.listboxId : undefined,
            'aria-expanded': this.isOpen,
            'role': 'combobox',
          }}
          onChange={this.handleInputChange}
          onClick={this.openMenu}
          onFocus={this.openMenu}
          onKeyDown={this.handleTextEditorKeyDown}
        />
        {this.isOpen && (
          <PopupMenu
            constrainHeight
            sameWidth
            anchorPoint={this.props.anchorPoint}
            anchorTo={this.input.current?.rootNode}
            disabled={this.props.disabled}
            id={hasOptions ? this.listboxId : undefined}
            offset={this.props.offset}
            role={hasOptions ? 'listbox' : 'presentation'}
            onKeyDown={this.handleMenuKeyDown}
          >
            {content}
          </PopupMenu>
        )}
      </>
    )
  }
}
