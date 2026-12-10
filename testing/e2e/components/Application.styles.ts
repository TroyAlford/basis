import { css, style } from 'basis/react'

style('basis:application', css`
  @font-face {
    font-family: 'Basis E2E';
    font-style: normal;
    font-weight: 400;
    src: url('/assets/e2e-font.woff2') format('woff2');
  }

  [data-testid="asset-font"] {
    font-family: 'Basis E2E', sans-serif;
  }
`)
