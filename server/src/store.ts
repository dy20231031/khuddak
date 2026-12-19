import { mkdirSync, readFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { ValidationError } from './domain.ts'
import type { Companion, ErpVoucherDraft, ReceiptDraft } from './domain.ts'
import { normalizeEmployeeNo } from './normalize.ts'
import {
  judgeReceiptDuplicate,
  type ReceiptDuplicateCandidate,
  type ReceiptDuplicateJudgment,
  type ReceiptDuplicateState,
} from './settlement-duplicates.ts'

export type ImageMeta = {
  fileName: string
  originalName: string
  mime: string
  size: number
  sha256?: string
}

export type ReceiptDuplicateResolution = 'distinct' | 'duplicate'

export type ReceiptRecord = {
  id: string
  employeeNo: string
  employeeNormalized: string
  employeeName: string
  department: string
  merchantName: string
  businessNo: string
  businessNoNormalized: string
  paidOn: string
  approvalNo: string | null
  total: number | null
  taxableSupply: number | null
  exempt: number | null
  vat: number | null
  expenseAmount: number | null
  purposeAccount: string | null
  purposeSubAccount: string | null
  projectId: string | null
  companions: Companion[]
  totalCompanions: number
  image: {
    originalName: string
    mime: string
    size: number
    url: string
  } | null
  duplicateState: ReceiptDuplicateState
  duplicateOf: string | null
  duplicateResolution: ReceiptDuplicateResolution | null
  duplicateResolvedAt: string | null
  settlementEligible: boolean
  createdAt: string
  updatedAt: string
}

export type StoredImage = ImageMeta & { id: string }

export type ReceiptWorkflow = {
  state: 'submitted' | 'returned' | 'approved'
  reason: string | null
  version: number
  updatedAt: string | null
}
export type StoredReceipt = ReceiptRecord & { workflow: ReceiptWorkflow }
export type Decision =
  | { action: 'return'; reason: string; version: number }
  | { action: 'approve'; version: number }

export type ReceiptFilters = {
  month: string | null
  employeeNo: string | null
  department: string | null
  employeeName?: string | null
  from?: string | null
  to?: string | null
  projectId?: string | null
  participant?: string | null
  member?: string | null
  status?: string | null
}

export const UNASSIGNED_PROJECT_FILTER = '__unassigned__'
export const IMPOSSIBLE_PROJECT_FILTER = '__no_project_match__'

export type ErpVoucher = ErpVoucherDraft

export type IdempotentReceiptResult =
  | { kind: 'created'; receipt: ReceiptRecord }
  | { kind: 'replayed'; receipt: ReceiptRecord }
  | { kind: 'conflict'; receiptId: string }
  | { kind: 'gone'; receiptId: string }

export class DuplicateVoucherError extends Error {
  voucherId: string

  constructor(voucherId: string) {
    super(`이미 등록된 voucherId입니다: ${voucherId}`)
    this.name = 'DuplicateVoucherError'
    this.voucherId = voucherId
  }
}

type DbRow = Record<string, unknown>

// Only the current decision is visible in API records. Earlier reasons remain in SQLite.
const selectReceipt = `SELECT r.*, w.state AS workflow_state, w.reason AS workflow_reason,
    w.version AS workflow_version, w.event_at AS workflow_updated_at
  FROM receipts AS r JOIN receipt_workflow AS w ON w.receipt_id = r.id
  AND w.version = (SELECT max(version) FROM receipt_workflow WHERE receipt_id = r.id)`

export class SqliteStore {
  private db: DatabaseSync
  readonly dataDir: string
  readonly uploadsDir: string

  constructor(dataDir: string) {
    this.dataDir = dataDir
    mkdirSync(dataDir, { recursive: true })
    this.uploadsDir = join(dataDir, 'uploads')
    mkdirSync(this.uploadsDir, { recursive: true })
    this.db = new DatabaseSync(join(dataDir, 'khuddak.sqlite'))
    this.db.exec('PRAGMA foreign_keys = ON; PRAGMA journal_mode = WAL;')
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS receipts (
        id TEXT PRIMARY KEY,
        employee_no TEXT NOT NULL,
        employee_normalized TEXT NOT NULL,
        employee_name TEXT NOT NULL,
        department TEXT NOT NULL,
        merchant_name TEXT NOT NULL,
        business_no TEXT NOT NULL,
        business_no_normalized TEXT NOT NULL,
        paid_on TEXT NOT NULL,
        approval_no TEXT,
        total INTEGER,
        taxable_supply INTEGER,
        exempt INTEGER,
        vat INTEGER,
        expense_amount INTEGER,
        purpose_account TEXT,
        purpose_sub_account TEXT,
        project_id TEXT,
        companions_json TEXT NOT NULL,
        total_companions INTEGER NOT NULL,
        image_file TEXT,
        image_original_name TEXT,
        image_mime TEXT,
        image_size INTEGER,
        image_hash TEXT,
        duplicate_state TEXT NOT NULL DEFAULT 'none',
        duplicate_of TEXT,
        duplicate_resolution TEXT,
        duplicate_resolved_at TEXT,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_receipts_month ON receipts(paid_on);
      CREATE INDEX IF NOT EXISTS idx_receipts_employee ON receipts(employee_normalized, paid_on);
      CREATE INDEX IF NOT EXISTS idx_receipts_department ON receipts(department, paid_on);
      CREATE TABLE IF NOT EXISTS erp_vouchers (
        voucher_id TEXT PRIMARY KEY,
        business_no TEXT NOT NULL,
        business_no_normalized TEXT NOT NULL,
        paid_on TEXT NOT NULL,
        approval_no TEXT NOT NULL,
        total INTEGER,
        taxable_supply INTEGER,
        exempt INTEGER,
        vat INTEGER,
        created_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_erp_key
        ON erp_vouchers(business_no_normalized, paid_on, approval_no);
      CREATE TABLE IF NOT EXISTS receipt_idempotency (
        key TEXT PRIMARY KEY,
        request_hash TEXT NOT NULL,
        receipt_id TEXT NOT NULL,
        created_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS receipt_workflow (
        receipt_id TEXT NOT NULL REFERENCES receipts(id) ON DELETE CASCADE,
        version INTEGER NOT NULL CHECK(version >= 1),
        state TEXT NOT NULL CHECK(state IN ('submitted','returned','approved')),
        reason TEXT,
        event_at TEXT NOT NULL,
        PRIMARY KEY(receipt_id, version),
        CHECK(
          (state = 'returned' AND reason IS NOT NULL AND length(trim(reason)) BETWEEN 1 AND 300)
          OR (state <> 'returned' AND reason IS NULL)
        )
      );
      CREATE TRIGGER IF NOT EXISTS submit_new_receipt AFTER INSERT ON receipts
      BEGIN
        INSERT INTO receipt_workflow(receipt_id,version,state,event_at)
          VALUES(NEW.id,1,'submitted',NEW.created_at);
      END;
      INSERT OR IGNORE INTO receipt_workflow(receipt_id,version,state,event_at)
        SELECT id,1,'submitted',updated_at FROM receipts;
    `)
    this.ensureReceiptColumns()
    this.backfillDuplicateStates()
  }

  private ensureReceiptColumns() {
    const columns = new Set(
      (this.db.prepare('PRAGMA table_info(receipts)').all() as DbRow[]).map((row) => String(row.name)),
    )
    const additions: Array<[string, string]> = [
      ['image_hash', 'TEXT'],
      ['duplicate_state', "TEXT NOT NULL DEFAULT 'none'"],
      ['duplicate_of', 'TEXT'],
      ['duplicate_resolution', 'TEXT'],
      ['duplicate_resolved_at', 'TEXT'],
    ]
    for (const [name, definition] of additions) {
      if (!columns.has(name)) this.db.exec(`ALTER TABLE receipts ADD COLUMN ${name} ${definition}`)
    }
  }

  private receiptImageHash(id: string): string | null {
    const row = this.db.prepare('SELECT image_hash FROM receipts WHERE id = ?').get(id) as DbRow | undefined
    return row && row.image_hash !== null && row.image_hash !== undefined ? String(row.image_hash) : null
  }

  // Existing databases created before duplicate columns existed may already contain duplicates.
  // Re-scan in creation order and exclude later matches as suspects (never delete historical rows).
  private backfillDuplicateStates() {
    const rows = this.db
      .prepare(
        `SELECT id, employee_no, employee_normalized, paid_on, created_at,
                business_no_normalized, approval_no, total, vat, taxable_supply, exempt,
                image_hash, image_file, duplicate_state, duplicate_of,
                duplicate_resolution, duplicate_resolved_at
         FROM receipts ORDER BY created_at ASC, id ASC`,
      )
      .all() as DbRow[]
    if (rows.length === 0) return
    const prior: ReceiptDuplicateCandidate[] = []
    const update = this.db.prepare('UPDATE receipts SET image_hash = ?, duplicate_state = ?, duplicate_of = ? WHERE id = ?')
    this.db.exec('BEGIN IMMEDIATE')
    try {
      for (const row of rows) {
        const id = String(row.id)
        let imageHash = row.image_hash === null || row.image_hash === undefined ? null : String(row.image_hash)
        if (imageHash === null && row.image_file) {
          try {
            imageHash = createHash('sha256').update(readFileSync(join(this.uploadsDir, String(row.image_file)))).digest('hex')
          } catch {
            imageHash = null
          }
        }
        const candidate: ReceiptDuplicateCandidate = {
          id,
          employeeNormalized: String(row.employee_normalized),
          businessNoNormalized: String(row.business_no_normalized),
          paidOn: String(row.paid_on),
          approvalNo: row.approval_no === null ? null : String(row.approval_no),
          total: row.total === null ? null : Number(row.total),
          vat: row.vat === null ? null : Number(row.vat),
          taxableSupply: row.taxable_supply === null ? null : Number(row.taxable_supply),
          exempt: row.exempt === null ? null : Number(row.exempt),
          imageHash,
        }
        const currentState = String(row.duplicate_state ?? 'none')
        const resolution =
          row.duplicate_resolution === 'distinct' || row.duplicate_resolution === 'duplicate'
            ? row.duplicate_resolution
            : null
        let nextState: 'none' | 'suspect'
        let nextDuplicateOf = row.duplicate_of === null || row.duplicate_of === undefined ? null : String(row.duplicate_of)
        if (resolution === 'distinct') {
          // A persisted administrator decision must survive restarts/backfills.
          nextState = 'none'
          nextDuplicateOf = null
        } else if (resolution === 'duplicate') {
          nextState = 'suspect'
        } else if (currentState === 'suspect') {
          nextState = 'suspect'
        } else {
          nextState = 'none'
          const judgment = judgeReceiptDuplicate(candidate, imageHash, prior)
          if (judgment.state !== 'none') {
            nextState = 'suspect'
            nextDuplicateOf = judgment.duplicateOf
          }
        }
        if (imageHash !== (row.image_hash ?? null) || nextState !== currentState || nextDuplicateOf !== (row.duplicate_of ?? null)) {
          update.run(imageHash, nextState, nextDuplicateOf, id)
        }
        prior.push(candidate)
      }
      this.db.exec('COMMIT')
    } catch (error) {
      this.db.exec('ROLLBACK')
      throw error
    }
  }

  private judgeDuplicate(draft: ReceiptDraft, imageHash: string | null, excludeId: string | null): ReceiptDuplicateJudgment {
    const rows = this.db
      .prepare(
        `SELECT id, employee_normalized, business_no_normalized, paid_on, approval_no,
                total, vat, taxable_supply, exempt, image_hash
         FROM receipts WHERE id <> ?`,
      )
      .all(excludeId ?? '') as DbRow[]
    const existing: ReceiptDuplicateCandidate[] = rows.map((row) => ({
      id: String(row.id),
      employeeNormalized: String(row.employee_normalized),
      businessNoNormalized: String(row.business_no_normalized),
      paidOn: String(row.paid_on),
      approvalNo: row.approval_no === null ? null : String(row.approval_no),
      total: row.total === null ? null : Number(row.total),
      vat: row.vat === null ? null : Number(row.vat),
      taxableSupply: row.taxable_supply === null ? null : Number(row.taxable_supply),
      exempt: row.exempt === null ? null : Number(row.exempt),
      imageHash: row.image_hash === null ? null : String(row.image_hash),
    }))
    return judgeReceiptDuplicate(draft, imageHash, existing)
  }

  private rejectStrongDuplicate(judgment: ReceiptDuplicateJudgment): void {
    if (judgment.state !== 'strong') return
    throw new ValidationError(
      409,
      'DUPLICATE_RECEIPT',
      '이미 등록된 영수증과 중복되어 정산할 수 없습니다.',
      { duplicateOf: judgment.duplicateOf, reasons: judgment.reasons },
    )
  }

  createReceipt(id: string, draft: ReceiptDraft, image: ImageMeta | null): ReceiptRecord {
    this.db.exec('BEGIN IMMEDIATE')
    try {
      const now = new Date().toISOString()
      const duplicate = this.judgeDuplicate(draft, image?.sha256 ?? null, null)
      this.rejectStrongDuplicate(duplicate)
      this.insertReceipt(id, draft, image, now, duplicate)
      const receipt = this.getReceipt(id)!
      this.db.exec('COMMIT')
      return receipt
    } catch (error) {
      this.db.exec('ROLLBACK')
      throw error
    }
  }

  createReceiptIdempotent(
    key: string,
    requestHash: string,
    id: string,
    draft: ReceiptDraft,
    image: ImageMeta | null,
  ): IdempotentReceiptResult {
    this.db.exec('BEGIN IMMEDIATE')
    try {
      const existing = this.db
        .prepare('SELECT request_hash, receipt_id FROM receipt_idempotency WHERE key = ?')
        .get(key) as DbRow | undefined
      if (existing) {
        const receiptId = String(existing.receipt_id)
        if (String(existing.request_hash) !== requestHash) {
          this.db.exec('COMMIT')
          return { kind: 'conflict', receiptId }
        }
        const receipt = this.getReceipt(receiptId)
        this.db.exec('COMMIT')
        return receipt ? { kind: 'replayed', receipt } : { kind: 'gone', receiptId }
      }

      const now = new Date().toISOString()
      const duplicate = this.judgeDuplicate(draft, image?.sha256 ?? null, null)
      this.rejectStrongDuplicate(duplicate)
      this.insertReceipt(id, draft, image, now, duplicate)
      this.db
        .prepare(
          'INSERT INTO receipt_idempotency (key, request_hash, receipt_id, created_at) VALUES (?, ?, ?, ?)',
        )
        .run(key, requestHash, id, now)
      const receipt = this.getReceipt(id)!
      this.db.exec('COMMIT')
      return { kind: 'created', receipt }
    } catch (error) {
      this.db.exec('ROLLBACK')
      throw error
    }
  }

  private insertReceipt(
    id: string,
    draft: ReceiptDraft,
    image: ImageMeta | null,
    now: string,
    duplicate: ReceiptDuplicateJudgment = { state: 'none', duplicateOf: null, reasons: [] },
  ) {
    const statement = this.db.prepare(`
      INSERT INTO receipts (
        id, employee_no, employee_normalized, employee_name, department,
        merchant_name, business_no, business_no_normalized, paid_on, approval_no,
        total, taxable_supply, exempt, vat, expense_amount,
        purpose_account, purpose_sub_account, project_id,
        companions_json, total_companions,
        image_file, image_original_name, image_mime, image_size, image_hash,
        duplicate_state, duplicate_of,
        created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `)
    statement.run(
      id,
      draft.employeeNo,
      draft.employeeNormalized,
      draft.employeeName,
      draft.department,
      draft.merchantName,
      draft.businessNo,
      draft.businessNoNormalized,
      draft.paidOn,
      draft.approvalNo,
      draft.total,
      draft.taxableSupply,
      draft.exempt,
      draft.vat,
      draft.expenseAmount,
      draft.purposeAccount,
      draft.purposeSubAccount,
      draft.projectId,
      JSON.stringify(draft.companions),
      draft.totalCompanions,
      image?.fileName ?? null,
      image?.originalName ?? null,
      image?.mime ?? null,
      image?.size ?? null,
      image?.sha256 ?? null,
      duplicate.state === 'suspect' ? 'suspect' : 'none',
      duplicate.state === 'suspect' ? duplicate.duplicateOf : null,
      now,
      now,
    )
  }

  getReceipt(id: string): StoredReceipt | null {
    const row = this.db.prepare(selectReceipt + ' WHERE r.id = ?').get(id) as DbRow | undefined
    return row ? this.mapReceipt(row) : null
  }

  listReceiptWorkflow(id: string): ReceiptWorkflow[] {
    const rows = this.db
      .prepare('SELECT state, reason, version, event_at FROM receipt_workflow WHERE receipt_id = ? ORDER BY version ASC')
      .all(id) as DbRow[]
    return rows.map((row) => ({
      state: row.state as ReceiptWorkflow['state'],
      reason: row.reason === null ? null : String(row.reason),
      version: Number(row.version),
      updatedAt: String(row.event_at),
    }))
  }

  getReceiptImage(id: string): StoredImage | null {
    const row = this.db
      .prepare(
        'SELECT id, image_file, image_original_name, image_mime, image_size FROM receipts WHERE id = ? AND image_file IS NOT NULL',
      )
      .get(id) as DbRow | undefined
    if (!row) return null
    return {
      id: String(row.id),
      fileName: String(row.image_file),
      originalName: String(row.image_original_name),
      mime: String(row.image_mime),
      size: Number(row.image_size),
    }
  }

  listReceipts(filters: ReceiptFilters): StoredReceipt[] {
    const clauses: string[] = []
    const values: Array<string> = []
    if (filters.month) {
      clauses.push("substr(paid_on, 1, 7) = ?")
      values.push(filters.month)
    }
    if (filters.employeeNo) {
      clauses.push('employee_normalized = ?')
      values.push(filters.employeeNo)
    }
    if (filters.department) {
      clauses.push('department = ?')
      values.push(filters.department)
    }
    if (filters.from) {
      clauses.push('paid_on >= ?')
      values.push(filters.from)
    }
    if (filters.to) {
      clauses.push('paid_on <= ?')
      values.push(filters.to)
    }
    if (filters.projectId === UNASSIGNED_PROJECT_FILTER) {
      clauses.push('project_id IS NULL')
    } else if (filters.projectId === IMPOSSIBLE_PROJECT_FILTER) {
      clauses.push('1 = 0')
    } else if (filters.projectId) {
      clauses.push('project_id = ?')
      values.push(filters.projectId)
    }
    const where = clauses.length ? `WHERE ${clauses.join(' AND ')}` : ''
    const rows = this.db
      .prepare(`${selectReceipt} ${where} ORDER BY paid_on DESC, created_at DESC, id DESC`)
      .all(...values) as DbRow[]
    let receipts = rows.map((row) => this.mapReceipt(row))
    if (filters.employeeName) {
      const needle = filters.employeeName.trim().toLocaleLowerCase('ko-KR')
      receipts = receipts.filter((receipt) => receipt.employeeName.toLocaleLowerCase('ko-KR').includes(needle))
    }
    if (filters.participant) {
      const wanted = normalizeEmployeeNo(filters.participant)
      receipts = receipts.filter((receipt) =>
        receipt.companions.some(
          (companion) => companion.type === 'internal' && companion.normalizedEmployeeNo === wanted,
        ),
      )
    }
    if (filters.member) {
      const wanted = normalizeEmployeeNo(filters.member)
      receipts = receipts.filter(
        (receipt) =>
          receipt.employeeNormalized === wanted ||
          receipt.companions.some(
            (companion) => companion.type === 'internal' && companion.normalizedEmployeeNo === wanted,
          ),
      )
    }
    return receipts
  }

  // Re-read the version after obtaining the write lock. No request body read occurs inside the transaction.
  private change<T>(
    id: string,
    version: number | undefined,
    owner: string | null,
    apply: (current: StoredReceipt) => T,
  ): T | null {
    this.db.exec('BEGIN IMMEDIATE')
    try {
      const current = this.getReceipt(id)
      let result: T | null = null
      if (current && (owner === null || owner === current.employeeNormalized)) {
        if (version !== undefined && current.workflow.version !== version) {
          throw new ValidationError(409, 'STALE_RECEIPT', '다른 화면에서 내역이 변경됐습니다. 다시 조회해 주세요.')
        }
        result = apply(current)
      }
      this.db.exec('COMMIT')
      return result
    } catch (error) {
      this.db.exec('ROLLBACK')
      throw error
    }
  }

  private recordEvent(current: StoredReceipt, state: ReceiptWorkflow['state'], reason: string | null, now: string) {
    this.db.prepare('INSERT INTO receipt_workflow(receipt_id,version,state,reason,event_at) VALUES(?,?,?,?,?)')
      .run(current.id, current.workflow.version + 1, state, reason, now)
    return this.getReceipt(current.id)!
  }

  decideReceipt(id: string, decision: Decision): StoredReceipt | null {
    return this.change(id, decision.version, null, (current) => {
      const state = current.workflow.state
      if (state === 'returned' || (state === 'approved' && decision.action !== 'return')) {
        throw new ValidationError(409, 'DECISION_CONFLICT', state === 'returned'
          ? '사원이 보완한 뒤 다시 제출해야 합니다.' : '이미 승인한 영수증입니다.')
      }
      const now = new Date().toISOString()
      return decision.action === 'return'
        ? this.recordEvent(current, 'returned', decision.reason, now)
        : this.recordEvent(current, 'approved', null, now)
    })
  }

  updateReceipt(id: string, draft: ReceiptDraft, version?: number, owner: string | null = null): StoredReceipt | null {
    return this.change(id, version, owner, (current) => {
      assertEditable(current)
      const now = new Date().toISOString()
      const duplicate = this.judgeDuplicate(draft, this.receiptImageHash(id), id)
      this.rejectStrongDuplicate(duplicate)
      this.replaceReceipt(id, draft, now, duplicate)
      return this.recordEvent(current, 'submitted', null, now)
    })
  }

  private replaceReceipt(id: string, draft: ReceiptDraft, now: string, duplicate: ReceiptDuplicateJudgment) {
    this.db
      .prepare(
        `UPDATE receipts SET
          employee_no = ?, employee_normalized = ?, employee_name = ?, department = ?,
          merchant_name = ?, business_no = ?, business_no_normalized = ?, paid_on = ?, approval_no = ?,
          total = ?, taxable_supply = ?, exempt = ?, vat = ?, expense_amount = ?,
          purpose_account = ?, purpose_sub_account = ?, project_id = ?,
          companions_json = ?, total_companions = ?, duplicate_state = ?, duplicate_of = ?,
          duplicate_resolution = NULL, duplicate_resolved_at = NULL, updated_at = ?
         WHERE id = ?`,
      )
      .run(
        draft.employeeNo,
        draft.employeeNormalized,
        draft.employeeName,
        draft.department,
        draft.merchantName,
        draft.businessNo,
        draft.businessNoNormalized,
        draft.paidOn,
        draft.approvalNo,
        draft.total,
        draft.taxableSupply,
        draft.exempt,
        draft.vat,
        draft.expenseAmount,
        draft.purposeAccount,
        draft.purposeSubAccount,
        draft.projectId,
        JSON.stringify(draft.companions),
        draft.totalCompanions,
        duplicate.state === 'suspect' ? 'suspect' : 'none',
        duplicate.state === 'suspect' ? duplicate.duplicateOf : null,
        now,
        id,
      )
  }

  deleteReceipt(id: string, version?: number, owner: string | null = null): { found: boolean; imageFile: string | null } {
    return this.change(id, version, owner, (current) => {
      assertEditable(current)
      const imageFile = this.getReceiptImage(id)?.fileName ?? null
      this.db.prepare('DELETE FROM receipts WHERE id = ?').run(id)
      this.db.prepare("UPDATE receipts SET duplicate_of = NULL WHERE duplicate_of = ?").run(id)
      return { found: true, imageFile }
    }) ?? { found: false, imageFile: null }
  }

  /**
   * Administrator decision for a suspect duplicate:
   * - 'distinct': explicit confirmation that this is a separate transaction -> eligible for settlement again.
   * - 'duplicate': confirmed duplicate -> stays excluded (the caller may delete it explicitly).
   * The current workflow version is checked under the write lock. A row that is a strong duplicate
   * of another existing receipt cannot be released as 'distinct'.
   */
  resolveDuplicateSuspect(
    id: string,
    resolution: ReceiptDuplicateResolution,
    version?: number,
  ): StoredReceipt | null {
    if (resolution !== 'distinct' && resolution !== 'duplicate') {
      throw new ValidationError(422, 'INVALID_DUPLICATE_RESOLUTION', '중복 처리 방식이 올바르지 않습니다.')
    }
    if (version !== undefined && (typeof version !== 'number' || !Number.isSafeInteger(version) || version < 1)) {
      throw new ValidationError(422, 'INVALID_RECEIPT_VERSION', '검토 중인 영수증의 버전이 필요합니다.')
    }
    this.db.exec('BEGIN IMMEDIATE')
    try {
      const current = this.getReceipt(id)
      if (!current) {
        this.db.exec('COMMIT')
        return null
      }
      if (version !== undefined && current.workflow.version !== version) {
        throw new ValidationError(409, 'STALE_RECEIPT', '다른 화면에서 내역이 변경됐습니다. 다시 조회해 주세요.')
      }
      if (current.duplicateState !== 'suspect') {
        throw new ValidationError(409, 'NOT_DUPLICATE_SUSPECT', '중복 의심 상태인 영수증만 확인할 수 있습니다.')
      }
      if (current.duplicateResolution !== null) {
        throw new ValidationError(409, 'DUPLICATE_ALREADY_RESOLVED', '이미 중복 여부를 확인한 영수증입니다.')
      }
      const now = new Date().toISOString()
      if (resolution === 'distinct') {
        const judgment = this.judgeDuplicate(current, this.receiptImageHash(id), id)
        this.rejectStrongDuplicate(judgment)
        this.db
          .prepare(
            `UPDATE receipts SET duplicate_state = 'none', duplicate_of = NULL,
              duplicate_resolution = 'distinct', duplicate_resolved_at = ?, updated_at = ? WHERE id = ?`,
          )
          .run(now, now, id)
      } else {
        this.db
          .prepare(
            `UPDATE receipts SET duplicate_state = 'suspect',
              duplicate_resolution = 'duplicate', duplicate_resolved_at = ?, updated_at = ? WHERE id = ?`,
          )
          .run(now, now, id)
      }
      const updated = this.getReceipt(id)
      this.db.exec('COMMIT')
      return updated
    } catch (error) {
      this.db.exec('ROLLBACK')
      throw error
    }
  }

  importErp(rows: ErpVoucherDraft[]): number {
    const exists = this.db.prepare('SELECT voucher_id FROM erp_vouchers WHERE voucher_id = ?')
    const insert = this.db.prepare(`
      INSERT INTO erp_vouchers (
        voucher_id, business_no, business_no_normalized, paid_on, approval_no,
        total, taxable_supply, exempt, vat, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `)
    const now = new Date().toISOString()
    this.db.exec('BEGIN IMMEDIATE')
    try {
      for (const row of rows) {
        if (exists.get(row.voucherId)) throw new DuplicateVoucherError(row.voucherId)
        insert.run(
          row.voucherId,
          row.businessNo,
          row.businessNoNormalized,
          row.paidOn,
          row.approvalNo,
          row.total,
          row.taxableSupply,
          row.exempt,
          row.vat,
          now,
        )
      }
      this.db.exec('COMMIT')
      return rows.length
    } catch (error) {
      this.db.exec('ROLLBACK')
      throw error
    }
  }

  findErpCandidates(businessNoNormalized: string, paidOn: string, approvalNo: string): ErpVoucher[] {
    const rows = this.db
      .prepare(
        `SELECT voucher_id, business_no, business_no_normalized, paid_on, approval_no,
                total, taxable_supply, exempt, vat
         FROM erp_vouchers
         WHERE business_no_normalized = ? AND paid_on = ? AND approval_no = ?
         ORDER BY voucher_id ASC`,
      )
      .all(businessNoNormalized, paidOn, approvalNo) as DbRow[]
    return rows.map((row) => ({
      voucherId: String(row.voucher_id),
      businessNo: String(row.business_no),
      businessNoNormalized: String(row.business_no_normalized),
      paidOn: String(row.paid_on),
      approvalNo: String(row.approval_no),
      total: row.total === null ? null : Number(row.total),
      taxableSupply: row.taxable_supply === null ? null : Number(row.taxable_supply),
      exempt: row.exempt === null ? null : Number(row.exempt),
      vat: row.vat === null ? null : Number(row.vat),
    }))
  }

  close() {
    this.db.close()
  }

  private mapReceipt(row: DbRow): StoredReceipt {
    const id = String(row.id)
    return {
      id,
      employeeNo: String(row.employee_no),
      employeeNormalized: String(row.employee_normalized),
      employeeName: String(row.employee_name),
      department: String(row.department),
      merchantName: String(row.merchant_name),
      businessNo: String(row.business_no),
      businessNoNormalized: String(row.business_no_normalized),
      paidOn: String(row.paid_on),
      approvalNo: row.approval_no === null ? null : String(row.approval_no),
      total: row.total === null ? null : Number(row.total),
      taxableSupply: row.taxable_supply === null ? null : Number(row.taxable_supply),
      exempt: row.exempt === null ? null : Number(row.exempt),
      vat: row.vat === null ? null : Number(row.vat),
      expenseAmount: row.expense_amount === null ? null : Number(row.expense_amount),
      purposeAccount: row.purpose_account === null ? null : String(row.purpose_account),
      purposeSubAccount: row.purpose_sub_account === null ? null : String(row.purpose_sub_account),
      projectId: row.project_id === null ? null : String(row.project_id),
      companions: JSON.parse(String(row.companions_json)) as Companion[],
      totalCompanions: Number(row.total_companions),
      image:
        row.image_file === null
          ? null
          : {
              originalName: String(row.image_original_name),
              mime: String(row.image_mime),
              size: Number(row.image_size),
              url: `/api/receipts/${id}/image`,
            },
      duplicateState: row.duplicate_state === 'suspect' ? 'suspect' : 'none',
      duplicateOf: row.duplicate_of === null || row.duplicate_of === undefined ? null : String(row.duplicate_of),
      duplicateResolution:
        row.duplicate_resolution === 'distinct' || row.duplicate_resolution === 'duplicate'
          ? row.duplicate_resolution
          : null,
      duplicateResolvedAt:
        row.duplicate_resolved_at === null || row.duplicate_resolved_at === undefined
          ? null
          : String(row.duplicate_resolved_at),
      settlementEligible: row.duplicate_state !== 'suspect' && row.duplicate_resolution !== 'duplicate',
      createdAt: String(row.created_at),
      updatedAt: String(row.updated_at),
      workflow: {
        state: row.workflow_state as ReceiptWorkflow['state'],
        reason: row.workflow_reason === null ? null : String(row.workflow_reason),
        version: Number(row.workflow_version),
        updatedAt: String(row.workflow_updated_at),
      },
    }
  }
}

function assertEditable(receipt: StoredReceipt) {
  if (receipt.workflow.state === 'approved') {
    throw new ValidationError(409, 'RECEIPT_APPROVED', '승인된 영수증입니다. 관리자에게 보완 요청을 문의하세요.')
  }
}
