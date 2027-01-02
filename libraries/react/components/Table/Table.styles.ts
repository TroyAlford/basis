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

    > table, > .table-scroll > table {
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

      > .table-toolbar {
        background-color: var(--basis-color-surface);
        border-bottom: 1px solid var(--basis-table-border-color, var(--basis-color-border-subtle));
        flex: 0 0 auto;
        padding: .5em;
        position: relative;
        z-index: 3;

        .table-filter {
          align-items: center;
          display: flex;
          flex-wrap: wrap;
          gap: .4em;
          margin-top: .5em;
          > .table-predicate {
            flex: 1 1 15em;
            min-width: 0;
          }
          > .table-fields {
            color: var(--basis-color-foreground-muted);
            flex-basis: 100%;
            overflow-wrap: anywhere;
          }
        }

        .table-controls {
          --basis-toolbar-gap: .4em;

          > .track > .item {
            &:has(> .table-search) {
              flex: 1 1 10em;
              min-width: 0;
            }
            &:has(> .table-page) {
              margin-left: auto;
            }
          }

          .button.component {
            min-height: 2em;
            padding-inline: .55em;
          }
        }

        .table-sort {
          > .trigger {
            gap: .25em;
            max-width: 100%;

            > .sort {
              --basis-icon-size: 1.2em;
              flex-shrink: 0;
            }

            > .sort-caret {
              --basis-icon-size: .8em;
              flex-shrink: 0;
            }

            > .sort-label {
              min-width: 0;
              overflow: hidden;
              text-overflow: ellipsis;
            }
          }

          > .popup-menu {
            max-height: min(60dvh, 24em);
            overflow-y: auto;
          }

          .menu-item.component {
            gap: .4em;

            &[aria-checked="true"] {
              background-color: var(--basis-color-selection);
            }
          }
        }

        .table-controls > .track > .item:has(> .table-sort),
        .table-sort {
          max-width: 100%;
          min-width: 0;
        }

        .table-search {
          --basis-prefix-suffix-background: transparent;
          --basis-prefix-suffix-border: 0;
          min-height: 2em;
          min-width: 0;
          width: 100%;

          > .value {
            min-width: 0;
          }
        }

        .table-page {
          --basis-toolbar-group-gap: .3em;

          > .button.component {
            padding: 0;
            width: 2em;
          }
        }

        .table-count {
          color: var(--basis-color-foreground-muted);
          white-space: nowrap;
        }

        .card-selection {
          display: none;
        }
      }

      > .table-scroll {
        flex: 1 1 auto;
        min-height: 0;
        min-width: 0;
        overflow: auto;

        .table-cell {
          min-width: var(--basis-table-column-width, auto);
          width: var(--basis-table-column-width, 100%);
          > .card-label {
            display: none;
          }

          > .card-value {
            display: contents;
          }
        }
      }

    }

  }
`)

/** The card layout changes only presentation; the native row and cell instances stay mounted. */
style('basis:table-cards', css`
  .table.editor.component[data-responsive="true"][data-breakpoint="${Breakpoint.Mobile}"] {
    max-height: 70dvh;

    > .table-toolbar {
      .card-selection {
        display: block;
      }

      .table-controls > .track > .item:has(> .table-search) {
        flex-basis: 100%;
      }

      .button.component {
        min-height: 40px;
        min-width: 40px;
      }

      .table-search, .table-predicate, .table-sort .menu-item.component {
        min-height: 40px;
      }
    }

    > .table-scroll {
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
    }
  }
`)

style('basis:table-card-fields', css`
  .table.editor.component[data-responsive="true"][data-breakpoint="${Breakpoint.Mobile}"]
    > .table-scroll > table > tbody > tr > :is(td, th) {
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

    > .card-label {
      color: var(--basis-color-foreground-muted);
      display: block;
      font-size: .9em;
      min-width: 0;
    }

    > .card-value {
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
      > .card-label {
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
`)
