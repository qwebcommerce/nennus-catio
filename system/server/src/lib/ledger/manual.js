/**
 * fix-gl: manual journals and opening balances (maker-checker).
 *   DRAFT → SUBMITTED → POSTED (approved) or REJECTED (with a reason; the maker may edit it back
 *   to a draft and submit again). Approval needs accounting → edit and a different person than the
 *   maker, except the top admin. Control accounts (AR, AP, inventory …) are refused in manual
 *   journals unless the maker holds accounting → refund (opening balances may use them).
 *   A posted journal is reversed (accounting → delete), never edited.
 * Opening balances are one OPENING journal through the same approval; when it is approved the
 * customer and supplier debts are also written to the customer accounts (ADJUSTMENT "GL:…") and as
 * supplier bills (reference "GL:…") so the subledgers agree with the ledger.
 */
import { prisma } from "../prisma.js";
import { fail } from "../bizError.js";
import { toDirhams } from "../money.js";
import { writeAudit } from "../auditLog.js";
import { qatarDayStart } from "../qatarTime.js";
import { lockLedger, newId, normaliseLines, totals } from "./engine.js";
import { periodResolver, qatarMonthOf } from "./periods.js";
import { ensureChart } from "./chart.js";

const TX = { maxWait: 20000, timeout: 60000 };
const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;

/** Noon of a Qatar day: a manual journal's date (inside its Qatar month whatever the time zone). */
export function journalDate(day) {
  const s = String(day || "").trim().slice(0, 10);
  if (!DAY_RE.test(s)) throw fail(400, "JOURNAL_DATE_INVALID", "تاريخ القيد غير صالح", "The journal date is not valid");
  const t = qatarDayStart(s);
  if (Number.isNaN(t.getTime())) throw fail(400, "JOURNAL_DATE_INVALID", "تاريخ القيد غير صالح", "The journal date is not valid");
  return new Date(t.getTime() + 9 * 3600000);
}

/**
 * Checks and normalises the lines of a manual / opening journal (amounts in riyals in the API).
 * Returns [{ accountId, debit, credit, branchId, customerId, supplierId, memo }] in dirhams.
 */
