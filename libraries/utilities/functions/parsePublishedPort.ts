/**
 * Extract the published localhost port from `docker port` output.
 * @param output - Output such as `127.0.0.1:49152` or `[::1]:49152`.
 * @returns The port, or null when no port was published.
 */
export function parsePublishedPort(output: string): number | null {
  const match = /:(\d+)\s*$/m.exec(output.trim())
  return match ? Number(match[1]) : null
}
