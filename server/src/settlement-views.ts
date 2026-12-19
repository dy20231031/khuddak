import type { LookupCatalog } from './lookup.ts'
import { mobileDetailRow } from './mobile-export.ts'
import type { ReceiptRecord } from './store.ts'
import {
  classifyReceiptStatus,
  isSettlementEligibleReceipt,
  isSettledReceipt,
  receiptSettlementLabel,
  receiptStatusLabel,
  type ReceiptStatusGroup,
} from './settlement-scope.ts'
import type { CellValue } from './xlsx.ts'

export type ReceiptAggregate = {
  count: number
  totalAmount: number
  expenseAmount: number
  missingTotalCount: number
  missingExpenseCount: number
}

export type ProjectAggregate = ReceiptAggregate & { projectId: string | null; projectName: string }
export type ParticipantAggregate = ReceiptAggregate & {
  employeeNo: string
  employeeNormalized: string
  employeeName: string
  department: string
}
export type StatusGroupAggregate = ReceiptAggregate & { group: ReceiptStatusGroup }

export const UNASSIGNED_PROJECT_NAME = '프로젝트 미지정'

export function emptyReceiptAggregate(): ReceiptAggregate {
  return { count: 0, totalAmount: 0, expenseAmount: 0, missingTotalCount: 0, missingExpenseCount: 0 }
}

export function addReceiptToAggregate(aggregate: ReceiptAggregate, receipt: ReceiptRecord) {
  aggregate.count += 1
  if (receipt.total === null) aggregate.missingTotalCount += 1
  else aggregate.totalAmount += receipt.total
  if (receipt.expenseAmount === null) aggregate.missingExpenseCount += 1
  else aggregate.expenseAmount += receipt.expenseAmount
}

export function projectNameOf(receipt: Pick<ReceiptRecord, 'projectId'>, lookup: LookupCatalog): string {
  if (!receipt.projectId) return UNASSIGNED_PROJECT_NAME
  const listed = lookup.listProjects().find((project) => project.id === receipt.projectId)
  if (listed?.name) return listed.name
  const found = lookup.findProject(receipt.projectId)
  return found?.name ?? receipt.projectId
}

export function receiptHasMissingAmount(receipt: Pick<ReceiptRecord, 'total' | 'expenseAmount'>): boolean {
  return receipt.total === null || receipt.expenseAmount === null
}

/**
 * Minimal participation view for an internal companion. It deliberately omits
 * the payer's raw IDs/accounts/image, external companions, workflow reasons/versions,
 * duplicate internals and any authentication material.
 */
export function participantReceiptView(receipt: ReceiptRecord, lookup: LookupCatalog) {
  return {
    id: receipt.id,
    paidOn: receipt.paidOn,
    merchantName: receipt.merchantName,
    total: receipt.total,
    expenseAmount: receipt.expenseAmount,
    projectId: receipt.projectId,
    projectName: projectNameOf(receipt, lookup),
    participationRole: 'participant' as const,
    settlementEligible: isSettlementEligibleReceipt(receipt),
    settlementLabel: receiptSettlementLabel(receipt),
    workflow: { state: receipt.workflow.state },
    payer: {
      employeeNo: receipt.employeeNo,
      employeeName: receipt.employeeName,
      department: receipt.department,
    },
  }
}

export function buildSummaryExtensions(receipts: ReceiptRecord[], lookup: LookupCatalog) {
  const groupOrder: ReceiptStatusGroup[] = [
    'settled',
    'submitted',
    'returned',
    'duplicate_suspect',
    'duplicate_confirmed',
    'ineligible',
  ]
  const grouped = new Map<ReceiptStatusGroup, ReceiptAggregate>(
    groupOrder.map((group) => [group, emptyReceiptAggregate()]),
  )
  const byProjectMap = new Map<string, ProjectAggregate>()
  const participantsMap = new Map<string, ParticipantAggregate>()
  const eligible = receipts.filter(isSettlementEligibleReceipt)

  for (const receipt of receipts) {
    addReceiptToAggregate(grouped.get(classifyReceiptStatus(receipt))!, receipt)
  }
  for (const receipt of eligible) {
    const projectName = projectNameOf(receipt, lookup)
    const key = receipt.projectId ?? ''
    let project = byProjectMap.get(key)
    if (!project) {
      project = { ...emptyReceiptAggregate(), projectId: receipt.projectId, projectName }
      byProjectMap.set(key, project)
    }
    addReceiptToAggregate(project, receipt)
    for (const companion of receipt.companions) {
      if (companion.type !== 'internal') continue
      let participant = participantsMap.get(companion.normalizedEmployeeNo)
      if (!participant) {
        participant = {
          ...emptyReceiptAggregate(),
          employeeNo: companion.employeeNo,
          employeeNormalized: companion.normalizedEmployeeNo,
          employeeName: companion.name,
          department: companion.department,
        }
        participantsMap.set(companion.normalizedEmployeeNo, participant)
      }
      addReceiptToAggregate(participant, receipt)
    }
  }

  const group = (name: ReceiptStatusGroup) => grouped.get(name)!
  const missing = receipts.filter(receiptHasMissingAmount)
  const missingAggregate = emptyReceiptAggregate()
  for (const receipt of missing) addReceiptToAggregate(missingAggregate, receipt)
  const settled = group('settled')
  return {
    statusCounts: {
      all: receipts.length,
      approved: settled.count,
      submitted: group('submitted').count,
      pending: group('submitted').count,
      returned: group('returned').count,
      duplicateSuspect: group('duplicate_suspect').count,
      duplicateConfirmed: group('duplicate_confirmed').count,
      ineligible: group('ineligible').count,
      settled: settled.count,
      unsettled: receipts.length - settled.count,
      missingAmount: missing.length,
    },
    settlement: {
      receiptCount: settled.count,
      totalAmount: settled.totalAmount,
      expenseAmount: settled.expenseAmount,
      missingTotalCount: settled.missingTotalCount,
      missingExpenseCount: settled.missingExpenseCount,
    },
    byStatus: Object.fromEntries(
      groupOrder.map((name) => [name, { group: name, ...group(name) }]),
    ) as Record<ReceiptStatusGroup, StatusGroupAggregate>,
    byProject: [...byProjectMap.values()].sort((left, right) =>
      left.projectName.localeCompare(right.projectName, 'ko'),
    ),
    participations: [...participantsMap.values()].sort((left, right) =>
      left.employeeNo.localeCompare(right.employeeNo),
    ),
  }
}

