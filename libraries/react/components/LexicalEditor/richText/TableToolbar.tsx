import { mergeRegister } from '@lexical/utils'
import type { LexicalEditor } from 'lexical'
import { $findMatchingParent } from 'lexical'
import type { PointerEvent, ReactNode, RefObject } from 'react'
import { Button } from '../../../components/Button/Button'
import { Component } from '../../../components/Component/Component'
import { Tooltip } from '../../../components/Tooltip/Tooltip'
import { Dash } from '../../../icons/Dash'
import { TriangleDown } from '../../../icons/TriangleDown'
import { TriangleLeft } from '../../../icons/TriangleLeft'
import { TriangleRight } from '../../../icons/TriangleRight'
import { TriangleUp } from '../../../icons/TriangleUp'
import type { IPopup } from '../../../mixins/Popup'
import { Popup } from '../../../mixins/Popup'
import { AnchorPoint } from '../../../types/AnchorPoint'
import type { Mixin } from '../../../types/Mixin'
import { DELETE_TABLE_COLUMN_COMMAND } from './deleteTableColumnAtCaret'
import { DELETE_TABLE_ROW_COMMAND } from './deleteTableRowAtCaret'
import { $isDocumentTableNode } from './DocumentTableNode'
import { INSERT_TABLE_COLUMN_COMMAND } from './insertTableColumnBeside'
import { INSERT_TABLE_ROW_COMMAND } from './insertTableRowBeside'
import { $tableCellFromSelection } from './tableCellFromSelection'

import './TableToolbar.styles.ts'

interface Props extends IPopup {
  editor: LexicalEditor | null,
}

interface State {
  table: HTMLElement | null,
}

/**
 * Floating insert and delete controls while the caret is in a table.
 */
export class TableToolbar extends Component<Props, HTMLDivElement, State> {
  static displayName = 'TableToolbar'
  static get mixins(): Set<Mixin> {
    return super.mixins.add(Popup)
  }

  static override defaultProps = {
    ...super.defaultProps,
    anchorPoint: AnchorPoint.TopEnd,
    arrow: false,
    editor: null,
    offset: 8,
  }

  #anchorTo: RefObject<HTMLElement | null> = { current: null }
  #boundary: RefObject<HTMLElement | null> = { current: null }
  #unsub?: () => void

  override get attributes() {
    return {
      ...super.attributes,
      hidden: this.state.table ? undefined : true,
      onPointerDown: this.#preventBlur,
    }
  }

  override get classNames(): Set<string> { return super.classNames.add('table-toolbar').add('toolbar') }

  override get defaultState(): State {
    return { table: null }
  }

  override componentDidMount(): void {
    this.#bindPopupProps(this.props)
    super.componentDidMount()
    this.#syncPopover()
    this.#bindEditor(this.props.editor)
  }

  override componentDidUpdate(prevProps: Readonly<Props>, prevState: Readonly<State>): void {
    super.componentDidUpdate(prevProps, prevState)
    if (prevProps.editor !== this.props.editor) this.#bindEditor(this.props.editor)
    else if (this.state.table && !prevState.table) this.#sync()
    this.#syncPopover()
  }

  override componentWillUnmount(): void {
    this.#unsub?.()
    super.componentWillUnmount()
  }

  override shouldComponentUpdate(
    nextProps: Readonly<Props>,
    nextState: Readonly<State>,
  ): boolean {
    this.#bindPopupProps(nextProps)
    return super.shouldComponentUpdate(nextProps, nextState)
  }

  #apply(): void {
    const editor = this.props.editor
    if (!editor) return
    const cell = $tableCellFromSelection()
    if (!cell) {
      this.#anchorTo.current = null
      this.setState({ table: null })
      return
    }
    const table = $findMatchingParent(cell, $isDocumentTableNode)
    const tableEl = table ? editor.getElementByKey(table.getKey()) : null
    const tableDom = tableEl instanceof HTMLTableElement
      ? tableEl
      : tableEl?.querySelector('table') ?? tableEl
    if (!tableDom) {
      this.#anchorTo.current = null
      this.setState({ table: null })
      return
    }
    this.#anchorTo.current = tableDom
    const article = editor.getRootElement()
    this.#boundary.current = article?.parentElement ?? article
    this.setState({ table: tableDom })
  }

  #bindEditor(editor: LexicalEditor | null): void {
    this.#unsub?.()
    this.#unsub = undefined
    if (!editor) return
    this.#unsub = mergeRegister(
      editor.registerUpdateListener(({ editorState }) => {
        editorState.read(() => this.#apply())
      }),
    )
    this.#sync()
  }

  #bindPopupProps(props: Props): void {
    if (!props.anchorTo) Object.assign(props, { anchorTo: this.#anchorTo })
    if (!props.boundary) Object.assign(props, { boundary: this.#boundary })
  }

  #deleteColumn(): void {
    this.props.editor?.dispatchCommand(DELETE_TABLE_COLUMN_COMMAND, undefined)
  }

  #deleteRow(): void {
    this.props.editor?.dispatchCommand(DELETE_TABLE_ROW_COMMAND, undefined)
  }

  #insertColumn(side: 'left' | 'right'): void {
    this.props.editor?.dispatchCommand(INSERT_TABLE_COLUMN_COMMAND, side)
  }

  #insertRow(side: 'above' | 'below'): void {
    this.props.editor?.dispatchCommand(INSERT_TABLE_ROW_COMMAND, side)
  }

  #preventBlur = (event: PointerEvent): void => {
    event.preventDefault()
  }

  #sync(): void {
    const editor = this.props.editor
    if (!editor) return
    editor.read('pending', () => this.#apply())
  }

  #syncPopover(): void {
    const node = this.rootNode as HTMLElement | null
    if (!node) return
    if (this.state.table) node.showPopover?.()
    else node.hidePopover?.()
  }

  #tool(options: {
    children: ReactNode,
    label: string,
    onActivate: () => void,
    shortcut?: ReactNode,
  }): ReactNode {
    const { children, label, onActivate, shortcut } = options
    return (
      <Button
        aria-label={label}
        className="tool"
        onActivate={onActivate}
      >
        {children}
        <Tooltip>
          {label}
          {shortcut}
        </Tooltip>
      </Button>
    )
  }

  override content(): ReactNode {
    return (
      <>
        {this.#tool({
          children: <TriangleLeft />,
          label: 'Insert column to the left',
          onActivate: () => this.#insertColumn('left'),
          shortcut: <kbd>Mod+Shift+←</kbd>,
        })}
        {this.#tool({
          children: <TriangleRight />,
          label: 'Insert column to the right',
          onActivate: () => this.#insertColumn('right'),
          shortcut: <kbd>Mod+Shift+→</kbd>,
        })}
        {this.#tool({
          children: <TriangleUp />,
          label: 'Insert row above',
          onActivate: () => this.#insertRow('above'),
          shortcut: <kbd>Mod+Shift+↑</kbd>,
        })}
        {this.#tool({
          children: <TriangleDown />,
          label: 'Insert row below',
          onActivate: () => this.#insertRow('below'),
          shortcut: <kbd>Mod+Shift+↓</kbd>,
        })}
        {this.#tool({
          children: <Dash />,
          label: 'Delete column',
          onActivate: () => this.#deleteColumn(),
        })}
        {this.#tool({
          children: <Dash />,
          label: 'Delete row',
          onActivate: () => this.#deleteRow(),
        })}
      </>
    )
  }
}
