/* eslint-disable no-console */
import type { LoggerContext, LoggerOutput } from './Logger'

/**
 * Browser records have no server process context.
 * @returns Empty server context.
 */
export function contextFromEnvironment(): LoggerContext {
  return {}
}

/**
 * Write plain records to the browser console.
 * @returns Console output adapter.
 */
export function createOutput(): LoggerOutput {
  return {
    write({ context, messages, prefix, severity, timestamp }) {
      globalThis.console.log(...[prefix, timestamp, severity, context, ...messages].filter(Boolean))
    },
  }
}
