import { Code } from '../components/Code'
import { DocumentationPage } from '../components/DocumentationPage'

export class HTMLCommentDocs extends DocumentationPage<Record<string, never>> {
  static override readonly heading = 'HTMLComment'
  static override readonly introduction = (
    <p>Use HTMLComment to mark a position in the DOM without adding a visible element.</p>
  )

  content() {
    return (
      <>
        <h1>{HTMLCommentDocs.heading}</h1>
        <section>
          {HTMLCommentDocs.introduction}
          {Code.format(`
            import { HTMLComment } from 'basis/react'

            <HTMLComment>Keyboard shortcuts</HTMLComment>
          `)}
          <p>Pass a string as children. Omit it for an empty comment. The mounted DOM contains <code>{'<!-- Keyboard shortcuts -->'}</code>. The text is comment data and stays out of the page's visible content.</p>
          <p>Server rendering produces an empty, hidden span. On mount, the component swaps it for a native comment. Changing the text updates the same comment. On unmount, React removes the restored span.</p>
          <p>Keep the marker in a stable position. React uses the span as a reference when inserting siblings, so inserting a new sibling immediately before a mounted comment can fail.</p>
        </section>
      </>
    )
  }
}
