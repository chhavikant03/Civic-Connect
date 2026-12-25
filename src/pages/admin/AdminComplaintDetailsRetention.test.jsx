// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { applyRetentionHold, releaseRetentionHold } from '@/firebase/evidenceRetention'
import { AdminComplaintDetailsPage } from './AdminComplaintDetailsPage'

const mockUser = { uid: 'admin-1', name: 'Admin Officer', role: 'admin' }
const mockNavigate = vi.fn()
let mockComplaint

vi.mock('react-router-dom', () => ({
  useParams: () => ({ id: 'cmp-202' }),
  useNavigate: () => mockNavigate,
}))
vi.mock('@/hooks/useAuth', () => ({ useAuth: () => ({ user: mockUser }) }))
vi.mock('@/firebase/services', () => ({ db: {}, auth: { currentUser: { uid: 'admin-1' } } }))
vi.mock('@/firebase/evidenceRetention', async (importOriginal) => ({
  ...(await importOriginal()),
  applyRetentionHold: vi.fn(),
  releaseRetentionHold: vi.fn(),
}))
vi.mock('firebase/firestore', () => ({
  doc: (_db, ...parts) => parts.join('/'),
  collection: (_db, ...parts) => parts.join('/'),
  query: vi.fn(),
  where: vi.fn(),
  limit: vi.fn(),
  orderBy: vi.fn(),
  getDocs: async () => ({ empty: true, docs: [], forEach: () => {} }),
  getDoc: async () => ({ id: 'cmp-202', exists: () => true, data: () => mockComplaint }),
  onSnapshot: (ref, callback) => {
    callback(ref === 'issues/cmp-202'
      ? { id: 'cmp-202', exists: () => true, data: () => mockComplaint }
      : { docs: [], exists: () => false })
    return () => {}
  },
  serverTimestamp: () => 'SERVER_TIME',
}))

beforeEach(() => {
  mockComplaint = { complaintId: 'CMP-2026-0202', title: 'Pothole', status: 'Resolved', reportedBy: 'citizen-1' }
  applyRetentionHold.mockResolvedValue()
  releaseRetentionHold.mockResolvedValue()
})

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

it('applies a retention hold as the signed-in admin', async () => {
  render(<AdminComplaintDetailsPage />)
  fireEvent.click(await screen.findByTestId('apply-retention-hold-btn'))
  fireEvent.change(document.getElementById('hold-reason'), { target: { value: 'Legal inquiry' } })
  fireEvent.click(screen.getByRole('button', { name: 'Apply Hold' }))

  await waitFor(() => expect(applyRetentionHold).toHaveBeenCalledWith(
    'cmp-202', { reason: 'Legal inquiry', notes: '' }, mockUser
  ))
})

it('releases a retention hold as the signed-in admin', async () => {
  mockComplaint.retentionHold = { active: true, reason: 'Legal inquiry' }
  vi.stubGlobal('prompt', () => 'Inquiry closed')
  render(<AdminComplaintDetailsPage />)
  fireEvent.click(await screen.findByTestId('release-retention-hold-btn'))

  await waitFor(() => expect(releaseRetentionHold).toHaveBeenCalledWith(
    'cmp-202', { reason: 'Inquiry closed' }, mockUser
  ))
})
