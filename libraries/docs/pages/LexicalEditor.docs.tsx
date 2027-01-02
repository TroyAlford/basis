import { LexicalEditor } from 'basis/react'
import { DocumentationPage } from '../components/DocumentationPage'

interface State {
  document: string,
}

const initial = [
  '<h2>Field notes</h2>',
  '<p>Try typing <b>##</b> followed by a space at the start of a paragraph.</p>',
  '<p>Use the toolbar to format text, insert a table, or wrap a paragraph in a callout.</p>',
].join('\n')

/** Live document editor and source preview. */
export class LexicalEditorDocs extends DocumentationPage<State> {
  static override readonly heading = 'LexicalEditor'
  static override readonly introduction = (
    <p>Edit JSX-style markup visually. Markdown shortcuts such as <code>**bold**</code> format text as you type. The Source view shows the markup that the editor emits.</p>
  )

  static override defaultProps = {
    ...DocumentationPage.defaultProps,
    initialValue: { document: initial },
  }

  override content() {
    return (
      <>
        <LexicalEditor
          initialValue={initial}
          style={{ height: '32rem' }}
          value={this.current.document}
          onChange={value => void this.handleField(value, 'document')}
        />
        <h2>Current value</h2>
        <pre>{this.current.document}</pre>
      </>
    )
  }
}
