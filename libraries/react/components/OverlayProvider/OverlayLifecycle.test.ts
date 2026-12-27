import { expect, mock, test } from 'bun:test'
import { OverlayEntry } from './OverlayLifecycle'

test('a veto or rejected guard leaves the entry available for another transition', async () => {
  const failure = new Error('guard')
  const onError = mock()
  const onSettled = mock()
  const entry = new OverlayEntry<string>({
    kind: 'dialog',
    onRemove: mock(),
    onSettled,
    options: {
      onDismissing: () => false,
      onError,
      onResolving: async () => { throw failure },
    },
  })
  expect(await entry.dismiss()).toBe(false)
  await expect(entry.resolve('first')).rejects.toBe(failure)
  expect(onError).toHaveBeenCalledWith(failure)
  expect(onSettled).not.toHaveBeenCalled()
  entry.updateOptions({ onResolving: () => true })
  expect(await entry.resolve('second')).toBe(true)
  expect(onSettled).toHaveBeenCalledWith('second')
})

test('concurrent resolution shares one transition and settles after removal and callbacks', async () => {
  const guard = Promise.withResolvers<boolean>()
  const order: string[] = []
  const entry = new OverlayEntry<string>({
    kind: 'dialog',
    onRemove: () => { order.push('removed') },
    onSettled: value => { order.push(String(value)) },
    options: {
      onResolved: value => { order.push(value) },
      onResolving: () => guard.promise,
    },
  })
  const first = entry.resolve('first')
  const second = entry.resolve('second')
  expect(await entry.dismiss()).toBe(false)
  guard.resolve(true)
  expect(await Promise.all([first, second])).toEqual([true, true])
  expect(order).toEqual(['removed', 'first', 'first'])
  expect(await entry.resolve('third')).toBe(false)
})

test('forced dismissal settles once even if a pending guard later accepts', async () => {
  const guard = Promise.withResolvers<boolean>()
  const onSettled = mock()
  const onDismissed = mock()
  const onRemove = mock()
  const entry = new OverlayEntry({
    kind: 'notification',
    onRemove,
    onSettled,
    options: { onDismissed, onDismissing: () => guard.promise },
  })
  const pending = entry.dismiss()
  entry.forceDismiss()
  entry.forceDismiss()
  expect(onSettled).toHaveBeenCalledWith(false)
  guard.resolve(true)
  expect(await pending).toBe(false)
  expect(onSettled).toHaveBeenCalledTimes(1)
  expect(onDismissed).toHaveBeenCalledTimes(1)
  expect(onRemove).toHaveBeenCalledTimes(1)
})
