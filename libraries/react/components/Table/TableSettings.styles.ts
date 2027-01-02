import { DEFAULT_BREAKPOINTS } from '../../mixins/Responsive'
import { css, style } from '../../utilities/style'

style('basis:table-settings', css`
  .table-settings.editor.component {
    display: grid;
    gap: var(--basis-unit-md);
    max-width: 100%;
    width: 26em;

    > section {
      align-items: stretch;
      display: flex;
      flex-direction: column;
      gap: var(--basis-unit-sm);
      min-width: 0;

      > .button.component {
        align-self: flex-start;
        padding-inline: var(--basis-unit-sm);
      }

      > .fields {
        color: var(--basis-color-foreground-muted);
        overflow-wrap: anywhere;
      }

      > .dropdown-menu.component {
        --basis-dropdown-menu-max-height: min(60dvh, 24em);
        --basis-dropdown-trigger-gap: .4em;
        --basis-dropdown-trigger-justify: flex-start;
        --basis-dropdown-trigger-min-height: 2em;
        --basis-dropdown-trigger-padding-inline: var(--basis-unit-sm);
        --basis-dropdown-trigger-width: 100%;

        .caret {
          --basis-icon-size: .8em;
          margin-left: auto;
        }
      }
    }
  }

  @media (max-width: ${DEFAULT_BREAKPOINTS.mobile}px) {
    .table-settings.editor.component {
      width: 100%;

      .button.component, .dropdown-menu.component .menu-item.component, .option-group-item {
        min-height: 44px;
      }
    }
  }
`)
