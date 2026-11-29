/**
 * fix-gl phase 2: bank, card / Fawran clearing and cash reconciliation.
 *
 * Statement lines (imported CSV / Excel or entered by hand; amount signed, + money in) belong to an
 * account (and a location for cash). They are matched to POSTED journal lines of the same account
 * (one-to-one, one-to-many or many-to-one: a match holds statement lines and ledger lines with
 * equal totals). A reconciliation is a statement to a date: with L the ledger balance at the date,
 * S the statement closing balance, UL the ledger lines not cleared (not matched, or matched to
 * something after the date) and US the statement lines not cleared, both from the account's
 * reconciliation start, the difference is S + UL − US − L; it must be zero (and every statement line
 * up to the date matched) to finalise. Finalising stores a snapshot and locks the lines and matches
 * it covers; only the top admin reopens the latest one. Lines before the first reconciliation's
 * start date are taken as reconciled (its opening balance is the statement's opening balance).
 *
 * Unmatched statement items (bank charges, card / Fawran payouts into the bank, interest, other)
 * become journals prepared from the screen through the normal maker-checker approval; once posted,
 * the journal's line is matched to its statement line automatically.
 *
 * Cash count (kind CASH_COUNT): counted cash at a location against the cash account at the date;
 * a difference is a journal to cash over / short, through the same approval.
 */
import * as XLSX from "xlsx";
import { prisma } from "../prisma.js";
import { fail } from "../bizError.js";
import { fmt, toDirhams } from "../money.js";
import { writeAudit } from "../auditLog.js";
import { qatarDayKey, qatarDayStart } from "../qatarTime.js";
import { ensureChart } from "./chart.js";
import { createDraft, deleteDraft, journalDate } from "./manual.js";

const DAY = 86400000;
const TX = { maxWait: 20000, timeout: 60000 };
export const MONEY_KEYS = ["BANK", "CASH", "CARD_CLEARING", "FAWRAN_CLEARING"];

const dayEnd = (date) => new Date(qatarDayStart(qatarDayKey(date)).getTime() + DAY);
const dayStart = (date) => qatarDayStart(qatarDayKey(date));

function staleCheck(row, version) {
  if (version == null || version === "") throw fail(428, "VERSION_REQUIRED", "أعد تحميل الصفحة وحاول مرة أخرى (رقم النسخة مطلوب)", "Reload and try again (the record version is required)");
  if (Number(version) !== row.version) throw fail(409, "STALE_EDIT", "تم تعديل هذا السجل من قِبل شخص آخر. أعد التحميل وحاول مرة أخرى.", "This record was changed by someone else. Reload and try again.", { currentVersion: row.version });
}

/** Accounts that can be reconciled: bank, cash, clearing and other cash-and-bank accounts. */
export async function reconcilableAccounts(db, orgId) {
  await ensureChart(db, orgId);
  const all = await db.account.findMany({ where: { organizationId: orgId }, orderBy: { code: "asc" } });
  const group = all.find((a) => a.code === "1100" && a.isGroup);
  return all.filter((a) => !a.isGroup && a.active && a.systemKey !== "SUSPENSE" && (MONEY_KEYS.includes(a.systemKey) || (group && a.parentId === group.id && a.type === "ASSET")));
}

export async function checkAccount(db, orgId, accountId, branchId) {
  const acc = (await reconcilableAccounts(db, orgId)).find((a) => a.id === accountId);
  if (!acc) throw fail(400, "BANKREC_ACCOUNT_INVALID", "اختر حساب بنك أو نقد أو تسوية", "Choose a bank, cash or clearing account");
  if (acc.systemKey === "CASH" && !branchId) throw fail(400, "BANKREC_LOCATION_REQUIRED", "اختر الموقع لحساب النقد", "Choose the location for the cash account");
  if (branchId && !(await db.branch.findFirst({ where: { id: branchId, organizationId: orgId }, select: { id: true } }))) throw fail(400, "JOURNAL_LOCATION_INVALID", "الموقع غير موجود", "Unknown location");
  return acc;
}

/** Ledger balance (debit − credit) of the account (at a location) before `before`. */
export async function ledgerBalance(db, orgId, accountId, branchId, before) {
  const rows = await db.$queryRawUnsafe(
    `SELECT (COALESCE(SUM(l.debit), 0) - COALESCE(SUM(l.credit), 0))::bigint AS bal FROM "JournalLine" l JOIN "JournalEntry" j ON j.id = l."journalEntryId"
     WHERE l."organizationId" = $1 AND l."accountId" = $2 AND j.status = 'POSTED' AND j."entryDate" < $3 ${branchId ? `AND l."branchId" = $4` : ""}`,
    orgId,
    accountId,
    before,
    ...(branchId ? [branchId] : []),
  );
  return Number(rows[0]?.bal || 0);
}

const scopeWhere = (orgId, accountId, branchId) => ({ organizationId: orgId, accountId, ...(branchId ? { branchId } : { branchId: null }) });

/** Reconciliations of the account (latest first). */
async function history(db, orgId, accountId, branchId) {
  return db.bankReconciliation.findMany({ where: { ...scopeWhere(orgId, accountId, branchId), kind: "BANK" }, orderBy: { statementDate: "desc" } });
}

// ---------------------------------------------------------------- statement lines

const DIGITS = { "٠": "0", "١": "1", "٢": "2", "٣": "3", "٤": "4", "٥": "5", "٦": "6", "٧": "7", "٨": "8", "٩": "9", "٫": ".", "٬": "," };
const westDigits = (s) => String(s ?? "").replace(/[٠-٩٫٬]/g, (c) => DIGITS[c]);