export async function checkLines(db, orgId, rawLines, { kind = "MANUAL", canControl = false } = {}) {
  if (!Array.isArray(rawLines) || rawLines.length < 2) {
    throw fail(400, "JOURNAL_LINES_REQUIRED", "القيد يحتاج سطرين على الأقل (مدين ودائن)", "A journal needs at least two lines (a debit and a credit)");
  }
  if (rawLines.length > 200) throw fail(400, "JOURNAL_TOO_MANY_LINES", "عدد أسطر القيد كبير جداً (200 كحد أقصى)", "Too many lines (at most 200)");
  const ids = [...new Set(rawLines.map((l) => String(l?.accountId || "")))];
  const accounts = await db.account.findMany({ where: { organizationId: orgId, id: { in: ids } } });
  const byId = new Map(accounts.map((a) => [a.id, a]));
  const branchIds = [...new Set(rawLines.map((l) => l?.branchId).filter(Boolean).map(String))];
  const customerIds = [...new Set(rawLines.map((l) => l?.customerId).filter(Boolean).map(String))];
  const supplierIds = [...new Set(rawLines.map((l) => l?.supplierId).filter(Boolean).map(String))];
  const [branches, customers, suppliers] = await Promise.all([
    branchIds.length ? db.branch.findMany({ where: { organizationId: orgId, id: { in: branchIds } }, select: { id: true } }) : [],
    customerIds.length ? db.customer.findMany({ where: { organizationId: orgId, id: { in: customerIds } }, select: { id: true } }) : [],
    supplierIds.length ? db.supplier.findMany({ where: { organizationId: orgId, id: { in: supplierIds } }, select: { id: true } }) : [],
  ]);
  if (branches.length !== branchIds.length) throw fail(400, "JOURNAL_LOCATION_INVALID", "الموقع غير موجود", "Unknown location");
  if (customers.length !== customerIds.length) throw fail(400, "JOURNAL_CUSTOMER_INVALID", "العميل غير موجود", "Unknown customer");
  if (suppliers.length !== supplierIds.length) throw fail(400, "JOURNAL_SUPPLIER_INVALID", "المورد غير موجود", "Unknown supplier");
  const out = [];
  rawLines.forEach((raw, i) => {
    const account = byId.get(String(raw?.accountId || ""));
    if (!account) throw fail(400, "JOURNAL_ACCOUNT_INVALID", "الحساب غير موجود", "Unknown account", { line: i + 1 });
    if (account.isGroup) throw fail(400, "JOURNAL_GROUP_ACCOUNT", "لا يمكن القيد على حساب رئيسي (عنوان مجموعة)", "A heading account cannot be posted to", { line: i + 1 });
    if (!account.active) throw fail(400, "JOURNAL_ACCOUNT_INACTIVE", "الحساب غير نشط", "The account is inactive", { line: i + 1 });
    if (account.isControl && kind === "MANUAL" && !canControl) {
      throw fail(403, "JOURNAL_CONTROL_ACCOUNT", "هذا حساب رقابي يرحّله النظام فقط (يحتاج صلاحية المحاسبة ← إقفال وحسابات رقابية)", "This is a control account posted by the system (needs Accounting → close & control accounts)", { line: i + 1, account: account.code });
    }
    const debit = raw?.debit != null && String(raw.debit).trim() !== "" ? toDirhams(raw.debit) : 0;
    const credit = raw?.credit != null && String(raw.credit).trim() !== "" ? toDirhams(raw.credit) : 0;
    if (debit == null || credit == null || debit < 0 || credit < 0) throw fail(400, "AMOUNT_INVALID", "المبلغ غير صالح (رقمان عشريان كحد أقصى)", "Invalid amount (at most 2 decimals)", { line: i + 1 });
    if ((debit > 0) === (credit > 0)) throw fail(400, "JOURNAL_LINE_SIDE", "كل سطر إما مدين أو دائن بمبلغ أكبر من صفر", "Each line is either a debit or a credit above zero", { line: i + 1 });
    if (kind === "OPENING" && account.systemKey === "AR" && !raw?.customerId) throw fail(400, "JOURNAL_CUSTOMER_REQUIRED", "اختر العميل لرصيد الذمم", "Choose the customer for a receivable", { line: i + 1 });
    if (kind === "OPENING" && account.systemKey === "AP" && !raw?.supplierId) throw fail(400, "JOURNAL_SUPPLIER_REQUIRED", "اختر المورد لرصيد الذمم الدائنة", "Choose the supplier for a payable", { line: i + 1 });
    if (kind === "OPENING" && account.systemKey === "AP" && debit > 0) throw fail(400, "JOURNAL_SUPPLIER_DEBIT", "رصيد المورد الافتتاحي يكون دائناً (مبلغ ندين به)", "A supplier opening balance is a credit (money we owe)", { line: i + 1 });
    out.push({
      accountId: account.id,
      debit,
      credit,
      branchId: raw?.branchId ? String(raw.branchId) : null,
      customerId: raw?.customerId ? String(raw.customerId) : null,
      supplierId: raw?.supplierId ? String(raw.supplierId) : null,
      memo: raw?.memo != null && String(raw.memo).trim() ? String(raw.memo).trim().slice(0, 300) : null,
      account,
    });
  });
  const t = totals(normaliseLines(out));
  if (t.debit !== t.credit) {
    throw fail(400, "JOURNAL_UNBALANCED", "القيد غير متوازن: مجموع المدين لا يساوي مجموع الدائن", "The journal does not balance: debits and credits differ", { debit: t.debit, credit: t.credit });
  }
  return out;
}

const lineRows = (orgId, journalEntryId, lines) =>
  lines.map((l, i) => ({
    id: newId("cjl"),
    organizationId: orgId,
    journalEntryId,
    accountId: l.accountId,
    lineNo: i + 1,
    debit: l.debit,
    credit: l.credit,
    branchId: l.branchId,
    customerId: l.customerId,
    supplierId: l.supplierId,
    memo: l.memo,
  }));

