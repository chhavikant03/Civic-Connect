import { describe, expect, it } from 'vitest'
import { cn } from './cn'

describe('cn Tailwind className merge utility (Issue #973)', () => {
  it('merges conditional classes, arrays, and objects', () => {
    const isActive = true
    const isDisabled = false
    expect(cn('base', isActive && 'active', isDisabled && 'disabled', ['arr-1', { obj: true }])).toBe(
      'base active arr-1 obj'
    )
  })

  it('resolves conflicting Tailwind utilities and variants', () => {
    expect(cn('px-2 py-1', 'px-4')).toBe('py-1 px-4')
    expect(cn('text-sm md:text-base', 'md:text-lg')).toBe('text-sm md:text-lg')
    expect(cn('bg-red-500 hover:bg-red-600', 'hover:bg-blue-600')).toBe(
      'bg-red-500 hover:bg-blue-600'
    )
  })

  it('handles empty, null, undefined, and boolean inputs safely', () => {
    expect(cn('', null, undefined, false, true)).toBe('')
  })
})
