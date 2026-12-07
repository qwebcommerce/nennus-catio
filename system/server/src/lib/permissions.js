/**
 * Role permissions. ADMIN (top admin) always has every permission; every other role has an
 * editable module map (Organization.roleModules, see resolveModulePermissions below).
 */

export const PERMISSION_KEYS = [
  "pos",
  "refunds",
  "purchases",
  "stockCount",
  "transfer",
  "productsView",
  "productsEdit",
  "catalogEdit",
  "cashSession",
  "reports",
  "customers",
  "receivables",
  "expenses",
  "audit",
];

export const DEFAULT_MANAGER_PERMISSIONS = Object.freeze({
  pos: true,
  refunds: true,
  purchases: true,
  stockCount: true,
  transfer: true,
  productsView: true,
  productsEdit: true,
  catalogEdit: true,
  cashSession: true,
  reports: true,
  customers: true,
  receivables: true,
  expenses: true,
  audit: true,
});

export const DEFAULT_CASHIER_PERMISSIONS = Object.freeze({
  pos: true,
  refunds: true,
  purchases: false,
  stockCount: false,
  transfer: false,
  productsView: true,
  productsEdit: false,
  catalogEdit: false,
  cashSession: true,
  reports: false,
  customers: true,
  receivables: false,
  expenses: false,
  audit: false,
});

function parseStored(raw, fallback) {
  if (!raw || typeof raw !== "string") return { ...fallback };
  try {
    const obj = JSON.parse(raw);
    if (!obj || typeof obj !== "object") return { ...fallback };
    const out = { ...fallback };
    for (const key of PERMISSION_KEYS) {
      if (typeof obj[key] === "boolean") out[key] = obj[key];
    }
    return out;
  } catch {
    return { ...fallback };
  }
}

export function normalizePermissionMap(input, fallback) {
  const base = { ...fallback };
  if (!input || typeof input !== "object") return base;
  for (const key of PERMISSION_KEYS) {
    if (typeof input[key] === "boolean") base[key] = input[key];
  }
  return base;
}

/**
 * Legacy permission keys are resolved through the module matrix (single source of
 * truth for FR-08/FR-10). key → [module, action].
 */
export const LEGACY_TO_MODULE = Object.freeze({
  pos: ["pos", "create"],
  refunds: ["pos", "refund"],
  purchases: ["purchasing", "view"],
  stockCount: ["warehouses", "edit"],
  transfer: ["warehouses", "edit"],
  productsView: ["products", "view"],
  productsEdit: ["products", "edit"],
  catalogEdit: ["products", "edit"],
  cashSession: ["pos", "create"],
  reports: ["finance", "view"],
  customers: ["customers", "view"],
  receivables: ["finance", "view"],
  expenses: ["finance", "create"],
  audit: ["settings", "view"],
});

export function legacyFromModules(modules) {
  return Object.fromEntries(
    PERMISSION_KEYS.map((k) => {
      const [mod, action] = LEGACY_TO_MODULE[k];
      return [k, Boolean(modules?.[mod]?.[action])];
    })
  );
}

/** Legacy key map for the session user / UI, derived from the module matrix. */
export function resolveRolePermissions(organization, role) {
  if (role === "ADMIN") {
    return Object.fromEntries(PERMISSION_KEYS.map((k) => [k, true]));
  }
  return legacyFromModules(resolveModulePermissions(organization, role));
}

export function orgPermissionMatrices(organization) {
  return Object.fromEntries(EDITABLE_ROLES.map((role) => [role, resolveRolePermissions(organization, role)]));
}

export function hasPermission(permissions, key) {
  if (!key) return true;
  return Boolean(permissions?.[key]);
}

