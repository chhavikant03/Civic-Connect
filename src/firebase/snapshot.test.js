import { describe, expect, it } from 'vitest'
import { isUnconfirmedEmpty } from './snapshot'

describe('isUnconfirmedEmpty Firestore snapshot cache-empty detection (Issue #970)', () => {
  it('returns true only when snapshot is empty and fromCache is true', () => {
    expect(isUnconfirmedEmpty({ empty: true, metadata: { fromCache: true } })).toBe(true)
    expect(isUnconfirmedEmpty({ empty: true, metadata: { fromCache: false } })).toBe(false)
    expect(isUnconfirmedEmpty({ empty: false, metadata: { fromCache: true } })).toBe(false)
    expect(isUnconfirmedEmpty({ empty: false, metadata: { fromCache: false } })).toBe(false)
  })

  it('returns false safely for null, undefined, or missing metadata', () => {
    expect(isUnconfirmedEmpty(null)).toBe(false)
    expect(isUnconfirmedEmpty(undefined)).toBe(false)
    expect(isUnconfirmedEmpty({})).toBe(false)
    expect(isUnconfirmedEmpty({ empty: true })).toBe(false)
  })
})
