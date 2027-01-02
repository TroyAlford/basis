import type { UpdateListenerPayload } from 'lexical'
import * as React from 'react'
import { Component } from '../../Component/Component'
import { createDocumentEditor } from './createDocumentEditor'
import { $exportDocumentHtml } from './exportDocumentHtml'
import { $importDocumentHtml } from './importDocumentHtml'
import { JsxToolbar } from './JsxToolbar'
import { registerDocumentPlugins } from './registerDocumentPlugins'
import { TableToolbar } from './TableToolbar'

interface Props {
  onChange: (value: string) => void,
  readOnly: boolean,
  value: string,
}

const LOAD = 'basis:load-document'

/** Own the Lexical instance only while the rich text view is mounted. */
export class RichTextSurface extends Component<Props> {
  static displayName = 'RichTextSurface'

  #editor = createDocumentEditor()
  #root = React.createRef<HTMLDivElement>()
  #dispose?: () => void
  #value = ''

  override get classNames(): Set<string> {
    return super.classNames.add('tab-content')
  }

  override componentDidMount(): void {
    super.componentDidMount()
    this.#editor.setEditable(!this.props.readOnly)
    this.#editor.setRootElement(this.#root.current)
    const disposePlugins = registerDocumentPlugins(this.#editor)
    const disposeListener = this.#editor.registerUpdateListener(this.#handleUpdate)
    this.#dispose = () => {
      disposeListener()
      disposePlugins()
    }
    this.#load()
  }

  override componentDidUpdate(previous: this['props'], state: this['state']): void {
    super.componentDidUpdate(previous, state)
    if (previous.readOnly !== this.props.readOnly) this.#editor.setEditable(!this.props.readOnly)
    if (this.props.value !== this.#value) this.#load()
  }

  override componentWillUnmount(): void {
    this.#dispose?.()
    this.#editor.setRootElement(null)
    super.componentWillUnmount()
  }

  #load(): void {
    this.#value = this.props.value
    this.#editor.update(() => {
      $importDocumentHtml(this.#editor, this.#value)
    }, { discrete: true, tag: LOAD })
  }

  #handleUpdate = ({ dirtyElements, dirtyLeaves, editorState, tags }: UpdateListenerPayload): void => {
    if (this.props.readOnly || tags.has(LOAD) || (!dirtyElements.size && !dirtyLeaves.size)) return
    this.#value = editorState.read($exportDocumentHtml)
    this.props.onChange(this.#value)
  }

  override content(): React.ReactNode {
    return (
      <>
        {!this.props.readOnly && <JsxToolbar editor={this.#editor} />}
        <div className="contenteditable-wrapper">
          {!this.props.readOnly && <TableToolbar editor={this.#editor} />}
          <div
            ref={this.#root}
            spellCheck
            suppressContentEditableWarning
            aria-label="Document"
            aria-readonly={this.props.readOnly}
            className="editor"
            contentEditable={!this.props.readOnly}
            role="textbox"
          />
        </div>
      </>
    )
  }
}
