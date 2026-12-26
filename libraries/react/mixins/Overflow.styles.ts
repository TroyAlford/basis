import { css, style } from '../utilities/style'

style('basis:overflow', css`
  [data-overflow] > .overflow {
    display: inline-flex;
    flex: 0 0 auto;
    > .button.component {
      height: 2em;
      justify-content: center;
      min-width: 2em;
      padding: 0;
      width: 2em;
    }
    > [role="menu"] {
      background-color: var(--basis-overflow-background, var(--basis-color-surface-elevated));
      border: 1px solid var(--basis-overflow-border-color, var(--basis-color-border));
      border-radius: 4px;
      box-shadow: var(--basis-shadow-md);
      color: var(--basis-color-foreground);
      display: flex;
      flex-direction: column;
      gap: 0.25em;
      max-height: min(70vh, 24em);
      min-width: 8em;
      overflow: auto;
      padding: 0.25em;
      white-space: nowrap;
      > .item {
        align-items: center;
        display: flex;
        min-width: 0;
        > .button.component,
          > .dropdown-menu.component,
          > .group,
          > .option-group.component {
          width: 100%;
        }
        > .button.component > [role="tooltip"] {
          display: none;
        }
        > .dropdown-menu.component > .button.component {
          justify-content: flex-start;
          width: 100%;
        }
        > hr[role="separator"] {
          height: 1px;
          margin: 0.125em 0;
          min-height: 0;
          width: 100%;
        }
      }
    }
  }
`)
