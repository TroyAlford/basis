import { server } from './src/serve'

export { server }

if (import.meta.main) server.start()
