import { Server } from 'basis/server'
import { fixtureGraph } from '../graph'

/**
 * The canonical unstarted E2E application server.
 *
 * The testing preload binds the run-owned database and artifact before starting
 * this server. Direct execution remains available for manual inspection.
 */
export const server = new Server()
  .root(`${import.meta.dir}/..`)
  .assets('./assets')
  .main('./Application.tsx')
  .graph(fixtureGraph)
  .database()

if (import.meta.main) server.start()
