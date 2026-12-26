import {
  addDoc,
  collection,
  doc,
  onSnapshot,
  orderBy,
  query,
  runTransaction,
  serverTimestamp,
  updateDoc,
} from 'firebase/firestore'
import { db } from './services'

export const TOWNHALL_STATUSES = Object.freeze(['Upcoming', 'Live', 'Ended'])

/**
 * Subscribes to the `townhalls` collection in real time.
 */
export function subscribeTownhalls(onData, onError, customDb = db) {
  const q = query(collection(customDb, 'townhalls'), orderBy('scheduledAt', 'desc'))
  return onSnapshot(
    q,
    (snap) => {
      onData(snap.docs.map((d) => ({ id: d.id, ...d.data() })))
    },
    onError
  )
}

/**
 * Subscribes to `townhalls/{townhallId}/questions` sorted by pinned, then upvotesCount desc.
 */
export function subscribeTownhallQuestions(townhallId, onData, onError, customDb = db) {
  if (!townhallId) {
    onData([])
    return () => {}
  }

  const q = query(
    collection(customDb, 'townhalls', townhallId, 'questions'),
    orderBy('upvotesCount', 'desc')
  )

  return onSnapshot(
    q,
    (snap) => {
      const list = snap.docs.map((d) => ({ id: d.id, ...d.data() }))
      list.sort((a, b) => {
        const aPin = a.pinned ? 1 : 0
        const bPin = b.pinned ? 1 : 0
        if (aPin !== bPin) return bPin - aPin
        const diff = (Number(b.upvotesCount) || 0) - (Number(a.upvotesCount) || 0)
        if (diff !== 0) return diff
        const tA = a.createdAt?.toMillis?.() || 0
        const tB = b.createdAt?.toMillis?.() || 0
        return tA - tB
      })
      onData(list)
    },
    onError
  )
}

/**
 * Creates a new municipal townhall session in `townhalls`.
 */
export async function createTownhall(
  { wardId, title, scheduledAt, hostName, status = 'Upcoming', streamUrl = '', actorUid = null },
  customDb = db
) {
  if (!String(title || '').trim()) throw new Error('Townhall title is required')
  if (!String(hostName || '').trim()) throw new Error('Host name is required')

  const payload = {
    wardId: wardId || 'WARD-01',
    title: String(title).trim(),
    scheduledAt: scheduledAt || new Date().toISOString(),
    hostName: String(hostName).trim(),
    status: TOWNHALL_STATUSES.includes(status) ? status : 'Upcoming',
    streamUrl: String(streamUrl || '').trim(),
    createdBy: actorUid || null,
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
  }

  const ref = await addDoc(collection(customDb, 'townhalls'), payload)
  return { id: ref.id, ...payload }
}

/**
 * Updates townhall session status (`Upcoming` | `Live` | `Ended`).
 */
export async function updateTownhallStatus(townhallId, status, customDb = db) {
  if (!townhallId) throw new Error('townhallId is required')
  if (!TOWNHALL_STATUSES.includes(status)) throw new Error('Invalid townhall status')
  await updateDoc(doc(customDb, 'townhalls', townhallId), {
    status,
    updatedAt: serverTimestamp(),
  })
}

/**
 * Submits a citizen question to `townhalls/{townhallId}/questions`.
 */
export async function submitTownhallQuestion(
  { townhallId, authorUid, authorName = 'Citizen', text, linkedIssueId = '' },
  customDb = db
) {
  if (!townhallId) throw new Error('townhallId is required')
  if (!authorUid) throw new Error('Sign in required to ask a question')
  const cleanText = String(text || '').trim()
  if (!cleanText) throw new Error('Question text is required')

  const payload = {
    authorUid,
    authorName: String(authorName || 'Citizen').trim(),
    text: cleanText,
    linkedIssueId: String(linkedIssueId || '').trim(),
    upvotesCount: 1,
    upvoterUids: [authorUid],
    answered: false,
    pinned: false,
    officialReply: '',
    createdAt: serverTimestamp(),
  }

  const ref = await addDoc(collection(customDb, 'townhalls', townhallId, 'questions'), payload)
  return { id: ref.id, ...payload }
}

/**
 * Atomically toggles a user's upvote on a townhall question.
 */
export async function toggleTownhallQuestionUpvote(
  { townhallId, questionId, uid },
  customDb = db
) {
  if (!townhallId || !questionId || !uid) {
    throw new Error('townhallId, questionId, and uid are required')
  }

  const qRef = doc(customDb, 'townhalls', townhallId, 'questions', questionId)

  return runTransaction(customDb, async (tx) => {
    const snap = await tx.get(qRef)
    if (!snap.exists()) throw new Error('Question no longer exists')
    const data = snap.data() || {}
    const upvoters = Array.isArray(data.upvoterUids) ? data.upvoterUids.filter(Boolean) : []
    const already = upvoters.includes(uid)
    const nextUpvoters = already ? upvoters.filter((id) => id !== uid) : [...upvoters, uid]
    const nextCount = nextUpvoters.length

    tx.update(qRef, {
      upvoterUids: nextUpvoters,
      upvotesCount: nextCount,
    })

    return { upvoted: !already, upvotesCount: nextCount }
  })
}

/**
 * Admin moderator action to mark a question answered and pin an official response.
 */
export async function moderateTownhallQuestion(
  { townhallId, questionId, answered = true, officialReply = '', pinned = true, actorUid = null },
  customDb = db
) {
  if (!townhallId || !questionId) throw new Error('townhallId and questionId are required')
  await updateDoc(doc(customDb, 'townhalls', townhallId, 'questions', questionId), {
    answered: Boolean(answered),
    pinned: Boolean(pinned),
    officialReply: String(officialReply || '').trim(),
    moderatedBy: actorUid || null,
    answeredAt: answered ? serverTimestamp() : null,
  })
}
