import { Worker } from 'node:worker_threads'
import type { Directory } from '../../utilities'
import type { LifecycleContext } from '../types/Lifecycle'
import type { PostgresBackup } from './PostgresOperations'

/** What to do when the server starts. */
export enum ScheduleStartup {
  /** Run after a new installation, retrying until the first success. */
  FirstInstallation = 'first-installation',
  /** Run once on each startup. */
  Run = 'run',
  /** Wait for the next scheduled time. */
  Skip = 'skip',
}

/** How to handle missed occurrences while the server was offline. */
export enum ScheduleCatchUp {
  /** Run the latest missed occurrence once. */
  Latest = 'latest',
  /** Resume at the next scheduled time. */
  Skip = 'skip',
}

/** Options for one named server job. */
export interface ScheduleOptions {
  /** Missed-run policy. Defaults to Skip. */
  readonly catchUp?: ScheduleCatchUp,
  /** Startup policy. Defaults to Skip. */
  readonly startup?: ScheduleStartup,
  /** IANA timezone. Defaults to UTC. */
  readonly timezone?: string,
}

/** Information passed to a worker module without server capabilities. */
export interface ScheduleWorkerContext<T = unknown> {
  /** Structured-cloneable data supplied by the application. */
  readonly data: T,
  /** The scheduled occurrence, or the startup time for an immediate run. */
  readonly scheduledAt: Date,
  /** Aborted when the server shuts down. */
  readonly signal: AbortSignal,
}

/** A module whose named run function executes on a separate thread. */
export interface ScheduleWorker {
  /** Structured-cloneable input for the worker. */
  readonly data?: unknown,
  /** Local module URL, normally relative to the application entrypoint. */
  readonly worker: URL,
}

/** Server capabilities for asynchronous scheduled callbacks. */
export interface ScheduleContext extends LifecycleContext {
  /** Create a verified managed backup during this run. */
  readonly backup: () => Promise<PostgresBackup>,
  /** The scheduled occurrence, or the startup time for an immediate run. */
  readonly scheduledAt: Date,
  /** Aborted on shutdown. */
  readonly signal: AbortSignal,
}

/** A callback for asynchronous I/O or a module for CPU-intensive work. */
export type ScheduleHandler = ((context: ScheduleContext) => void | Promise<void>) | ScheduleWorker

/** A durable checkpoint for a single named job. */
interface Checkpoint {
  /** Initial installation still needs its first successful run. */
  readonly initial: boolean,
  /** Initial registration or latest successful occurrence. */
  readonly since: number,
}

/**
 * Determine whether startup owes a run, coalescing startup and catch-up.
 * @param cron - The validated schedule.
 * @param options - Job policies.
 * @param checkpoint - Last known registration or success.
 * @param now - Startup time.
 * @returns The occurrence to run, if any.
 */
export function startupOccurrence(
  cron: string,
  options: ScheduleOptions,
  checkpoint: Checkpoint,
  now: Date,
): Date | undefined {
  if (options.startup === ScheduleStartup.Run
    || (options.startup === ScheduleStartup.FirstInstallation && checkpoint.initial)) return now
  if (options.catchUp !== ScheduleCatchUp.Latest) return undefined
  // Bun searches forward. Narrow the missed interval without replaying every tick.
  const timezone = { tz: options.timezone ?? 'UTC' }
  let latest = Bun.cron.parse(cron, checkpoint.since, timezone)
  if (!latest || latest > now) return undefined
  let end = now.getTime()
  while (end - latest.getTime() >= 60_000) {
    const middle = Math.floor((latest.getTime() + end) / 2)
    const next = Bun.cron.parse(cron, middle, timezone)
    if (next && next <= now) latest = next
    else end = middle
  }
  return latest
}

/**
 * Run a module without sending the server, database or logger across threads.
 * @param task - Worker module and structured input.
 * @param scheduledAt - Scheduled occurrence.
 * @param signal - Server shutdown signal.
 */
async function runWorker(task: ScheduleWorker, scheduledAt: Date, signal: AbortSignal): Promise<void> {
  const worker = new Worker(new URL('./ScheduleWorker.ts', import.meta.url), {
    workerData: { data: task.data, module: task.worker.href, scheduledAt },
  })
  const abort = () => worker.postMessage('abort')
  signal.addEventListener('abort', abort, { once: true })
  try {
    await new Promise<void>((resolve, reject) => {
      worker.once('error', reject)
      worker.once('exit', code => reject(new Error('Schedule worker exited before completion: ' + code)))
      worker.once('message', (failure: string | null) => {
        if (failure === null) resolve()
        else reject(new Error(failure))
      })
    })
  } finally {
    signal.removeEventListener('abort', abort)
    await worker.terminate()
  }
}

