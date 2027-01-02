export const APPROVAL_STATUSES = {
  PENDING: 'Pending',
  APPROVED: 'Approved',
  REJECTED: 'Rejected',
}

export function createApprovalWorkflow({
  operationId,
  requestedBy,
  stages = [],
  now = Date.now(),
}) {
  if (!operationId || !requestedBy) {
    throw new Error('Operation ID and requester are required')
  }

  if (!Array.isArray(stages) || stages.length === 0) {
    throw new Error('At least one approval stage is required')
  }

  const normalizedStages = stages.map((stage, index) => {
    if (!stage.name || !stage.approverUid || !stage.approverRole) {
      throw new Error(`Invalid approval stage: ${index + 1}`)
    }

    if (
      stage.delegation &&
      (!stage.delegation.delegateUid ||
        stage.delegation.authorizedBy !== stage.approverUid)
    ) {
      throw new Error('Delegation must be explicitly authorized by the approver')
    }

    return {
      ...stage,
      status: 'Pending',
      delegation: stage.delegation || null,
    }
  })

  return {
    operationId,
    requestedBy,
    stages: normalizedStages,
    currentStage: 0,
    status: APPROVAL_STATUSES.PENDING,
    version: 0,
    history: [],
    createdAt: now,
  }
}

export function decideApprovalStage(
  workflow,
  {
    actorUid,
    actorRole,
    decision,
    comment = '',
    expectedVersion,
    now = Date.now(),
  }
) {
  if (!workflow || workflow.status !== APPROVAL_STATUSES.PENDING) {
    throw new Error('Approval workflow is not pending')
  }

  if (expectedVersion !== workflow.version) {
    throw new Error('Approval workflow changed. Refresh and retry.')
  }

  if (!actorUid || !['Approved', 'Rejected'].includes(decision)) {
    throw new Error('Invalid approver or decision')
  }

  const stage = workflow.stages[workflow.currentStage]

  if (!stage) throw new Error('No pending approval stage')

  const directApprover = actorUid === stage.approverUid
  const delegatedApprover =
    stage.delegation?.delegateUid === actorUid &&
    stage.delegation?.authorizedBy === stage.approverUid

  if (!directApprover && !delegatedApprover) {
    throw new Error('Unauthorized approver')
  }

  const requiredRole = delegatedApprover
    ? stage.delegation.delegateRole
    : stage.approverRole

  if (requiredRole && actorRole !== requiredRole) {
    throw new Error('Approver role does not have permission')
  }

  if (actorUid === workflow.requestedBy && !stage.allowSelfApproval) {
    throw new Error('Self-approval is not permitted')
  }

  const updatedStages = workflow.stages.map((item, index) =>
    index === workflow.currentStage
      ? { ...item, status: decision }
      : item
  )

  const historyEntry = {
    stage: workflow.currentStage,
    actorUid,
    decision,
    comment: String(comment).trim(),
    timestamp: now,
  }

  const rejected = decision === 'Rejected'
  const finalStage = workflow.currentStage === workflow.stages.length - 1

  return {
    ...workflow,
    stages: updatedStages,
    currentStage:
      decision === 'Approved' && !finalStage
        ? workflow.currentStage + 1
        : workflow.currentStage,
    status: rejected
      ? APPROVAL_STATUSES.REJECTED
      : finalStage
        ? APPROVAL_STATUSES.APPROVED
        : APPROVAL_STATUSES.PENDING,
    version: workflow.version + 1,
    history: [...workflow.history, historyEntry],
    updatedAt: now,
  }
}
