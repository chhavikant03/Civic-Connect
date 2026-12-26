import { describe, it, expect } from 'vitest'
import {
  CANONICAL_DEPARTMENTS,
  CANONICAL_CATEGORY_TO_DEPARTMENT,
  normalizeDepartmentName,
  resolveDepartmentForCategory,
  getDepartmentAliases,
} from './departmentTaxonomy'

describe('departmentTaxonomy canonical mapping (#634)', () => {
  it('normalizes legacy aliases from wardRouting, workOrderClustering, and imageTriage', () => {
    expect(normalizeDepartmentName('Public Works Department')).toBe('Roads')
    expect(normalizeDepartmentName('Roads & Infrastructure')).toBe('Roads')
    expect(normalizeDepartmentName('Roads')).toBe('Roads')
    expect(normalizeDepartmentName('Waste Management & Sanitation')).toBe('Sanitation')
    expect(normalizeDepartmentName('Sanitation & Waste Management')).toBe('Sanitation')
    expect(normalizeDepartmentName('Water Works & Sewerage Board')).toBe('Water')
    expect(normalizeDepartmentName('Water Supply & Drainage')).toBe('Water')
    expect(normalizeDepartmentName('Electrical & Power Infrastructure')).toBe('Electricity')
    expect(normalizeDepartmentName('Street Lighting & Electrical')).toBe('Electricity')
    expect(normalizeDepartmentName('Central Municipal Administration')).toBe('General Municipal Operations')
  })

  it('resolves every known category to a member of CANONICAL_DEPARTMENTS', () => {
    for (const [category, dept] of Object.entries(CANONICAL_CATEGORY_TO_DEPARTMENT)) {
      expect(CANONICAL_DEPARTMENTS).toContain(dept)
      expect(resolveDepartmentForCategory(category)).toBe(dept)
    }
  })

  it('returns fallback for blank or non-string inputs and preserves unknown custom names', () => {
    expect(normalizeDepartmentName('')).toBe('General Municipal Operations')
    expect(normalizeDepartmentName(null)).toBe('General Municipal Operations')
    expect(normalizeDepartmentName('Heritage Conservation')).toBe('Heritage Conservation')
    expect(resolveDepartmentForCategory(undefined)).toBe('General Municipal Operations')
  })

  it('exposes aliases for historical query matching', () => {
    const roadAliases = getDepartmentAliases('Roads')
    expect(roadAliases).toContain('Roads')
    expect(roadAliases).toContain('public works department')
    expect(roadAliases).toContain('roads & infrastructure')
  })
})
