import { describe, expect, it } from 'vitest'
import { takeAgentTasksWithinBudget } from './spawnAgents'

describe('spawn_agents delegation budget', () => {
  it('limits a batch and decrements the shared turn budget', () => {
    const budget = { remaining: 2, max: 2 }
    const tasks = [{ task: 'a' }, { task: 'b' }, { task: 'c' }]
    const bounded = takeAgentTasksWithinBudget(tasks, budget)
    expect(bounded.tasks).toEqual(tasks.slice(0, 2))
    expect(bounded.budgetLimited).toBe(true)
    expect(budget.remaining).toBe(0)
  })

  it('rejects a later delegation request when the shared budget is exhausted', () => {
    const bounded = takeAgentTasksWithinBudget([{ task: 'a' }], { remaining: 0, max: 2 })
    expect(bounded.error).toMatch(/budget is exhausted/)
    expect(bounded.tasks).toEqual([])
  })

  it('leaves ordinary non-orchestrated delegation unchanged without a shared budget', () => {
    const tasks = Array.from({ length: 12 }, (_, i) => ({ task: String(i) }))
    expect(takeAgentTasksWithinBudget(tasks, null)).toEqual({ tasks, budgetLimited: false })
  })
})
