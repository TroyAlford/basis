import { css, style } from '../../utilities/style'

style('basis:preview', css`
  .preview.component {
    display: contents;

    > .touch-preview {
      display: none;
    }

    @media (any-pointer: coarse) {
      > .touch-preview {
        display: inline-block;
        min-height: 2rem;
        min-width: 2rem;
      }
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
    overflow: auto;
    overflow-wrap: anywhere;
    padding: var(--basis-unit-md);
    text-align: start;
    white-space: normal;
    width: 22rem;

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
    background: transparent;
    border: 1px solid currentColor;
    border-radius: 50%;
    color: var(--basis-color-primary);
    cursor: pointer;
    font: inherit;
    font-size: 0.85em;
    height: 1.5rem;
    line-height: 1;
    padding: 0;
    vertical-align: middle;
    width: 1.5rem;
  }
`)
