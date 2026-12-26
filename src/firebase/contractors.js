import {
  addDoc,
  collection,
  doc,
  onSnapshot,
  orderBy,
  query,
  serverTimestamp,
  writeBatch,
} from 'firebase/firestore'
import { db } from './services'
import { toCsv, downloadCsv, formatDateStamp } from '@/utils/csv'

export function subscribeContractors(onData, onError, customDb = db) {
  const q = query(collection(customDb, 'contractors'), orderBy('name', 'asc'))
  return onSnapshot(
    q,
    (snap) => {
      onData(snap.docs.map((d) => ({ id: d.id, ...d.data() })))
    },
    onError
  )
}

export async function createContractor(
  { name, licenseId, departments = [], activeContracts = 1 },
  customDb = db
) {
  if (!String(name || '').trim()) throw new Error('Contractor name is required')
  if (!String(licenseId || '').trim()) throw new Error('License ID is required')

  const payload = {
    name: String(name).trim(),
    licenseId: String(licenseId).trim(),
    departments: Array.isArray(departments)
      ? departments.map((d) => String(d).trim()).filter(Boolean)
      : [],
    activeContracts: Math.max(0, Number(activeContracts) || 0),
    totalResolved: 0,
    reopenedCount: 0,
    reopenRate: 0,
    ratingSum: 0,
    ratingCount: 0,
    avgQualityRating: 0,
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
  }

  const ref = await addDoc(collection(customDb, 'contractors'), payload)
  return { id: ref.id, ...payload }
}

/**
 * Links `contractorId` on `workOrders` and `issues` when an admin dispatches external crews.
 */
export async function linkContractorToWorkOrderAndIssues(
  { contractorId, contractorName = '', workOrderId = null, issueIds = [] },
  customDb = db
) {
  if (!contractorId) throw new Error('contractorId is required')
  const batch = writeBatch(customDb)
  const now = serverTimestamp()

  if (workOrderId) {
    batch.update(doc(customDb, 'workOrders', workOrderId), {
      contractorId,
      contractorName,
      updatedAt: now,
    })
  }

  for (const issueId of Array.isArray(issueIds) ? issueIds : []) {
    batch.update(doc(customDb, 'issues', issueId), {
      contractorId,
      contractorName,
      updatedAt: now,
    })
  }

  await batch.commit()
}

/**
 * Exports contractor accountability metrics to CSV for municipal procurement reviews.
 */
export function exportVendorScorecardCsv(contractors = [], now = new Date()) {
  const headers = [
    'Contractor Name',
    'License ID',
    'Departments',
    'Active Contracts',
    'Total Resolved',
    'Reopened Count',
    'Reopen Rate (%)',
    'Avg Quality Rating (1-5)',
  ]

  const rows = (Array.isArray(contractors) ? contractors : []).map((c) => [
    c.name || '',
    c.licenseId || '',
    Array.isArray(c.departments) ? c.departments.join('; ') : '',
    Number(c.activeContracts) || 0,
    Number(c.totalResolved) || 0,
    Number(c.reopenedCount) || 0,
    Number(c.reopenRate) || 0,
    Number(c.avgQualityRating) || 0,
  ])

  const filename = `vendor-accountability-scorecard-${formatDateStamp(now)}.csv`
  downloadCsv(filename, toCsv(headers, rows))
  return filename
}
