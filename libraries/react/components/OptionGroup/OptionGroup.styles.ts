import { css, style } from '../../utilities/style'

style('basis:option-group', css`
  .option-group.editor {
    border-radius: var(--basis-radius-sm);
    display: inline-flex;
    gap: 0.25em;
    margin: 0;
    padding: .25em;
    
    &[data-orientation="horizontal"] {
      align-items: center;
      flex-direction: row;
      flex-wrap: wrap;
      justify-content: flex-start;
    }
    
    &[data-orientation="vertical"] {
      align-items: flex-start;
      flex-direction: column;
      justify-content: flex-start;
    }

    > .option-group-item {
      align-items: center;
      border-radius: var(--basis-radius-sm);
      cursor: pointer;
      display: flex;
      gap: 0.25em;
      padding: 0.25em;
      transition: background-color 0.15s ease;
      
      &:hover {
        background: var(--basis-color-hover);
      }
      
      &[data-disabled] {
        cursor: default;
      }
      
      > input {
        cursor: pointer;
        margin: 0;
        padding: 0;
        
        &:disabled {
          cursor: default;
        }
      }
    }

    &:has(> .option-group-item):not(:has(> .option-group-item:not(button))) {
      gap: 0;

      > .option-group-item {
        border-radius: 0;
      }

      &[data-orientation="horizontal"] > .option-group-item {
        &:first-child {
          border-bottom-left-radius: var(--basis-radius-sm);
          border-top-left-radius: var(--basis-radius-sm);
        }

        &:last-child {
          border-bottom-right-radius: var(--basis-radius-sm);
          border-top-right-radius: var(--basis-radius-sm);
        }
      }

      &[data-orientation="vertical"] > .option-group-item {
        &:first-child {
          border-top-left-radius: var(--basis-radius-sm);
          border-top-right-radius: var(--basis-radius-sm);
        }

        &:last-child {
          border-bottom-left-radius: var(--basis-radius-sm);
          border-bottom-right-radius: var(--basis-radius-sm);
        }
      }
    }
  }
`)
