import { Button, Help, Router, TextEditor } from 'basis/react'
import { Code } from '../components/Code'
import { DocumentationPage } from '../components/DocumentationPage'

interface GuardState {
  value: string,
}

export class RouterDocs extends DocumentationPage<GuardState> {
  static readonly introduction = (
    <p>The Router component provides client-side routing capabilities for single-page applications. Built on the Component base class, it delivers predictable routing behavior, excellent TypeScript ergonomics, and seamless integration with the browser's history API.</p>
  )

  static override defaultProps = {
    ...DocumentationPage.defaultProps,
    initialValue: {
      value: 'clean',
    },
  }

  override get dirty(): boolean {
    return this.current.value !== 'clean'
  }

  /**
   * Read the current draft without navigating or loading an article.
   * @returns A draft summary and an action for the editor.
   */
  private previewDraft = async () => ({
    actions: <Button onActivate={() => void this.handleField('clean', 'value')}>Reset draft</Button>,
    content: <p>Current value <strong>{this.current.value}</strong></p>,
    title: 'Guard demo',
  })

  content() {
    return (
      <>
        <h1>Router</h1>
        <section>
          {RouterDocs.introduction}
          <p>Router works together with Link components to create a complete navigation system that handles both programmatic navigation and user interactions while maintaining proper browser history state.</p>
        </section>
        <section>
          <h3>Basic Usage</h3>
          <p>Router uses a declarative approach where you define routes as children. Each route can be static or dynamic with parameters:</p>
          {Code.format(`
            <Router>
              <Router.Switch>

                <Router.Route template="/">
                  <HomePage />
                </Router.Route>

                <Router.Route template="/users/:id">
                  {params => <UserProfile id={params.id} />}
                </Router.Route>

                <Router.Route template="/admin/users/:id/edit">
                  {params => <EditUser id={params.id} />}
                </Router.Route>

                <Router.Route template="/admin/users/:id">
                  {params => <UserProfile id={params.id} />}
                </Router.Route>

                <Router.Route template="/admin">
                  <AdminDashboard />
                </Router.Route>

                <Router.Route template="/about">
                  <AboutPage />
                </Router.Route>

              </Router.Switch>
            </Router>
          `)}
        </section>
        <section>
          <h3>Router Components</h3>
          <p>The Router system consists of several components that work together to provide complete routing functionality:</p>
          <h4>Router</h4>
          <p>The main container component that manages routing state and renders the matching route. It automatically handles browser history integration and route matching.</p>
          <p>During server rendering and hydration, pass the request URL through the <code>url</code> prop to render the same route on both sides. Without an explicit <code>url</code>, route content resolves after mount so the initial client render matches the server shell.</p>
          <h4>Switch</h4>
          <p>Ensures only the first matching route renders. In the example above, if a user visits <code>/admin/users/123/edit</code>, only the <code>EditUser</code> component will render, not the <code>UserProfile</code> component, even though both routes match.</p>
          <h4>Route</h4>
          <p>Defines a route with a template pattern and content to render. Routes can accept either React components or functions that receive route parameters. The example above shows both patterns:</p>
          <ul>
            <li><strong>Component routes:</strong>
              <ul>
                <li><code>/</code></li>
                <li><code>/about</code></li>
                <li><code>/admin</code></li>
              </ul>
            </li>
            <li><strong>Function routes:</strong>
              <ul>
                <li><code>/users/:id</code></li>
                <li><code>/admin/users/:id</code></li>
                <li><code>/admin/users/:id/edit</code></li>
              </ul>
            </li>
            <li><strong>Route hierarchy:</strong> Define more specific routes before general ones</li>
          </ul>
          <h4>Link</h4>
          <p>Provides declarative navigation between routes. Links automatically track their active state and integrate with the browser's history:</p>
          {Code.format(`
            <Router.Link to="/dashboard">Dashboard</Router.Link>
            <Router.Link to="/users/123">User Profile</Router.Link>
          `)}
        </section>
        <section>
          <h3>Link previews and contextual help</h3>
          <p>Hover or focus <Router.Link to="/installation">Installation</Router.Link> for an overview. Jump straight to <Router.Link to="/installation#host-capabilities">host capabilities</Router.Link> to see what the installer checks.</p>
          <p>After editing the field below, preview the <Router.Link preview={this.previewDraft} to="/components/router#guard-demo">guard demo draft</Router.Link> to see an application-defined action.</p>
          <p>A normal click follows the link. Move into the preview or press Tab to reach its controls. On touch screens, tap the question mark beside the link. Escape closes the preview and returns focus.</p>
          <p>Help opens on hover, focus or activation. Its documentation link opens in a separate tab so a draft stays intact. For a short local explanation, put the content inside <code>Help</code>.</p>
          {Code.format(`
            import { Help, Link } from 'basis/react'

            <Link to="/installation">Installation</Link>
            <Help to="/installation#host-capabilities" />
            <Help label="Draft">This change stays local until you save.</Help>

            <Link preview={resolveUser} to="/users/123">User profile</Link>
          `)}
          <p>A <code>PreviewResolver</code> receives the destination and an <code>AbortSignal</code> when the panel opens. Return a <code>LinkPreview</code> with a title, rich content and optional actions, or return undefined when unavailable. Pass the signal to your request and check access on the server. Each opening resolves afresh. Links discover routed articles automatically. Use <code>preview=false</code> to opt out or pass a resolver for a specific link. For Help, use <code>resolve</code> for the same override.</p>
        </section>
        <section>
          <h3>Route Templates</h3>
          <p>Routes support both static paths and dynamic parameters using a simple template syntax. The example above demonstrates all three types:</p>
          <ul>
            <li>
              <strong>Static Routes:</strong>
              <ul>
                <li><code>/</code></li>
                <li><code>/about</code></li>
                <li><code>/admin</code></li>
              </ul>
            </li>
            <li><strong>Dynamic Routes: </strong><code>/users/:id</code> - parameters are extracted and passed to the route handler</li>
            <li>
              <strong>Nested Routes:</strong>
              <ul>
                <li><code>/admin/users/:id</code></li>
                <li><code>/admin/users/:id/edit</code></li>
              </ul>
            </li>
          </ul>
          <p>When a user visits <code>/admin/users/123/edit</code>, the <code>:id</code> parameter is extracted and passed as <code>params.id</code> to the EditUser component.</p>
        </section>
        <section>
          <h3>Navigation</h3>
          <p>Use the Link component for declarative navigation or <code>Router.navigate</code> for programmatic routing:</p>
          {Code.format(`
            // Declarative navigation with Link
            <Router.Link to="/users/123">View Profile</Router.Link>

            // Programmatic navigation returns whether routing completed
            const routed = await Router.navigate('/users/123')

            // With query parameters
            await Router.navigate('/search?q=react&page=2')
          `)}
          <p>New navigations scroll to the top of the document or to the requested heading after the destination renders. The browser handles scroll restoration on reload and history traversal.</p>
          <p>A route component may expose <code>dirty: boolean</code> for automatic unsaved-changes confirmation, or implement <code>onBeforeNavigate(url)</code> for custom navigation control. If both exist, <code>onBeforeNavigate</code> runs first and overrides the default dirty dialog when it returns a value (including <code>true</code> to allow leaving without prompting for discard).</p>
          <p>The Router runs the same guard logic for programmatic navigation, browser Back/Forward, and (where applicable) full document unload:</p>
          <ul>
            <li><strong><code>Router.navigate</code> / <code>Router.Link</code>:</strong> uses the awaitable <code>Dialog.confirm</code> when an <code>OverlayProvider</code> is mounted, otherwise <code>window.confirm</code>.</li>
            <li><strong>Browser Back/Forward:</strong> the Router re-renders for the new URL before it awaits leave hooks, so the destination can mount while a prior route&apos;s async <code>onBeforeNavigate</code> is still pending. Only when the <strong>leaving</strong> route is actually <code>dirty</code> does the Router pin matching to the previous URL until the discard dialog finishes. If the user cancels, the Router calls <code>history.go(±1)</code> (using <code>basisFrom</code> on session state from <code>Router.navigate</code> / <code>Router.Link</code>) instead of <code>pushState</code>, so forward entries are not truncated. Each push stores only that key so <code>history.pushState</code> always stays inside the browser structured-clone rules.</li>
            <li><strong>Reload or tab close:</strong> uses the browser&apos;s native <code>beforeunload</code> prompt only (not a Basis dialog); the handler sets <code>preventDefault</code> and <code>returnValue</code> when the route is dirty.</li>
          </ul>
          <p><code>Router.navigate()</code> resolves <code>false</code> when navigation is canceled and <code>true</code> when it updates browser history.</p>
          <h3>Guard Demo</h3>
          <p>Unsaved changes <Help label="Unsaved changes">Reset to clean before leaving to skip the discard prompt.</Help></p>
          <p>Change the value below, then use the docs navigation to leave this page. Router should show an unsaved-changes confirmation dialog. Internal navigation and Back/Forward use that dialog when an overlay provider exists; reload or closing the tab uses the browser&apos;s native <code>beforeunload</code> prompt instead. <code>onBeforeNavigate</code> on a route component overrides the default dirty behavior when it runs first.</p>
          <TextEditor
            value={this.current.value}
            onChange={value => void this.handleField(value, 'value')}
          />
          <p>Dirty: {String(this.dirty)}</p>
          <p>
            <Button onActivate={() => void this.handleField('clean', 'value')}>Reset to clean</Button>
          </p>
        </section>
        <section>
          <h2>Best Practices</h2>
          <h3>Route Organization</h3>
          <p>The example above demonstrates proper route organization. Notice how more specific routes are defined before general ones:</p>
          <ul>
            <li><code>/admin/users/:id/edit</code> comes before <code>/admin/users/:id</code></li>
            <li><code>/admin/users/:id</code> comes before <code>/admin</code></li>
            <li>This ensures the most specific match is found first</li>
          </ul>
          <p>Always use the Switch component to ensure only one route renders at a time.</p>
        </section>
        <section>
          <h3>Parameter Validation</h3>
          <p>Always validate route parameters before using them, especially for dynamic routes. The function-based routes in our example should include validation:</p>
          {Code.format(`
            <Router.Route template="/users/:id">
              {params => {
                const userId = parseInt(params.id, 10)
                if (isNaN(userId) || userId <= 0) {
                  return <ErrorPage message="Invalid user ID" />
                }
                return <UserProfile id={userId} />
              }}
            </Router.Route>
          `)}
        </section>
        <section>
          <h3>Active Link States</h3>
          <p>Link components automatically track their active state based on the current route after mounting; server rendering and the first hydration pass use an explicit <code>active</code> prop or an inactive state so both sides agree. Use this to highlight the current navigation item:</p>
          {Code.format(`
            // Link automatically gets data-active="true" when active
            <Router.Link to="/dashboard">
              Dashboard
            </Router.Link>

            // CSS can target the active state
            .link.component[data-active="true"] {
              background-color: #007bff;
              color: white;
              font-weight: bold;
            }
          `)}
        </section>
        <section>
          <h3>Component Architecture</h3>
          <p>Router and Link extend the Component base class, which provides:</p>
          <ul>
            <li><strong>Consistent Structure:</strong> All routing components follow the same pattern for props, state, and lifecycle management</li>
            <li><strong>Type Safety:</strong> Full TypeScript support with proper prop validation and route parameter typing</li>
            <li><strong>History Integration:</strong> Seamless integration with browser history and popstate events</li>
            <li><strong>Event System:</strong> Custom NavigateEvent for cross-component communication</li>
          </ul>
        </section>
        <section>
          <h3>Benefits</h3>
          <ul>
            <li>Declarative route definitions</li>
            <li>Automatic parameter extraction</li>
            <li>Browser history integration</li>
            <li>Type-safe route parameters</li>
            <li>Active link state tracking</li>
            <li>Programmatic navigation support</li>
            <li>Consistent with library design principles</li>
            <li>Lightweight and performant</li>
          </ul>
        </section>
      </>
    )
  }
}
