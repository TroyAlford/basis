import { AnchorPoint, Link } from 'basis/react'
import { Code } from '../components/Code'
import { DocumentationPage } from '../components/DocumentationPage'

export class LinkDocs extends DocumentationPage {
  static override readonly heading = 'Link'
  static override readonly introduction = (
    <p>Use <code>Link</code> to navigate to a destination. Pause over a link or press Alt+Down while it has focus to preview an article or section.</p>
  )

  content() {
    return (
      <>
        <h1>{LinkDocs.heading}</h1>
        <section>
          {LinkDocs.introduction}
          <p>Try <Link to="/installation">Installation</Link> for the article introduction, or <Link to="/installation#host-capabilities">Host capabilities</Link> for the section. Both use the same destination for the preview and the full page.</p>
          {Code.format(`
            import { Link } from 'basis/react'

            <Link to="/installation">Installation</Link>
            <Link to="/installation#host-capabilities">Host capabilities</Link>
          `)}
          <p>Click, tap or press Enter to follow the link. Move the pointer into a preview to use its actions. With the keyboard, press Alt+Down first, then Tab to reach its links and actions. Escape closes it and returns focus. Use <Link to="/components/help">Help</Link> for touch previews.</p>
          <p>Modifier clicks and links with <code>target="_blank"</code> use native browser navigation. Without a router, the anchor still works. <code>Router.Link</code> is the same component.</p>
        </section>
        <section>
          <h2>Article previews</h2>
          <p>Register the default Markdown or MDX import in your application routes. The compiler attaches the introduction and heading excerpts to that page. The Router reads them without mounting the destination. A missing section leaves an ordinary link.</p>
          <p>See <Link to="/build-plugins#article-previews">Article previews</Link> for choosing an excerpt. Use <Link to="/components/help">Help</Link> when the reader needs an explanation without leaving an editor.</p>
        </section>
        <section>
          <h2>Application resources</h2>
          <p>Override <code>ApplicationBase.resolvePreview</code> for a family of destinations. Delegate other links to <code>super</code> to retain article previews. For one link, pass a <code>PreviewResolver</code> directly to <code>preview</code>.</p>
          {Code.format(`
            import { ApplicationBase, Link } from 'basis/react'
            import type { PreviewResolver } from 'basis/react'

            const resolveProfile: PreviewResolver = async (to, signal) => {
              const response = await fetch('/api/preview?to=' + encodeURIComponent(to), { signal })
              if (!response.ok) return undefined
              const profile = await response.json()
              return {
                title: profile.name,
                content: <p>{profile.bio}</p>,
                actions: <Link to={profile.team}>View team</Link>,
              }
            }

            class Application extends ApplicationBase {
              protected resolvePreview(to: string) {
                if (to.startsWith('/people/')) return resolveProfile
                return super.resolvePreview(to)
              }
            }

            <Link to="/people/42">Profile</Link>
            <Link preview={resolveProfile} to="/people/42">Profile with a local resolver</Link>
          `)}
          <p>Each opening calls the resolver with the destination and an <code>AbortSignal</code>. Pass the signal to the request. Closing or changing the destination cancels the work. A late result is ignored. Missing content or a failed request leaves navigation available.</p>
          <p>Check access on the server. A <code>LinkPreview</code> contains a string <code>title</code>, React <code>content</code> and optional React <code>actions</code>. Open the <Link to="/components/router#guard-demo">Router guard demo</Link>, edit the field and hover over <strong>guard demo draft</strong>. Choose <strong>Reset draft</strong> in the preview to restore the field without leaving the page.</p>
        </section>
        <section>
          <h2>Link options</h2>
          <ul>
            <li><code>to</code> is the destination. Use meaningful link text as children.</li>
            <li><code>active</code> overrides the current-path check used for <code>data-active</code>.</li>
            <li><code>preview</code> accepts a resolver or <code>false</code> to opt out of automatic previews.</li>
            <li><code>previewAnchorPoint</code> prefers a placement. Article links start above, and the sidebar uses <code>AnchorPoint.Right</code>. The popup adjusts to fit.</li>
            <li><code>target</code> and <code>rel</code> pass through to the anchor.</li>
          </ul>
          <p>Compare <Link preview={false} to="/installation">a link without a preview</Link> with <Link previewAnchorPoint={AnchorPoint.Right} to="/installation">a right-aligned preview</Link>.</p>
        </section>
      </>
    )
  }
}
