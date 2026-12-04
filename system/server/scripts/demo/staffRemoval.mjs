/**
 * fix-ux demo: a former shop assistant who parked a cart at the till and later left. The owner
 * removed the account (Users → Delete): it has history, so it is archived — listed under
 * "Show removed" with its old email, its name stays on the parked cart and the audit log
 * (USER_REMOVE), and it can never sign in. Everything goes through the API and is removed with
 * the rest of the demo.
 */
import crypto from "crypto";

export function planStaffRemovalDemo(h) {
  const { at, api, owner, S, L, ctx } = h;
  let former = null;
  at(-10, "09:40", "set former staff member (parks a cart)", async () => {
    const r = await api("POST", "/api/users", {
      email: "demo.former@example.com",
      password: crypto.randomBytes(24).toString("base64url"),
      name: "خالد المري",
      nameEn: "Khalid Al Marri",
      role: "SALES",
      branchId: L.shop,
    }, owner, { raw: true });
    if (r.status !== 201) return;
    former = r.json;
    const tok = ctx.signToken({ sub: former.id, typ: "staff", organizationId: ctx.org.id, sv: 0 });
    const it = S.items.find((x) => x.takesStock && !x.isHouse && x.sellBy !== "WEIGHT");
    if (!it) return;
    await api("POST", "/api/held-carts", {
      branchId: L.shop,
      label: "Customer comes back after work",
      items: [{ productId: it.productId, variantId: it.variantId, quantity: 1 }],
    }, tok, { raw: true });
  });
  at(-3, "17:20", "set former staff member removed by the owner", async () => {
    if (!former) return;
    const check = await api("GET", `/api/users/${former.id}/delete-check`, null, owner, { raw: true });
    if (check.status !== 200 || check.json.blockers?.length) return;
    await api("DELETE", `/api/users/${former.id}`, { version: check.json.version }, owner, { raw: true });
  });
}
