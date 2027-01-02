import { describe, it, expect } from 'vitest'
import {
  createApprovalWorkflow,
  decideApprovalStage,
} from './administrativeApprovals'

const stages = [
  { name: 'Department Review', approverUid: 'admin-1', approverRole: 'admin' },
  { name: 'Final Review', approverUid: 'head-1', approverRole: 'department_head' },
]

describe('Administrative approval workflow', () => {
  it('creates sequential approval stages', () => {
    const workflow = createApprovalWorkflow({
      operationId: 'operation-1',
      requestedBy: 'citizen-1',
      stages,
    })

    expect(workflow.status).toBe('Pending')
    expect(workflow.currentStage).toBe(0)
    expect(workflow.stages).toHaveLength(2)
  })

  it('allows the authorized approver to approve stages in order', () => {
    const workflow = createApprovalWorkflow({
      operationId: 'operation-1',
      requestedBy: 'citizen-1',
      stages,
    })

    const first = decideApprovalStage(workflow, {
      actorUid: 'admin-1',
      actorRole: 'admin',
      decision: 'Approved',
      expectedVersion: 0,
    })

    expect(first.currentStage).toBe(1)
    expect(first.status).toBe('Pending')

    const second = decideApprovalStage(first, {
      actorUid: 'head-1',
      actorRole: 'department_head',
      decision: 'Approved',
      expectedVersion: 1,
    })

    expect(second.status).toBe('Approved')
    expect(second.history).toHaveLength(2)
  })

  it('rejects unauthorized approvers', () => {
    const workflow = createApprovalWorkflow({
      operationId: 'operation-1',
      requestedBy: 'citizen-1',
      stages,
    })

    expect(() =>
      decideApprovalStage(workflow, {
        actorUid: 'random-user',
        actorRole: 'admin',
        decision: 'Approved',
        expectedVersion: 0,
      })
    ).toThrow('Unauthorized approver')
  })

  it('prevents self-approval', () => {
    const workflow = createApprovalWorkflow({
      operationId: 'operation-1',
      requestedBy: 'admin-1',
      stages,
    })

    expect(() =>
      decideApprovalStage(workflow, {
        actorUid: 'admin-1',
        actorRole: 'admin',
        decision: 'Approved',
        expectedVersion: 0,
      })
    ).toThrow('Self-approval is not permitted')
  })

  it('supports explicitly authorized delegation', () => {
    const workflow = createApprovalWorkflow({
      operationId: 'operation-1',
      requestedBy: 'citizen-1',
      stages: [{
        name: 'Department Review',
        approverUid: 'admin-1',
        approverRole: 'admin',
        delegation: {
          delegateUid: 'admin-2',
          delegateRole: 'admin',
          authorizedBy: 'admin-1',
        },
      }],
    })

    const result = decideApprovalStage(workflow, {
      actorUid: 'admin-2',
      actorRole: 'admin',
      decision: 'Approved',
      expectedVersion: 0,
    })

    expect(result.status).toBe('Approved')
    expect(result.history[0].actorUid).toBe('admin-2')
  })

  it('blocks later approvals after rejection', () => {
    const workflow = createApprovalWorkflow({
      operationId: 'operation-1',
      requestedBy: 'citizen-1',
      stages,
    })

    const rejected = decideApprovalStage(workflow, {
      actorUid: 'admin-1',
      actorRole: 'admin',
      decision: 'Rejected',
      expectedVersion: 0,
    })

    expect(rejected.status).toBe('Rejected')

    expect(() =>
      decideApprovalStage(rejected, {
        actorUid: 'head-1',
        actorRole: 'department_head',
        decision: 'Approved',
        expectedVersion: 1,
      })
    ).toThrow('Approval workflow is not pending')
  })

  it('rejects stale concurrent approval requests', () => {
    const workflow = createApprovalWorkflow({
      operationId: 'operation-1',
      requestedBy: 'citizen-1',
      stages,
    })

    const approved = decideApprovalStage(workflow, {
      actorUid: 'admin-1',
      actorRole: 'admin',
      decision: 'Approved',
      expectedVersion: 0,
    })

    expect(() =>
      decideApprovalStage(approved, {
        actorUid: 'head-1',
        actorRole: 'department_head',
        decision: 'Approved',
        expectedVersion: 0,
      })
    ).toThrow('Approval workflow changed. Refresh and retry.')
  })
})
