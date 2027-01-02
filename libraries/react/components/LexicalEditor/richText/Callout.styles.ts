import { css } from '../../../utilities/style'
import { style } from '../../../utilities/style'

style('basis:lexical-callout', css`
  .callout.component {
    background-color: var(--basis-color-background);
    border: 1px solid #8886;
    border-radius: .5em;
    box-sizing: border-box;
    color: var(--basis-color-foreground);
    display: flex;
    flex-direction: row;
    margin: .5em 0;
    max-width: 100%;
    overflow: hidden;
    width: 100%;

    a {
      color: inherit;
      font-weight: bold;
      text-decoration: underline;
    }

    > .type {
      background-color: #8882;
      background-position: center .35em;
      background-repeat: no-repeat;
      background-size: 1.5em 1.5em;
      border-right: 1px solid currentColor;
      box-sizing: border-box;
      flex: 0 0 1.75em;
      width: 1.75em;
    }

    > .content {
      flex: 1;
      min-width: 0;
      padding: .5em 1em;

      &:has(
        > table:only-child,
        > .carousel:only-child,
        > img:only-child,
        > .image:only-child,
        > p:only-child > table:only-child,
        > p:only-child > .carousel:only-child,
        > p:only-child > img:only-child,
        > p:only-child > .image:only-child
      ) {
        padding: 0;
      }
    }

    &[data-float="center"] {
      margin-inline: auto;
      width: fit-content;
    }

    &[data-float="left"] {
      float: left;
      margin: 0 1em 1em 0;
      width: 300px;
    }

    &[data-float="right"] {
      float: right;
      margin: 0 0 1em 1em;
      width: 300px;
    }

    &[data-align="center"] { text-align: center; }
    &[data-align="justify"] { text-align: justify; }
    &[data-align="left"] { text-align: left; }
    &[data-align="right"] { text-align: right; }

    &[data-variant="danger"] {
      background: var(--basis-danger-color, #d9534f);
      color: var(--basis-danger-contrast, #fffe);

      > .type {
        background-color: var(--basis-danger-color, #d9534f);
      }
    }

    &[data-variant="info"] {
      background: var(--basis-info-color, #bae7ff);
      color: var(--basis-info-contrast, #003a8c);

      > .type {
        background-color: var(--basis-info-color, #bae7ff);
      }
    }

    &[data-variant="note"] {
      background: var(--basis-note-color, #e4f4fc);
      color: var(--basis-note-contrast, #0c4e6f);

      > .type {
        background-color: var(--basis-note-color, #e4f4fc);
      }
    }

    &[data-variant="rules"] {
      background: var(--basis-rules-color, #fefaf2);
      color: var(--basis-rules-contrast, #523906);

      > .type {
        background-color: var(--basis-rules-color, #fefaf2);
      }
    }

    &[data-variant="success"] {
      background: var(--basis-success-color, #d9f7be);
      color: var(--basis-success-contrast, #135200);

      > .type {
        background-color: var(--basis-success-color, #d9f7be);
      }
    }

    &[data-variant="warning"] {
      background: var(--basis-warning-color, #ffe58f);
      color: var(--basis-warning-contrast, #876800);

      > .type {
        background-color: var(--basis-warning-color, #ffe58f);
      }
    }
  }
`)