/**
 * `returns`: van returns (goods a van driver collects back from a customer) and the vehicle
 * dashboard. view = see returns and dashboards, create = record a return,
 * edit = receive it at the warehouse, refund = pay the customer back. Writing off or selling damaged stock is
 * for the business owner only (requireOwner). Staff whose location is a van only see that van.
 *
 * fix-rd: create = record (sales staff), edit = move to the warehouse (drivers: own van only),
 * refund = pay the customer back (sales, accountant; never the driver).
 *
 * `paymentConfirm`: the accountant's queue of collected money (B2B cash receipts, sales-order
 * payments, account collections, drivers' cash on delivery). view = see it, edit = confirm / reject.
 *
 * `b2b`: the B2B / Wholesale tab (delivery note → invoice → cash receipt, built on sales orders).
 * view = see it, create = delivery notes and invoices, edit = record cash receipts,
 * delete = cancel a delivery note not yet delivered / an invoice with no receipt, export.
 */
export const MODULES = ["products", "warehouses", "purchasing", "pos", "orders", "grooming", "relocation", "customers", "promotions", "delivery", "finance", "settings", "team", "returns", "salesOrders", "complimentary", "b2b",
  // fix-rb: drivers / dispatch (docs/testing/drivers-dispatch.md)
  "dispatch", "driver", "driverApprovals",
  // fix-rd: accountant confirmation of collected money (docs/testing/payment-confirmation.md)
  "paymentConfirm",
  // fix-gl: accounting core (docs/testing/accounting-core.md)
  "accounting",
  // fix-pp: purchase prices, average costs and margins (docs/testing/product-pricing.md)
  "costs",
  // fix-wo: stock write-off (docs/testing/stock-write-off.md)
  "stockWriteOff"];
export const MODULE_ACTIONS = ["view", "create", "edit", "delete", "export", "refund"];

/**
 * Modules that use only some actions (the Permissions screen shows just these):
 * - salesOrders: view, create (orders, payments, deliveries), edit (change a line price), delete (cancel), export.
 * - complimentary: create = give goods free (till lines / whole invoice, sales-order lines). Managers by default.
 * - b2b: see above (edit = cash receipts).
 */
export const MODULE_ACTIONS_FOR = Object.freeze({
  salesOrders: ["view", "create", "edit", "delete", "export"],
  complimentary: ["create"],
  b2b: ["view", "create", "edit", "delete", "export"],
  // fix-rb: dispatch = assignment screen (view; create = assign; edit = reassign / unassign / edit a job).
  dispatch: ["view", "create", "edit"],
  // fix-rb: driver = the driver / van dashboard (view; create = accept, decline, request an edit, mark delivered).
  driver: ["view", "create"],
  // fix-rb: driverApprovals = approve or reject drivers' order edits (view = see the queue; edit = decide).
  driverApprovals: ["view", "edit"],
  // fix-rd: returns — view; create = record a return into a van (sales); edit = move a van's
  // returns to the warehouse (receive; van staff only their own van); refund = pay the customer back.
  // fix-rx: delete = change or delete a return AFTER it was received at the warehouse (stock, money and
  // journals adjusted). Before receipt, "create" may change / delete it (van staff: their own only).
  returns: ["view", "create", "edit", "refund", "delete"],
  // fix-rd: paymentConfirm — view = the confirmation queue; edit = confirm / reject collected money.
  paymentConfirm: ["view", "edit"],
  // fix-gl: accounting — view = chart, ledger, journals; create = prepare manual journals and opening
  // balances; edit = approve / reject journals and manage the chart; delete = reverse a journal;
  // export; refund (repurposed) = close months / the year and post to control accounts.
  // Reopening a closed period is top admin only.
  accounting: ["view", "create", "edit", "delete", "export", "refund"],
  // fix-pp: costs — view = see purchase prices, average costs per location, profit and margins
  // (product screens, product API responses, sale-line costs, the profitability report);
  // edit = set purchase prices on products and variants (with Products → create / edit) and in
  // the Excel import. Without view, cost fields are left out of API responses.
  costs: ["view", "edit"],
  // fix-wo: stockWriteOff — view = the write-off list; create = write stock off (damaged, expired,
  // lost, theft, used in-store, other). It only ever reduces stock. Admin, supervisor and manager
  // by default; never the cashier / sales / driver roles.
  stockWriteOff: ["view", "create"],
});

