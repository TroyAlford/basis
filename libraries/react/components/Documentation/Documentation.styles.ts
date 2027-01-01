import { DEFAULT_BREAKPOINTS } from '../../mixins/Responsive'
import { css, style } from '../../utilities/style'

/** Shared by observed containers and the pre-hydration/static page fallback. */
const mobileLayout = css`
  grid-template-areas: 'nav' 'main';
  grid-template-columns: minmax(0, 1fr);
  grid-template-rows: auto 1fr;

  > nav.links {
    border-bottom: 1px solid var(--basis-color-border-subtle);
    border-right: 0;
    height: auto;
    max-height: 35dvh;
    position: relative;
    width: 100%;
  }
`

style('basis:documentation', css`
  html:has(.documentation-shell.component), body:has(.documentation-shell.component) {
    overflow: visible;
  }

  .documentation-shell.component {
    background-color: var(--basis-color-background);
    color: var(--basis-color-foreground);
    display: grid;
    font-family: 'Ubuntu', sans-serif;
    font-size: var(--basis-font-size-md);
    grid-template-areas: 'nav main';
    grid-template-columns: 200px minmax(0, 1fr);
    min-height: 100dvh;
    > nav.links {
      align-self: start;
      background: var(--basis-color-surface-muted);
      border-right: 1px solid var(--basis-color-border-subtle);
      color: var(--basis-color-foreground);
      display: flex;
      flex-direction: column;
      grid-area: nav;
      height: 100dvh;
      overflow: hidden;
      position: sticky;
      top: 0;
      width: 200px;
      > h1 {
        align-items: center;
        background-color: var(--basis-color-surface);
        border-bottom: 1px solid var(--basis-color-border-subtle);
        color: var(--basis-color-foreground);
        display: flex;
        flex: 0 0 auto;
        font-size: var(--basis-font-size-xxl);
        gap: var(--basis-unit-sm);
        margin: 0;
        padding: var(--basis-unit-md);
        > svg {
          flex: 0 0 auto;
        }
      }
      > .entries {
        flex: 1;
        min-height: 0;
        overflow-y: auto;
      }
      li {
        > a {
          color: var(--basis-color-foreground);
          display: block;
          padding: var(--basis-unit-sm) var(--basis-unit-md);
          text-decoration: none;
          &:hover {
            background-color: var(--basis-color-hover);
          }
          &[data-active='true'] {
            background-color: var(--basis-color-background);
            color: var(--basis-color-primary);
          }
        }
        > .section-title {
          color: var(--basis-color-foreground-muted);
          display: block;
          font-size: var(--basis-font-size-sm);
          font-weight: 600;
          letter-spacing: 0.04em;
          margin: 0;
          padding: var(--basis-unit-md) var(--basis-unit-md) var(--basis-unit-xs);
          text-transform: uppercase;
        }
        > ul > li {
          padding-left: var(--basis-unit-md);
        }
      }
      ul, li {
        list-style: none;
        margin: 0;
        padding: 0;
      }
    }
    > main {
      grid-area: main;
      min-width: 0;
      overflow: clip;
      padding: var(--basis-unit-md);
      > .content {
        margin-inline: auto;
        max-width: 8.5in;
        min-width: 0;
      }
    }
    &[data-breakpoint='mobile'] {
      ${mobileLayout}
    }

    @media (max-width: ${DEFAULT_BREAKPOINTS.mobile}px) {
      &:not([data-breakpoint]) {
        ${mobileLayout}
      }
    }

    .content {
      > section {
        margin-top: 1.5em;
      }
      :is(h1, h2, h3, h4, h5, h6) {
        margin: 1.5em 0 .5em;
        padding-top: 0;
        scroll-margin-top: var(--basis-unit-md);
        > .heading-anchor {
          color: inherit;
          margin-left: .25em;
          opacity: 0;
          text-decoration: none;
          transition: opacity .15s ease;
        }
        &:hover > .heading-anchor,
        &:focus-within > .heading-anchor,
        > .heading-anchor:focus-visible {
          opacity: .5;
        }
        + :is(p, ul, ol, dl, blockquote, pre, figure) {
          margin-top: 0;
        }
      }
      h1 {
        border-bottom: 2px solid var(--basis-color-primary);
        margin: 0 0 .75em;
      }
      select, input:not(.value):not([type='checkbox']):not([type='radio']):not([type='range']) {
        background-color: var(--basis-color-surface);
        border: 1px solid var(--basis-color-border);
        border-radius: var(--basis-radius-sm);
        color: var(--basis-color-foreground);
      }
      select {
        padding: 0.5rem;
        width: 100%;
      }
      input:not(.value):not([type='checkbox']):not([type='radio']):not([type='range']) {
        padding: .25em .5em;
      }
    }
  }
`)