/** Creates a draft (or submitted, with submit = true) manual / opening journal. */
export async function createDraft(orgId, user, { date, description, descriptionEn, lines, kind = "MANUAL", submit = false, canControl = false }) {
  const entryDate = journalDate(date);
  const desc = String(description || "").trim();
  if (!desc) throw fail(400, "JOURNAL_DESCRIPTION_REQUIRED", "اكتب وصف القيد", "Enter a description");
  const checked = await checkLines(prisma, orgId, lines, { kind, canControl });
  return prisma.$transaction(async (tx) => {
    const id = newId("cje");
    const t = totals(checked);
    const row = await tx.journalEntry.create({
      data: {
        id,
        organizationId: orgId,
        entryDate,
        eventDate: entryDate,
        description: desc.slice(0, 500),
        descriptionEn: descriptionEn ? String(descriptionEn).trim().slice(0, 500) : null,
        kind,
        status: submit ? "SUBMITTED" : "DRAFT",
        autoGenerated: false,
        totalDebit: t.debit,
        totalCredit: t.credit,
        createdByUserId: user.sub,
        ...(submit ? { submittedByUserId: user.sub, submittedAt: new Date() } : {}),
      },
    });
    await tx.journalLine.createMany({ data: lineRows(orgId, id, checked) });
    await writeAudit({ userId: user.sub, action: kind === "OPENING" ? "OPENING_BALANCES_CREATE" : "JOURNAL_CREATE", entityType: "JournalEntry", entityId: id, summary: `${row.number} ${desc} (${t.debit / 100})${submit ? " submitted" : ""}`, meta: { total: t.debit, lines: checked.length, kind, submit } }, tx);
    if (submit) await writeAudit({ userId: user.sub, action: "JOURNAL_SUBMIT", entityType: "JournalEntry", entityId: id, summary: `${row.number} submitted for approval` }, tx);
    return row;
  }, TX);
}

async function loadOwn(tx, orgId, id) {
  const j = await tx.journalEntry.findFirst({ where: { id, organizationId: orgId } });
  if (!j) throw fail(404, "JOURNAL_NOT_FOUND", "القيد غير موجود", "Journal not found");
  return j;
}

function assertVersion(j, version) {
  if (version == null || version === "") throw fail(428, "VERSION_REQUIRED", "أعد تحميل الصفحة وحاول مرة أخرى (رقم النسخة مطلوب)", "Reload and try again (the record version is required)");
  if (Number(version) !== j.version) {
    throw fail(409, "STALE_EDIT", "تم تعديل هذا السجل من قِبل شخص آخر. أعد التحميل وحاول مرة أخرى.", "This record was changed by someone else. Reload and try again.", { currentVersion: j.version });
  }
}

/** Edits a draft or rejected journal (its maker only); it goes back to DRAFT. */
export async function updateDraft(orgId, user, id, { version, date, description, descriptionEn, lines, canControl = false }) {
  return prisma.$transaction(async (tx) => {
    const j = await loadOwn(tx, orgId, id);
    assertVersion(j, version);
    if (!["DRAFT", "REJECTED"].includes(j.status)) throw fail(409, "JOURNAL_NOT_EDITABLE", "يمكن تعديل المسودة أو القيد المرفوض فقط", "Only a draft or a rejected journal can be edited");
    if (j.createdByUserId !== user.sub && user.role !== "ADMIN") throw fail(403, "JOURNAL_NOT_YOURS", "يعدّل القيدَ من أعدّه فقط", "Only the person who prepared the journal can edit it");
    const checked = await checkLines(tx, orgId, lines, { kind: j.kind, canControl });
    const entryDate = date ? journalDate(date) : j.entryDate;
    const t = totals(checked);
    await tx.journalLine.deleteMany({ where: { journalEntryId: id } });
    await tx.journalLine.createMany({ data: lineRows(orgId, id, checked) });
    const row = await tx.journalEntry.update({
      where: { id },
      data: {
        entryDate,
        eventDate: entryDate,
        description: description != null ? String(description).trim().slice(0, 500) || j.description : j.description,
        descriptionEn: descriptionEn !== undefined ? (descriptionEn ? String(descriptionEn).trim().slice(0, 500) : null) : j.descriptionEn,
        totalDebit: t.debit,
        totalCredit: t.credit,
        status: "DRAFT",
        rejectedAt: null,
        rejectedByUserId: null,
        rejectReason: null,
      },
    });
    await writeAudit({ userId: user.sub, action: "JOURNAL_EDIT", entityType: "JournalEntry", entityId: id, summary: `${j.number} edited (${t.debit / 100})`, meta: { total: t.debit, lines: checked.length } }, tx);
    return row;
  }, TX);
}

