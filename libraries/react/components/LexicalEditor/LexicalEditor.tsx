import * as React from 'react'
import { Markup } from '../../icons/Markup'
import { Read } from '../../icons/Read'
import { Orientation } from '../../types/Orientation'
import { Editor } from '../Editor/Editor'
import { OptionGroup } from '../OptionGroup/OptionGroup'
import { TextEditor } from '../TextEditor/TextEditor'
import { ToggleEditor } from '../ToggleEditor/ToggleEditor'
import { Tooltip } from '../Tooltip/Tooltip'

import './LexicalEditor.styles.ts'

const LazySurface = React.lazy(async () => {
  const { RichTextSurface } = await import('./richText/RichTextSurface')
  return { default: RichTextSurface }
})

enum View {
  Diff = 'diff',
  RichText = 'rich-text',
  Source = 'source',
}

interface State {
  view: View,
}

/** A string editor for JSX-style documents with Markdown typing shortcuts. */
export class LexicalEditor extends Editor<string, HTMLDivElement, object, State> {
  static displayName = 'LexicalEditor'

  static override defaultProps = {
    ...Editor.defaultProps,
    initialValue: '',
  }

  override get classNames(): Set<string> {
    return super.classNames.add('lexical-editor').add('markup')
  }

  override get defaultState() {
    return { ...super.defaultState, view: View.RichText }
  }

  override componentDidUpdate(previous: this['props'], state: this['state']): void {
    super.componentDidUpdate(previous, state)
    if (previous.readOnly !== this.props.readOnly && this.state.view !== View.RichText) {
      this.setState({ view: View.RichText })
    }
  }

  /**
   * Change the visible representation without changing the document.
   * @param view - The selected editing view.
   */
  private selectView = (view: View): void => {
    if (view && view !== this.state.view) this.setState({ view })
  }

  private change = (value: string): void => { void this.handleChange(value) }

  /**
   * Render a non-editable document without editing controls.
   * @returns The read-only surface.
   */
  override readOnly(): React.ReactNode {
    return this.richText(true)
  }

  private richText(readOnly: boolean): React.ReactNode {
    return (
      <React.Suspense fallback={<pre className="lexical-loading">{this.current}</pre>}>
        <LazySurface readOnly={readOnly} value={this.current} onChange={this.change} />
      </React.Suspense>
    )
  }

  private viewContent(): React.ReactNode {
    switch (this.state.view) {
      case View.Source:
        return (
          <TextEditor
            multiline
            aria-label="Document source"
            className="lexical-source-editor"
            value={this.current}
            onChange={this.change}
          />
        )
      case View.Diff:
        return <pre className="diff">{`--- saved\n${this.props.initialValue ?? ''}\n+++ current\n${this.current}`}</pre>
      case View.RichText:
        return this.richText(false)
    }
    return null
  }

  override content(): React.ReactNode {
    if (this.props.readOnly) return this.readOnly()
    return super.content(
      <>
        <div className="tab-bar">
          <OptionGroup
            className="view-selector"
            orientation={Orientation.Horizontal}
            value={this.state.view}
            onChange={this.selectView}
          >
            <ToggleEditor
              aria-label="Rich text"
              data={View.RichText}
              off={<span><Read /><Tooltip>Rich text</Tooltip></span>}
              on={<span><Read /><Tooltip>Rich text</Tooltip></span>}
            />
            <ToggleEditor
              aria-label="Compare"
              data={View.Diff}
              off={<span>±<Tooltip>Compare</Tooltip></span>}
              on={<span>±<Tooltip>Compare</Tooltip></span>}
            />
            <ToggleEditor
              aria-label="Source"
              data={View.Source}
              off={<span><Markup /><Tooltip>Source</Tooltip></span>}
              on={<span><Markup /><Tooltip>Source</Tooltip></span>}
            />
          </OptionGroup>
        </div>
        {this.viewContent()}
      </>,
    )
  }
}
