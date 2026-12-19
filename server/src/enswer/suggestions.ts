import type { EnswerRole, EnswerScope } from './types.ts'

export const ENSWER_SUGGESTIONS: Readonly<Record<EnswerRole, readonly string[]>> = {
  employee: [
    '이번 달 내 총 사용 금액은?',
    '아직 처리되지 않은 영수증은?',
    '프로젝트별로 얼마를 사용했어?',
    '지난달과 비교하면 얼마나 사용했어?',
  ],
  admin: [
    '이번 달 전체 사용 금액은?',
    '프로젝트별 지출 합계를 보여줘.',
    '지출이 가장 많은 프로젝트는?',
    '사원별 사용 금액을 보여줘.',
    '처리가 필요한 영수증은 몇 건이야?',
  ],
}

export function enswerSuggestions(scope: EnswerScope, _now?: Date): string[] {
  const role: EnswerRole = scope && scope.role === 'admin' ? 'admin' : 'employee'
  return [...ENSWER_SUGGESTIONS[role]]
}
