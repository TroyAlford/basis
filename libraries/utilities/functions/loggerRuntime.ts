/* eslint-disable no-console */
import type { ChalkInstance } from 'chalk'
import { Chalk } from 'chalk'
import { appendFileSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname } from 'node:path'
import { LOG_COLORS } from '../constants/LogColors'
import type { LoggerContext, LoggerOptions, LoggerOutput } from './Logger'

/**
 * Resolve the ANSI color level for a logger.
 *
 * `NO_COLOR` always wins, per the conventional opt-out. Otherwise color stays
 * available: an interactive terminal keeps chalk's detected depth, while a
 * non-interactive sink (a pipe, a file, or PM2) gets basic 16-color output
 * rather than none, because those logs are rendered by command-center.
 * @returns The color support level (`0` disables color).
 */
function resolveColorLevel(): 0 | 1 | 2 | 3 {
  const env = typeof Bun === 'undefined' ? process.env : Bun.env
  const noColor = env.NO_COLOR
  if (typeof noColor === 'string' && noColor.length > 0) return 0

  const force = env.FORCE_COLOR
  if (typeof force === 'string') {
    if (force === '0' || force === 'false') return 0
    const level = Number(force)
    if (Number.isInteger(level) && level >= 0 && level <= 3) return level as 0 | 1 | 2 | 3
    return 1
  }

  const interactive = typeof process.stdout?.isTTY === 'boolean' && process.stdout.isTTY
  if (interactive) {
    // The default instance has already detected the terminal's depth.
    const detected = new Chalk().level
    return detected > 0 ? detected : 1
  }
  // Keep color available under PM2 and other non-interactive sinks.
  return 1
}

/**
 * Read the platform runtime context from the environment.
 * @returns The context fields the environment provides.
 */
export function contextFromEnvironment(): LoggerContext {
  const env = typeof Bun === 'undefined' ? process.env : Bun.env
  const context: LoggerContext = {}
  if (typeof env.SERVICE_NAME === 'string' && env.SERVICE_NAME.length > 0) context.service = env.SERVICE_NAME
  if (typeof env.VERSION === 'string' && env.VERSION.length > 0) context.version = env.VERSION
  if (typeof env.GIT_SHA === 'string' && env.GIT_SHA.length > 0) context.gitSha = env.GIT_SHA
  return context
}

/**
 * Select the terminal palette for this logger.
 * @param options - Logger settings.
 * @returns Terminal color palette.
 */
function createPalette(options: LoggerOptions): ChalkInstance {
  const level = options.colors === true
    ? (resolveColorLevel() || 1)
    : options.colors === false ? 0 : resolveColorLevel()
  return new Chalk({ level })
}

/**
 * Write terminal records and optionally mirror them to a bounded file.
 * @param options - Logger settings.
 * @returns Server output adapter.
 */
export function createOutput(options: LoggerOptions): LoggerOutput {
  const palette = createPalette(options)
  const headers = {
    ERROR: palette.bgRed(palette.black(' ERROR ')),
    INFO: palette.hex(LOG_COLORS.info)('INFO'),
    WARN: palette.bgYellow(palette.black(' WARN ')),
  }
  let count = 0
  return {
    write(record) {
      const parts = [
        record.prefix,
        palette.hex(LOG_COLORS.yellow)(record.timestamp),
        headers[record.severity],
        palette.gray(record.context),
        ...record.messages,
      ].filter(Boolean)
      console.log(...parts)
      if (options.logFilePath) {
        appendLogLine(options.logFilePath, parts.join(' ').trim(), options.maxLogLines, ++count)
      }
    },
  }
}

/**
 * Append one record and periodically trim the bounded file sink.
 * @param logFilePath - Path to the output file.
 * @param line - Formatted record.
 * @param maxLogLines - Optional retention limit.
 * @param count - Number of records written by this adapter.
 */
function appendLogLine(
  logFilePath: string,
  line: string,
  maxLogLines: number | undefined,
  count: number,
): void {
  try {
    mkdirSync(dirname(logFilePath), { recursive: true })
    appendFileSync(logFilePath, `${line}\n`, 'utf8')
    if (maxLogLines && (count % 100 === 0)) {
      trimLogFile(logFilePath, maxLogLines)
    }
  } catch {
    // Avoid throwing from logging
  }
}

/**
 * Trims the log file to the newest `maxLogLines` lines.
 *
 * This runs synchronously and completes within the append that triggers it, so no append can
 * interleave between reading the snapshot and replacing the file. Failures are swallowed so
 * logging never throws.
 * @param path - Absolute path to the log file.
 * @param maxLogLines - Maximum number of lines to retain.
 */
function trimLogFile(path: string, maxLogLines: number): void {
  try {
    const content = readFileSync(path, 'utf8')
    const lines = content.endsWith('\n') ? content.slice(0, -1).split('\n') : content.split('\n')
    if (lines.length <= maxLogLines) return
    writeFileSync(path, `${lines.slice(-maxLogLines).join('\n')}\n`, 'utf8')
  } catch {
    // Trim failures are non-fatal
  }
}
