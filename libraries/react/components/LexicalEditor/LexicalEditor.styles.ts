import { css } from '../../utilities/style'
import { style } from '../../utilities/style'

style('basis:lexical-editor', css`
  .lexical-editor.component {
    display: flex;
    flex: 1;
    flex-direction: column;
    height: 100%;
    min-height: 0;
    min-width: 0;

    > .tab-bar { flex: 0 0 auto; }

    > .lexical-loading,
    > .diff {
      flex: 1;
      font-family: var(--basis-font-code, 'Fira Code'), ui-monospace, monospace;
      margin: 0;
      overflow: auto;
      padding: 1em;
      white-space: pre-wrap;
    }

    > .lexical-source-editor.component {
      flex: 1;
      min-height: 0;
      min-width: 0;
    }

    > .tab-content {
      background-color: var(--basis-color-background);
      color: var(--basis-color-foreground);
      display: flex;
      flex: 1;
      flex-direction: column;
      min-height: 0;
      overflow: hidden;

      > .toolbar {
        align-items: center;
        background: transparent;
        border-bottom: 1px solid var(--basis-color-primary);
        border-radius: 0;
        display: flex;
        flex: 0 0 40px;
        height: 40px;
        min-height: 40px;
        overflow: visible;
        padding: 0 .5em;
        width: 100%;
      }

      > .contenteditable-wrapper {
        display: flex;
        flex: 1;
        flex-direction: column;
        min-height: 0;
        overflow: auto;
        position: relative;

        > [contenteditable="true"],
        > .editor {
          box-sizing: border-box;
          flex: 1;
          min-height: 100%;
          outline: none;
          padding: 1em;
          width: 100%;

          [data-indent="1"], [data-indent="{1}"] { padding-inline-start: 2em; }
          [data-indent="2"], [data-indent="{2}"] { padding-inline-start: 4em; }
          [data-indent="3"], [data-indent="{3}"] { padding-inline-start: 6em; }
          [data-indent="4"], [data-indent="{4}"] { padding-inline-start: 8em; }
          [data-indent="5"], [data-indent="{5}"] { padding-inline-start: 10em; }
          [data-indent="6"], [data-indent="{6}"] { padding-inline-start: 12em; }

          [data-align="center"], .centered { text-align: center; }
          [data-align="justify"] { text-align: justify; }
          [data-align="left"] { text-align: left; }
          [data-align="right"] { text-align: right; }

          .editor-text-bold { font-weight: bold; }
          .editor-text-code { font-family: var(--basis-font-code, 'Fira Code'), ui-monospace, monospace; }
          .editor-text-italic { font-style: italic; }
          .editor-text-strikethrough { text-decoration: line-through; }
          .editor-text-underline { text-decoration: underline; }
          .editor-text-underline-strikethrough { text-decoration: underline line-through; }

          img.image.component { display: inline-block; max-width: 100%; }

          .nested-listitem:has(> ul:only-child, > ol:only-child) {
            list-style-type: none;

            &::before, &::after { display: none; }
          }
        }
      }

      html[data-width="constrained"] & .contenteditable-wrapper > [contenteditable="true"],
      html[data-width="constrained"] & .contenteditable-wrapper > .editor {
        margin: 0 auto;
        max-width: 8.5in;
      }
    }
  }
`)
