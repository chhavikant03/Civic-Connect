import {
  average,
  collection,
  count,
  getAggregateFromServer,
  getCountFromServer,
  query,
  where,
} from 'firebase/firestore'
import { db } from './services'
import { DEPARTMENT_WORKLOAD_THRESHOLD, OPEN_TICKET_STATUSES } from '@/utils/departmentWorkload'

// The dashboard's live widgets (recent list, map, SLA badge counts) only ever need
// the newest reports, so their listener is capped to this window instead of the
// whole `issues` collection.
export const DASHBOARD_WINDOW_SIZE = 200

// Same department list the app uses when assigning reports (BulkActionsToolbar / reports filter).
export const WORKLOAD_DEPARTMENTS = ['Roads', 'Sanitation', 'Electricity', 'Water', 'Public Safety']

export const DASHBOARD_REFRESH_INTERVAL_MS = 60_000
export const DASHBOARD_CACHE_TTL_MS = 20_000
export const DASHBOARD_MAX_BACKOFF_MS = 5 * 60_000
const REFRESH_DEBOUNCE_MS = 1_000

let cachedAggregates = null
let cachedAggregatesAt = 0

export function clearDashboardAggregatesCache() {
  cachedAggregates = null
  cachedAggregatesAt = 0
}

const issues = () => collection(db, 'issues')

async function countWhere(...constraints) {
  const snap = await getCountFromServer(query(issues(), ...constraints))
  return snap.data().count
}

/**
 * Whole-collection numbers computed by Firestore itself (count / average aggregations
 * bill roughly one read per 1,000 index entries) instead of downloading every document.
 * All queries use equality / `in` filters or a single-field range, so none needs a
 * composite index.
 */
export async function fetchDashboardAggregates() {
  const [total, pendingOnly, reopened, inProgress, resolved, ratings, ...departmentCounts] =
    await Promise.all([
      getCountFromServer(issues()).then((s) => s.data().count),
      countWhere(where('status', '==', 'Pending')),
      countWhere(where('status', '==', 'Reopened')),
      countWhere(where('status', '==', 'In Progress')),
      countWhere(where('status', '==', 'Resolved')),
      getAggregateFromServer(query(issues(), where('feedback.rating', '>=', 1), where('feedback.rating', '<=', 5)), {
        ratedCount: count(),
        avgRating: average('feedback.rating'),
      }).then((s) => s.data()),
      ...WORKLOAD_DEPARTMENTS.map((department) =>
        countWhere(where('department', '==', department), where('status', 'in', OPEN_TICKET_STATUSES))
      ),
    ])

  const workload = WORKLOAD_DEPARTMENTS.map((department, i) => ({
    department,
    count: departmentCounts[i],
    isOverCapacity: departmentCounts[i] > DEPARTMENT_WORKLOAD_THRESHOLD,
  }))
    .filter(({ count: n }) => n > 0)
    .sort((a, b) => b.count - a.count || a.department.localeCompare(b.department))

  return {
    updatedAt: Date.now(),
    total,
    // Matches the dashboard's existing definition: Reopened tickets count as pending.
    pending: pendingOnly + reopened,
    inProgress,
    resolved,
    ratedCount: ratings.ratedCount,
    avgRating: ratings.ratedCount > 0 ? ratings.avgRating : null,
    workload,
  }
}

/**
 * Loads the aggregates now (serving a fresh short-TTL SWR cache immediately on remounts),
 * then keeps them fresh: every `intervalMs` while the tab is visible, with exponential
 * backoff on transient errors, and whenever the caller invokes refresh() (debounced).
 * Responses that arrive after stop() or that were superseded are discarded.
 */
export function startDashboardAggregates(
  { onData, onError },
  {
    intervalMs = DASHBOARD_REFRESH_INTERVAL_MS,
    cacheTtlMs = DASHBOARD_CACHE_TTL_MS,
    maxBackoffMs = DASHBOARD_MAX_BACKOFF_MS,
    fetcher = fetchDashboardAggregates,
    docRef = typeof document !== 'undefined' ? document : null,
  } = {}
) {
  let stopped = false
  let requestId = 0
  let debounceTimer = null
  let pollTimer = null
  let errorCount = 0

  const isHidden = () => docRef?.visibilityState === 'hidden'

  const scheduleNext = () => {
    clearTimeout(pollTimer)
    if (stopped) return
    const delay =
      errorCount > 0
        ? Math.min(maxBackoffMs, intervalMs * Math.pow(2, errorCount))
        : intervalMs
    pollTimer = setTimeout(() => {
      if (stopped) return
      if (isHidden()) {
        scheduleNext()
        return
      }
      load({ force: true })
    }, delay)
  }

  const load = async ({ force = false } = {}) => {
    const now = Date.now()
    if (
      !force &&
      cacheTtlMs > 0 &&
      cachedAggregates &&
      now - cachedAggregatesAt < cacheTtlMs
    ) {
      if (!stopped) onData(cachedAggregates)
      scheduleNext()
      return
    }

    const id = ++requestId
    scheduleNext()
    try {
      const data = await fetcher()
      if (!stopped && id === requestId) {
        errorCount = 0
        cachedAggregates = data
        cachedAggregatesAt = Date.now()
        onData(data)
      }
    } catch (err) {
      if (!stopped && id === requestId) {
        errorCount += 1
        onError(err)
        scheduleNext()
      }
    }
  }

  const handleVisibilityChange = () => {
    if (stopped || isHidden()) return
    const age = Date.now() - cachedAggregatesAt
    if (!cachedAggregates || age >= cacheTtlMs) {
      load({ force: true })
    }
  }

  if (docRef?.addEventListener) {
    docRef.addEventListener('visibilitychange', handleVisibilityChange)
  }

  load()

  return {
    refresh() {
      if (stopped) return
      clearTimeout(debounceTimer)
      debounceTimer = setTimeout(() => load({ force: true }), REFRESH_DEBOUNCE_MS)
    },
    stop() {
      stopped = true
      clearTimeout(pollTimer)
      clearTimeout(debounceTimer)
      if (docRef?.removeEventListener) {
        docRef.removeEventListener('visibilitychange', handleVisibilityChange)
      }
    },
  }
}
