import { css } from '../../../utilities/style'
import { style } from '../../../utilities/style'

style('basis:lexical-jsx-toolbar', css`
  .jsx-toolbar.component {
    --basis-icon-size: 1.15em;

    align-items: center;
    display: flex;
    flex: 1;
    gap: .5em;
    height: 100%;
    min-width: 0;
    width: 100%;

    .quote-icon { --basis-icon-color: #00cc8f; }

    > .spacer {
      flex: 1;
      min-width: 0;
    }

    > .group {
      align-items: center;
      display: flex;
      flex-shrink: 0;
      gap: 0;

      & + .group {
        border-left: 1px solid color-mix(in srgb, var(--basis-color-primary) 35%, transparent);
        margin-left: .15em;
        padding-left: .5em;
      }

      > .option-group.editor {
        background: transparent;
        border: none;
        gap: 0;
        margin: 0;
        min-width: 0;
        padding: 0;

        > .toggle-editor.component {
          align-items: center;
          background: transparent;
          border: none;
          border-radius: 0;
          display: inline-flex;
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

          &[data-state="on"] {
            background-color: var(--basis-color-primary);
            color: var(--basis-color-contrast, var(--basis-color-foreground));
          }
        }
      }

      > .tool.button,
      > .dropdown-menu.component > .trigger.button {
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

        &[data-active="true"],
        &[aria-pressed="true"] {
          background-color: var(--basis-color-primary);
          color: var(--basis-color-contrast, var(--basis-color-foreground));
        }
      }

      > .dropdown-menu.component {
        > .trigger.button {
          width: 32px;
        }

        &.block-type > .trigger.button {
          gap: 0;
          min-width: 2.75em;
          padding: 0 .15em;
          width: auto;
        }

        &.format-extra > .trigger.button {
          width: 1.5em;
        }

        > .popup-menu.component {
          list-style: none;
          list-style-type: none;
          margin: 0;
          min-width: max-content;
          padding: .25em 0;
          padding-inline-start: 0;
          padding-left: 0;

          > .menu-item.component {
            align-items: center;
            display: flex;
            gap: .5em;
            list-style: none;
            list-style-type: none;
            margin: 0;
            padding: .4em .75em;

            &::marker {
              content: none;
              display: none;
            }

            > svg {
              flex: 0 0 auto;
              height: 1.15em;
              width: 1.15em;
            }

            > kbd {
              margin-left: auto;
            }

            &[data-active="true"] {
              background-color: var(--basis-color-primary);
              color: var(--basis-color-contrast, var(--basis-color-foreground));
            }

            .quote-icon { --basis-icon-color: #00cc8f; }

            &[data-variant="danger"] {
              background: var(--basis-danger-color, #d9534f);
              color: var(--basis-danger-contrast, #fffe);
            }

            &[data-variant="info"] {
              background: var(--basis-info-color, #bae7ff);
              color: var(--basis-info-contrast, #003a8c);
            }

            &[data-variant="note"] {
              background: var(--basis-note-color, #e4f4fc);
              color: var(--basis-note-contrast, #0c4e6f);
            }

            &[data-variant="rules"] {
              background: var(--basis-rules-color, #fefaf2);
              color: var(--basis-rules-contrast, #523906);
            }

            &[data-variant="success"] {
              background: var(--basis-success-color, #d9f7be);
              color: var(--basis-success-contrast, #135200);
            }

            &[data-variant="warning"] {
              background: var(--basis-warning-color, #ffe58f);
              color: var(--basis-warning-contrast, #876800);
            }
          }
        }
      }
    }
  }
`)
