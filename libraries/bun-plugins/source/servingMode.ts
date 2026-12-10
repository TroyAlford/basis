/** The React and bundler mode owned by the running Basis Server. */
export type ServingMode = 'development' | 'production'

/** The mode of the active Basis Server, or null when no Server owns the build. */
let active: ServingMode | null = null

/**
 * Register the serving mode for the active application build.
 *
 * A Basis Server owns whether it serves live development or production output.
 * Build plugins read that decision instead of inferring it from the process's
 * ambient `NODE_ENV`, which test runners and managed tooling legitimately set
 * to their own values.
 * @param mode - The active serving mode, or null to fall back to `NODE_ENV`.
 */
export function setServingMode(mode: ServingMode | null): void {
  active = mode
}

/**
 * Read the mode currently selecting the browser transform.
 * @returns The active Server mode, or `NODE_ENV` when no Server owns the build.
 */
export function servingMode(): ServingMode {
  if (active !== null) return active
  return process.env.NODE_ENV === 'production' ? 'production' : 'development'
}