/**
 * Staff roles. ADMIN is the top admin (full access, never stored in the map).
 * MANAGER and CASHIER are legacy: existing users were moved to SUPERVISOR / SALES / DRIVER by the
 * migration 20261128100100_roles_data; the values stay valid for old rows and old clients.
 */
export const ROLES = ["ADMIN", "SUPERVISOR", "SALES", "ACCOUNTANT", "B2B", "DRIVER", "MANAGER", "CASHIER"];
/** Roles with their own editable module map (every role but ADMIN). */
export const EDITABLE_ROLES = ["SUPERVISOR", "SALES", "ACCOUNTANT", "B2B", "DRIVER", "MANAGER", "CASHIER"];
/** Roles that may work without an assigned location (business-wide); the others need one. */
export const ROLES_WITHOUT_BRANCH = ["ADMIN", "SUPERVISOR", "ACCOUNTANT", "B2B"];
export const LEGACY_ROLES = ["MANAGER", "CASHIER"];

export function isStaffRole(role) {
  return ROLES.includes(String(role || ""));
}

function blankModuleMap(on) {
  return Object.fromEntries(
    MODULES.map((mod) => [mod, Object.fromEntries(MODULE_ACTIONS.map((action) => [action, on]))])
  );
}

function allow(map, mod, ...actions) {
  for (const a of actions) map[mod][a] = true;
}

/**
 * Default module map per role. Each role is its own block so later features can add their
 * module lines without touching the other roles. Detailed rights will be set after the client's
 * second test round; the admin edits them on the Permissions screen.
 */
