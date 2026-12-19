import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import type { Companion, ErpVoucherDraft, ReceiptDraft } from './domain.ts'

export type ImageMeta = {
  fileName: string
  originalName: string
  mime: string
  size: number
}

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
  createdAt: string
  updatedAt: string
}

export type StoredImage = ImageMeta & { id: string }

export type ReceiptFilters = {
  month: string | null
  employeeNo: string | null
  department: string | null
}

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
    `)
  }

  createReceipt(id: string, draft: ReceiptDraft, image: ImageMeta | null): ReceiptRecord {
    const now = new Date().toISOString()
    this.insertReceipt(id, draft, image, now)
    return this.getReceipt(id)!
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
      this.insertReceipt(id, draft, image, now)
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

  private insertReceipt(id: string, draft: ReceiptDraft, image: ImageMeta | null, now: string) {
    const statement = this.db.prepare(`
      INSERT INTO receipts (
        id, employee_no, employee_normalized, employee_name, department,
        merchant_name, business_no, business_no_normalized, paid_on, approval_no,
        total, taxable_supply, exempt, vat, expense_amount,
        purpose_account, purpose_sub_account, project_id,
        companions_json, total_companions,
        image_file, image_original_name, image_mime, image_size,
        created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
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
      now,
      now,
    )
  }

  getReceipt(id: string): ReceiptRecord | null {
    const row = this.db.prepare('SELECT * FROM receipts WHERE id = ?').get(id) as DbRow | undefined
    return row ? this.mapReceipt(row) : null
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

  listReceipts(filters: ReceiptFilters): ReceiptRecord[] {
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
    const where = clauses.length ? `WHERE ${clauses.join(' AND ')}` : ''
    const rows = this.db
      .prepare(`SELECT * FROM receipts ${where} ORDER BY paid_on DESC, created_at DESC, id DESC`)
      .all(...values) as DbRow[]
    return rows.map((row) => this.mapReceipt(row))
  }

  updateReceipt(id: string, draft: ReceiptDraft): ReceiptRecord | null {
    const exists = this.db.prepare('SELECT id FROM receipts WHERE id = ?').get(id)
    if (!exists) return null
    const now = new Date().toISOString()
    this.db
      .prepare(
        `UPDATE receipts SET
          employee_no = ?, employee_normalized = ?, employee_name = ?, department = ?,
          merchant_name = ?, business_no = ?, business_no_normalized = ?, paid_on = ?, approval_no = ?,
          total = ?, taxable_supply = ?, exempt = ?, vat = ?, expense_amount = ?,
          purpose_account = ?, purpose_sub_account = ?, project_id = ?,
          companions_json = ?, total_companions = ?, updated_at = ?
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
        now,
        id,
      )
    return this.getReceipt(id)
  }

  deleteReceipt(id: string): { found: boolean; imageFile: string | null } {
    const row = this.db.prepare('SELECT image_file FROM receipts WHERE id = ?').get(id) as DbRow | undefined
    if (!row) return { found: false, imageFile: null }
    this.db.prepare('DELETE FROM receipts WHERE id = ?').run(id)
    return { found: true, imageFile: row.image_file === null ? null : String(row.image_file) }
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

  private mapReceipt(row: DbRow): ReceiptRecord {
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
      createdAt: String(row.created_at),
      updatedAt: String(row.updated_at),
    }
  }
}
