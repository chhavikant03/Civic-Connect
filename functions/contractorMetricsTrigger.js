/**
 * Cloud Function trigger to atomically update `contractors/{contractorId}` metrics
 * on issue resolution (`onIssueResolved`) and reopen (`onIssueReopened`).
 */

import { onDocumentUpdated } from 'firebase-functions/v2/firestore'
import { getApps, initializeApp } from 'firebase-admin/app'
import { getFirestore, FieldValue } from 'firebase-admin/firestore'

function getAdminDb() {
  const app = getApps().find(({ name }) => name === '[DEFAULT]') ?? initializeApp()
  return getFirestore(app)
}

export async function handleContractorIssueTransition(
  change,
  _context = {},
  customDb = null
) {
  const beforeData = (change?.before && typeof change.before.data === 'function')
    ? (change.before.data() || {})
    : (change?.before || {})
  const afterData = (change?.after && typeof change.after.data === 'function')
    ? (change.after.data() || {})
    : (change?.after || {})

  const contractorId = afterData.contractorId || beforeData.contractorId
  if (!contractorId) {
    return { skipped: true, reason: 'No contractorId linked' }
  }

  const beforeStatus = String(beforeData.status || '').trim().toLowerCase()
  const afterStatus = String(afterData.status || '').trim().toLowerCase()

  const isResolvedTransition = afterStatus === 'resolved' && beforeStatus !== 'resolved'
  const isReopenedTransition = afterStatus === 'reopened' && beforeStatus !== 'reopened'

  if (!isResolvedTransition && !isReopenedTransition) {
    return { skipped: true, reason: 'Not a resolved or reopened transition' }
  }

  const db = customDb || getAdminDb()
  const contractorRef = db.collection('contractors').doc(contractorId)

  await db.runTransaction(async (tx) => {
    const snap = await tx.get(contractorRef)
    if (!snap.exists) return

    const c = snap.data() || {}
    let totalResolved = Number(c.totalResolved) || 0
    let reopenedCount = Number(c.reopenedCount) || 0
    let ratingSum = Number(c.ratingSum) || 0
    let ratingCount = Number(c.ratingCount) || 0

    if (isResolvedTransition) {
      totalResolved += 1
      const rating = Number(afterData.feedback?.rating ?? afterData.resolutionFeedback?.rating)
      if (Number.isFinite(rating) && rating >= 1 && rating <= 5) {
        ratingSum += rating
        ratingCount += 1
      }
    }

    if (isReopenedTransition) {
      reopenedCount += 1
    }

    const reopenRate =
      totalResolved > 0 ? Math.round((reopenedCount / totalResolved) * 1000) / 10 : 0
    const avgQualityRating =
      ratingCount > 0 ? Math.round((ratingSum / ratingCount) * 100) / 100 : 0

    tx.update(contractorRef, {
      totalResolved,
      reopenedCount,
      reopenRate,
      ratingSum,
      ratingCount,
      avgQualityRating,
      updatedAt: FieldValue.serverTimestamp(),
    })
  })

  return {
    success: true,
    contractorId,
    event: isResolvedTransition ? 'onIssueResolved' : 'onIssueReopened',
  }
}

export const onContractorIssueMetricsUpdated = onDocumentUpdated(
  'issues/{issueId}',
  async (event) => handleContractorIssueTransition(event.data, { params: event.params })
)