export async function submitJournal(orgId, user, id, { version }) {
  return prisma.$transaction(async (tx) => {
    const j = await loadOwn(tx, orgId, id);
    assertVersion(j, version);
    if (j.status !== "DRAFT") throw fail(409, "JOURNAL_NOT_DRAFT", "يمكن إرسال المسودة فقط للموافقة", "Only a draft can be submitted for approval");
    if (j.createdByUserId !== user.sub && user.role !== "ADMIN") throw fail(403, "JOURNAL_NOT_YOURS", "يرسل القيدَ من أعدّه فقط", "Only the person who prepared the journal can submit it");
    const row = await tx.journalEntry.update({ where: { id }, data: { status: "SUBMITTED", submittedByUserId: user.sub, submittedAt: new Date() } });
    await writeAudit({ userId: user.sub, action: "JOURNAL_SUBMIT", entityType: "JournalEntry", entityId: id, summary: `${j.number} submitted for approval` }, tx);
    return row;
  }, TX);
}

export async function rejectJournal(orgId, user, id, { version, reason }) {
  const why = String(reason || "").trim();
  if (!why) throw fail(400, "JOURNAL_REJECT_REASON", "اكتب سبب الرفض", "Enter the reason for the rejection");
  return prisma.$transaction(async (tx) => {
    const j = await loadOwn(tx, orgId, id);
    assertVersion(j, version);
    if (j.status !== "SUBMITTED") throw fail(409, "JOURNAL_NOT_SUBMITTED", "القيد ليس بانتظار الموافقة", "The journal is not waiting for approval");
    if (j.createdByUserId === user.sub && user.role !== "ADMIN") throw fail(403, "JOURNAL_SELF_APPROVE", "لا يمكنك اعتماد أو رفض قيد أعددته بنفسك؛ يعتمده محاسب آخر أو المشرف أو المشرف الأعلى", "You cannot approve or reject a journal you prepared; another accountant, the supervisor or the top admin does");
    const row = await tx.journalEntry.update({ where: { id }, data: { status: "REJECTED", rejectedByUserId: user.sub, rejectedAt: new Date(), rejectReason: why.slice(0, 500) } });
    await writeAudit({ userId: user.sub, action: "JOURNAL_REJECT", entityType: "JournalEntry", entityId: id, summary: `${j.number} rejected: ${why}`, meta: { reason: why } }, tx);
    return row;
  }, TX);
}

