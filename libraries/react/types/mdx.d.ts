/* eslint-disable @basis/no-default-export */
declare module '*.md' {
  import type * as React from 'react'
  import type { LinkPreview } from '../components/Preview/Preview'
  const Component: React.ComponentType<Record<string, unknown>>
  export const previews: Record<string, LinkPreview>
  export default Component
}

declare module '*.mdx' {
  import type * as React from 'react'
  import type { LinkPreview } from '../components/Preview/Preview'
  const Component: React.ComponentType<Record<string, unknown>>
  export const previews: Record<string, LinkPreview>
  export default Component
}
