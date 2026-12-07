import React, { useEffect, useMemo, useState } from "react";
import { api, editErrorMessage, isStaleEdit } from "../api/client.js";
import { useI18n } from "../context/LanguageContext.jsx";
import useUxDialog from "../components/useUxDialog.jsx";
import { useActiveBranchId } from "../context/BranchContext.jsx";
import { fromQatarInput, qatarTime, qatarToday, toQatarInput } from "../utils/qatarTime.js";

/** Mirrors the server's allowed booking status changes (FR-53, FR-54). */
const NEXT = {
  PENDING_PAYMENT: ["CANCELLED"],
  BOOKED: ["IN_PROGRESS", "NO_SHOW", "CANCELLED"],
  CONFIRMED: ["IN_PROGRESS", "NO_SHOW", "CANCELLED"],
  CHECKED_IN: ["IN_PROGRESS", "NO_SHOW", "CANCELLED"],
  IN_PROGRESS: ["DONE", "CANCELLED"],
};
const MOVABLE = ["PENDING_PAYMENT", "BOOKED", "CONFIRMED"];
import { statusLabel } from "../utils/statusLabels.js";
import { riyals, toDirhams } from "../utils/money.js";
import { SimpleReceipt } from "../components/docs/SimpleReceipt.jsx";

const inp = {
  padding: 12,
  borderRadius: 12,
  border: "1px solid var(--border)",
  background: "var(--bg)",
  color: "var(--text)",
};

/** Booking times are entered and shown in Qatar time (NFR-04). */
function toInputDateTimeLocal(d) {
  return toQatarInput(d);
}

/**
 * fix-rx: the booking receipt's lines — the package name in the UI language (falls back to the other
 * language; was "—" when the English name was empty or no package was chosen) and the home-visit fee.
 */
export function bookingReceiptLines(b, locale, t) {
  const s = b?.service;
  const name = (locale === "en" ? s?.nameEn || s?.name : s?.name || s?.nameEn) || t("rx.bookingNoPackage");
  const total = Number(b?.amount || 0);
  const fee = Math.min(Number(b?.homeFee || 0), total);
  const lines = [{ name, qty: 1, amount: Math.round((total - fee) * 100) / 100 }];
  if (fee > 0) lines.push({ name: t("rx.homeVisitFee"), qty: 1, amount: fee });
  return lines;
}

