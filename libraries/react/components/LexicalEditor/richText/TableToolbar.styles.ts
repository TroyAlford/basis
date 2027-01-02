import { css } from '../../../utilities/style'
import { style } from '../../../utilities/style'

style('basis:lexical-table-toolbar', css`
  .table-toolbar.component {
    background: var(--basis-color-background);
    border: 1px solid color-mix(in srgb, var(--basis-color-primary) 35%, transparent);
    border-radius: .25em;
    display: flex;
    gap: 0;
    inset: unset;
    margin: 0;
    padding: 0;
    width: max-content;

    &[hidden] { display: none; }

    > .tool.button {
      align-items: center;
      background: transparent;
      border: none;
      border-radius: 0;
      height: 32px;
      justify-content: center;
      min-width: 32px;
      padding: 0;
      width: 32px;

      > svg {
        display: block;
        height: 1.25em;
        width: 1.25em;
      }

      > .tooltip.component {
        align-items: center;
        display: inline-flex;
        gap: .4em;
      }
    }
  }
`)
