import {
  collection, doc, documentId, getDocFromServer, getDocsFromServer, limit, orderBy, query,
  runTransaction, serverTimestamp, startAt, where,
} from 'firebase/firestore'
import { auth, db, ensureAppCheckToken } from './services'
import { assertReportCooldownElapsed, writeReportRateLimit } from './reportRateLimit'
import { allocateComplaintId } from './complaintId'
import { addComplaintEventToBatch } from './complaintEvents'
import { addNotificationToBatch } from './notifications'
import { uploadComplaintPhoto, uploadComplaintAudio, deleteComplaintEvidence, listComplaintAttemptEvidence } from './storage'
import { getWardById } from '@/utils/wardBoundaries'
import { resolveJurisdictionRouting } from './wardRouting'
import { sanitizeText, sanitizeMarkdown } from '@/utils/sanitize'

export function normalizePhotoFile(complaint) {
  const photo = complaint?.photoFile || complaint?.photoBlob
  if (!photo) return null

  const name = photo.name || complaint?.photoName || 'evidence.jpg'
  const type = photo.type || complaint?.photoType || photo.blob?.type || 'image/jpeg'
  const blob = photo.blob || photo

  if (typeof File !== 'undefined') {
    if (photo instanceof File && photo.name) {
      return photo
    }
    try {
      return new File([blob], name, { type })
    } catch {
      // Continue to fallback
    }
  }

  if (!blob.name) {
    try {
      Object.defineProperty(blob, 'name', { value: name, configurable: true, writable: true })
    } catch {}
  }
  if (!blob.type) {
    try {
      Object.defineProperty(blob, 'type', { value: type, configurable: true, writable: true })
    } catch {}
  }
  return blob
}

export function normalizeAudioBlob(complaint) {
  const audio = complaint?.audioBlob || complaint?.audioFile || complaint?.voiceNote?.blob
  if (!audio) return null

  const type = audio.type || complaint?.audioMimeType || complaint?.audioContentType || 'audio/webm'
  const blob = audio.blob || audio

  if (typeof Blob !== 'undefined') {
    if (blob instanceof Blob && blob.type === type) {
      return blob
    }
    try {
      return new Blob([blob], { type })
    } catch {
      // Continue to fallback
    }
  }

  if (!blob.type) {
    try {
      Object.defineProperty(blob, 'type', { value: type, configurable: true, writable: true })
    } catch {}
  }
  return blob
}

// A returned path is only safe to delete when it belongs to this invocation.
// Keeping the attempt marker in the filename preserves the existing Storage rules.
export function ownedEvidencePaths(paths, localId, attemptId) {
  const marker = `attempt-${attemptId}-`
  return paths.filter(path =>
    typeof path === 'string' &&
    ['complaint-photos', 'complaint-audio'].some(root =>
      path.startsWith(`${root}/${localId}/${marker}`) &&
      !path.slice(`${root}/${localId}/`.length).includes('/')
    )
  )
}

function referencedEvidencePaths(issue) {
  return new Set([
    ...(Array.isArray(issue?.photos) ? issue.photos.map(photo => photo?.path) : []),
    issue?.audioNote?.path,
  ].filter(Boolean))
}

async function cleanEvidence(paths, deleteEvidence) {
  let pending = paths
  for (let attempt = 0; attempt < 3 && pending.length > 0; attempt++) {
    try {
      const results = await deleteEvidence(pending)
      pending = Array.isArray(results)
        ? pending.filter((_, index) =>
            results[index]?.status === 'rejected' || results[index]?.value === false
          )
        : []
    } catch {
      // Retry transient Storage errors. Deleting an already absent object is safe.
    }
  }
  if (pending.length > 0) console.warn('Could not clean up complaint evidence:', pending)
  return pending
}

