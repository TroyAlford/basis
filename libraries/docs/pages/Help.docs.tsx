import { Help, Link, TextEditor } from 'basis/react'
import { Code } from '../components/Code'
import { DocumentationPage } from '../components/DocumentationPage'

export class HelpDocs extends DocumentationPage {
  static override readonly heading = 'Help'
  static override readonly introduction = (
    <p>Place <code>Help</code> beside a field or heading to explain it in context. Point to a documentation section or supply a short local explanation.</p>
  )

  content() {
    return (
      <>
        <h1>{HelpDocs.heading}</h1>
        <section>
          {HelpDocs.introduction}
          <h2>Help beside a field</h2>
          <p>Type a draft slug, then open the question mark. Follow the full article in a new tab and return to your draft.</p>
          <p>Slug <Help to="/utilities#string-and-naming" /></p>
          <TextEditor placeholder="draft-slug" />
          {Code.format(`
            import { Help, TextEditor } from 'basis/react'

            <p>Slug <Help to="/utilities#string-and-naming" /></p>
            <TextEditor placeholder="draft-slug" />
          `)}
          <p>Pause over the icon, click or tap it, or press Enter or Space while it has focus. Click or press Enter or Space again to close activated help. Tabbing past the icon leaves help closed. Tab into the explanation to reach its links. Escape returns focus to the button. Clicking outside dismisses the preview.</p>
          <p>Try the same control in <Link to="/components/dialog">Dialog</Link> by opening <strong>Dialog.editor (dirty guard)</strong>. The help link opens separately, leaving the dialog and its unsaved fields in place.</p>
        </section>
        <section>
          <h2>Local explanations</h2>
          <p>Draft status <Help label="Draft status">Your changes stay in this editor until you press <strong>Save</strong>.</Help></p>
          {Code.format(`
            <Help label="Draft status">
              Your changes stay in this editor until you press <strong>Save</strong>.
            </Help>
          `)}
          <p>Children take precedence over resolution. Supply <code>to</code> as well to offer further reading. Linked help uses the excerpt title for its accessible name. Use <code>label</code> to override that name or to title local content.</p>
        </section>
        <section>
          <h2>Choosing a destination</h2>
          <p>Use <code>to</code> for an article or heading. The same resolver powers <Link to="/components/link">Link</Link> previews. A missing article falls back to a new-tab link when no resolver is available. If a requested preview fails, use Read more to open the destination in a new tab. For an application-specific explanation, use <code>resolve</code> with a <code>PreviewResolver</code>.</p>
          {Code.format(`
            <Help to="/installation#host-capabilities" />
            <Help resolve={resolveProfile} to="/people/42" />
          `)}
          <p>Use <Link to="/components/tooltip">Tooltip</Link> for a short hint. Use Help when the reader may want to follow a link or interact with the explanation.</p>
        </section>
      </>
    )
  }
}
