import { css, style } from '../../utilities/style'

style('basis:dropdown-menu', css`
  .dropdown-menu.component {
    display: inline-block;

    &[data-custom-layout] > .trigger {
      gap: var(--basis-dropdown-trigger-gap);
      justify-content: var(--basis-dropdown-trigger-justify);
      min-height: var(--basis-dropdown-trigger-min-height);
      padding-inline: var(--basis-dropdown-trigger-padding-inline);
      width: var(--basis-dropdown-trigger-width);
    }

    &[data-custom-layout] > .popup-menu.component {
      max-height: var(--basis-dropdown-menu-max-height);
      overflow-y: auto;
      .menu-item.component[aria-checked="true"] {
        background-color: var(--basis-color-selection);
      }
    }

    > .popup-menu.component {
      min-width: 200px;
    }
  }
`)
