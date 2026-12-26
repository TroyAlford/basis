import type { OverflowMode } from 'basis/react'
import { AnchorPoint, Button, Component, DropdownMenu, OptionGroup, Orientation, ToggleEditor, Toolbar, Tooltip } from 'basis/react'
import { AlignCenter, AlignJustify, AlignLeft, AlignRight, Bold, ClearFormatting, Italic, ListBulleted, ListNumbered, Markup, StrikeThrough, TriangleDown, Underline } from 'basis/react/icons'
import type * as React from 'react'

type Alignment = 'left' | 'center' | 'right' | 'justify'
type BlockStyle = 'paragraph' | 'heading' | 'subheading' | 'quote'

interface State {
  align: Alignment,
  block: BlockStyle,
  inline: string[],
  list: 'none' | 'bullet' | 'number',
  mode: OverflowMode,
}

const BLOCK_LABELS: Record<BlockStyle, string> = {
  heading: 'Heading 1',
  paragraph: 'Paragraph',
  quote: 'Quote',
  subheading: 'Heading 2',
}

const BLOCK_TITLES: Record<BlockStyle, string> = {
  heading: 'Heading 1',
  paragraph: 'Paragraph',
  quote: 'Quote',
  subheading: 'Heading 2',
}

const INITIAL_STATE: State = {
  align: 'left',
  block: 'paragraph',
  inline: [],
  list: 'none',
  mode: Toolbar.Overflow.Truncate,
}

/**
 * A formatting toolbar composed from Basis primitives.
 *
 * The controls update their own toolbar selection state. There is no editor
 * surface wired up yet; this example exists to show composition, grouping,
 * dividers, overflow truncation, and wrap behavior.
 */
export class ToolbarExample extends Component<Record<string, never>, HTMLDivElement, State> {
  static displayName = 'ToolbarExample'

  get defaultState(): State {
    return { ...INITIAL_STATE, inline: [...INITIAL_STATE.inline] }
  }

  private update = (state: Partial<State>): void => {
    void this.setState(state)
  }

  private handleInlineChange = (value: unknown): void => {
    const inline = Array.isArray(value)
      ? value.map(String)
      : value === undefined || value === null ? [] : [String(value)]
    this.update({ inline })
  }

  private handleAlignChange = (value: unknown): void => {
    if (typeof value === 'string') this.update({ align: value as Alignment })
  }

  private handleModeChange = (value: unknown): void => {
    if (value === Toolbar.Overflow.Truncate || value === Toolbar.Overflow.Wrap) {
      this.update({ mode: value })
    }
  }

  private toggleList = (list: 'bullet' | 'number'): void => {
    this.update({ list: this.state.list === list ? 'none' : list })
  }

  private clearFormatting = (): void => {
    this.update({ align: 'left', block: 'paragraph', inline: [], list: 'none' })
  }

  private toggleBulletList = (): void => this.toggleList('bullet')

  private toggleNumberedList = (): void => this.toggleList('number')

  private iconButton(
    label: string,
    icon: React.ReactNode,
    onActivate: () => void,
    options: { pressed?: boolean } = {},
  ): React.ReactElement {
    return (
      <Button aria-label={label} aria-pressed={options.pressed} onActivate={onActivate}>
        {icon}
        <Tooltip anchorPoint={AnchorPoint.Top}>{label}</Tooltip>
      </Button>
    )
  }

  private toggle(label: string, data: string, icon: React.ReactNode): React.ReactElement {
    return (
      <ToggleEditor aria-label={label} data={data}>
        {icon}
        <Tooltip anchorPoint={AnchorPoint.Top}>{label}</Tooltip>
      </ToggleEditor>
    )
  }

  content() {
    const { align, block, inline, list, mode } = this.state

    return (
      <div data-toolbar-example style={{ display: 'grid', gap: '1rem' }}>
        <div style={{ alignItems: 'center', display: 'flex', flexWrap: 'wrap', gap: '1rem' }}>
          <OptionGroup
            aria-label="Toolbar overflow mode"
            orientation={Orientation.Horizontal}
            value={mode}
            onChange={this.handleModeChange}
          >
            <ToggleEditor data={Toolbar.Overflow.Truncate} off="Truncate" on="Truncate" />
            <ToggleEditor data={Toolbar.Overflow.Wrap} off="Wrap" on="Wrap" />
          </OptionGroup>
          <span style={{ color: 'var(--basis-color-foreground-muted)', fontSize: '0.8rem' }}>Drag the toolbar container’s right edge to resize it.</span>
        </div>
        <div
          style={{
            border: '1px solid var(--basis-color-border-subtle)',
            borderRadius: '4px',
            maxWidth: '100%',
            minWidth: '16rem',
            overflow: 'hidden',
            padding: '0.5em',
            resize: 'horizontal',
            width: '36rem',
          }}
        >
          <Toolbar overflow={mode} overflowAriaLabel="More formatting actions">
            <OptionGroup
              multiple
              aria-label="Text formatting"
              orientation={Orientation.Horizontal}
              value={inline}
              onChange={this.handleInlineChange}
            >
              {this.toggle('Bold', 'bold', <Bold />)}
              {this.toggle('Italic', 'italic', <Italic />)}
              {this.toggle('Underline', 'underline', <Underline />)}
              {this.toggle('Strikethrough', 'strike', <StrikeThrough />)}
            </OptionGroup>
            <Toolbar.Divider />
            <OptionGroup
              aria-label="Text alignment"
              orientation={Orientation.Horizontal}
              value={align}
              onChange={this.handleAlignChange}
            >
              {this.toggle('Align left', 'left', <AlignLeft />)}
              {this.toggle('Align center', 'center', <AlignCenter />)}
              {this.toggle('Align right', 'right', <AlignRight />)}
              {this.toggle('Justify', 'justify', <AlignJustify />)}
            </OptionGroup>
            <Toolbar.Divider />
            <DropdownMenu
              anchorPoint={AnchorPoint.BottomStart}
              trigger={(
                <span title="Block style">
                  <Markup />
                  {' '}
                  {BLOCK_LABELS[block]}
                  {' '}
                  <TriangleDown />
                </span>
              )}
            >
              {(Object.keys(BLOCK_LABELS) as BlockStyle[]).map(style => (
                <DropdownMenu.Item
                  key={style}
                  selected={block === style}
                  onActivate={() => this.update({ block: style })}
                >
                  {BLOCK_TITLES[style]}
                </DropdownMenu.Item>
              ))}
            </DropdownMenu>
            <Toolbar.Divider />
            <Toolbar.Group>
              {this.iconButton('Bullets', <ListBulleted />, this.toggleBulletList, { pressed: list === 'bullet' })}
              {this.iconButton('Numbered', <ListNumbered />, this.toggleNumberedList, { pressed: list === 'number' })}
            </Toolbar.Group>
            <Toolbar.Divider />
            <Toolbar.Group>
              {this.iconButton('Clear formatting', <ClearFormatting />, this.clearFormatting)}
            </Toolbar.Group>
          </Toolbar>
        </div>
      </div>
    )
  }
}
