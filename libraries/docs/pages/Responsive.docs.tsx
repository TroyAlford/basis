import { Breakpoint, ResponsiveContainer } from 'basis/react'
import { Code } from '../components/Code'
import { DocumentationPage } from '../components/DocumentationPage'

import './Responsive.styles.ts'

interface State {
  width: number,
}

// Smaller demo limits let every state fit inside the documentation article.
const DEMO_BREAKPOINTS = { mobile: 360, narrow: 560 }

/** Live container-width examples using the same mixin for both rendering modes. */
export class ResponsiveDocs extends DocumentationPage<State> {
  static displayName = 'ResponsiveDocs'
  static override readonly heading = 'Responsive'
  static override readonly introduction = (
    <p>Responsive measures a component's own container, not the window. Use the breakpoint attribute for CSS-only layouts, or a render prop when the actual React content needs to change.</p>
  )
  static override defaultProps = {
    ...DocumentationPage.defaultProps,
    initialValue: { width: 680 },
  }

  content() {
    const { width } = this.current
    return (
      <>
        <h1>{ResponsiveDocs.heading}</h1>
        {ResponsiveDocs.introduction}
        <section>
          <h2>Try it</h2>
          <p>Both examples below respond to this width control. The demo uses smaller limits (360 and 560 pixels) so all three states fit in the article. The surrounding browser can stay exactly the same size.</p>
          <label className="demo-width">
            Container width: {width}px
            <input
              aria-label="Container width"
              max={680}
              min={260}
              type="range"
              value={width}
              onChange={event => void this.handleField(Number(event.target.value), 'width')}
            />
          </label>
          <h3>CSS-only layout</h3>
          <ResponsiveContainer
            breakpoints={DEMO_BREAKPOINTS}
            className="responsive-demo css-only"
            style={{ width }}
          >
            <div>Navigation</div>
            <div>Content</div>
            <div>Details</div>
          </ResponsiveContainer>
          <h3>Render prop</h3>
          <ResponsiveContainer
            breakpoints={DEMO_BREAKPOINTS}
            className="responsive-demo render-prop"
            style={{ width }}
          >
            {({ breakpoint }) => {
              switch (breakpoint) {
                case Breakpoint.Mobile: return <div>Mobile: single-column summary</div>
                case Breakpoint.Narrow: return <div>Narrow: summary and actions</div>
                default: return <div>Wide: full dashboard</div>
              }
            }}
          </ResponsiveContainer>
        </section>
        <section>
          <h2>CSS-first</h2>
          <p>Give any container static JSX and target its own <code>data-breakpoint</code> attribute. Resizes do not rerender React; the mixin writes the attribute directly only when the breakpoint changes.</p>
          {Code.format(`
            import { ResponsiveContainer } from 'basis/react'

            <ResponsiveContainer className="dashboard">
              <Navigation />
              <MainContent />
              <Details />
            </ResponsiveContainer>
          `)}
          {Code.format(`
            .dashboard {
              display: grid;
              grid-template-columns: 200px 1fr 200px;

              &[data-breakpoint='narrow'] {
                grid-template-columns: 160px 1fr;
              }

              &[data-breakpoint='mobile'] {
                grid-template-columns: 1fr;
              }
            }
          `, 'css')}
        </section>
        <section>
          <h2>Change the rendered content</h2>
          <p>Pass a function instead of JSX. Basis calls it with the combined content context from the installed mixins. Responsive adds <code>breakpoint</code>; only a breakpoint transition triggers a React update. Initial server rendering uses Wide before the container can be measured.</p>
          {Code.format(`
            import { Breakpoint, ResponsiveContainer } from 'basis/react'

            <ResponsiveContainer>
              {({ breakpoint }) => {
                switch (breakpoint) {
                  case Breakpoint.Mobile: return <MobileLayout />
                  case Breakpoint.Narrow: return <NarrowLayout />
                  default: return <WideLayout />
                }
              }}
            </ResponsiveContainer>
          `)}
        </section>
        <section>
          <h2>Use the mixin directly</h2>
          <p>ResponsiveContainer is just a div that installs Responsive. Add the mixin to an existing component to make its root responsive without introducing a wrapper.</p>
          {Code.format(`
            import { Component, Responsive } from 'basis/react'
            import type { IResponsive } from 'basis/react'

            class Dashboard extends Component<IResponsive> {
              static get mixins() {
                return super.mixins.add(Responsive)
              }
            }
          `)}
          <p>Its existing <code>content(children)</code> method receives resolved JSX. A functional child receives the mixin context first. Other mixins contribute fields through their <code>contentContext</code> hook, so all fields reach a single render function.</p>
        </section>
        <section>
          <h2>Breakpoints and measurement</h2>
          <p>Defaults are inclusive upper border-box width limits: Mobile is 575 CSS pixels and below, Narrow is above 575 through 816, and Wide is above 816. Override either limit with <code>breakpoints</code>.</p>
          {Code.format(`
            <ResponsiveContainer
              breakpoints={{ mobile: 480, narrow: 900 }}
              onResize={({ width, height, breakpoint }) => {
                console.log(width, height, breakpoint)
              }}
            >
              <Dashboard />
            </ResponsiveContainer>
          `)}
          <p>The optional callback receives the initial border-box width and height synchronously, then coalesces subsequent resize notifications on the next animation frame. It includes changes inside a breakpoint. Deferring observer-driven mutations prevents a layout change from feeding back into its own ResizeObserver delivery. Each component uses the existing shared ResizeObserver; nested containers remain independent. Removing or replacing a root releases its observation and owned breakpoint attribute.</p>
        </section>
      </>
    )
  }
}
