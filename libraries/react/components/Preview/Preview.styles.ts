import { css, style } from '../../utilities/style'

style('basis:preview', css`
  .touch-preview {
    display: none;
  }

  @media (any-pointer: coarse) {
    .touch-preview {
      display: inline-block;
      min-height: 2rem;
      min-width: 2rem;
    }
  }

  .preview-panel.component {
    background: var(--basis-color-surface-elevated);
    border: 1px solid var(--basis-color-border);
    border-radius: var(--basis-radius-sm);
    box-shadow: var(--basis-shadow-md);
    color: var(--basis-color-foreground);
    font-size: var(--basis-font-size-md);
    max-width: calc(100vw - 1rem);
    overflow-wrap: anywhere;
    padding: 0;
    text-align: start;
    white-space: normal;
    width: 22rem;

    /* Keep the arrow outside the scrolling content and bridge its gap for pointer travel. */
    &[data-popup-arrow='true']::before {
      content: '';
      inset: calc(-1 * var(--basis-popup-arrow-size));
      position: absolute;
      z-index: -1;
    }

    > .preview-body {
      max-height: inherit;
      overflow: auto;
      padding: var(--basis-unit-md);
    }

    .summary {
      margin-block: var(--basis-unit-sm);
    }

    img {
      height: auto;
      max-width: 100%;
    }

    a {
      color: var(--basis-color-primary);
    }
  }

  .help.component {
    color: var(--basis-color-primary);
    cursor: pointer;
    text-decoration: none;
  }
`)
