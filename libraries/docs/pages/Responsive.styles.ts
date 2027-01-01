import { css, style } from 'basis/react'

style('basis:docs:responsive', css`
  .responsive-docs {
    .demo-width {
      display: flex;
      flex-direction: column;
      gap: var(--basis-unit-sm);
      margin: var(--basis-unit-md) 0;

      > input {
        max-width: 100%;
        width: 100%;
      }
    }

    .responsive-demo {
      border: 1px solid var(--basis-color-border-subtle);
      border-radius: var(--basis-radius-md);
      display: grid;
      gap: var(--basis-unit-sm);
      grid-template-columns: repeat(3, minmax(0, 1fr));
      margin: var(--basis-unit-md) 0;
      max-width: 100%;
      padding: var(--basis-unit-md);

      &::before {
        color: var(--basis-color-foreground-muted);
        content: 'Breakpoint: ' attr(data-breakpoint);
        grid-column: 1 / -1;
      }

      &[data-breakpoint='narrow'] {
        grid-template-columns: repeat(2, minmax(0, 1fr));
      }

      &[data-breakpoint='mobile'], &.render-prop {
        grid-template-columns: minmax(0, 1fr);
      }

      > div {
        background-color: var(--basis-color-surface-muted);
        border-radius: var(--basis-radius-sm);
        min-width: 0;
        overflow-wrap: anywhere;
        padding: var(--basis-unit-md);
      }
    }
  }
`)