export default function Appointments() {
  const { t, locale } = useI18n();
  const dlg = useUxDialog();
  const branchId = useActiveBranchId();
  const showPetFields = true;
  const [customers, setCustomers] = useState([]);
  const [services, setServices] = useState([]);
  const [list, setList] = useState([]);
  const [day, setDay] = useState(qatarToday());
  const [msg, setMsg] = useState("");
  // fix-co: printable booking receipt (company header + logo)
  const [printBooking, setPrintBooking] = useState(null);
  const [form, setForm] = useState(() => {
    const start = new Date();
    start.setMinutes(start.getMinutes() + 60);
    const end = new Date(start);
    end.setMinutes(end.getMinutes() + 60);
    return {
      customerId: "",
      serviceId: "",
      petName: "",
      petType: "OTHER",
      startAt: toInputDateTimeLocal(start),
      endAt: toInputDateTimeLocal(end),
      notes: "",
      couponCode: "",
    };
  });
  // fix-re: price check of a generated coupon at the desk (server answer, before booking).
  const [couponQuote, setCouponQuote] = useState(null);
  const [couponMsg, setCouponMsg] = useState("");
  const checkCoupon = async () => {
    setCouponMsg("");
    setCouponQuote(null);
    try {
      setCouponQuote(await api("/api/appointments/coupon-quote", { method: "POST", body: { serviceId: form.serviceId, couponCode: form.couponCode, customerId: form.customerId || undefined } }));
    } catch (x) {
      setCouponMsg(x.message);
    }
  };

  const selectedService = useMemo(
    () => services.find((s) => s.id === form.serviceId) || null,
    [services, form.serviceId],
  );

  useEffect(() => {
    api("/api/customers").then(setCustomers).catch(() => setCustomers([]));
  }, []);

  useEffect(() => {
    const bid = branchId;
    if (!bid) return;
    const q = new URLSearchParams();
    q.set("branchId", bid);
    api(`/api/appointments/services?${q.toString()}`)
      .then(setServices)
      .catch(() => setServices([]));
  }, [branchId]);

  const loadAppointments = async () => {
    const bid = branchId;
    if (!bid) return;
    const q = new URLSearchParams();
    q.set("branchId", bid);
    q.set("day", day);
    const rows = await api(`/api/appointments?${q.toString()}`);
    setList(Array.isArray(rows) ? rows : []);
  };

  useEffect(() => {
    loadAppointments().catch(() => setList([]));
  }, [branchId, day]); // eslint-disable-line react-hooks/exhaustive-deps

  const createService = async () => {
    const bid = branchId;
    if (!bid) {
      setMsg(t("appointments.needBranch"));
      return;
    }
    // One form dialog instead of three prompts; duration follows the server's 10–360 minute range.
    const v = await dlg.form({
      title: t("dlg.newServiceTitle"),
      fields: [
        { name: "name", type: "text", label: t("appointments.promptServiceName"), maxLength: 120 },
        { name: "durationMin", type: "int", label: t("appointments.promptDuration"), min: 10, max: 360, defaultValue: "60" },
        { name: "price", type: "money", allowZero: true, label: `${t("appointments.promptPrice")} (QAR)`, defaultValue: "80" },
      ],
      confirmLabel: t("dlg.addService"),
      testId: "dlg-new-service",
    });
    if (!v) return;
    const name = v.name;
    const durationMin = Number(v.durationMin);
    const price = Number(v.price);
    setMsg("");
    try {
      const row = await api("/api/appointments/services", {
        method: "POST",
        body: { branchId: bid, name: name.trim(), durationMin, price },
      });
      setServices((prev) => [...prev, row].sort((a, b) => a.name.localeCompare(b.name)));
      setMsg(t("appointments.msgServiceCreated"));
    } catch (x) {
      setMsg(x.message || t("appointments.msgCreateFail"));
    }
  };

  const onServiceChange = (serviceId) => {
    setForm((f) => {
      const svc = services.find((s) => s.id === serviceId);
      if (!svc) return { ...f, serviceId };
      const start = new Date(fromQatarInput(f.startAt) || Date.now());
      const end = new Date(start.getTime() + Number(svc.durationMin || 60) * 60 * 1000);
      return { ...f, serviceId, endAt: toInputDateTimeLocal(end) };
    });
  };

  const submit = async (e) => {
    e.preventDefault();
    setMsg("");
    try {
      const bid = branchId;
      await api("/api/appointments", {
        method: "POST",
        body: {
          branchId: bid,
          customerId: form.customerId || undefined,
          serviceId: form.serviceId || undefined,
          petName: form.petName || undefined,
          petType: form.petType,
          startAt: fromQatarInput(form.startAt),
          endAt: fromQatarInput(form.endAt),
          notes: form.notes || undefined,
          couponCode: form.couponCode.trim() || undefined,
        },
      });
      setForm((f) => ({ ...f, couponCode: "" }));
      setCouponQuote(null);
      // Show the day the booking was made for, so it is visible straight away.
      const bookedDay = String(form.startAt || "").slice(0, 10);
      if (bookedDay && bookedDay !== day) setDay(bookedDay);
      else await loadAppointments();
      setMsg(t("appointments.msgCreated"));
    } catch (x) {
      setMsg(x.message || t("appointments.msgCreateFail"));
    }
  };

  const fail = (x) => setMsg(x.message);
  const resolve = (id, accept) =>
    api(`/api/appointments/${id}/resolve-payment`, { method: "POST", body: { accept } }).then(loadAppointments).catch(fail);
  /** FR-76: the server asks the gateway; a paid result confirms through the webhook's checks. */
  const checkPayment = (id) =>
    api(`/api/appointments/${id}/check-payment`, { method: "POST", body: {} })
      .then((r) => { setMsg(t("shop.checkPaymentResult", { status: r.gatewayStatus, outcome: r.outcome })); return loadAppointments(); })
      .catch(fail);
  const paidLeft = (a) => {
    const rows = a.payments || [];
    // Whole dirhams (NFR-03), shown in riyals.
    const inn = rows.filter((p) => p.kind === "PAYMENT" && ["CAPTURED", "REJECTED"].includes(p.status)).reduce((s, p) => s + toDirhams(p.amount), 0);
    const out = rows.filter((p) => p.kind === "REFUND" && ["CAPTURED", "PENDING"].includes(p.status)).reduce((s, p) => s + toDirhams(p.amount), 0);
    return riyals(inn - out);
  };
  const refund = async (a) => {
    const max = paidLeft(a).toFixed(2);
    const v = await dlg.form({ title: t("dlg.refundTitle", { ref: a.reference || a.id }), fields: [{ name: "amount", type: "money", label: t("shop.refundAmount"), max, defaultValue: max }], confirmLabel: t("shop.refund"), danger: true, testId: "dlg-booking-refund" });
    if (!v) return;
    const amount = v.amount;
    api(`/api/appointments/${a.id}/refund`, { method: "POST", body: { amount: Number(amount) } }).then(loadAppointments).catch(fail);
  };

  /** NFR-13: changes send the booking version shown; a stale copy shows the notice and reloads. */
  const editFailed = (x, fallbackKey) => {
    setMsg(isStaleEdit(x) ? editErrorMessage(x, t) : x.message || t(fallbackKey));
    if (isStaleEdit(x)) loadAppointments().catch(() => {});
  };

  const setStatus = async (a, status) => {
    try {
      await api(`/api/appointments/${a.id}`, {
        method: "PATCH",
        body: { status, version: a.version },
      });
      await loadAppointments();
    } catch (x) {
      editFailed(x, "appointments.msgStatusFail");
    }
  };

  return (
    <div style={{ display: "grid", gap: 16 }}>
      <h1 style={{ margin: 0 }}>{t("appointments.title")}</h1>
      <p style={{ margin: 0, color: "var(--muted)" }}>{t("appointments.intro")}</p>

      <form className="card" onSubmit={submit} style={{ display: "grid", gap: 10 }}>
        <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
          <select
            aria-label={t("appointments.customerOptional")}
            value={form.customerId}
            onChange={(e) => setForm((f) => ({ ...f, customerId: e.target.value }))}
            style={{ ...inp, minWidth: 180 }}
          >
            <option value="">{t("appointments.customerOptional")}</option>
            {customers.map((c) => (
              <option key={c.id} value={c.id}>
                {c.name}
              </option>
            ))}
          </select>
          <select
            aria-label={t("appointments.service")}
            value={form.serviceId}
            onChange={(e) => onServiceChange(e.target.value)}
            style={{ ...inp, minWidth: 180 }}
          >
            <option value="">{t("appointments.service")}</option>
            {services.map((s) => (
              <option key={s.id} value={s.id}>
                {locale === "en" ? s.nameEn || s.name : s.name}
              </option>
            ))}
          </select>
          <button type="button" className="btn-touch" onClick={createService}>
            {t("appointments.addService")}
          </button>
        </div>

        <div style={{ display: "flex", gap: 8, flexWrap: "wrap" }}>
          {showPetFields ? (
            <>
              <input
                style={{ ...inp, minWidth: 150 }}
                value={form.petName}
                onChange={(e) => setForm((f) => ({ ...f, petName: e.target.value }))}
                placeholder={t("appointments.petNamePh")}
                aria-label={t("appointments.petNamePh")}
              />
              <select
                value={form.petType}
                onChange={(e) => setForm((f) => ({ ...f, petType: e.target.value }))}
                style={{ ...inp, minWidth: 120 }}
              >
                <option value="CAT">{t("pet.cat")}</option>
                <option value="DOG">{t("pet.dog")}</option>
                <option value="OTHER">{t("pet.other")}</option>
              </select>
            </>
          ) : null}
          <input
            type="datetime-local"
            aria-label={t("appointments.startAt")}
            title={t("appointments.startAt")}
            value={form.startAt}
            onChange={(e) => setForm((f) => ({ ...f, startAt: e.target.value }))}
            style={{ ...inp }}
          />
          <input
            type="datetime-local"
            aria-label={t("appointments.endAt")}
            title={t("appointments.endAt")}
            value={form.endAt}
            onChange={(e) => setForm((f) => ({ ...f, endAt: e.target.value }))}
            style={{ ...inp }}
          />
        </div>
        {selectedService ? (
          <div style={{ color: "var(--muted)", fontSize: 13 }}>
            {t("appointments.serviceSummary", {
              name: selectedService.name,
              min: String(selectedService.durationMin ?? ""),
              price: Number(selectedService.price).toFixed(2),
            })}
          </div>
        ) : null}
        <div style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center" }}>
          <input
            style={{ ...inp, minWidth: 0, flex: "1 1 180px" }}
            name="couponCode"
            dir="ltr"
            value={form.couponCode}
            onChange={(e) => { setForm((f) => ({ ...f, couponCode: e.target.value })); setCouponQuote(null); setCouponMsg(""); }}
            placeholder={t("cp.codeField")}
            aria-label={t("cp.codeField")}
          />
          <button type="button" className="btn-touch" onClick={checkCoupon} disabled={!form.couponCode.trim()}>{t("cp.check")}</button>
        </div>
        {couponQuote ? (
          <div data-testid="desk-coupon-ok" style={{ color: "#067647", fontSize: 13 }}>
            {couponQuote.coupon ? t("cp.applied", { c: couponQuote.coupon.code, d: Number(couponQuote.discount).toFixed(2) }) : null}
            {" · "}{t("cp.priceLine", { g: Number(couponQuote.gross).toFixed(2), d: Number(couponQuote.discount).toFixed(2), t: Number(couponQuote.total).toFixed(2) })}
          </div>
        ) : null}
        {couponMsg ? <div role="alert" data-testid="desk-coupon-error" style={{ color: "var(--danger, #b42318)", fontSize: 13 }}>{couponMsg}</div> : null}
        <textarea
          style={{ ...inp, minHeight: 70 }}
          value={form.notes}
          onChange={(e) => setForm((f) => ({ ...f, notes: e.target.value }))}
          placeholder={t("appointments.notesPh")}
        />
        <button type="submit" className="btn-touch" style={{ background: "var(--accent)", color: "#fff" }}>
          {t("appointments.create")}
        </button>
        {msg ? <div style={{ color: "var(--muted)" }}>{msg}</div> : null}
      </form>

      <div className="card" style={{ display: "grid", gap: 10 }}>
        <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap" }}>
          <strong>{t("appointments.todayTitle")}</strong>
          <input type="date" aria-label={t("appointments.todayTitle")} value={day} onChange={(e) => setDay(e.target.value)} style={inp} />
          <button type="button" className="btn-touch" onClick={() => loadAppointments()}>
            {t("appointments.refresh")}
          </button>
        </div>
        {printBooking ? (
          <SimpleReceipt
            docKey="booking-receipt"
            kind="booking"
            title={t("co.bookingReceipt")}
            reference={printBooking.reference || String(printBooking.id).slice(-8).toUpperCase()}
            date={printBooking.startAt}
            facts={[
              [t("co.time"), `${qatarTime(printBooking.startAt, locale)} - ${qatarTime(printBooking.endAt, locale)}`],
              [t("co.customer"), `${printBooking.customer?.name || t("appointments.walkIn")}${printBooking.customer?.phone ? ` · ${printBooking.customer.phone}` : ""}`, "", "customer"],
              printBooking.petName ? [t("co.pet"), printBooking.petName] : null,
              [t("co.status"), statusLabel("booking", printBooking.status, locale)],
              [t("co.paid"), `${Number(printBooking.amountPaid || 0).toFixed(2)} ${t("common.currency")}`, "", "payment"],
            ]}
            lines={bookingReceiptLines(printBooking, locale, t)}
            total={printBooking.amount}
            onClose={() => setPrintBooking(null)}
          />
        ) : null}
        <div style={{ overflowX: "auto" }}>
          <table style={{ width: "100%", borderCollapse: "collapse", fontSize: 13 }}>
            <thead>
              <tr style={{ color: "var(--muted)", textAlign: "start" }}>
                <th style={th}>{t("appointments.thTime")}</th>
                <th style={th}>{t("appointments.thCustomerPet")}</th>
                <th style={th}>{t("appointments.thService")}</th>
                <th style={th}>{t("appointments.thStatus")}</th>
                <th style={th}>{t("appointments.thQuick")}</th>
              </tr>
            </thead>
            <tbody>
              {list.map((a) => (
                <tr key={a.id}>
                  <td style={td}>
                    {qatarTime(a.startAt, locale)} - {qatarTime(a.endAt, locale)}
                    <div style={{ color: "var(--muted)" }}>{a.reference}</div>
                  </td>
                  <td style={td}>
                    {a.customer?.name || t("appointments.walkIn")} {a.petName ? `• ${a.petName}` : ""}
                  </td>
                  <td style={td}>
                    {(locale === "en" ? a.service?.nameEn || a.service?.name : a.service?.name) || "—"}
                    {Number(a.amount) > 0 ? <div style={{ color: "var(--muted)" }}>{t("cp.deskAmount", { a: Number(a.amount).toFixed(2) })}</div> : null}
                    {a.couponCode ? <div data-coupon={a.couponCode} style={{ color: "#067647" }}>{t("cp.couponOnBooking", { c: a.couponCode, d: Number(a.couponDiscount).toFixed(2) })}</div> : null}
                  </td>
                  <td style={td}>
                    {statusLabel("booking", a.status, locale)}
                    {Number(a.amountPaid) > 0 ? <div style={{ color: "var(--muted)" }}>{t("shop.paid")} {Number(a.amountPaid).toFixed(2)}</div> : null}
                    {a.gatewayPaymentId && (a.status === "PENDING_PAYMENT" || a.paymentReview) ? (
                      <button className="btn-touch" type="button" onClick={() => checkPayment(a.id)}>{t("shop.checkPayment")}</button>
                    ) : null}
                    {a.paymentReview ? (
                      <div style={{ color: "var(--danger, #b42318)" }}>
                        <strong>{t(`shop.reviewReason.${a.paymentReviewReason || "AMOUNT_MISMATCH"}`)}</strong>
                        <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
                          <button className="btn-touch" type="button" onClick={() => resolve(a.id, true)}>{t("shop.keepPayment")}</button>
                          <button className="btn-touch" type="button" onClick={() => resolve(a.id, false)}>{t("shop.refundPayment")}</button>
                        </div>
                      </div>
                    ) : null}
                  </td>
                  <td style={td}>
                    <div style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
                      <button className="btn-touch" type="button" data-testid="booking-print" onClick={() => setPrintBooking(a)}>{t("co.print")}</button>
                      {(NEXT[a.status] || []).includes("IN_PROGRESS") ? (
                        <button className="btn-touch" type="button" onClick={() => setStatus(a, "IN_PROGRESS")}>
                          {t("shop.inProgress")}
                        </button>
                      ) : null}
                      {(NEXT[a.status] || []).includes("DONE") ? (
                        <button className="btn-touch" type="button" onClick={() => setStatus(a, "DONE")}>
                          {t("appointments.done")}
                        </button>
                      ) : null}
                      {(NEXT[a.status] || []).includes("NO_SHOW") ? (
                        <button className="btn-touch" type="button" onClick={() => setStatus(a, "NO_SHOW")}>
                          {t("shop.noShow")}
                        </button>
                      ) : null}
                      {MOVABLE.includes(a.status) ? (
                        <button className="btn-touch" type="button" onClick={async () => {
                          const v = await dlg.form({
                            title: t("dlg.moveTitle"),
                            fields: [{ name: "startAt", type: "datetime", label: `${t("shop.moveBooking")} (${t("shop.qatarTime")})`, hint: t("dlg.moveHint"), defaultValue: toQatarInput(a.startAt) }],
                            confirmLabel: t("shop.move"),
                            testId: "dlg-booking-move",
                          });
                          if (!v) return;
                          const next = v.startAt;
                          const start = fromQatarInput(next.trim().slice(0, 16));
                          if (!start) return;
                          api(`/api/appointments/${a.id}`, { method: "PATCH", body: { startAt: start, version: a.version } }).then(loadAppointments).catch((x) => editFailed(x, "appointments.msgStatusFail"));
                        }}>
                          {t("shop.move")}
                        </button>
                      ) : null}
                      {(NEXT[a.status] || []).includes("CANCELLED") ? (
                        <button className="btn-touch" type="button" onClick={() => setStatus(a, "CANCELLED")}>
                          {t("appointments.cancel")}
                        </button>
                      ) : null}
                      {paidLeft(a) > 0 ? (
                        <button className="btn-touch" type="button" onClick={() => refund(a)}>
                          {t("shop.refund")}
                        </button>
                      ) : null}
                    </div>
                  </td>
                </tr>
              ))}
              {!list.length ? (
                <tr>
                  <td style={td} colSpan={6}>
                    {t("appointments.emptyDay")}
                  </td>
                </tr>
              ) : null}
            </tbody>
          </table>
        </div>
      </div>
      {dlg.element}
    </div>
  );
}

const th = { padding: "8px 6px", borderBottom: "1px solid var(--border)" };
const td = { padding: "8px 6px", borderBottom: "1px solid var(--border)" };
