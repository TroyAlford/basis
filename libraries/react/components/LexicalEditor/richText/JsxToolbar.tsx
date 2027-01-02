import { $insertList, $isListNode, $removeList, ListNode } from '@lexical/list'
import type { HeadingTagType } from '@lexical/rich-text'
import { $getNearestNodeOfType, mergeRegister } from '@lexical/utils'
import type { ElementFormatType, LexicalEditor, RangeSelection } from 'lexical'
import { $createParagraphNode, $getSelection, $isRangeSelection, $setSelection, CAN_REDO_COMMAND, CAN_UNDO_COMMAND, COMMAND_PRIORITY_CRITICAL, REDO_COMMAND, UNDO_COMMAND } from 'lexical'
import type { ReactNode } from 'react'
import { Button } from '../../../components/Button/Button'
import { Component } from '../../../components/Component/Component'
import { DropdownMenu } from '../../../components/DropdownMenu/DropdownMenu'
import { OptionGroup } from '../../../components/OptionGroup/OptionGroup'
import { ToggleEditor } from '../../../components/ToggleEditor/ToggleEditor'
import { Tooltip } from '../../../components/Tooltip/Tooltip'
import { Danger } from '../../../icons/Danger'
import { Dash } from '../../../icons/Dash'
import { Info } from '../../../icons/Info'
import { Markup } from '../../../icons/Markup'
import { Plus } from '../../../icons/Plus'
import { QuotationMark } from '../../../icons/QuotationMark'
import { Read } from '../../../icons/Read'
import { Redo } from '../../../icons/Redo'
import { ThumbsUp } from '../../../icons/ThumbsUp'
import { TriangleDown } from '../../../icons/TriangleDown'
import { Undo } from '../../../icons/Undo'
import { Warning } from '../../../icons/Warning'
import { Orientation } from '../../../types/Orientation'
import { $applyHtmlBlockType } from './applyHtmlBlockType'
import { Bold } from './Bold'
import { $isCalloutNode } from './CalloutNode'
import { CalloutVariant } from './CalloutVariant'
import { $createHorizontalRuleNode } from './HorizontalRuleNode'
import { $htmlTag } from './htmlBlock'
import { InlineCode } from './InlineCode'
import { Italic } from './Italic'
import { JsxBlock } from './JsxBlock'
import { $nearestHtmlBlock } from './nearestHtmlBlock'
import { Strikethrough } from './Strikethrough'
import type { TextFormatDecoration } from './TextFormatDecoration'
import { Underline } from './Underline'
import { $nearestCallout, $unwrapCallout, $wrapHtmlBlockInCallout } from './wrapHtmlBlockInCallout'

import './JsxToolbar.styles.ts'

const HEADING_TYPES: readonly HeadingTagType[] = ['h1', 'h2', 'h3', 'h4', 'h5', 'h6']

const CALLOUT_TYPES = [
  { Icon: Danger, variant: CalloutVariant.Danger },
  { Icon: Info, variant: CalloutVariant.Info },
  { Icon: Read, variant: CalloutVariant.Note },
  { Icon: ThumbsUp, variant: CalloutVariant.Success },
  { Icon: Warning, variant: CalloutVariant.Warning },
] as const

type BlockType = 'paragraph' | 'quote' | HeadingTagType

interface Props {
  editor: LexicalEditor | null,
}

interface State {
  align: string | null,
  blockType: BlockType,
  calloutVariant: string | null,
  canRedo: boolean,
  canUndo: boolean,
  float: string,
  format: number,
  listType: '' | 'bullet' | 'number',
}

export class JsxToolbar extends Component<Props, HTMLDivElement, State> {
  static displayName = 'JsxToolbar'

  #savedBlock: JsxBlock | null = null
  #savedSelection: RangeSelection | null = null
  #unsub?: () => void

  override get attributes() {
    return {
      ...super.attributes,
      onPointerDown: this.#preventBlur,
    }
  }

  override get classNames(): Set<string> { return super.classNames.add('jsx-toolbar').add('toolbar') }

  override get defaultState(): State {
    return {
      align: null,
      blockType: 'paragraph',
      calloutVariant: null,
      canRedo: false,
      canUndo: false,
      float: 'off',
      format: 0,
      listType: '',
    }
  }

  override componentDidMount(): void {
    super.componentDidMount()
    this.#bindEditor(this.props.editor)
  }

  override componentDidUpdate(prevProps: Readonly<Props>): void {
    super.componentDidUpdate(prevProps, this.state)
    if (prevProps.editor !== this.props.editor) this.#bindEditor(this.props.editor)
  }

