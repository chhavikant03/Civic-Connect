import { describe, it, expect } from 'vitest'
import {
  inferDepartmentFromIssue,
  optimizeRouteOrder,
  clusterPendingIssuesIntoWorkOrders,
} from './workOrderClustering'

describe('workOrderClustering', () => {
  it('infers explicit department or falls back by category', () => {
    expect(inferDepartmentFromIssue({ department: 'Custom Dept', category: 'Water Leakage' })).toBe('Custom Dept')
    expect(inferDepartmentFromIssue({ category: 'Water Leakage' })).toBe('Water Supply & Drainage')
    expect(inferDepartmentFromIssue({ category: 'Unknown' })).toBe('General Municipal Operations')
  })

  it('orders route stops deterministically using nearest-neighbor and keeps missing coords last', () => {
    const stops = [
      { id: 'far', priority: 'Low', latitude: 28.65, longitude: 77.25 },
      { id: 'nocoord', priority: 'Low' },
      { id: 'start', priority: 'Urgent', latitude: 28.61, longitude: 77.20 },
      { id: 'near', priority: 'Low', latitude: 28.612, longitude: 77.202 },
    ]
    const ordered = optimizeRouteOrder(stops)
    expect(ordered.map((s) => s.id)).toEqual(['start', 'near', 'far', 'nocoord'])
    expect(ordered.map((s) => s.order)).toEqual([1, 2, 3, 4])
  })

  it('clusters nearby high-priority pending issues into draft work orders', () => {
    const issues = [
      { id: 'a', status: 'Pending', priority: 'High', category: 'Potholes & Road Damage', wardId: 'W1', latitude: 28.610, longitude: 77.200 },
      { id: 'b', status: 'Reopened', priority: 'Urgent', category: 'Potholes & Road Damage', wardId: 'W1', latitude: 28.612, longitude: 77.201 },
      { id: 'c', status: 'Resolved', priority: 'Urgent', category: 'Potholes & Road Damage', wardId: 'W1', latitude: 28.611, longitude: 77.200 },
      { id: 'd', status: 'Pending', priority: 'Low', category: 'Potholes & Road Damage', wardId: 'W1', latitude: 28.611, longitude: 77.201 },
    ]
    const orders = clusterPendingIssuesIntoWorkOrders(issues, { radiusMeters: 2000, highPriorityOnly: true })
    expect(orders.length).toBeGreaterThanOrEqual(1)
    const ids = orders.flatMap((o) => o.ticketIds)
    expect(ids).toContain('a')
    expect(ids).toContain('b')
    expect(ids).not.toContain('c')
    expect(ids).not.toContain('d')
  })
})
