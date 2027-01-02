import { describe, expect, it, vi } from 'vitest'

vi.mock('@/firebase/emergencyBroadcasts', () => ({
  DEFAULT_BROADCAST_SEVERITY: 'warning',
}))

import { BROADCAST_SEVERITY_STYLES, getBroadcastSeverityStyle } from './emergencyBroadcastStyles'

describe('emergencyBroadcastStyles severity mapping and fallback (Issue #975)', () => {
  it('returns matching styles for info, warning, critical, and emergency', () => {
    expect(getBroadcastSeverityStyle('info')).toBe(BROADCAST_SEVERITY_STYLES.info)
    expect(getBroadcastSeverityStyle('warning')).toBe(BROADCAST_SEVERITY_STYLES.warning)
    expect(getBroadcastSeverityStyle('critical')).toBe(BROADCAST_SEVERITY_STYLES.critical)
    expect(getBroadcastSeverityStyle('emergency')).toBe(BROADCAST_SEVERITY_STYLES.emergency)
  })

  it('falls back to DEFAULT_BROADCAST_SEVERITY for unknown, null, undefined, or invalid values', () => {
    for (const bad of ['unknown', '', null, undefined, 123, {}]) {
      expect(getBroadcastSeverityStyle(bad)).toBe(BROADCAST_SEVERITY_STYLES.warning)
    }
  })
})
