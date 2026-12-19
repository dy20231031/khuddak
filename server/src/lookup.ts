import { normalizeEmployeeNo } from './normalize.ts'

export type Employee = {
  employeeNo: string
  name: string
  department: string
}

export type Project = {
  id: string
  name: string
  active: boolean
}

export type Account = {
  account: string
  name: string
  subAccounts: Array<{ subAccount: string; name: string }>
}

export interface LookupCatalog {
  confirmedExpenseCategory?(account: string): '판관' | '제조' | null
  readonly source: 'synthetic' | 'erp'
  listEmployees(query?: string): Employee[]
  listProjects(query?: string): Project[]
  listAccounts(): Account[]
  findEmployee(employeeNo: string): Employee | null
  findProject(projectId: string): Project | null
  hasAccount(account: string, subAccount: string): boolean
}

const EMPLOYEES: Employee[] = [
  { employeeNo: '1001', name: '합성직원 하나', department: '합성개발1팀' },
  { employeeNo: 'A-2002', name: '합성직원 둘', department: '합성재무팀' },
  { employeeNo: '2003', name: '합성직원 셋', department: '합성재무팀' },
]

const PROJECTS: Project[] = [
  { id: 'SYN-PRJ-001', name: '합성 프로젝트 알파', active: true },
  { id: 'SYN-PRJ-002', name: '합성 프로젝트 베타', active: true },
]

const ACCOUNTS: Account[] = [
  {
    account: 'SYN-EXP-01',
    name: '합성 소모품비',
    subAccounts: [
      { subAccount: 'SYN-EXP-01-01', name: '합성 사무용품' },
      { subAccount: 'SYN-EXP-01-02', name: '합성 소모품' },
    ],
  },
  {
    account: 'SYN-EXP-02',
    name: '합성 업무추진비',
    subAccounts: [{ subAccount: 'SYN-EXP-02-01', name: '합성 회의 다과' }],
  },
]

function matches(query: string | undefined, ...values: string[]): boolean {
  if (!query || !query.trim()) return true
  const needle = query.trim().toLocaleLowerCase('ko-KR')
  return values.some((value) => value.toLocaleLowerCase('ko-KR').includes(needle))
}

function cloneEmployee(value: Employee): Employee {
  return { ...value }
}

export function createSyntheticLookup(): LookupCatalog {
  return {
    source: 'synthetic',
    listEmployees(query) {
      const normalizedQuery = query ? normalizeEmployeeNo(query) : ''
      return EMPLOYEES.filter(
        (employee) =>
          matches(query, employee.employeeNo, employee.name, employee.department) ||
          (normalizedQuery.length > 0 && normalizeEmployeeNo(employee.employeeNo).includes(normalizedQuery)),
      ).map(cloneEmployee)
    },
    listProjects(query) {
      return PROJECTS.filter((project) => matches(query, project.id, project.name)).map((project) => ({ ...project }))
    },
    listAccounts() {
      return structuredClone(ACCOUNTS)
    },
    findEmployee(employeeNo) {
      const normalized = normalizeEmployeeNo(employeeNo)
      const found = EMPLOYEES.find((employee) => normalizeEmployeeNo(employee.employeeNo) === normalized)
      return found ? cloneEmployee(found) : null
    },
    findProject(projectId) {
      const found = PROJECTS.find((project) => project.id === projectId && project.active)
      return found ? { ...found } : null
    },
    hasAccount(account, subAccount) {
      return ACCOUNTS.some(
        (candidate) =>
          candidate.account === account && candidate.subAccounts.some((sub) => sub.subAccount === subAccount),
      )
    },
  }
}
