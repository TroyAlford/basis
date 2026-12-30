import { parentPort, workerData } from 'node:worker_threads'
import type { ScheduleWorkerContext } from './Schedule'

const controller = new AbortController()
parentPort?.once('message', () => controller.abort())
try {
  const { data, module, scheduledAt } = workerData as { data: unknown, module: string, scheduledAt: Date }
  const job = await import(module) as { default: (context: ScheduleWorkerContext) => Promise<void> }
  await job.default({ data, scheduledAt, signal: controller.signal })
  parentPort?.postMessage(null)
} catch (error) {
  parentPort?.postMessage(String(error))
}
