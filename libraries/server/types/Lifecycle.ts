import type { ILogger } from '../../utilities'
import type { Database } from '../source/Database'

/** The server capabilities available to a lifecycle handler. */
export interface LifecycleContext {
  /** The server-owned database capability. */
  readonly db: Database,
  /** The server's lifecycle logger. */
  readonly logger: ILogger,
}

/** One ordered startup or shutdown contribution. */
export type LifecycleHandler = (context: LifecycleContext) => void | Promise<void>

/**
 * Ordered lifecycle contributions registered by one {@link Server.lifecycle}
 * call.
 */
export interface LifecycleDefinition {
  /** Ordered shutdown contributions. */
  readonly shutdown?: LifecycleHandler | readonly LifecycleHandler[],
  /** Ordered startup contributions. */
  readonly startup?: LifecycleHandler | readonly LifecycleHandler[],
}