  override componentWillUnmount(): void {
    this.#unsub?.()
    super.componentWillUnmount()
  }

  #bindEditor(editor: LexicalEditor | null): void {
    this.#unsub?.()
    this.#unsub = undefined
    if (!editor) return
    this.#unsub = mergeRegister(
      editor.registerUpdateListener(({ editorState }) => {
        editorState.read(() => this.#apply())
      }),
      editor.registerCommand(CAN_REDO_COMMAND, payload => {
        this.setState({ canRedo: payload })
        return false
      }, COMMAND_PRIORITY_CRITICAL),
      editor.registerCommand(CAN_UNDO_COMMAND, payload => {
        this.setState({ canUndo: payload })
        return false
      }, COMMAND_PRIORITY_CRITICAL),
    )
    this.#sync()
  }

  #block(type: BlockType | (typeof CALLOUT_TYPES)[number]['variant']): void {
    const editor = this.props.editor
    if (!editor) return
    editor.update(() => {
      this.#restoreSelectionInUpdate()
      if (CALLOUT_TYPES.some(item => item.variant === type)) {
        $wrapHtmlBlockInCallout(type)
        return
      }
      const callout = $nearestCallout()
      if (callout) $unwrapCallout(callout)
      const block = $nearestHtmlBlock()
      if (!block) return
      if (type === 'quote') $applyHtmlBlockType(block, 'blockquote')
      else if ((HEADING_TYPES as readonly string[]).includes(type)) $applyHtmlBlockType(block, type)
      else $applyHtmlBlockType(block, 'p')
    })
  }

  #blockTrigger(): ReactNode {
    const { blockType, calloutVariant } = this.state
    if (calloutVariant) {
      const item = CALLOUT_TYPES.find(entry => entry.variant === calloutVariant)
      if (item) {
        const Icon = item.Icon
        return <Icon />
      }
    }
    if ((HEADING_TYPES as readonly string[]).includes(blockType)) return blockType.toUpperCase()
    if (blockType === 'quote') {
      return (
        <span className="quote-icon">
          <QuotationMark filled />
        </span>
      )
    }
    return '¶'
  }

  #calloutLabel(variant: string): string {
    return `${variant.charAt(0).toUpperCase()}${variant.slice(1)}`
  }

  #format(decoration: TextFormatDecoration): void {
    const editor = this.props.editor
    if (!editor) return
    editor.update(() => {
      this.#restoreSelectionInUpdate()
      decoration.$toggle()
    })
  }

  #isOn(flag: 'bold' | 'italic' | 'underline' | 'code' | 'strikethrough'): boolean {
    const bits: Record<typeof flag, number> = {
      bold: 1,
      code: 16,
      italic: 2,
      strikethrough: 4,
      underline: 8,
    }
    return (this.state.format & bits[flag]) !== 0
  }

  #insertHr(): void {
    const editor = this.props.editor
    if (!editor) return
    editor.update(() => {
      this.#restoreSelectionInUpdate()
      const hr = $createHorizontalRuleNode()
      const block = $nearestHtmlBlock()
      if (block) {
        block.insertAfter(hr)
      } else {
        const selection = $getSelection()
        if ($isRangeSelection(selection)) selection.insertNodes([hr])
      }
      const paragraph = $createParagraphNode()
      hr.insertAfter(paragraph)
      paragraph.selectStart()
    })
  }

  #layout(name: 'align' | 'float', value: unknown): void {
    const picked = Array.isArray(value) ? value[0] : value
    const next = typeof picked !== 'string' || picked === 'off' ? undefined : picked
    if (name === 'float') {
      const block = this.#savedBlock ?? JsxBlock.nearest(this.props.editor)
      if (!block?.supports('float')) return
      block.set('float', next)
      this.setState({ float: next ?? 'off' })
      return
    }
    const host = this.#savedBlock ?? JsxBlock.nearest(this.props.editor)
    if (host?.supports('align')) {
      host.set('align', next)
      this.setState({ align: next ?? null })
      return
    }
    const editor = this.props.editor
    if (!editor) return
    editor.update(() => {
      this.#restoreSelectionInUpdate()
      const block = $nearestHtmlBlock()
      if (!block) return
      block.setFormat((next ?? '') as ElementFormatType)
    })
    this.setState({ align: next ?? null })
  }

  #list(type: 'bullet' | 'number'): void {
    const editor = this.props.editor
    if (!editor) return
    editor.update(() => {
      this.#restoreSelectionInUpdate()
      const selection = $getSelection()
      if (!$isRangeSelection(selection)) return
      const list = $getNearestNodeOfType(selection.anchor.getNode(), ListNode)
      if ($isListNode(list) && list.getListType() === type) {
        $removeList()
        return
      }
      const block = $nearestHtmlBlock()
      if (block) $applyHtmlBlockType(block, type === 'number' ? 'ol' : 'ul')
      else $insertList(type)
    })
  }

  #option(options: {
    children: ReactNode,
    data: string,
    label: string,
  }): ReactNode {
    const { children, data, label } = options
    return (
      <ToggleEditor
        aria-label={label}
        data={data}
        label={label}
      >
        {children}
        <Tooltip>{label}</Tooltip>
      </ToggleEditor>
    )
  }

  #preventBlur = (event: React.PointerEvent): void => {
    this.#snapshotSelection()
    if ((event.target as HTMLElement).closest('[popover], .popup-menu')) return
    event.preventDefault()
  }

  #redo = (): void => {
    this.props.editor?.dispatchCommand(REDO_COMMAND, undefined)
  }

  #restoreSelectionInUpdate(): void {
    if (!this.#savedSelection) return
    $setSelection(this.#savedSelection.clone())
  }

  #snapshotSelection(): void {
    const editor = this.props.editor
    editor?.getEditorState().read(() => {
      const selection = $getSelection()
      if ($isRangeSelection(selection)) this.#savedSelection = selection.clone()
    })
    this.#savedBlock = JsxBlock.nearest(editor)
  }

  #apply(): void {
    const editor = this.props.editor
    if (!editor) return
    const selection = $getSelection()
    let blockType: BlockType = 'paragraph'
    let format = 0
    const block = $nearestHtmlBlock()
    const tag = $htmlTag(block)
    if (tag === 'blockquote') blockType = 'quote'
    else if (
      tag === 'p' || tag === 'h1' || tag === 'h2' || tag === 'h3'
      || tag === 'h4' || tag === 'h5' || tag === 'h6'
    ) {
      blockType = tag === 'p' ? 'paragraph' : tag
    }
    let listType: '' | 'bullet' | 'number' = ''
    if ($isRangeSelection(selection)) {
      const list = $getNearestNodeOfType(selection.anchor.getNode(), ListNode)
      if ($isListNode(list)) {
        const type = list.getListType()
        if (type === 'bullet' || type === 'number') listType = type
      }
      if (selection.hasFormat('bold')) format |= 1
      if (selection.hasFormat('italic')) format |= 2
      if (selection.hasFormat('strikethrough')) format |= 4
      if (selection.hasFormat('underline')) format |= 8
      if (selection.hasFormat('code')) format |= 16
    }
    const host = JsxBlock.$nearest(editor)
    const htmlAlign = block?.getFormatType() || null
    this.setState({
      align: host?.align ?? htmlAlign,
      blockType,
      calloutVariant: host && $isCalloutNode(host.node)
        ? host.node.jsxAttribute('variant') ?? CalloutVariant.Info
        : null,
      float: host?.float ?? 'off',
      format,
      listType,
    })
  }

  #sync(): void {
    const editor = this.props.editor
    if (!editor) return
    editor.read('pending', () => this.#apply())
  }

  #tool(options: {
    active?: boolean,
    children: ReactNode,
    disabled?: boolean,
    label: string,
    onActivate: () => void,
    shortcut?: ReactNode,
  }): ReactNode {
    const { active = false, children, disabled = false, label, onActivate, shortcut } = options
    return (
      <Button
        aria-label={label}
        aria-pressed={active}
        className="tool"
        data-active={active}
        disabled={disabled}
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

  #undo = (): void => {
    this.props.editor?.dispatchCommand(UNDO_COMMAND, undefined)
  }

  override content(): ReactNode {
    const { align, blockType, calloutVariant, canRedo, canUndo, float, listType } = this.state

    return (
      <>
        <div className="group">
          <DropdownMenu
            className="block-type"
            trigger={(
              <>
                <span className="current">{this.#blockTrigger()}</span>
                <TriangleDown />
                <Tooltip>Block type</Tooltip>
              </>
            )}
          >
            <DropdownMenu.Item
              data-active={!calloutVariant && blockType === 'paragraph'}
              onActivate={() => this.#block('paragraph')}
            >
              ¶
            </DropdownMenu.Item>
            <DropdownMenu.Item
              className="quote"
              data-active={!calloutVariant && blockType === 'quote'}
              onActivate={() => this.#block('quote')}
            >
              <span className="quote-icon"><QuotationMark filled /></span>Quote
            </DropdownMenu.Item>
            <DropdownMenu.Divider />
            {HEADING_TYPES.map(type => (
              <DropdownMenu.Item
                key={type}
                data-active={!calloutVariant && blockType === type}
                onActivate={() => this.#block(type)}
              >
                {type.toUpperCase()}
              </DropdownMenu.Item>
            ))}
            <DropdownMenu.Divider />
            {CALLOUT_TYPES.map(({ Icon, variant }) => (
              <DropdownMenu.Item
                key={variant}
                data-active={calloutVariant === variant}
                data-variant={variant}
                onActivate={() => this.#block(variant)}
              >
                <Icon />{this.#calloutLabel(variant)}
              </DropdownMenu.Item>
            ))}
          </DropdownMenu>
        </div>
        <div className="group">
          {this.#tool({
            active: this.#isOn('bold'),
            children: <b>B</b>,
            label: 'Bold',
            onActivate: () => this.#format(new Bold()),
            shortcut: <kbd>Mod+B</kbd>,
          })}
          {this.#tool({
            active: this.#isOn('italic'),
            children: <i>I</i>,
            label: 'Italic',
            onActivate: () => this.#format(new Italic()),
            shortcut: <kbd>Mod+I</kbd>,
          })}
          {this.#tool({
            active: this.#isOn('underline'),
            children: <u>U</u>,
            label: 'Underline',
            onActivate: () => this.#format(new Underline()),
            shortcut: <kbd>Mod+U</kbd>,
          })}
          <DropdownMenu
            className="format-extra"
            trigger={(
              <>
                <TriangleDown />
                <Tooltip>More formatting</Tooltip>
              </>
            )}
          >
            <DropdownMenu.Item onActivate={() => this.#format(new InlineCode())}>
              <Markup />
              {this.#isOn('code') ? 'Remove code' : 'Code'}
              <kbd>Mod+`</kbd>
            </DropdownMenu.Item>
            <DropdownMenu.Item onActivate={() => this.#format(new Strikethrough())}>
              {this.#isOn('strikethrough') ? 'Remove strikethrough' : 'Strikethrough'}
              <kbd>Mod+Shift+`</kbd>
            </DropdownMenu.Item>
          </DropdownMenu>
        </div>
        <div className="group">
          {this.#tool({
            active: listType === 'bullet',
            children: '•',
            label: 'Bulleted list',
            onActivate: () => this.#list('bullet'),
          })}
          {this.#tool({
            active: listType === 'number',
            children: '#',
            label: 'Numbered list',
            onActivate: () => this.#list('number'),
          })}
        </div>
        {calloutVariant && (
          <div className="group">
            <OptionGroup
              aria-label="Float"
              className="layout"
              label="Float"
              orientation={Orientation.Horizontal}
              value={float}
              onChange={value => this.#layout('float', value)}
            >
              {this.#option({ children: '«', data: 'left', label: 'Float left' })}
              {this.#option({ children: '•', data: 'center', label: 'Float center' })}
              {this.#option({ children: '»', data: 'right', label: 'Float right' })}
              {this.#option({ children: '×', data: 'off', label: 'Float off' })}
            </OptionGroup>
          </div>
        )}
        <div className="group">
          <OptionGroup
            aria-label="Align"
            className="layout"
            label="Align"
            orientation={Orientation.Horizontal}
            value={align}
            onChange={value => this.#layout('align', value)}
          >
            {this.#option({ children: '◧', data: 'left', label: 'Align left' })}
            {this.#option({ children: '▣', data: 'center', label: 'Align center' })}
            {this.#option({ children: '◨', data: 'right', label: 'Align right' })}
            {this.#option({ children: '☰', data: 'justify', label: 'Align justify' })}
          </OptionGroup>
        </div>
        <div className="group">
          <DropdownMenu
            className="more"
            trigger={(
              <>
                <Plus />
                <Tooltip>Insert</Tooltip>
              </>
            )}
          >
            <DropdownMenu.Item onActivate={() => this.#insertHr()}><Dash />Horizontal rule</DropdownMenu.Item>
          </DropdownMenu>
        </div>
        <div className="spacer" />
        <div className="group">
          {this.#tool({
            children: <Undo />,
            disabled: !canUndo,
            label: 'Undo',
            onActivate: this.#undo,
          })}
          {this.#tool({
            children: <Redo />,
            disabled: !canRedo,
            label: 'Redo',
            onActivate: this.#redo,
          })}
        </div>
      </>
    )
  }
}
