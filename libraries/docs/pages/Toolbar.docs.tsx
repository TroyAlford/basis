import { Section } from 'basis/react'
import { Code } from '../components/Code'
import { DocumentationPage } from '../components/DocumentationPage'
import { ToolbarExample } from '../components/ToolbarExample'

export class ToolbarDocs extends DocumentationPage<Record<string, never>> {
  static override readonly heading = 'Toolbar'
  static override readonly introduction = (
    <p><code>Toolbar</code> is a compositional container for arranging the existing Basis interaction primitives: <code>Button</code>, <code>Tooltip</code>, <code>OptionGroup</code> with <code>ToggleEditor</code> children, <code>DropdownMenu</code>, and <code>Toolbar.Divider</code>. Its overflow behavior comes from the reusable <code>Overflow</code> mixin, so the Toolbar adds semantics and grouping without introducing a second button or menu implementation.</p>
  )

  content() {
    return (
      <>
        <h1>{ToolbarDocs.heading}</h1>
        <Section title="Overview">
          {ToolbarDocs.introduction}
          <p>By default, constructs that do not fit the available width move into a dynamic <code>…</code> flyout on the right side of the toolbar. The same constructs render inside the flyout, so buttons keep their icons and actions, toggle groups keep their selection, and dropdown menus keep working. Pass <code>wrap</code> (or <code>overflow="wrap"</code>) when a second line is preferred instead.</p>
        </Section>
        <Section title="Formatting Toolbar Example">
          <p>This example composes a formatting toolbar from the existing Basis primitives. Toggle the overflow mode between <code>Truncate</code> and <code>Wrap</code>, then drag the container’s right edge to watch the toolbar adapt. The controls update their own toolbar selection state; no editor surface is wired up yet.</p>
          <ToolbarExample />
          {Code.format(`
            import {
              AnchorPoint,
              Button,
              DropdownMenu,
              OptionGroup,
              Orientation,
              ToggleEditor,
              Toolbar,
              Tooltip,
            } from 'basis/react'
            import { Bold, Italic, Markup, TriangleDown, Underline } from 'basis/react/icons'

            <Toolbar overflow={mode} overflowAriaLabel="More formatting actions">
              <OptionGroup
                aria-label="Text formatting"
                multiple
                orientation={Orientation.Horizontal}
                value={inline}
                onChange={handleInlineChange}
              >
                <ToggleEditor aria-label="Bold" data="bold">
                  <Bold />
                  <Tooltip anchorPoint={AnchorPoint.Top}>Bold</Tooltip>
                </ToggleEditor>
                <ToggleEditor aria-label="Italic" data="italic">
                  <Italic />
                  <Tooltip anchorPoint={AnchorPoint.Top}>Italic</Tooltip>
                </ToggleEditor>
                <ToggleEditor aria-label="Underline" data="underline">
                  <Underline />
                  <Tooltip anchorPoint={AnchorPoint.Top}>Underline</Tooltip>
                </ToggleEditor>
              </OptionGroup>

              <Toolbar.Divider />

              <DropdownMenu
                anchorPoint={AnchorPoint.BottomStart}
                trigger={<><Markup /> Paragraph <TriangleDown /></>}
              >
                <DropdownMenu.Item onActivate={() => setBlock('paragraph')}>
                  Paragraph
                </DropdownMenu.Item>
                <DropdownMenu.Item onActivate={() => setBlock('heading')}>
                  Heading 1
                </DropdownMenu.Item>
              </DropdownMenu>

              <Toolbar.Divider />

              <Toolbar.Group>
                <Button aria-label="Undo" onActivate={undo}>
                  <Undo />
                  <Tooltip anchorPoint={AnchorPoint.Top}>Undo</Tooltip>
                </Button>
                <Button aria-label="Redo" onActivate={redo}>
                  <Redo />
                  <Tooltip anchorPoint={AnchorPoint.Top}>Redo</Tooltip>
                </Button>
              </Toolbar.Group>
            </Toolbar>
          `)}
        </Section>
        <Section title="Composition">
          <p>Every direct child of <code>Toolbar</code> is treated as one construct for overflow. A fragment or array is flattened so mapped buttons participate individually, while a <code>Toolbar.Group</code> or<code>OptionGroup</code> stays together as a single unit.</p>
          <ul>
            <li><strong><code>Toolbar.Group</code></strong> — groups related controls with <code>role="group"</code>. Use it for button groups or to keep related buttons together in the overflow flyout.</li>
            <li><strong><code>Toolbar.Divider</code></strong> — a vertical separator with <code>role="separator"</code>; it becomes horizontal inside the overflow flyout.</li>
            <li><strong><code>OptionGroup</code> + <code>ToggleEditor</code></strong> — the existing idiom for single-select or multi-select toggle groups.</li>
            <li><strong><code>DropdownMenu</code></strong> — the existing idiom for a menu trigger; it remains intact when moved into overflow.</li>
            <li><strong><code>Button</code> + <code>Tooltip</code></strong> — the existing idiom for icon buttons with hover/focus labels.</li>
          </ul>
          {Code.format(`
            <Toolbar>
              <Toolbar.Group>
                <Button aria-label="Bold" onActivate={formatBold}>
                  <Bold />
                  <Tooltip anchorPoint={AnchorPoint.Top}>Bold</Tooltip>
                </Button>
                <Button aria-label="Italic" onActivate={formatItalic}>
                  <Italic />
                  <Tooltip anchorPoint={AnchorPoint.Top}>Italic</Tooltip>
                </Button>
              </Toolbar.Group>
              <Toolbar.Divider />
              <DropdownMenu trigger="More">
                <DropdownMenu.Item onActivate={clearFormatting}>
                  Clear formatting
                </DropdownMenu.Item>
              </DropdownMenu>
            </Toolbar>
          `)}
        </Section>
        <Section title="Overflow">
          <p><code>overflow="truncate"</code> is the default. The toolbar measures its constructs and reserves the overflow trigger on the right; constructs that do not fit move into the flyout. Leading and trailing dividers are trimmed at the boundary and inside the flyout.</p>
          <p>Use <code>overflow="wrap"</code> (or the shorthand <code>wrap</code>) to let constructs flow onto additional lines instead. Wrap mode never renders the overflow trigger.</p>
          {Code.format(`
            // Truncate into the dynamic "…" flyout (default)
            <Toolbar overflow="truncate">...</Toolbar>

            // Wrap onto additional lines instead
            <Toolbar overflow="wrap">...</Toolbar>

            // Shorthand for wrap
            <Toolbar wrap>...</Toolbar>
          `)}
          <p><code>overflowLabel</code> customizes the trigger content (default <code>…</code>) and <code>overflowAriaLabel</code> customizes its accessible name (default <code>More actions</code>).</p>
          <p>Overflow measurement, state, rendering, and cleanup live in the exported <code>Overflow</code> mixin. Add it to any row-like component; components can define <code>isOverflowSeparator</code> to trim separators at the boundary and in the flyout. All subscribed components share one page-wide <code>ResizeObserver</code> instance, which disconnects when the last subscriber unmounts.</p>
          {Code.format(`
            import { Component, Overflow, OverflowMode } from 'basis/react'

            class ActionBar extends Component<Props> {
              static get mixins() {
                return super.mixins.add(Overflow)
              }

              isOverflowSeparator(node: React.ReactElement): boolean {
                return node.type === ActionBar.Divider
              }
            }

            <ActionBar overflow={OverflowMode.Truncate}>...</ActionBar>
          `)}
        </Section>
        <Section title="Props">
          <ul>
            <li><strong><code>children</code></strong> — the toolbar constructs.</li>
            <li><strong><code>overflow</code></strong> — <code>OverflowMode.Truncate</code> / <code>Toolbar.Overflow.Truncate</code> (default) or <code>OverflowMode.Wrap</code> / <code>Toolbar.Overflow.Wrap</code>.</li>
            <li><strong><code>wrap</code></strong> — boolean shorthand for <code>overflow="wrap"</code>.</li>
            <li><strong><code>overflowLabel</code></strong> — content displayed on the overflow trigger.</li>
            <li><strong><code>overflowAriaLabel</code></strong> — accessible name for the overflow trigger.</li>
            <li><strong><code>aria-label</code></strong> — accessible name for the toolbar itself.</li>
          </ul>
        </Section>
      </>
    )
  }
}