export function defaultModuleMap(role) {
  if (role === "ADMIN") return blankModuleMap(true);

  // ---- SUPERVISOR (and legacy MANAGER): everything; owner-only actions stay behind requireOwner.
  if (role === "SUPERVISOR" || role === "MANAGER") {
    const map = blankModuleMap(true);
    // fix-rb: dispatch (assign / reassign) and driver-edit approvals are included (all on).
    // fix-gl: accounting — the supervisor sees and approves (edit); no prepare / reverse / close.
    map.accounting = { view: true, create: false, edit: true, delete: false, export: false, refund: false };
    // fix-pp: purchase prices and margins: see and set.
    map.costs = { view: true, create: false, edit: true, delete: false, export: false, refund: false };
    return map;
  }

  const map = blankModuleMap(false);
  // Every staff role reads the location list (/api/branches needs Warehouses → view).
  allow(map, "warehouses", "view");

  if (role === "SALES") {
    // ---- SALES
    allow(map, "pos", "view", "create", "refund");
    allow(map, "orders", "view", "create");
    allow(map, "customers", "view", "create");
    allow(map, "products", "view");
    allow(map, "salesOrders", "view", "create");
    allow(map, "grooming", "view");
    allow(map, "delivery", "view");
    // fix-rb: sales staff assign orders to drivers; no driver-edit approvals.
    allow(map, "dispatch", "view", "create", "edit");
    // fix-rd: sales staff record van returns into any van and pay customers back.
    allow(map, "returns", "view", "create", "refund");
    return map;
  }

  if (role === "ACCOUNTANT") {
    // ---- ACCOUNTANT: finance, purchasing, pending payments, supplier balances, sales-order
    // payments, exports and reports; stock view only.
    allow(map, "finance", "view", "create", "edit", "export");
    allow(map, "purchasing", "view", "create", "edit", "export");
    allow(map, "salesOrders", "view", "create", "export");
    allow(map, "b2b", "view", "edit", "export");
    allow(map, "products", "view");
    allow(map, "customers", "view");
    allow(map, "pos", "view");
    // fix-rb: sees dispatch, decides drivers' order edits.
    allow(map, "dispatch", "view");
    allow(map, "driverApprovals", "view", "edit");
    // fix-rd: confirms collected money; pays customers back for van returns.
    allow(map, "paymentConfirm", "view", "edit");
    allow(map, "returns", "view", "refund");
    // fix-gl: prepares and approves (another accountant's) journals, keeps the chart, exports;
    // closing periods and control accounts (refund) and reversals (delete) stay with the admin.
    allow(map, "accounting", "view", "create", "edit", "export");
    // fix-pp: sees and sets purchase prices (setting them on a product also needs Products → edit).
    allow(map, "costs", "view", "edit");
    return map;
  }

  if (role === "B2B") {
    // ---- B2B staff: the B2B / Wholesale tab, customers, products view, sales orders.
    allow(map, "b2b", "view", "create", "edit", "delete", "export");
    allow(map, "customers", "view", "create", "edit");
    allow(map, "products", "view");
    allow(map, "salesOrders", "view", "create", "edit");
    // B2B staff assign their delivery notes to drivers (dispatch).
    allow(map, "dispatch", "view", "create", "edit");
    return map;
  }

  if (role === "DRIVER") {
    // ---- DRIVER: minimal. Till for their van (the till needs to look up products), van returns.
    allow(map, "pos", "view", "create");
    allow(map, "products", "view");
    // fix-rd: sales record returns into the van; the driver sees them and moves them to the
    // warehouse (edit = receive, own van only). No create (recording) and no refund (paying back).
    allow(map, "returns", "view", "edit");
    // fix-rb: the driver / van dashboard (accept, decline, request an edit, mark delivered), customers view.
    allow(map, "driver", "view", "create");
    // fix-rd: drivers add new customers.
    allow(map, "customers", "view", "create");
    return map;
  }

  if (role === "CASHIER") {
    // ---- legacy CASHIER (kept for old rows)
    allow(map, "products", "view");
    allow(map, "pos", "view", "create", "refund");
    allow(map, "orders", "view", "create");
    allow(map, "customers", "view", "create");
    allow(map, "delivery", "view");
    allow(map, "grooming", "view");
    // Van drivers are employees: they record returns into their van and pay customers back.
    allow(map, "returns", "view", "create", "refund");
    // fix-rb: legacy sales-van employees use the driver dashboard for their van.
    allow(map, "driver", "view", "create");
    return map;
  }

  // ASSOCIATE or anything unknown: nothing beyond the location list.
  return map;
}

function parseJsonObject(raw) {
  if (!raw) return null;
  if (typeof raw === "object") return raw;
  try {
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === "object" ? parsed : null;
  } catch {
    return null;
  }
}

/** The stored map for one role: roleModules[role], else the legacy column (MANAGER / CASHIER). */
export function storedRoleMap(organization, role) {
  const all = parseJsonObject(organization?.roleModules);
  if (all && all[role] && typeof all[role] === "object") return all[role];
  if (role === "MANAGER") return parseJsonObject(organization?.managerModules);
  if (role === "CASHIER") return parseJsonObject(organization?.cashierModules);
  return null;
}

/** Stored rights on top of the role defaults; modules added later keep their defaults. */
export function resolveModulePermissions(organization, role) {
  const base = defaultModuleMap(role);
  if (role === "ADMIN") return base;
  const parsed = storedRoleMap(organization, role);
  if (!parsed) return base;
  for (const mod of MODULES) {
    for (const action of MODULE_ACTIONS) {
      if (typeof parsed?.[mod]?.[action] === "boolean") base[mod][action] = parsed[mod][action];
    }
  }
  return base;
}

/** Organisation columns the permission resolver reads. */
export const ORG_PERMISSION_SELECT = Object.freeze({ managerModules: true, cashierModules: true, roleModules: true });