export function syncOfflineComplaint(complaint, session, options = {}) {
  const { localId, userId } = complaint
  const issueRef = doc(db, 'issues', localId)
  const receiptRef = doc(db, 'users', userId, 'offlineComplaintReceipts', localId)
  const uploadPhoto = options.uploadPhoto || uploadComplaintPhoto
  const uploadAudio = options.uploadAudio || uploadComplaintAudio
  const deleteEvidence = options.deleteEvidence || deleteComplaintEvidence
  const listAttemptEvidence = options.listAttemptEvidence || listComplaintAttemptEvidence
  const previousAttempts = Array.isArray(complaint.evidenceAttemptIds)
    ? [...new Set(complaint.evidenceAttemptIds)]
    : []

  function assertCurrentSession() {
    if (!session || session.uid !== userId || auth.currentUser !== session) {
      throw new Error('Your sign-in session changed before the complaint could sync')
    }
  }

  assertCurrentSession()

  return (async () => {
    const attemptId = crypto.randomUUID()
    const uploadedArtifacts = []
    let photoUpload = null
    let audioUpload = null

    async function reconcileAttempts(currentPaths = []) {
      const candidates = [...ownedEvidencePaths(currentPaths, localId, attemptId)]
      for (const previousId of previousAttempts) {
        if (typeof previousId !== 'string' || !/^[\w-]{1,64}$/.test(previousId)) continue
        const listed = await listAttemptEvidence(localId, previousId)
        candidates.push(...ownedEvidencePaths(listed, localId, previousId))
      }
      if (candidates.length === 0) return
      assertCurrentSession()
      const winner = await getDocFromServer(issueRef)
      assertCurrentSession()
      const data = winner.exists() ? winner.data?.() : null
      if (data?.reportedBy !== userId) throw new Error('Winning complaint evidence could not be verified')
      const referenced = referencedEvidencePaths(data)
      const unused = [...new Set(candidates)].filter(path => !referenced.has(path))
      const pending = await cleanEvidence(unused, deleteEvidence)
      if (pending.length > 0) throw new Error('Complaint evidence cleanup is pending retry')
    }

    try {
      await ensureAppCheckToken()

      // A durable receipt means this queue item was already committed. Do not
      // upload another copy merely to discover the receipt in a transaction.
      const existingReceipt = await getDocFromServer(receiptRef)
      assertCurrentSession()
      if (existingReceipt.exists()) {
        await reconcileAttempts()
        return
      }

      if (normalizePhotoFile(complaint) || normalizeAudioBlob(complaint)) {
        const recorded = await options.recordAttempt?.(attemptId)
        if (recorded === false) throw new Error('Offline evidence attempt could not be saved')
      }

      const photoFile = normalizePhotoFile(complaint)
      if (photoFile) {
        photoUpload = await uploadPhoto(photoFile, localId, undefined, attemptId)
        if (photoUpload?.path) {
          uploadedArtifacts.push(photoUpload.path)
        }
      }

      assertCurrentSession()

      const audioBlob = normalizeAudioBlob(complaint)
      if (audioBlob) {
        const duration = complaint.audioDuration ?? complaint.voiceNote?.durationSeconds ?? 0
        audioUpload = await uploadAudio(audioBlob, localId, duration, undefined, attemptId)
        if (audioUpload?.path) {
          uploadedArtifacts.push(audioUpload.path)
        }
      }

      assertCurrentSession()
    } catch (uploadError) {
      if (uploadedArtifacts.length > 0) {
        try {
          await cleanEvidence(uploadedArtifacts, deleteEvidence)
        } catch (cleanupErr) {
          console.warn('Failed to clean up uploaded evidence after upload failure:', cleanupErr)
        }
      }
      throw uploadError
    }

    const imageUrl = photoUpload?.downloadUrl || null
    const photos = photoUpload ? [photoUpload] : []
    const audioNote = audioUpload
      ? {
          url: audioUpload.downloadUrl,
          path: audioUpload.path,
          filename: audioUpload.filename,
          durationSeconds: audioUpload.durationSeconds,
          contentType: audioUpload.contentType,
        }
      : null

    let transactionSucceeded = false
    let replayedReceipt = false
    let result
    try {
      result = await runTransaction(db, async transaction => {
        replayedReceipt = false
        assertCurrentSession()
        const receipt = await transaction.get(receiptRef)
        assertCurrentSession()
        if (receipt.exists()) {
          replayedReceipt = true
          return
        }

        // Older uploads have no receipt. Check the first owned document at or
        // after this ID, since the rules deny point reads of missing complaints.
        const legacy = await getDocsFromServer(query(collection(db, 'issues'),
          where('reportedBy', '==', userId), orderBy(documentId()), startAt(localId), limit(1)))
        assertCurrentSession()
        if (legacy.docs[0]?.id === localId) {
          transaction.set(receiptRef, { createdAt: serverTimestamp() })
          replayedReceipt = true
          return
        }

        const rateLimitRef = doc(db, 'reportRateLimits', userId)
        const rateLimit = await transaction.get(rateLimitRef)
        assertReportCooldownElapsed(
          rateLimit.exists() ? rateLimit.data()?.lastSubmittedAt : null
        )

        const complaintId = await allocateComplaintId(transaction)
        assertCurrentSession()
        writeReportRateLimit(transaction, rateLimitRef)

        // Authoritatively validate and resolve jurisdiction routing
        const jurisdiction = resolveJurisdictionRouting({
          latitude: complaint.latitude,
          longitude: complaint.longitude,
          selectedZone: complaint.zoneName || complaint.selectedZone || null,
          category: complaint.category,
        })

        let resolvedWardId = jurisdiction.wardId
        let resolvedWardName = jurisdiction.wardName
        let resolvedZoneName = jurisdiction.zoneName

        // If coordinates did not match a ward but a client-supplied wardId was provided, validate against known wards
        if (!resolvedWardId && complaint.wardId) {
          const matchedWard = getWardById(complaint.wardId)
          if (matchedWard) {
            resolvedWardId = matchedWard.wardId
            resolvedWardName = matchedWard.wardName
            resolvedZoneName = matchedWard.zoneName
          }
        }

        const issueData = {
          complaintId,
          ...(complaint.localReceiptId ? { localReceiptId: complaint.localReceiptId } : {}),
          title: sanitizeText(complaint.title),
          description: sanitizeMarkdown(complaint.description),
          category: sanitizeText(complaint.category),
          address: sanitizeText(complaint.address),
          latitude: complaint.latitude ?? null,
          longitude: complaint.longitude ?? null,
          status: 'Pending',
          department: '',
          severity: complaint.severity || 'Medium',
          priority: complaint.priority || complaint.severity || 'Medium',
          aiTriage: complaint.aiTriage ? {
            category: complaint.aiTriage.category,
            department: complaint.aiTriage.department,
            confidence: complaint.aiTriage.confidence,
            severity: complaint.aiTriage.severity,
            source: complaint.aiTriage.source,
            suggestedTitle: complaint.aiTriage.suggestedTitle,
            suggestedDescription: complaint.aiTriage.suggestedDescription,
          } : null,
          reportedBy: userId,
          imageUrl,
          photos,
          audioNote,
          endorsedBy: [],
          endorsementCount: 0,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        }

        if (resolvedWardId) {
          issueData.wardId = resolvedWardId
          issueData.ward = resolvedWardId
          issueData.wardName = resolvedWardName
          issueData.zoneName = resolvedZoneName
        }

        issueData.jurisdictionMismatch = jurisdiction.jurisdictionMismatch
        if (jurisdiction.auditRemark) {
          issueData.jurisdictionAuditRemark = jurisdiction.auditRemark
        }

        transaction.set(issueRef, issueData)
        addComplaintEventToBatch(transaction, localId, {
          actorUid: userId,
          action: 'Complaint submitted',
          previousStatus: null,
          newStatus: 'Pending',
          remarks: complaint.description || 'Complaint submitted',
        })
        addNotificationToBatch(transaction, {
          recipientRole: 'admin',
          senderUid: userId,
          issueId: complaintId,
          type: 'new_complaint',
          title: 'New Complaint Submitted',
          message: 'A citizen has submitted a new complaint.',
        })
        transaction.set(receiptRef, { createdAt: serverTimestamp() })
      })
      transactionSucceeded = true
    } catch (error) {
      if (error.code === 'permission-denied') {
        // Rules can reject a losing concurrent commit as a receipt update before
        // the SDK retries. Confirm the winning upload before allowing cleanup.
        assertCurrentSession()
        const receipt = await getDocFromServer(receiptRef)
        assertCurrentSession()
        if (receipt.exists()) {
          transactionSucceeded = true
          replayedReceipt = true
        }
      }
      if (!transactionSucceeded && uploadedArtifacts.length > 0) {
        try {
          await cleanEvidence(uploadedArtifacts, deleteEvidence)
        } catch (cleanupErr) {
          console.warn('Failed to clean up uploaded evidence after transaction failure:', cleanupErr)
        }
      }
      if (!transactionSucceeded) throw error
    }
    // An unreadable winner or failed deletion keeps the queue item for retry.
    if (replayedReceipt || previousAttempts.length > 0) {
      await reconcileAttempts(replayedReceipt ? uploadedArtifacts : [])
    }
    return result
  })()
}
