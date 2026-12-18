import React from 'react'
import { describe, it, expect, vi, afterEach } from 'vitest'
import { render, screen, fireEvent, cleanup } from '@testing-library/react'
import { ThinkingEffortPicker } from './ThinkingEffortPicker'
import { getModelMaxTokens, resolveThinkingConfig } from '../llm'

afterEach(() => cleanup())

describe('ThinkingEffortPicker & llm thinking effort config', () => {
  it('renders current effort and allows selecting Low / Medium / High / Extra High', () => {
    const onChange = vi.fn()
    render(<ThinkingEffortPicker value="high" onChange={onChange} />)

    const trigger = screen.getByRole('button', { name: /thinking effort: high/i })
    expect(trigger).toBeTruthy()
    expect(trigger.closest('.thinking-effort-picker')).toBeTruthy()
    fireEvent.click(trigger)

    const listbox = screen.getByRole('listbox', { name: /thinking effort/i })
    expect(listbox).toBeTruthy()

    const extraHigh = screen.getByRole('option', { name: /extra high/i })
    fireEvent.click(extraHigh)
    expect(onChange).toHaveBeenCalledWith('extra_high')
  })

  it('closes on Escape key', () => {
    render(<ThinkingEffortPicker value="medium" onChange={() => {}} />)
    const trigger = screen.getByRole('button', { name: /thinking effort/i })
    fireEvent.click(trigger)
    const listbox = screen.getByRole('listbox')
    fireEvent.keyDown(listbox, { key: 'Escape' })
    expect(screen.queryByRole('listbox')).toBeNull()
  })

  it('raises Nemotron Super max tokens to 32768 and resolves thinking budgets', () => {
    expect(getModelMaxTokens('nvidia/nemotron-3.5-super-vl-120b-a12b')).toBe(32768)
    expect(resolveThinkingConfig('low', 'nvidia/nemotron-3.5-super-vl-120b-a12b')?.maxTokens).toBe(8192)
    expect(resolveThinkingConfig('extra_high', 'nvidia/nemotron-3.5-super-vl-120b-a12b')?.maxTokens).toBe(32768)
    expect(resolveThinkingConfig('extra_high', 'claude-3-7-sonnet')?.anthropicBudget).toBe(16384)
  })
})
