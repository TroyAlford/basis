import { DEFAULT_BREAKPOINTS } from '../../mixins/Responsive'
import { Intent } from '../../types/Intent'
import { css, style } from '../../utilities/style'

style('basis:dialog', css`
  .dialog.component {
    background-color: var(--basis-color-surface-elevated);
    border: 1px solid var(--basis-color-border);
    border-radius: 0.5em;
    color: var(--basis-color-foreground);
    display: flex;
    flex-direction: column;
    gap: .5em;
    overflow: hidden;
    padding: 0;

    > header {
      align-items: center;
      background-color: var(--basis-color-foreground);
      color: var(--basis-color-background);
      display: flex;
      flex-wrap: wrap;
      font-size: var(--basis-font-size-lg);
      font-weight: bold;
      gap: 0.35em;
      margin: -1px -1px 0;
      padding: .5em;
    }

    > section {
      overflow: auto;
      padding: .5em;
    }

    > footer {
      display: flex;
      gap: .25em;
      justify-content: flex-end;
      padding: .5em;

      &[data-mobile-only] {
        display: none;
      }
    }

    &[data-intent="${Intent.Danger}"] {
      border-color: var(--basis-color-danger);

      > header {
        background-color: var(--basis-color-danger);
        color: var(--basis-color-danger-contrast);
      }
    }
    &[data-intent="${Intent.Primary}"] {
      border-color: var(--basis-color-primary);

      > header {
        background-color: var(--basis-color-primary);
        color: var(--basis-color-contrast);
      }
    }
    &[data-intent="${Intent.Success}"] {
      border-color: var(--basis-color-success);

      > header {
        background-color: var(--basis-color-success);
        color: var(--basis-color-success-contrast);
      }
    }
  }
`)

/** Mobile dialogs follow the visual viewport, not the layout viewport beneath the soft keyboard. */
style('basis:dialog-mobile', css`
  @media (max-width: ${DEFAULT_BREAKPOINTS.mobile}px),
    (pointer: coarse) and (max-height: ${DEFAULT_BREAKPOINTS.mobile}px) {
    .dialog.component {
      border: none;
      border-radius: 0;
      gap: 0;
      height: var(--basis-dialog-viewport-height, 100dvh);
      inset: auto;
      left: var(--basis-dialog-viewport-left, 0px);
      margin: 0;
      max-height: var(--basis-dialog-viewport-height, 100dvh);
      max-width: var(--basis-dialog-viewport-width, 100dvw);
      min-height: var(--basis-dialog-viewport-height, 100dvh);
      min-width: var(--basis-dialog-viewport-width, 100dvw);
      position: fixed;
      top: var(--basis-dialog-viewport-top, 0px);
      width: var(--basis-dialog-viewport-width, 100dvw);

      > header, > section, > footer {
        padding-left: calc(var(--basis-unit-md) + env(safe-area-inset-left, 0px));
        padding-right: calc(var(--basis-unit-md) + env(safe-area-inset-right, 0px));
      }

      > header {
        flex: 0 0 auto;
        margin: 0;
        padding-top: calc(var(--basis-unit-md) + env(safe-area-inset-top, 0px));
      }

      > section {
        flex: 1 1 auto;
        min-height: 0;
        overscroll-behavior-y: contain;
        padding-bottom: var(--basis-unit-md);
        padding-top: var(--basis-unit-md);

        &:first-child {
          padding-top: calc(var(--basis-unit-md) + env(safe-area-inset-top, 0px));
        }

        &:last-child {
          padding-bottom: calc(var(--basis-unit-md) + env(safe-area-inset-bottom, 0px));
        }

        :is(input, textarea, select) {
          font-size: max(1em, 16px);
        }
      }

      > footer {
        border-top: 1px solid var(--basis-color-border-subtle);
        flex: 0 0 auto;
        flex-wrap: wrap;
        padding-bottom: calc(var(--basis-unit-sm) + env(safe-area-inset-bottom, 0px));

        &[data-mobile-only] {
          display: flex;
        }

        > .button.component {
          min-height: 44px;
          padding-inline: var(--basis-unit-md);

          &:only-child {
            flex: 1;
          }
        }
      }
    }
  }
`)