function aggregateOf(receipts: ReceiptRecord[]): ReceiptAggregate {
  const aggregate = emptyReceiptAggregate()
  for (const receipt of receipts) addReceiptToAggregate(aggregate, receipt)
  return aggregate
}

export function statusOverviewRows(receipts: ReceiptRecord[]): CellValue[][] {
  const rows: CellValue[][] = [[
    '구분',
    '건수',
    '총액',
    '비용처리 금액',
    '총액 미인식 건수',
    '비용처리 미인식 건수',
  ]]
  const byGroup = (group: ReceiptStatusGroup) =>
    receipts.filter((receipt) => classifyReceiptStatus(receipt) === group)
  const addRow = (label: string, subset: ReceiptRecord[]) => {
    const aggregate = aggregateOf(subset)
    rows.push([
      label,
      aggregate.count,
      aggregate.totalAmount,
      aggregate.expenseAmount,
      aggregate.missingTotalCount,
      aggregate.missingExpenseCount,
    ])
  }
  addRow('전체', receipts)
  addRow('정산(승인)', receipts.filter(isSettledReceipt))
  addRow('대기(제출)', byGroup('submitted'))
  addRow('보완', byGroup('returned'))
  addRow('중복 의심', byGroup('duplicate_suspect'))
  addRow('중복 확정', byGroup('duplicate_confirmed'))
  addRow('정산 제외', byGroup('ineligible'))
  addRow('금액 미확인', receipts.filter(receiptHasMissingAmount))
  return rows
}

const SCOPED_DETAIL_HEADERS = [
  '영수증ID',
  '승인일',
  '가맹점명',
  '총액',
  '비용처리 금액',
  '사번(결제자)',
  '결제자명',
  '부서',
  '프로젝트ID',
  '프로젝트명',
  '내부 참여자',
  '정산구분',
  '상태',
  '워크플로 상태',
  '중복 상태',
  '중복 결정',
  '중복 확인시각',
] as const

function internalParticipants(receipt: ReceiptRecord): string | null {
  const names = receipt.companions
    .filter((companion) => companion.type === 'internal')
    .map((companion) => `${companion.employeeNo} ${companion.name}`.trim())
  return names.length > 0 ? names.join('; ') : null
}

export function scopedDetailRows(receipts: ReceiptRecord[], lookup: LookupCatalog): CellValue[][] {
  return [
    [...SCOPED_DETAIL_HEADERS],
    ...receipts.map((receipt): CellValue[] => [
      receipt.id,
      receipt.paidOn,
      receipt.merchantName,
      receipt.total,
      receipt.expenseAmount,
      receipt.employeeNo,
      receipt.employeeName,
      receipt.department,
      receipt.projectId,
      projectNameOf(receipt, lookup),
      internalParticipants(receipt),
      receiptSettlementLabel(receipt),
      receiptStatusLabel(receipt),
      receipt.workflow.state,
      receipt.duplicateState,
      receipt.duplicateResolution,
      receipt.duplicateResolvedAt,
    ]),
  ]
}

export const SCOPED_MOBILE_DETAIL_HEADERS = [
  '프로젝트명',
  '정산구분',
  '상태',
  '워크플로 상태',
  '중복 상태',
  '중복 결정',
  '중복 확인시각',
] as const

export function scopedMobileDetailRows(receipts: ReceiptRecord[], lookup: LookupCatalog): CellValue[][] {
  return receipts.map((receipt): CellValue[] => [
    ...mobileDetailRow(receipt),
    projectNameOf(receipt, lookup),
    receiptSettlementLabel(receipt),
    receiptStatusLabel(receipt),
    receipt.workflow.state,
    receipt.duplicateState,
    receipt.duplicateResolution,
    receipt.duplicateResolvedAt,
  ])
}
