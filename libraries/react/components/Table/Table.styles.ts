import { Breakpoint } from '../../mixins/Responsive'
import { Pin } from '../../types/Pin'
import { css, style } from '../../utilities/style'

style('basis:table', css`
  .table.editor.component {
    border-color: var(--basis-table-border-color, var(--basis-color-border-subtle));
    isolation: isolate;
    overflow: auto;
    padding: 0;
    position: relative;

    > table, > .scroll > table {
      border-collapse: separate;
      border-spacing: 0;
      width: 100%;

      thead {
        /*
         * Table-row z-index is not honored consistently across Chromium, so
         * the row group owns the sticky layer above pinned body cells.
         */
        position: sticky;
        top: 0;
        z-index: 2;
        tr {
          background-color: var(--basis-table-header-cell-background, var(--basis-color-primary));
          height: var(--basis-table-row-height, 2em);
        }
      }
      
      th, td {
        height: var(--basis-table-row-height, 2em);
        &[data-pin="${Pin.Left}"], &[data-pin="${Pin.Right}"] {
          /*
           * Pinned cells inherit their row's background. The row backgrounds
           * must be opaque so scrolled content cannot show through the pins.
           */
          background-color: inherit;
        }
      }

      tbody {
        background-color: var(--basis-table-row-background-odd, var(--basis-color-surface));

        tr {
          height: var(--basis-table-row-height, 2em);
          position: relative;

          &:nth-child(odd) {
            background-color: var(--basis-table-row-background-odd, var(--basis-color-surface));
          }
          &:nth-child(even) {
            background-color: var(--basis-table-row-background-even, var(--basis-color-surface-alt));
          }

          &[data-selected="true"] {
            background-color: var(
              --basis-table-row-selected-background,
              color-mix(in srgb, var(--basis-color-primary) 16%, var(--basis-color-surface))
            );
          }

          &:hover > :is(td, th):after {
            background-color: var(--basis-table-row-hover-color, var(--basis-color-primary));
            content: '';
            inset: 0;
            opacity: 0.2;
            pointer-events: none;
            position: absolute;
            z-index: 2;
          }
        }
      }
    }
    &[data-interactive="true"] {
      display: flex;
      flex-direction: column;
      min-width: 0;
      overflow: hidden;

      > .controls {
        background-color: var(--basis-color-surface);
        border-bottom: 1px solid var(--basis-table-border-color, var(--basis-color-border-subtle));
        flex: 0 0 auto;
        padding: .5em;
        position: relative;
        z-index: 3;

        > .toolbar.component {
          --basis-toolbar-gap: .4em;
          --basis-toolbar-grow-basis: 10em;

          .button.component {
            min-height: 2em;
            padding-inline: .55em;
          }

          .settings.button.component {
            --basis-icon-size: 1.25em;
            padding: 0;
            width: 2em;

            &[data-active="true"] {
              background-color: var(--basis-color-selection);
            }
          }

          .search {
            --basis-prefix-suffix-background: transparent;
            --basis-prefix-suffix-border: 0;
            min-height: 2em;
            min-width: 0;
            width: 100%;
          }

          .page {
            --basis-toolbar-group-gap: .3em;

            > .button.component {
              padding: 0;
              width: 2em;
            }

            .count {
              color: var(--basis-color-foreground-muted);
              white-space: nowrap;
            }
          }

          .selection {
            display: none;
          }
        }
      }

      > .scroll {
        flex: 1 1 auto;
        min-height: 0;
        min-width: 0;
        overflow: auto;
      }
    }

    &[data-responsive="true"] > .scroll > table > tbody > tr > .table-cell {
      min-width: var(--basis-table-column-width, auto);
      width: var(--basis-table-column-width, 100%);

      > .label {
        display: none;
      }

      > .value {
        display: contents;
      }
    }

    /* Cards change presentation without remounting row or cell instances. */
    &[data-responsive="true"][data-breakpoint="${Breakpoint.Mobile}"] {
      max-height: 70dvh;

      > .controls > .toolbar.component {
        --basis-toolbar-grow-basis: 4em;

        .selection {
          display: block;
        }

        .button.component {
          min-height: 40px;
          min-width: 40px;
        }

        .search {
          min-height: 40px;
        }
      }

      > .scroll {
        overflow-x: hidden;
        > table {
          display: block;
          > thead {
            display: none;
          }
          > tbody {
            background: transparent;
            display: grid;
            gap: .6em;
            min-width: 0;
            padding: .6em;
            > tr {
              border: 1px solid var(--basis-table-border-color, var(--basis-color-border-subtle));
              border-radius: .4em;
              display: flex;
              flex-direction: column;
              height: auto;
              min-width: 0;
              padding: .4em;
              &:hover > :is(td, th):after {
                display: none;
              }
            }
          }
        }

        & > table > tbody > tr > :is(td, th) {
          align-items: baseline;
          background: transparent;
          border: none;
          display: grid;
          gap: .5em;
          grid-template-columns: minmax(0, 44%) minmax(0, 1fr);
          height: auto;
          min-width: 0;
          overflow-wrap: anywhere;
          padding: .3em .4em;
          position: static;
          text-align: left;
          white-space: normal;
          width: auto;
          & + :is(td, th) {
            border-top: 1px solid var(--basis-color-border-subtle);
          }
          > .label {
            color: var(--basis-color-foreground-muted);
            display: block;
            font-size: .9em;
            min-width: 0;
          }
          > .value {
            display: block;
            min-width: 0;
            > .editor {
              min-width: 0;
              text-align: left;
              width: 100%;
              > .value {
                overflow-wrap: anywhere;
                text-align: left;
                white-space: normal;
              }
            }
          }
          &[data-card-title="true"] {
            font-weight: bold;
            grid-template-columns: minmax(0, 1fr);
            order: -1;
            > .label {
              display: none;
            }
          }
          &[data-empty="true"]:not([data-card-title="true"]) {
            display: none;
          }
          &.table-selection-cell {
            grid-template-columns: 1fr;
            justify-items: end;
          }
        }
      }
    }
  }
`)