/** Approves and posts. Opening balances also write the customer / supplier subledgers. */
export async function approveJournal(orgId, user, id, { version }) {
  await ensureChart(prisma, orgId);
  return prisma.$transaction(async (tx) => {
    await lockLedger(tx, orgId);
    const j = await loadOwn(tx, orgId, id);
    assertVersion(j, version);
    if (j.status !== "SUBMITTED") throw fail(409, "JOURNAL_NOT_SUBMITTED", "القيد ليس بانتظار الموافقة", "The journal is not waiting for approval");
    if (j.createdByUserId === user.sub && user.role !== "ADMIN") throw fail(403, "JOURNAL_SELF_APPROVE", "لا يمكنك اعتماد أو رفض قيد أعددته بنفسك؛ يعتمده محاسب آخر أو المشرف أو المشرف الأعلى", "You cannot approve or reject a journal you prepared; another accountant, the supervisor or the top admin does");
    const lines = await tx.journalLine.findMany({ where: { journalEntryId: id }, include: { account: true }, orderBy: { lineNo: "asc" } });
    for (const l of lines) {
      if (!l.account.active || l.account.isGroup) throw fail(400, "JOURNAL_ACCOUNT_INACTIVE", "الحساب غير نشط", "The account is inactive", { account: l.account.code });
    }
    const t = totals(lines);
    if (t.debit !== t.credit || lines.length < 2) throw fail(400, "JOURNAL_UNBALANCED", "القيد غير متوازن: مجموع المدين لا يساوي مجموع الدائن", "The journal does not balance: debits and credits differ");
    const period = await periodResolver(tx, orgId).strict(j.entryDate);
    if (period.status !== "OPEN") throw fail(409, "PERIOD_CLOSED", "الفترة المحاسبية لهذا التاريخ مقفلة؛ اختر تاريخاً في فترة مفتوحة", "The accounting period of this date is closed; choose a date in an open period", { year: period.year, month: period.month, status: period.status });
    const now = new Date();
    const row = await tx.journalEntry.update({
      where: { id },
      data: { status: "POSTED", periodId: period.id, approvedByUserId: user.sub, approvedAt: now, postedAt: now, totalDebit: t.debit, totalCredit: t.credit, sourceType: j.kind === "OPENING" ? "OPENING" : "MANUAL", sourceId: id, event: "POST" },
    });
    await tx.postingAudit.create({
      data: { id: newId("cpa"), organizationId: orgId, journalEntryId: id, number: j.number, kind: j.kind, sourceType: row.sourceType, sourceId: id, event: "POST", entryDate: j.entryDate, eventDate: j.entryDate, periodId: period.id, totalDebit: t.debit, totalCredit: t.credit, lineCount: lines.length, userId: user.sub },
    });
    if (j.kind === "OPENING") await openingSubledgers(tx, orgId, user, row, lines);
    await writeAudit({ userId: user.sub, action: "JOURNAL_APPROVE", entityType: "JournalEntry", entityId: id, summary: `${j.number} approved and posted (${t.debit / 100})`, meta: { total: t.debit, maker: j.createdByUserId, kind: j.kind } }, tx);
    return row;
  }, TX);
}

/** Opening customer debts → customer accounts; supplier debts → supplier bills (marked GL:). */
async function openingSubledgers(tx, orgId, user, j, lines) {
  for (const l of lines) {
    if (l.account.systemKey === "AR" && l.customerId) {
      const amount = l.debit - l.credit;
      await tx.customerAccountLedger.create({
        data: { organizationId: orgId, customerId: l.customerId, branchId: l.branchId, entryType: "ADJUSTMENT", amount, note: `GL:${j.number} Opening balance`, createdByUserId: user.sub },
      });
      await tx.customer.update({ where: { id: l.customerId }, data: { accountBalance: { increment: amount } } });
    }
    if (l.account.systemKey === "AP" && l.supplierId && l.credit > 0) {
      await tx.supplierBill.create({
        data: { organizationId: orgId, supplierId: l.supplierId, amount: l.credit, kind: "GOODS", reference: `GL:${j.number}`, note: "Opening balance", dueDate: new Date(`${new Date(j.entryDate.getTime() + 3 * 3600000).toISOString().slice(0, 10)}T00:00:00Z`), userId: user.sub },
      });
    }
  }
}

/** Deletes a draft or rejected journal (its maker). */
export async function deleteDraft(orgId, user, id, { version }) {
  return prisma.$transaction(async (tx) => {
    const j = await loadOwn(tx, orgId, id);
    assertVersion(j, version);
    if (!["DRAFT", "REJECTED"].includes(j.status)) throw fail(409, "JOURNAL_NOT_EDITABLE", "يمكن حذف المسودة أو القيد المرفوض فقط", "Only a draft or a rejected journal can be deleted");
    if (j.createdByUserId !== user.sub && user.role !== "ADMIN") throw fail(403, "JOURNAL_NOT_YOURS", "يحذف القيدَ من أعدّه فقط", "Only the person who prepared the journal can delete it");
    const files = await tx.businessFile.count({ where: { journalEntryId: id } });
    if (files) await tx.businessFile.updateMany({ where: { journalEntryId: id }, data: { journalEntryId: null } });
    await tx.journalLine.deleteMany({ where: { journalEntryId: id } });
    await tx.journalEntry.delete({ where: { id } });
    await writeAudit({ userId: user.sub, action: "JOURNAL_DELETE", entityType: "JournalEntry", entityId: id, summary: `${j.number} draft deleted` }, tx);
    return { ok: true };
  }, TX);
}

export { qatarMonthOf };
