import { css, style } from '../../utilities/style'

style('basis:section', css`
  :root {
    --basis-section-gap: 1rem;
    --basis-section-margin: 1em 0;
    --basis-section-padding: 0;
  }

  .section.component {
    display: flex;
    flex-direction: column;
    gap: var(--basis-section-gap);
    margin: var(--basis-section-margin);
    padding: var(--basis-section-padding);

    > .title {
      margin: 0;

      > .anchor {
        color: inherit;
        margin-left: .25em;
        opacity: 0;
        text-decoration: none;
        transition: opacity .15s ease;
      }

      &:hover > .anchor,
      &:focus-within > .anchor,
      > .anchor:focus-visible {
        opacity: .5;
      }
    }
  }
`)