/** One registered schedule, owned by the server lifecycle. */
export class Schedule {
  readonly #pattern: string
  readonly #handler: ScheduleHandler
  readonly #name: string
  readonly #options: ScheduleOptions
  #controller: AbortController | undefined
  #running: Promise<void> | undefined

  /**
   * Validate a job before startup. No timer is armed until the server is ready.
   * @param name - Stable job identity.
   * @param pattern - Five-field cron expression.
   * @param handler - Async callback or worker module.
   * @param options - Startup, timezone and catch-up behavior.
   */
  constructor(name: string, pattern: string, handler: ScheduleHandler, options: ScheduleOptions = {}) {
    if (!/^[a-zA-Z0-9][a-zA-Z0-9._-]*$/u.test(name)) throw new Error('Invalid schedule name')
    if (pattern.trim().split(/\s+/u).length !== 5) throw new Error('Expected a five-field cron expression')
    if (options.timezone) new Intl.DateTimeFormat('en', { timeZone: options.timezone })
    if (typeof handler !== 'function' && handler.worker.protocol !== 'file:') {
      throw new Error('Schedule worker must be a local file URL')
    }
    this.#name = name
    this.#handler = handler
    this.#options = options
    this.#pattern = pattern
    if (!Bun.cron.parse(pattern, Date.now(), { tz: options.timezone ?? 'UTC' })) {
      throw new Error('Schedule has no future occurrence: ' + name)
    }
  }

  /**
   * Arm the timer and launch any startup work in the background.
   * @param context - Server lifecycle capabilities.
   * @param directory - Installation-specific checkpoint directory.
   * @param initial - Whether this startup created the database.
   */
  start(context: LifecycleContext & Pick<ScheduleContext, 'backup'>, directory: Directory, initial: boolean): void {
    const controller = new AbortController()
    this.#controller = controller
    const { signal } = controller
    const file = this.#name + '.json'
    const track = this.#options.catchUp === ScheduleCatchUp.Latest
      || this.#options.startup === ScheduleStartup.FirstInstallation
    const run = async (scheduledAt: Date) => {
      if (signal.aborted) return
      context.logger.info('schedule started: ' + this.#name)
      if (typeof this.#handler === 'function') {
        let active = true
        let archive: Promise<PostgresBackup> | undefined
        const backup = async () => {
          if (!active) throw new Error('Backup capability expired')
          signal.throwIfAborted()
          archive ??= context.backup()
          return archive
        }
        try {
          await this.#handler({ ...context, backup, scheduledAt, signal })
        } finally {
          active = false
          await archive
        }
      } else {
        await runWorker(this.#handler, scheduledAt, signal)
        signal.throwIfAborted()
      }
      if (track) await directory.json(file, { initial: false, since: scheduledAt.getTime() })
      context.logger.info('schedule completed: ' + this.#name)
    }
    const launch = (work: () => Promise<void>) => {
      if (signal.aborted || this.#running) return
      this.#running = Promise.resolve().then(work).catch((error: unknown) => {
        if (!signal.aborted) context.logger.error('schedule failed: ' + this.#name + ': ' + String(error))
      }).finally(() => { this.#running = undefined })
    }
    const now = new Date()
    const clock = Bun.cron(this.#pattern, () => {
      launch(() => run(new Date(Math.floor(Date.now() / 60_000) * 60_000)))
      return this.#running
    }, { tz: this.#options.timezone ?? 'UTC' }).unref()
    signal.addEventListener('abort', () => clock.stop(), { once: true })
    launch(async () => {
      let checkpoint = track ? await directory.json<Checkpoint>(file) : null
      if (!checkpoint || initial) {
        checkpoint = { initial, since: now.getTime() }
        if (track) await directory.json(file, checkpoint)
      }
      const due = startupOccurrence(this.#pattern, this.#options, checkpoint, now)
      if (due) await run(due)
    })
  }

  /** Cancel future work and drain the active occurrence before closing the database. */
  async stop(): Promise<void> {
    this.#controller?.abort()
    await this.#running
  }
}
