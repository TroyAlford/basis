import { css, DEFAULT_BREAKPOINTS, style } from 'basis/react'

import.meta.hot.accept()

style('basis:docs:icons', css`
  .icon-demo-container {
    --basis-icon-color: var(--demo-icon-color, currentColor);
    --basis-icon-size: var(--demo-icon-size, 1em);
  }
  .icons-docs {
    .controls-grid {
      background-color: var(--basis-color-surface-muted);
      border: 1px solid var(--basis-color-border-subtle);
      border-radius: 8px;
      display: grid;
      gap: 16px;
      grid-template-columns: repeat(auto-fit, minmax(200px, 1fr));
      margin-bottom: 24px;
      padding: 16px;
    }

    .control-group label {
      display: block;
      font-weight: 500;
      margin-bottom: 4px;
    }

    .color-input {
      border: 1px solid var(--basis-color-border);
      border-radius: 4px;
      cursor: pointer;
      height: 32px;
      width: 100%;
    }

    .icon-grid {
      background-color: var(--basis-color-surface-muted);
      border: 1px solid var(--basis-color-border-subtle);
      border-radius: 8px;
      display: grid;
      gap: 16px;
      grid-template-columns: repeat(auto-fill, minmax(120px, 1fr));
      padding: 16px;
    }

    .icon-item {
      align-items: center;
      background-color: var(--basis-color-surface);
      border: 1px solid var(--basis-color-border-subtle);
      border-radius: 6px;
      cursor: pointer;
      display: flex;
      flex-direction: column;
      padding: 12px;
      transition: all 0.2s ease;

      > .icon-demo-container {
        background-color: var(--basis-color-surface-alt);
      }

      &:hover {
        box-shadow: var(--basis-shadow-md);
        transform: translateY(-2px);
      }
    }

    .icon-name {
      color: var(--basis-color-foreground-muted);
      font-size: 12px;
      margin-top: 8px;
      text-align: center;
      word-break: break-word;
    }

    .special-icons-grid {
      background-color: var(--basis-color-surface-muted);
      border: 1px solid var(--basis-color-border-subtle);
      border-radius: 8px;
      display: grid;
      gap: 16px;
      grid-template-columns: repeat(auto-fit, minmax(200px, 1fr));
      padding: 16px;
    }

    .special-icon-item {
      align-items: center;
      background-color: var(--basis-color-surface);
      border: 1px solid var(--basis-color-border-subtle);
      border-radius: 6px;
      display: flex;
      flex-direction: column;
      padding: 12px;
    }

    .special-icon-name {
      color: var(--basis-color-foreground-muted);
      font-size: 12px;
      margin-top: 8px;
      text-align: center;
    }

    .moon-controls-grid {
      background-color: var(--basis-color-surface-muted);
      border: 1px solid var(--basis-color-border-subtle);
      border-radius: 8px;
      display: grid;
      gap: 16px;
      grid-template-columns: 1fr;
      margin-bottom: 24px;
      padding: 16px;
    }

    .moon-phase-section {
      background-color: var(--basis-color-surface-muted);
      border: 1px solid var(--basis-color-border-subtle);
      border-radius: 8px;
      display: grid;
      gap: 24px;
      grid-template-columns: 1fr 2fr;
      margin-bottom: 24px;
      padding: 24px;

      &[data-breakpoint='mobile'] {
        grid-template-columns: 1fr;
      }

      @media (max-width: ${DEFAULT_BREAKPOINTS.mobile}px) {
        &:not([data-breakpoint]) {
          grid-template-columns: 1fr;
        }
      }
    }

    .moon-display {
      align-items: center;
      display: flex;
      flex-direction: column;
      justify-content: center;
    }

    .moon-demo-container {
      --basis-icon-color: var(--demo-icon-color, currentColor);
      --basis-icon-size: 120px;
      background-color: var(--basis-color-surface);
      border: 1px solid var(--basis-color-border-subtle);
      border-radius: 50%;
      margin-bottom: 16px;
      padding: 20px;
    }

    .moon-phase-name {
      color: var(--basis-color-foreground-muted);
      font-size: 14px;
      font-weight: 500;
      text-align: center;
    }

    .overlay-section {
      background-color: var(--basis-color-surface-muted);
      border: 1px solid var(--basis-color-border-subtle);
      border-radius: 8px;
      display: flex;
      flex-direction: column;
      gap: 24px;
      margin-bottom: 24px;
      padding: 24px;

      > .overlay-controls {
        display: flex;
        flex-direction: column;
        gap: 16px;

        > .overlay-row {
          display: grid;
          gap: 16px;
          grid-template-columns: repeat(3, 1fr);
        }
      }

      > .overlay-demo-container {
        align-items: center;
        background-color: var(--basis-color-surface);
        border: 1px solid var(--basis-color-border-subtle);
        border-radius: 6px;
        display: flex;
        justify-content: center;
        min-height: 240px;
      }
    }

  }
`)
