import { describe, expect, it, vi } from 'vitest'
import { runFirestoreTransactionWithRetry } from './firestoreTransactionRetry'

describe('runFirestoreTransactionWithRetry', () => {
  const db = { name: 'test-db' }
  const updateFunction = vi.fn()

  it('returns the result when the transaction succeeds', async () => {
    const runTransaction = vi.fn().mockResolvedValue('success')

    await expect(
      runFirestoreTransactionWithRetry(
        runTransaction,
        db,
        updateFunction
      )
    ).resolves.toBe('success')

    expect(runTransaction).toHaveBeenCalledTimes(1)
  })

  it('retries transient transaction conflicts', async () => {
    const runTransaction = vi.fn()
      .mockRejectedValueOnce({ code: 'aborted' })
      .mockResolvedValueOnce('recovered')

    const wait = vi.fn().mockResolvedValue(undefined)

    await expect(
      runFirestoreTransactionWithRetry(
        runTransaction,
        db,
        updateFunction,
        { maxRetries: 2, wait, random: () => 0 }
      )
    ).resolves.toBe('recovered')

    expect(runTransaction).toHaveBeenCalledTimes(2)
    expect(wait).toHaveBeenCalledTimes(1)
  })

  it('uses bounded exponential backoff with jitter', async () => {
    const runTransaction = vi.fn()
      .mockRejectedValueOnce({ code: 'aborted' })
      .mockRejectedValueOnce({ code: 'aborted' })
      .mockResolvedValueOnce('success')

    const wait = vi.fn().mockResolvedValue(undefined)

    await runFirestoreTransactionWithRetry(
      runTransaction,
      db,
      updateFunction,
      {
        maxRetries: 2,
        baseDelayMs: 100,
        maxDelayMs: 150,
        random: () => 1,
        wait,
      }
    )

    expect(wait.mock.calls.map(call => call[0])).toEqual([100, 150])
  })

  it('does not retry permanent failures', async () => {
    const error = { code: 'permission-denied' }
    const runTransaction = vi.fn().mockRejectedValue(error)

    await expect(
      runFirestoreTransactionWithRetry(
        runTransaction,
        db,
        updateFunction,
        { wait: vi.fn() }
      )
    ).rejects.toBe(error)

    expect(runTransaction).toHaveBeenCalledTimes(1)
  })

  it('throws the final error when retries are exhausted', async () => {
    const error = { code: 'aborted' }
    const runTransaction = vi.fn().mockRejectedValue(error)

    await expect(
      runFirestoreTransactionWithRetry(
        runTransaction,
        db,
        updateFunction,
        { maxRetries: 2, wait: vi.fn() }
      )
    ).rejects.toBe(error)

    expect(runTransaction).toHaveBeenCalledTimes(3)
  })

  it('rejects invalid retry configuration', async () => {
    await expect(
      runFirestoreTransactionWithRetry(
        vi.fn(),
        db,
        updateFunction,
        { maxRetries: -1 }
      )
    ).rejects.toThrow('maxRetries')
  })
})
