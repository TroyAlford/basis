import { css, style } from '../../utilities/style'

style('basis:toolbar', css`
  .toolbar.component {
    align-items: center;
    display: flex;
    gap: var(--basis-toolbar-gap, 0.25em);
    max-width: 100%;
    min-width: 0;
    width: 100%;

    fieldset {
      border: none;
      padding: 0;
    }

    &[data-overflow="wrap"] {
      align-items: flex-start;
      > .track {
        flex-wrap: wrap;
        overflow: visible;
      }
    }

    > .track {
      align-items: center;
      display: flex;
      flex: 1 1 auto;
      gap: var(--basis-toolbar-gap, 0.25em);
      min-width: 0;
      overflow: hidden;

      > .item {
        align-items: center;
        display: inline-flex;
        flex: 0 0 auto;
        &:has(> [data-toolbar-grow]) {
          flex: 1 1 var(--basis-toolbar-grow-basis, 10em);
          min-width: 0;
        }
        &:has(> [data-toolbar-end]) {
          margin-left: auto;
        }
        > .group {
          align-items: center;
          display: inline-flex;
          gap: var(--basis-toolbar-group-gap, 0.125em);
        }
        > hr[role="separator"] {
          align-self: stretch;
          background-color: var(--basis-toolbar-divider-color, var(--basis-color-border));
          border: none;
          flex: 0 0 auto;
          margin: 0.125em;
          min-height: 1.25em;
          width: 1px;
        }
      }
    }
  }
`)