/** "YYYY-MM-DD" from a cell (Date, Excel serial, ISO, DD/MM/YYYY, DD-MM-YYYY, DD.MM.YYYY) or null. */
export function parseDay(v) {
  if (v instanceof Date && !Number.isNaN(v.getTime())) return new Date(v.getTime() + 12 * 3600000).toISOString().slice(0, 10);
  if (typeof v === "number" && v > 20000 && v < 80000) {
    const dt = new Date(Math.round((v - 25569) * DAY));
    return dt.toISOString().slice(0, 10);
  }
  const s = westDigits(v).trim();
  let m = /^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})/.exec(s);
  if (m) return valid(m[1], m[2], m[3]);
  m = /^(\d{1,2})[-/.](\d{1,2})[-/.](\d{4})/.exec(s);
  if (m) return valid(m[3], m[2], m[1]);
  return null;
}
function valid(y, mo, d) {
  const day = `${y}-${String(mo).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
  const t = new Date(`${day}T00:00:00Z`);
  return !Number.isNaN(t.getTime()) && t.toISOString().slice(0, 10) === day ? day : null;
}

/** Signed dirhams from a statement cell ("1,250.50", "(45.00)", "-45", "45.00 CR", numbers) or null / NaN. */
export function parseAmount(v) {
  if (v == null || v === "") return null;
  if (typeof v === "number") {
    const n = Math.round(v * 100);
    return Math.abs(v * 100 - n) < 1e-6 ? n : NaN;
  }
  let s = westDigits(v).trim();
  if (!s) return null;
  let neg = false;
  if (/^\(.*\)$/.test(s)) {
    neg = true;
    s = s.slice(1, -1);
  }
  if (/\s*(DR|Dr|dr)$/.test(s)) {
    neg = true;
    s = s.replace(/\s*(DR|Dr|dr)$/, "");
  }
  s = s.replace(/\s*(CR|Cr|cr)$/, "").replace(/(QAR|QR|ر\.ق|ريال)/gi, "").replace(/[\s,]/g, "");
  if (s.startsWith("-")) {
    neg = !neg;
    s = s.slice(1);
  } else if (s.startsWith("+")) s = s.slice(1);
  const n = toDirhams(s);
  if (n == null) return NaN;
  return neg ? -n : n;
}

function csvRows(text) {
  const first = text.split(/\r?\n/, 1)[0] || "";
  const delim = (first.match(/;/g) || []).length > (first.match(/,/g) || []).length ? ";" : (first.match(/\t/g) || []).length > (first.match(/,/g) || []).length ? "\t" : ",";
  const rows = [];
  let row = [];
  let cell = "";
  let q = false;
  for (let i = 0; i < text.length; i += 1) {
    const c = text[i];
    if (q) {
      if (c === '"' && text[i + 1] === '"') {
        cell += '"';
        i += 1;
      } else if (c === '"') q = false;
      else cell += c;
    } else if (c === '"') q = true;
    else if (c === delim) {
      row.push(cell);
      cell = "";
    } else if (c === "\n" || c === "\r") {
      if (c === "\r" && text[i + 1] === "\n") i += 1;
      row.push(cell);
      rows.push(row);
      row = [];
      cell = "";
    } else cell += c;
  }
  if (cell !== "" || row.length) {
    row.push(cell);
    rows.push(row);
  }
  return rows;
}

const HEADERS = {
  date: /^(date|transaction date|value date|posting date|txn date|التاريخ|تاريخ العملية|تاريخ الحركة|تاريخ القيمة)$/i,
  description: /(description|details|narrative|particulars|memo|transaction|البيان|الوصف|التفاصيل|الشرح)/i,
  reference: /(reference|^ref|cheque|check no|المرجع|رقم المرجع|رقم الشيك)/i,
  amount: /^(amount|المبلغ|القيمة)$/i,
  out: /(debit|withdrawal|money out|paid out|مدين|سحب|مسحوبات|خصم)/i,
  in: /(credit|deposit|money in|paid in|دائن|إيداع|ايداع)/i,
  balance: /(balance|الرصيد)/i,
};

/**
 * Parses a statement file (CSV UTF-8 or Excel .xlsx). Returns { rows: [{ row, day, description,
 * reference, amount, balance }], errors: [{ row, error }] }. Real bytes: an .xlsx is a ZIP ("PK");
 * anything else must be UTF-8 text.
 */
export function parseStatementFile(buffer) {
  if (!buffer || !buffer.length) throw fail(400, "BANKREC_FILE_EMPTY", "الملف فارغ", "The file is empty");
  let grid;
  if (buffer[0] === 0x50 && buffer[1] === 0x4b) {
    let wb;
    try {
      wb = XLSX.read(buffer, { type: "buffer", cellDates: true });
    } catch {
      throw fail(400, "BANKREC_FILE_INVALID", "تعذّرت قراءة الملف؛ استخدم CSV أو Excel (.xlsx)", "The file could not be read; use CSV or Excel (.xlsx)");
    }
    const sheet = wb.Sheets[wb.SheetNames[0]];
    grid = XLSX.utils.sheet_to_json(sheet, { header: 1, raw: true, defval: "" });
  } else {
    let text;
    try {
      text = new TextDecoder("utf-8", { fatal: true }).decode(buffer);
    } catch {
      throw fail(400, "BANKREC_FILE_INVALID", "تعذّرت قراءة الملف؛ استخدم CSV أو Excel (.xlsx)", "The file could not be read; use CSV or Excel (.xlsx)");
    }
    if (/[\u0000-\u0008\u000e-\u001f]/.test(text)) throw fail(400, "BANKREC_FILE_INVALID", "تعذّرت قراءة الملف؛ استخدم CSV أو Excel (.xlsx)", "The file could not be read; use CSV or Excel (.xlsx)");
    grid = csvRows(text.replace(/^﻿/, ""));
  }
  let headerAt = -1;
  let cols = null;
  for (let i = 0; i < Math.min(grid.length, 30); i += 1) {
    const cells = grid[i].map((c) => String(c ?? "").trim());
    const find = (re) => cells.findIndex((c) => re.test(c));
    const date = find(HEADERS.date);
    if (date < 0) continue;
    const amount = find(HEADERS.amount);
    const out = find(HEADERS.out);
    const inn = find(HEADERS.in);
    if (amount < 0 && (out < 0 || inn < 0)) continue;
    cols = { date, description: find(HEADERS.description), reference: find(HEADERS.reference), amount, out, in: inn, balance: find(HEADERS.balance) };
    headerAt = i;
    break;
  }
  if (!cols) throw fail(400, "BANKREC_FILE_HEADERS", "لم يُعثر على أعمدة التاريخ والمبلغ (Date, Description, Reference, Amount أو Debit / Credit)", "Date and amount columns not found (Date, Description, Reference, Amount or Debit / Credit)");
  const rows = [];
  const errors = [];
  for (let i = headerAt + 1; i < grid.length; i += 1) {
    const r = grid[i];
    const at = (k) => (cols[k] >= 0 ? r[cols[k]] : "");
    if (r.every((c) => String(c ?? "").trim() === "")) continue;
    const day = parseDay(at("date"));
    let amount;
    if (cols.amount >= 0) amount = parseAmount(at("amount"));
    else {
      const o = parseAmount(at("out"));
      const n = parseAmount(at("in"));
      amount = Number.isNaN(o) || Number.isNaN(n) ? NaN : (n || 0) - Math.abs(o || 0);
      if (o == null && n == null) amount = null;
    }
    const description = String(at("description") ?? "").trim();
    if (!day && amount == null && !description) continue;
    if (!day) {
      errors.push({ row: i + 1, error: "date" });
      continue;
    }
    if (amount == null || Number.isNaN(amount) || amount === 0) {
      errors.push({ row: i + 1, error: "amount" });
      continue;
    }
    const bal = cols.balance >= 0 ? parseAmount(at("balance")) : null;
    rows.push({ row: i + 1, day, description: description.slice(0, 300) || "-", reference: String(at("reference") ?? "").trim().slice(0, 120) || null, amount, balance: Number.isInteger(bal) ? bal : null });
  }
  if (rows.length > 5000) throw fail(400, "BANKREC_FILE_TOO_LONG", "الملف طويل جداً (5000 سطر كحد أقصى)", "The file is too long (at most 5,000 lines)");
  return { rows, errors };
}

/** Adds statement lines (already parsed, amounts in dirhams). Duplicates of existing lines are skipped. */
export async function addStatementLines(orgId, user, { accountId, branchId, lines, source = "MANUAL", fileName = null }) {
  const acc = await checkAccount(prisma, orgId, accountId, branchId);
  const scope = scopeWhere(orgId, accountId, branchId);
  return prisma.$transaction(async (tx) => {
    const locked = await tx.bankReconciliation.findFirst({ where: { ...scope, kind: "BANK", status: "FINALISED" }, orderBy: { statementDate: "desc" } });
    const existing = await tx.bankStatementLine.findMany({ where: scope, select: { lineDate: true, amount: true, reference: true, description: true } });
    const key = (day, amount, ref, desc) => `${day}|${amount}|${ref || ""}|${String(desc || "").trim().toLowerCase()}`;
    const seen = new Set(existing.map((e) => key(qatarDayKey(e.lineDate), e.amount, e.reference, e.description)));
    const batch = source === "IMPORT" ? `IMP-${Date.now().toString(36)}` : null;
    let created = 0;
    let skipped = 0;
    const tooEarly = [];
    for (const l of lines) {
      const k = key(l.day, l.amount, l.reference, l.description);
      if (seen.has(k)) {
        skipped += 1;
        continue;
      }
      if (locked && l.day <= qatarDayKey(locked.statementDate)) {
        tooEarly.push(l.row || l.day);
        continue;
      }
      seen.add(k);
      await tx.bankStatementLine.create({
        data: { organizationId: orgId, accountId, branchId: branchId || null, lineDate: journalDate(l.day), description: l.description, reference: l.reference || null, amount: l.amount, balance: l.balance ?? null, source, importBatch: batch, createdByUserId: user.sub },
      });
      created += 1;
    }
    if (tooEarly.length) throw fail(409, "BANKREC_LINE_LOCKED_DATE", "تاريخ السطر داخل تسوية مُعتمدة ومقفلة؛ لا تُضاف أسطر قبل تاريخها", "The line date is inside a finalised (locked) reconciliation; lines cannot be added before its date", { rows: tooEarly.slice(0, 50), lockedUntil: qatarDayKey(locked.statementDate) });
    await writeAudit({ userId: user.sub, action: source === "IMPORT" ? "BANKREC_IMPORT" : "BANKREC_LINE_ADD", entityType: "Account", entityId: accountId, branchId: branchId || null, summary: `${acc.code} ${acc.nameEn || acc.name}: ${created} statement line(s) ${source === "IMPORT" ? `imported from ${fileName || "file"}` : "added"}, ${skipped} duplicate(s) skipped`, meta: { created, skipped, batch, fileName } }, tx);
    return { created, skipped, batch };
  }, TX);
}

async function editableLine(tx, orgId, id, version) {
  const line = await tx.bankStatementLine.findFirst({ where: { id, organizationId: orgId } });
  if (!line) throw fail(404, "BANKREC_LINE_NOT_FOUND", "سطر الكشف غير موجود", "Statement line not found");
  staleCheck(line, version);
  if (line.reconciliationId) throw fail(409, "BANKREC_LOCKED", "هذا السطر ضمن تسوية مُعتمدة ومقفلة", "This line is part of a finalised (locked) reconciliation");
  if (line.matchId) throw fail(409, "BANKREC_LINE_MATCHED", "السطر مطابَق؛ ألغِ المطابقة أولاً", "The line is matched; undo the match first");
  return line;
}

export async function editStatementLine(orgId, user, id, body) {
  return prisma.$transaction(async (tx) => {
    const line = await editableLine(tx, orgId, id, body.version);
    const data = {};
    if (body.date !== undefined) data.lineDate = journalDate(body.date);
    if (body.description !== undefined) data.description = String(body.description || "").trim().slice(0, 300) || "-";
    if (body.reference !== undefined) data.reference = String(body.reference || "").trim().slice(0, 120) || null;
    if (body.amount !== undefined) {
      const a = toDirhams(body.amount, { allowNegative: true, allowZero: false });
      if (a == null) throw fail(400, "AMOUNT_INVALID", "المبلغ غير صالح (رقمان عشريان كحد أقصى)", "Invalid amount (at most 2 decimals)");
      data.amount = a;
    }
    const row = await tx.bankStatementLine.update({ where: { id }, data });
    await writeAudit({ userId: user.sub, action: "BANKREC_LINE_EDIT", entityType: "BankStatementLine", entityId: id, branchId: line.branchId, summary: `Statement line ${qatarDayKey(row.lineDate)} ${fmt(row.amount)} ${row.description}`, meta: { before: { day: qatarDayKey(line.lineDate), amount: line.amount, description: line.description, reference: line.reference } } }, tx);
    return row;
  }, TX);
}

export async function deleteStatementLine(orgId, user, id, version) {
  return prisma.$transaction(async (tx) => {
    const line = await editableLine(tx, orgId, id, version);
    if (line.journalEntryId && (await tx.journalEntry.findFirst({ where: { id: line.journalEntryId, status: { in: ["DRAFT", "SUBMITTED", "POSTED"] } }, select: { id: true } }))) {
      throw fail(409, "BANKREC_LINE_HAS_JOURNAL", "للسطر قيد مُعدّ؛ احذف القيد أو ارفضه أولاً", "A journal was prepared for this line; delete or reject it first");
    }
    await tx.bankStatementLine.delete({ where: { id } });
    await writeAudit({ userId: user.sub, action: "BANKREC_LINE_DELETE", entityType: "BankStatementLine", entityId: id, branchId: line.branchId, summary: `Statement line deleted: ${qatarDayKey(line.lineDate)} ${fmt(line.amount)} ${line.description}` }, tx);
    return { ok: true };
  }, TX);
}

// ---------------------------------------------------------------- matching

/** Ledger lines of the account (posted) in [from, to) with their match. */
async function ledgerLines(db, orgId, accountId, branchId, from, to) {
  return db.$queryRawUnsafe(
    `SELECT l.id, l.debit, l.credit, l.memo, l."documentRef" AS ref, l."branchId" AS "branchId", j.id AS "journalId", j.number, j."entryDate" AS "entryDate", j.description, j."descriptionEn", j."sourceType", m."matchId"
     FROM "JournalLine" l JOIN "JournalEntry" j ON j.id = l."journalEntryId" LEFT JOIN "BankMatchLedger" m ON m."journalLineId" = l.id
     WHERE l."organizationId" = $1 AND l."accountId" = $2 AND j.status = 'POSTED' AND j."entryDate" >= $3 AND j."entryDate" < $4 ${branchId ? `AND l."branchId" = $5` : ""}
     ORDER BY j."entryDate", j.number, l."lineNo"`,
    orgId,
    accountId,
    from,
    to,
    ...(branchId ? [branchId] : []),
  );
}

/** Statement lines prepared as journals: once the journal is posted, match its line automatically. */
export async function syncPrepared(orgId, accountId, branchId, userId = null) {
  const scope = scopeWhere(orgId, accountId, branchId);
  const pending = await prisma.bankStatementLine.findMany({ where: { ...scope, journalEntryId: { not: null }, matchId: null } });
  let matched = 0;
  for (const s of pending) {
    const j = await prisma.journalEntry.findFirst({ where: { id: s.journalEntryId }, select: { id: true, status: true } });
    if (!j) {
      await prisma.bankStatementLine.update({ where: { id: s.id }, data: { journalEntryId: null } });
      continue;
    }
    if (j.status !== "POSTED") continue;
    const lines = await prisma.journalLine.findMany({ where: { journalEntryId: j.id, accountId, ...(branchId ? { branchId } : {}) } });
    const hit = lines.find((l) => l.debit - l.credit === s.amount);
    if (!hit) continue;
    try {
      await prisma.$transaction(async (tx) => {
        if (await tx.bankMatchLedger.findUnique({ where: { journalLineId: hit.id } })) return;
        const m = await tx.bankMatch.create({ data: { organizationId: orgId, accountId, branchId: branchId || null, kind: "AUTO", createdByUserId: userId } });
        await tx.bankMatchLedger.create({ data: { matchId: m.id, journalLineId: hit.id, amount: s.amount } });
        await tx.bankStatementLine.update({ where: { id: s.id }, data: { matchId: m.id } });
        matched += 1;
      }, TX);
    } catch (e) {
      if (e?.code !== "P2002") throw e;
    }
  }
  return matched;
}

export async function createMatch(orgId, user, { accountId, branchId, statementLineIds, journalLineIds, kind = "MANUAL" }, db = null) {
  const sIds = [...new Set((statementLineIds || []).map(String))];
  const jIds = [...new Set((journalLineIds || []).map(String))];
  // Ledger lines that cancel out (an entry and its reversal) may be matched to each other alone.
  if (!jIds.length || (!sIds.length && jIds.length < 2)) throw fail(400, "BANKREC_MATCH_EMPTY", "اختر سطراً من الكشف وسطراً من الدفتر على الأقل", "Choose at least one statement line and one ledger line");
  const run = async (tx) => {
    const stmt = await tx.bankStatementLine.findMany({ where: { id: { in: sIds }, organizationId: orgId } });
    if (stmt.length !== sIds.length) throw fail(404, "BANKREC_LINE_NOT_FOUND", "سطر الكشف غير موجود", "Statement line not found");
    for (const s of stmt) {
      if (s.accountId !== accountId || (s.branchId || null) !== (branchId || null)) throw fail(400, "BANKREC_MATCH_ACCOUNT", "الأسطر من حساب أو موقع آخر", "The lines belong to another account or location");
      if (s.matchId) throw fail(409, "BANKREC_LINE_MATCHED", "السطر مطابَق؛ ألغِ المطابقة أولاً", "The line is matched; undo the match first");
      if (s.reconciliationId) throw fail(409, "BANKREC_LOCKED", "هذا السطر ضمن تسوية مُعتمدة ومقفلة", "This line is part of a finalised (locked) reconciliation");
    }
    const jl = await tx.journalLine.findMany({ where: { id: { in: jIds }, organizationId: orgId }, include: { journalEntry: { select: { status: true } } } });
    if (jl.length !== jIds.length) throw fail(404, "BANKREC_LEDGER_NOT_FOUND", "سطر الدفتر غير موجود", "Ledger line not found");
    for (const l of jl) {
      if (l.accountId !== accountId || (branchId && l.branchId !== branchId) || l.journalEntry.status !== "POSTED") throw fail(400, "BANKREC_MATCH_ACCOUNT", "الأسطر من حساب أو موقع آخر", "The lines belong to another account or location");
    }
    if (await tx.bankMatchLedger.count({ where: { journalLineId: { in: jIds } } })) throw fail(409, "BANKREC_LINE_MATCHED", "السطر مطابَق؛ ألغِ المطابقة أولاً", "The line is matched; undo the match first");
    const sTotal = stmt.reduce((x, s) => x + s.amount, 0);
    const jTotal = jl.reduce((x, l) => x + l.debit - l.credit, 0);
    if (sTotal !== jTotal) throw fail(400, "BANKREC_MATCH_TOTALS", "مجموع أسطر الكشف لا يساوي مجموع أسطر الدفتر", "The statement lines and the ledger lines do not add up to the same amount", { statement: fmt(sTotal), ledger: fmt(jTotal) });
    const m = await tx.bankMatch.create({ data: { organizationId: orgId, accountId, branchId: branchId || null, kind, createdByUserId: user.sub } });
    for (const l of jl) await tx.bankMatchLedger.create({ data: { matchId: m.id, journalLineId: l.id, amount: l.debit - l.credit } });
    await tx.bankStatementLine.updateMany({ where: { id: { in: sIds } }, data: { matchId: m.id } });
    return { id: m.id, statementLines: sIds.length, ledgerLines: jIds.length, amount: sTotal };
  };
  try {
    return db ? await run(db) : await prisma.$transaction(run, TX);
  } catch (e) {
    if (e?.code === "P2002") throw fail(409, "BANKREC_LINE_MATCHED", "السطر مطابَق؛ ألغِ المطابقة أولاً", "The line is matched; undo the match first");
    throw e;
  }
}

export async function deleteMatch(orgId, user, matchId) {
  return prisma.$transaction(async (tx) => {
    const m = await tx.bankMatch.findFirst({ where: { id: matchId, organizationId: orgId }, include: { statementLines: { select: { id: true } } } });
    if (!m) throw fail(404, "BANKREC_MATCH_NOT_FOUND", "المطابقة غير موجودة", "Match not found");
    if (m.reconciliationId) throw fail(409, "BANKREC_LOCKED", "هذا السطر ضمن تسوية مُعتمدة ومقفلة", "This line is part of a finalised (locked) reconciliation");
    await tx.bankMatch.delete({ where: { id: m.id } });
    await writeAudit({ userId: user.sub, action: "BANKREC_UNMATCH", entityType: "BankMatch", entityId: m.id, branchId: m.branchId, summary: `Match undone (${m.statementLines.length} statement line(s))` }, tx);
    return { ok: true };
  }, TX);
}

// ---------------------------------------------------------------- reconciliation

async function scopeOf(db, rec) {
  const first = await db.bankReconciliation.findFirst({ where: { ...scopeWhere(rec.organizationId, rec.accountId, rec.branchId), kind: "BANK" }, orderBy: { statementDate: "asc" } });
  const base = first || rec;
  return { start: dayStart(base.startDate), opening: base.openingBalance, firstId: base.id };
}

/**
 * Workspace of a reconciliation: summary (ledger, statement, outstanding, difference), statement
 * lines and ledger lines in scope with their match, matches, suggestions.
 */
export async function workspace(orgId, rec, { db = prisma, lists = true } = {}) {
  const end = dayEnd(rec.statementDate);
  const scope = await scopeOf(db, rec);
  const account = await db.account.findUnique({ where: { id: rec.accountId } });
  const L = await ledgerBalance(db, orgId, rec.accountId, rec.branchId, end);
  const beforeStart = await ledgerBalance(db, orgId, rec.accountId, rec.branchId, scope.start);
  const stmt = await db.bankStatementLine.findMany({ where: { ...scopeWhere(orgId, rec.accountId, rec.branchId), lineDate: { gte: scope.start } }, orderBy: [{ lineDate: "asc" }, { createdAt: "asc" }] });
  // Ledger lines from the scope start to a week after the date (suggestions may look ahead).
  const ledger = await ledgerLines(db, orgId, rec.accountId, rec.branchId, scope.start, new Date(end.getTime() + 7 * DAY));
  const matchIds = [...new Set([...stmt.map((s) => s.matchId), ...ledger.map((l) => l.matchId)].filter(Boolean))];
  const matches = matchIds.length ? await db.bankMatch.findMany({ where: { id: { in: matchIds } }, include: { statementLines: { select: { id: true, lineDate: true, amount: true } }, ledgerLines: true } }) : [];
  // A match is cleared at the date when every item in it is dated up to the date.
  const ledgerDates = new Map(ledger.map((l) => [l.id, l.entryDate]));
  const extraIds = matches.flatMap((m) => m.ledgerLines.map((x) => x.journalLineId)).filter((id) => !ledgerDates.has(id));
  if (extraIds.length) {
    const rows = await db.journalLine.findMany({ where: { id: { in: extraIds } }, select: { id: true, journalEntry: { select: { entryDate: true } } } });
    for (const r of rows) ledgerDates.set(r.id, r.journalEntry.entryDate);
  }
  const cleared = new Set(matches.filter((m) => m.statementLines.every((s) => s.lineDate < end) && m.ledgerLines.every((x) => (ledgerDates.get(x.journalLineId) || new Date(8.64e15)) < end)).map((m) => m.id));
  const inStmt = stmt.filter((s) => s.lineDate < end);
  const inLedger = ledger.filter((l) => l.entryDate < end);
  const statementComputed = scope.opening + inStmt.reduce((x, s) => x + s.amount, 0);
  const ulItems = inLedger.filter((l) => !l.matchId || !cleared.has(l.matchId));
  const usItems = inStmt.filter((s) => !s.matchId || !cleared.has(s.matchId));
  const UL = ulItems.reduce((x, l) => x + Number(l.debit) - Number(l.credit), 0);
  const US = usItems.reduce((x, s) => x + s.amount, 0);
  const S = rec.closingBalance;
  const difference = S + UL - US - L;
  const summary = {
    ledgerBalance: L,
    statementBalance: S,
    statementComputed,
    statementCheck: statementComputed === S,
    openingBalance: scope.opening,
    ledgerBeforeStart: beforeStart,
    openingDifference: scope.opening - beforeStart,
    ledgerNotOnStatement: UL,
    ledgerNotOnStatementCount: ulItems.length,
    statementNotInLedger: US,
    statementNotInLedgerCount: usItems.length,
    adjustedStatement: S + UL,
    adjustedLedger: L + US,
    difference,
    canFinalise: rec.status === "DRAFT" && difference === 0 && usItems.length === 0 && statementComputed === S,
  };
  const out = { summary, account: { id: account.id, code: account.code, name: account.name, nameEn: account.nameEn || account.name, systemKey: account.systemKey }, scopeStart: qatarDayKey(scope.start), outstanding: { ledger: ulItems, statement: usItems } };
  if (!lists) return out;
  // Suggestions: same signed amount, dates within 7 days, reference seen in the journal; or all
  // unmatched ledger lines of one day (a card / Fawran payout of a day's takings).
  const freeLedger = ledger.filter((l) => !l.matchId);
  const suggestions = [];
  const amt = (l) => Number(l.debit) - Number(l.credit);
  for (const s of stmt.filter((x) => !x.matchId && x.lineDate < new Date(end.getTime() + 7 * DAY))) {
    const ref = String(s.reference || "").toLowerCase();
    const cands = freeLedger
      .filter((l) => amt(l) === s.amount && Math.abs(new Date(l.entryDate) - s.lineDate) <= 7 * DAY)
      .map((l) => {
        const text = `${l.number} ${l.description} ${l.descriptionEn || ""} ${l.memo || ""} ${l.ref || ""}`.toLowerCase();
        const refHit = ref.length >= 3 && text.includes(ref);
        return { journalLineIds: [l.id], days: Math.round(Math.abs(new Date(l.entryDate) - s.lineDate) / DAY), refHit, score: Math.abs(new Date(l.entryDate) - s.lineDate) / DAY - (refHit ? 10 : 0) };
      })
      .sort((a, b) => a.score - b.score);
    if (cands.length) {
      suggestions.push({ statementLineId: s.id, candidates: cands.slice(0, 5) });
      continue;
    }
    const sameSign = freeLedger.filter((l) => Math.sign(amt(l)) === Math.sign(s.amount) && new Date(l.entryDate) <= new Date(s.lineDate.getTime() + DAY) && new Date(l.entryDate) >= new Date(s.lineDate.getTime() - 6 * DAY));
    const byDay = new Map();
    for (const l of sameSign) {
      const k = qatarDayKey(new Date(l.entryDate));
      if (!byDay.has(k)) byDay.set(k, []);
      byDay.get(k).push(l);
    }
    const groups = [...byDay.entries()].filter(([, ls]) => ls.length > 1 && ls.reduce((x, l) => x + amt(l), 0) === s.amount).map(([day, ls]) => ({ journalLineIds: ls.map((l) => l.id), day, group: true, score: 100 }));
    if (groups.length) suggestions.push({ statementLineId: s.id, candidates: groups.slice(0, 3) });
  }
  const shownLedger = ledger.filter((l) => l.entryDate < end || !l.matchId);
  out.statementLines = stmt;
  out.ledgerLines = shownLedger.slice(-2000);
  out.ledgerTruncated = shownLedger.length > 2000;
  out.matches = matches.map((m) => ({ id: m.id, kind: m.kind, locked: Boolean(m.reconciliationId), cleared: cleared.has(m.id), statementLineIds: m.statementLines.map((s) => s.id), journalLineIds: m.ledgerLines.map((x) => x.journalLineId) }));
  out.suggestions = suggestions;
  return out;
}

/** Accepts the unambiguous suggestions (one candidate, used by one statement line only). */
export async function autoMatch(orgId, user, rec) {
  const ws = await workspace(orgId, rec);
  const use = new Map();
  for (const s of ws.suggestions) {
    const best = s.candidates[0];
    const second = s.candidates[1];
    if (!best || (second && second.score === best.score)) continue;
    const k = best.journalLineIds.join(",");
    use.set(k, use.has(k) ? null : { s: s.statementLineId, j: best.journalLineIds });
  }
  let matched = 0;
  for (const v of use.values()) {
    if (!v) continue;
    try {
      await createMatch(orgId, user, { accountId: rec.accountId, branchId: rec.branchId, statementLineIds: [v.s], journalLineIds: v.j, kind: "AUTO" });
      matched += 1;
    } catch (e) {
      if (!e?.status) throw e;
    }
  }
  if (matched) await writeAudit({ userId: user.sub, action: "BANKREC_AUTOMATCH", entityType: "BankReconciliation", entityId: rec.id, branchId: rec.branchId, summary: `${rec.number}: ${matched} suggestion(s) matched` });
  return { matched };
}

export async function loadRec(db, orgId, id, kind = "BANK") {
  const rec = await db.bankReconciliation.findFirst({ where: { id, organizationId: orgId, kind } });
  if (!rec) throw fail(404, "BANKREC_NOT_FOUND", "التسوية غير موجودة", "Reconciliation not found");
  return rec;
}

/** New reconciliation (draft) for an account (and location). Amounts in dirhams. */
export async function createRec(orgId, user, { accountId, branchId, statementDay, closingBalance, openingBalance = null, startDay = null, note = null }) {
  const acc = await checkAccount(prisma, orgId, accountId, branchId);
  const date = journalDate(statementDay);
  return prisma.$transaction(async (tx) => {
    const scope = scopeWhere(orgId, accountId, branchId);
    if (await tx.bankReconciliation.findFirst({ where: { ...scope, kind: "BANK", status: "DRAFT" }, select: { id: true } })) throw fail(409, "BANKREC_DRAFT_EXISTS", "توجد تسوية مسودة لهذا الحساب؛ أكملها أو احذفها أولاً", "A draft reconciliation exists for this account; finish or delete it first");
    const last = await tx.bankReconciliation.findFirst({ where: { ...scope, kind: "BANK", status: "FINALISED" }, orderBy: { statementDate: "desc" } });
    if (last && qatarDayKey(date) <= qatarDayKey(last.statementDate)) throw fail(400, "BANKREC_DATE_BEFORE_LAST", "تاريخ الكشف يجب أن يكون بعد آخر تسوية مُعتمدة", "The statement date must be after the last finalised reconciliation", { last: qatarDayKey(last.statementDate) });
    const first = await tx.bankReconciliation.findFirst({ where: { ...scope, kind: "BANK" }, orderBy: { statementDate: "asc" } });
    let start;
    let opening;
    if (first) {
      start = first.startDate;
      opening = last ? last.closingBalance : first.openingBalance;
    } else {
      start = journalDate(startDay || `${qatarDayKey(date).slice(0, 8)}01`);
      if (qatarDayKey(start) > qatarDayKey(date)) throw fail(400, "BANKREC_START_AFTER_DATE", "تاريخ البداية بعد تاريخ الكشف", "The start date is after the statement date");
      opening = openingBalance != null ? openingBalance : await ledgerBalance(tx, orgId, accountId, branchId, dayStart(start));
    }
    const rec = await tx.bankReconciliation.create({ data: { organizationId: orgId, kind: "BANK", accountId, branchId: branchId || null, statementDate: date, startDate: start, openingBalance: opening, closingBalance, note: note || null, createdByUserId: user.sub } });
    await writeAudit({ userId: user.sub, action: "BANKREC_CREATE", entityType: "BankReconciliation", entityId: rec.id, branchId: branchId || null, summary: `${rec.number} ${acc.code} ${acc.nameEn || acc.name} to ${qatarDayKey(date)}: statement balance ${fmt(closingBalance)}` }, tx);
    return rec;
  }, TX);
}

export async function updateRec(orgId, user, id, body) {
  return prisma.$transaction(async (tx) => {
    const rec = await loadRec(tx, orgId, id);
    staleCheck(rec, body.version);
    if (rec.status !== "DRAFT") throw fail(409, "BANKREC_NOT_DRAFT", "التسوية مُعتمدة؛ لا تُعدّل", "The reconciliation is finalised and cannot be changed");
    const data = {};
    if (body.statementDate !== undefined) {
      data.statementDate = journalDate(body.statementDate);
      const last = await tx.bankReconciliation.findFirst({ where: { ...scopeWhere(orgId, rec.accountId, rec.branchId), kind: "BANK", status: "FINALISED" }, orderBy: { statementDate: "desc" } });
      if (last && qatarDayKey(data.statementDate) <= qatarDayKey(last.statementDate)) throw fail(400, "BANKREC_DATE_BEFORE_LAST", "تاريخ الكشف يجب أن يكون بعد آخر تسوية مُعتمدة", "The statement date must be after the last finalised reconciliation");
    }
    if (body.closingBalance !== undefined) data.closingBalance = body.closingBalance;
    if (body.note !== undefined) data.note = String(body.note || "").trim().slice(0, 500) || null;
    const isFirst = !(await tx.bankReconciliation.findFirst({ where: { ...scopeWhere(orgId, rec.accountId, rec.branchId), kind: "BANK", statementDate: { lt: rec.statementDate } }, select: { id: true } }));
    if (isFirst && body.openingBalance !== undefined) data.openingBalance = body.openingBalance;
    if (isFirst && body.startDate !== undefined) data.startDate = journalDate(body.startDate);
    const row = await tx.bankReconciliation.update({ where: { id }, data });
    await writeAudit({ userId: user.sub, action: "BANKREC_EDIT", entityType: "BankReconciliation", entityId: id, branchId: rec.branchId, summary: `${rec.number} edited`, meta: { changes: data } }, tx);
    return row;
  }, TX);
}

export async function deleteRec(orgId, user, id, version) {
  return prisma.$transaction(async (tx) => {
    const rec = await loadRec(tx, orgId, id);
    staleCheck(rec, version);
    if (rec.status !== "DRAFT") throw fail(409, "BANKREC_NOT_DRAFT", "التسوية مُعتمدة؛ لا تُعدّل", "The reconciliation is finalised and cannot be changed");
    await tx.bankReconciliation.delete({ where: { id } });
    await writeAudit({ userId: user.sub, action: "BANKREC_DELETE", entityType: "BankReconciliation", entityId: id, branchId: rec.branchId, summary: `${rec.number} draft deleted` }, tx);
    return { ok: true };
  }, TX);
}

export async function finaliseRec(orgId, user, id, version) {
  const rec0 = await loadRec(prisma, orgId, id);
  await syncPrepared(orgId, rec0.accountId, rec0.branchId, user.sub);
  return prisma.$transaction(async (tx) => {
    const rec = await loadRec(tx, orgId, id);
    staleCheck(rec, version);
    if (rec.status !== "DRAFT") throw fail(409, "BANKREC_NOT_DRAFT", "التسوية مُعتمدة؛ لا تُعدّل", "The reconciliation is finalised and cannot be changed");
    const ws = await workspace(orgId, rec, { db: tx, lists: false });
    const s = ws.summary;
    if (!s.statementCheck) throw fail(409, "BANKREC_STATEMENT_INCOMPLETE", "أسطر الكشف لا تصل إلى رصيد الكشف الختامي؛ أكمل الأسطر أو صحّح الرصيد", "The statement lines do not add up to the statement closing balance; complete the lines or correct the balance", { computed: fmt(s.statementComputed), entered: fmt(s.statementBalance) });
    if (s.statementNotInLedgerCount) throw fail(409, "BANKREC_UNMATCHED_STATEMENT", "بقيت أسطر في الكشف غير مسجّلة في الدفتر؛ طابقها أو أنشئ لها قيوداً واعتمدها", "Statement lines are not in the ledger yet; match them or prepare their journals and get them approved", { count: s.statementNotInLedgerCount });
    if (s.difference !== 0) throw fail(409, "BANKREC_DIFFERENCE", "يوجد فرق في التسوية؛ لا تُعتمد قبل أن يكون الفرق صفراً", "The reconciliation has a difference; it can be finalised only when the difference is zero", { difference: fmt(s.difference) });
    const end = dayEnd(rec.statementDate);
    const snapshot = {
      ...Object.fromEntries(Object.entries(s).map(([k, v]) => [k, v])),
      outstandingLedger: ws.outstanding.ledger.slice(0, 500).map((l) => ({ id: l.id, number: l.number, entryDate: l.entryDate, description: l.description, descriptionEn: l.descriptionEn, amount: Number(l.debit) - Number(l.credit) })),
      outstandingLedgerMore: Math.max(0, ws.outstanding.ledger.length - 500),
    };
    await tx.bankStatementLine.updateMany({ where: { ...scopeWhere(orgId, rec.accountId, rec.branchId), reconciliationId: null, lineDate: { lt: end } }, data: { reconciliationId: rec.id } });
    const lockedLines = await tx.bankStatementLine.findMany({ where: { reconciliationId: rec.id, matchId: { not: null } }, select: { matchId: true } });
    await tx.bankMatch.updateMany({ where: { id: { in: [...new Set(lockedLines.map((l) => l.matchId))] }, reconciliationId: null }, data: { reconciliationId: rec.id } });
    const row = await tx.bankReconciliation.update({ where: { id }, data: { status: "FINALISED", ledgerBalance: s.ledgerBalance, difference: 0, snapshot, finalisedAt: new Date(), finalisedByUserId: user.sub } });
    await writeAudit({ userId: user.sub, action: "BANKREC_FINALISE", entityType: "BankReconciliation", entityId: id, branchId: rec.branchId, summary: `${rec.number} finalised at ${qatarDayKey(rec.statementDate)}: ledger ${fmt(s.ledgerBalance)}, statement ${fmt(s.statementBalance)}, outstanding ${fmt(s.ledgerNotOnStatement)}`, meta: { ledger: s.ledgerBalance, statement: s.statementBalance, outstanding: s.ledgerNotOnStatement } }, tx);
    return row;
  }, TX);
}

export async function reopenRec(orgId, user, id, { version, reason }) {
  if (user.role !== "ADMIN") throw fail(403, "BANKREC_REOPEN_ADMIN", "إعادة فتح تسوية مُعتمدة للمشرف الأعلى فقط", "Only the top admin can reopen a finalised reconciliation");
  const why = String(reason || "").trim();
  if (!why) throw fail(400, "PERIOD_REOPEN_REASON", "اكتب سبب إعادة الفتح", "Enter the reason for reopening");
  return prisma.$transaction(async (tx) => {
    const rec = await loadRec(tx, orgId, id);
    staleCheck(rec, version);
    if (rec.status !== "FINALISED") throw fail(409, "BANKREC_NOT_FINALISED", "التسوية ليست مُعتمدة", "The reconciliation is not finalised");
    const later = await tx.bankReconciliation.findFirst({ where: { ...scopeWhere(orgId, rec.accountId, rec.branchId), kind: "BANK", statementDate: { gt: rec.statementDate } }, select: { number: true } });
    if (later) throw fail(409, "BANKREC_NOT_LATEST", "يُعاد فتح آخر تسوية فقط", "Only the latest reconciliation can be reopened", { later: later.number });
    await tx.bankStatementLine.updateMany({ where: { reconciliationId: id }, data: { reconciliationId: null } });
    await tx.bankMatch.updateMany({ where: { reconciliationId: id }, data: { reconciliationId: null } });
    const row = await tx.bankReconciliation.update({ where: { id }, data: { status: "DRAFT", reopenedAt: new Date(), reopenedByUserId: user.sub, finalisedAt: null, finalisedByUserId: null } });
    await writeAudit({ userId: user.sub, action: "BANKREC_REOPEN", entityType: "BankReconciliation", entityId: id, branchId: rec.branchId, summary: `${rec.number} reopened: ${why}`, meta: { reason: why } }, tx);
    return row;
  }, TX);
}

// ---------------------------------------------------------------- journals for statement items

export const ITEM_TYPES = ["CHARGE", "INTEREST", "TRANSFER", "OTHER"];

/**
 * Prepares (and submits for approval) the journal of an unmatched statement line.
 * body: { type, counterAccountId?, counterBranchId?, fee?, date?, description? } (fee in dirhams).
 */
export async function prepareJournal(orgId, user, lineId, body) {
  const line = await prisma.bankStatementLine.findFirst({ where: { id: lineId, organizationId: orgId } });
  if (!line) throw fail(404, "BANKREC_LINE_NOT_FOUND", "سطر الكشف غير موجود", "Statement line not found");
  if (line.matchId) throw fail(409, "BANKREC_LINE_MATCHED", "السطر مطابَق؛ ألغِ المطابقة أولاً", "The line is matched; undo the match first");
  if (line.journalEntryId) {
    const j = await prisma.journalEntry.findFirst({ where: { id: line.journalEntryId }, select: { status: true } });
    if (j && j.status !== "REJECTED") throw fail(409, "BANKREC_LINE_HAS_JOURNAL", "للسطر قيد مُعدّ؛ احذف القيد أو ارفضه أولاً", "A journal was prepared for this line; delete or reject it first");
    if (j) await deleteDraft(orgId, user, line.journalEntryId, { version: (await prisma.journalEntry.findUnique({ where: { id: line.journalEntryId } })).version }).catch(() => null);
  }
  const type = String(body.type || "").toUpperCase();
  if (!ITEM_TYPES.includes(type)) throw fail(400, "BANKREC_ITEM_TYPE", "اختر نوع البند (رسوم، فائدة، تحويل، أخرى)", "Choose the item type (charge, interest, transfer, other)");
  const accounts = await prisma.account.findMany({ where: { organizationId: orgId } });
  const byKey = new Map(accounts.filter((a) => a.systemKey).map((a) => [a.systemKey, a]));
  const recAcc = accounts.find((a) => a.id === line.accountId);
  const money = await reconcilableAccounts(prisma, orgId);
  const amount = line.amount;
  const fee = body.fee ? Number(body.fee) : 0;
  if (!Number.isInteger(fee) || fee < 0) throw fail(400, "AMOUNT_INVALID", "المبلغ غير صالح (رقمان عشريان كحد أقصى)", "Invalid amount (at most 2 decimals)");
  let counter;
  let counterBranch = null;
  if (type === "CHARGE") {
    if (amount > 0) throw fail(400, "BANKREC_ITEM_SIGN", "نوع البند لا يناسب اتجاه المبلغ", "The item type does not fit the direction of the amount");
    counter = body.counterAccountId ? accounts.find((a) => a.id === body.counterAccountId && a.type === "EXPENSE") : byKey.get("BANK_CHARGES");
  } else if (type === "INTEREST") {
    if (amount < 0) throw fail(400, "BANKREC_ITEM_SIGN", "نوع البند لا يناسب اتجاه المبلغ", "The item type does not fit the direction of the amount");
    counter = body.counterAccountId ? accounts.find((a) => a.id === body.counterAccountId && a.type === "INCOME") : byKey.get("INTEREST_INCOME");
  } else if (type === "TRANSFER") {
    counter = money.find((a) => a.id === body.counterAccountId && a.id !== line.accountId);
    if (counter?.systemKey === "CASH") {
      counterBranch = body.counterBranchId ? String(body.counterBranchId) : null;
      if (!counterBranch) throw fail(400, "BANKREC_LOCATION_REQUIRED", "اختر الموقع لحساب النقد", "Choose the location for the cash account");
    }
  } else {
    counter = accounts.find((a) => a.id === body.counterAccountId && !a.isGroup && a.active && (!a.isControl || MONEY_KEYS.includes(a.systemKey)));
  }
  if (!counter || counter.isGroup || !counter.active) throw fail(400, "BANKREC_COUNTER_INVALID", "اختر الحساب المقابل (حساب غير رقابي، أو حساب نقد / بنك / تسوية للتحويل)", "Choose the other account (not a control account; a cash, bank or clearing account for a transfer)");
  const sideOf = (accountId, signed, branchId, memo) => (signed > 0 ? { accountId, debit: fmt(signed), branchId, memo } : { accountId, credit: fmt(-signed), branchId, memo });
  const lines = [sideOf(line.accountId, amount, line.branchId || null, line.reference || line.description)];
  if (fee && type === "TRANSFER") lines.push(sideOf(byKey.get("BANK_CHARGES").id, fee, null, "Fees"));
  lines.push(sideOf(counter.id, -(amount + (type === "TRANSFER" ? fee : 0)), counterBranch, line.reference || null));
  const label = {
    CHARGE: ["رسوم بنكية", "Bank charges"],
    INTEREST: ["فائدة بنكية", "Bank interest"],
    TRANSFER: ["تحويل", "Transfer"],
    OTHER: ["بند كشف", "Statement item"],
  }[type];
  const text = String(body.description || "").trim();
  const j = await createDraft(orgId, user, {
    date: body.date || qatarDayKey(line.lineDate),
    description: text || `${label[0]}: ${line.description}`.slice(0, 500),
    descriptionEn: text || `${label[1]} (${recAcc.code}${counter ? ` ↔ ${counter.code}` : ""}): ${line.description}`.slice(0, 500),
    lines,
    kind: "MANUAL",
    submit: true,
    canControl: true,
  });
  await prisma.bankStatementLine.update({ where: { id: line.id }, data: { journalEntryId: j.id } });
  await writeAudit({ userId: user.sub, action: "BANKREC_JOURNAL", entityType: "JournalEntry", entityId: j.id, branchId: line.branchId, summary: `${j.number} prepared for statement line ${qatarDayKey(line.lineDate)} ${fmt(amount)} (${type})`, meta: { lineId: line.id, type, fee } });
  return j;
}

// ---------------------------------------------------------------- cash count

/** Cash count at a location: counted cash (dirhams) against the cash account at the end of the day. */
export async function createCashCount(orgId, user, { branchId, day, counted, note }) {
  await ensureChart(prisma, orgId);
  const cash = await prisma.account.findFirst({ where: { organizationId: orgId, systemKey: "CASH" } });
  await checkAccount(prisma, orgId, cash.id, branchId);
  const date = journalDate(day);
  const ledger = await ledgerBalance(prisma, orgId, cash.id, branchId, dayEnd(date));
  const diff = counted - ledger;
  let journal = null;
  if (diff !== 0) {
    const over = await prisma.account.findFirst({ where: { organizationId: orgId, systemKey: "CASH_OVER_SHORT" } });
    const branch = await prisma.branch.findUnique({ where: { id: branchId }, select: { name: true, nameEn: true } });
    journal = await createDraft(orgId, user, {
      date: qatarDayKey(date),
      description: `${diff > 0 ? "زيادة" : "عجز"} في عدّ النقد — ${branch?.name || ""}`,
      descriptionEn: `Cash count ${diff > 0 ? "over" : "short"} — ${branch?.nameEn || branch?.name || ""}`,
      lines: diff > 0
        ? [{ accountId: cash.id, debit: fmt(diff), branchId, memo: "Cash count" }, { accountId: over.id, credit: fmt(diff), branchId }]
        : [{ accountId: over.id, debit: fmt(-diff), branchId }, { accountId: cash.id, credit: fmt(-diff), branchId, memo: "Cash count" }],
      kind: "MANUAL",
      submit: true,
      canControl: true,
    });
  }
  const row = await prisma.bankReconciliation.create({
    data: { organizationId: orgId, kind: "CASH_COUNT", accountId: cash.id, branchId, statementDate: date, startDate: date, closingBalance: counted, ledgerBalance: ledger, difference: diff, status: diff ? "SUBMITTED" : "DONE", journalEntryId: journal?.id || null, note: note || null, createdByUserId: user.sub, ...(diff ? {} : { finalisedAt: new Date(), finalisedByUserId: user.sub }) },
  });
  await writeAudit({ userId: user.sub, action: "CASHCOUNT_CREATE", entityType: "BankReconciliation", entityId: row.id, branchId, summary: `${row.number} cash count ${qatarDayKey(date)}: counted ${fmt(counted)}, ledger ${fmt(ledger)}, difference ${fmt(diff)}${journal ? ` (${journal.number} for approval)` : ""}`, meta: { counted, ledger, diff, journalId: journal?.id || null } });
  return row;
}

/** Cash counts with their journal state (SUBMITTED → DONE once the journal is posted). */
export async function cashCounts(orgId, { branchId = null } = {}) {
  const rows = await prisma.bankReconciliation.findMany({ where: { organizationId: orgId, kind: "CASH_COUNT", ...(branchId ? { branchId } : {}) }, orderBy: { statementDate: "desc" }, take: 200 });
  const jIds = rows.map((r) => r.journalEntryId).filter(Boolean);
  const journals = jIds.length ? await prisma.journalEntry.findMany({ where: { id: { in: jIds } }, select: { id: true, number: true, status: true } }) : [];
  const jMap = new Map(journals.map((j) => [j.id, j]));
  const out = [];
  for (const r of rows) {
    const j = r.journalEntryId ? jMap.get(r.journalEntryId) || null : null;
    let status = r.status;
    if (r.status === "SUBMITTED" && j?.status === "POSTED") {
      await prisma.bankReconciliation.update({ where: { id: r.id }, data: { status: "DONE", finalisedAt: new Date() } });
      status = "DONE";
    } else if (r.status === "SUBMITTED" && !j) {
      await prisma.bankReconciliation.update({ where: { id: r.id }, data: { status: "CANCELLED" } });
      status = "CANCELLED";
    }
    out.push({ ...r, status, journal: j });
  }
  return out;
}
