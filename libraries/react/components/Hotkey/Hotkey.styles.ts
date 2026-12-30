import { css, style } from '../../utilities/style'

style('basis:hotkey', css`
  .hotkey-hint.component {
    max-width: min(24rem, 90vw);
    white-space: normal;
    &[data-centered="true"] {
      height: fit-content;
      inset: 0 !important;
      margin: auto;
      max-height: 90vh;
      overflow: auto;
      position: fixed;
      width: fit-content;
    }
    [role="status"] {
      > strong {
        display: block;
        padding: 0.25em;
      }
      > div {
        align-items: center;
        display: flex;
        gap: 0.75em;
        padding: 0.25em;
        + strong {
          margin-top: 0.5em;
        }
      }
    }
    kbd {
      border: 1px solid var(--basis-color-border);
      border-radius: 4px;
      min-width: 1.75em;
      padding: 0.125em 0.375em;
      text-align: center;
      text-transform: uppercase;
    }
  }
`)
