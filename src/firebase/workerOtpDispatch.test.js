import { describe, expect, it, vi } from 'vitest'

vi.mock('firebase/firestore', () => ({
  doc: vi.fn(),
  collection: vi.fn(),
  getDoc: vi.fn(),
  runTransaction: vi.fn(),
  serverTimestamp: vi.fn(),
}))
vi.mock('./services', () => ({ db: {} }))
vi.mock('./notifications', () => ({ addNotificationToBatch: vi.fn() }))
vi.mock('./complaintEvents', () => ({ buildComplaintEvent: vi.fn() }))

import {
  buildWorkerPortalUrl,
  generateCompletionOtp,
  generateWorkOrderToken,
} from './workerOtpDispatch'

describe('workerOtpDispatch token and URL validation (Issue #972)', () => {
  it('generates 4-digit numeric OTPs and URL-safe tokens', () => {
    const otp = generateCompletionOtp()
    expect(otp).toMatch(/^\d{4}$/)
    const token = generateWorkOrderToken()
    expect(token.length).toBeGreaterThanOrEqual(8)
  })

  it('builds encoded worker portal URLs and rejects missing ticketId or token', () => {
    expect(
      buildWorkerPortalUrl({
        ticketId: 't/1',
        workOrderToken: 'tok 1',
        origin: 'https://example.com/',
      })
    ).toBe('https://example.com/worker/t%2F1?token=tok%201')

    expect(() => buildWorkerPortalUrl({ ticketId: '', workOrderToken: 'abc' })).toThrow()
    expect(() => buildWorkerPortalUrl({ ticketId: 't-1', workOrderToken: '   ' })).toThrow()
    expect(() => buildWorkerPortalUrl({})).toThrow()
  })
})
