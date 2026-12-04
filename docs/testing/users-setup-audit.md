# Delete staff, setup screens without pop-ups, audit log filters

Branch `fix-ux`. Three owner requests:

1. *Users:* "No option to Delete the user from system by Admin. There is only deactivate option."
2. *Pet types and delivery:* "No delete option here. The editing input is a confirm window; better is through UI."
3. *Audit logs:* "please add a filter option as well."

## What changed

### 1. Delete a staff account (Setup & admin → Users)

| Area | Change |
|---|---|
| Who | The organisation owner (same rule as every other change on Users: `requireOwner`; viewing needs Team → view). Never the owner account itself (403 `ORG_OWNER_LOCKED`), never yourself (`SELF_DELETE`), never the last active top admin (`LAST_ADMIN`). |
| What happens | `GET /api/users/:id/delete-check` answers first: `mode` (`delete` / `remove`), linked history per table, open work (`blockers`) and a guard. The dialog says which of the two will happen. |
| No history | Real delete: the user row (and their personal notification reads) is removed. Audit `USER_DELETE`. |
| History | "Remove" = permanent archive (`User.removedAt`): inactive, every session revoked (`sessionVersion`+1), password hash replaced by a non-hash (`!removed`, no password matches), reset token cleared, email rewritten to `removed+<id>@removed.invalid` so the real address can be used for a new user (old one kept in `User.removedEmail`), hidden from Users unless **Show removed** is ticked (read-only rows), not counted towards `MAX_ACTIVE_USERS`. Their name stays on sales, journals, audit rows… Audit `USER_REMOVE` with the history counts. Edit / reactivate / set password / delete again on a removed account → 409 `USER_REMOVED`. |
| History scan | `lib/userRemoval.js` reads every column that points at a user from the database itself (all foreign keys to `User` plus the plain `…UserId` / `…ById` columns of the accounting tables), so new tables are covered without a code change. A row naming the person in two columns counts once. |
| Open work blocks | An open till session they opened, delivery jobs assigned to them (ASSIGNED / ACCEPTED), driver-change requests they made that are still PENDING → 409 `USER_HAS_OPEN_WORK` with a bilingual list ("close it first", "reassign them first", "decide them first"). The dialog shows the list and keeps the button disabled. |
| API | `DELETE /api/users/:id` `{ version }` (NFR-13: 428 without a version — an old client sending a bare DELETE can no longer do anything; 409 on a stale copy). Runs in one transaction with the user row locked; guards and open work are re-checked inside it. |
| Dialog | In-app (no `window.confirm`): type the person's name (Arabic or English) to enable the button; Escape / Cancel closes; Enter confirms. Deactivate and Set password now use in-app dialogs too. The list shows the English name in the English UI. |
| Migration | `20261215100000_user_remove_audit_filters`: `User.removedAt`, `User.removedEmail` (+ audit log indexes below). Additive. |

### 2. Pet types & delivery setup (Setup & admin → Pet types & delivery areas)

| Area | Change |
|---|---|
| Edit | Every `window.prompt` is gone. **Edit** opens the fields in the row: pet type (Arabic / English name); delivery area (Arabic / English name, city, zone, fee in QAR); delivery window (Arabic / English label, start / end as time inputs, orders per window, day). Validation messages in the row (both names; fee ≥ 0 with 2 decimals; end after start; 1–1000 orders), Enter saves, Escape cancels, the version is sent (409 shows the stale-edit notice and reloads the list). 44 px buttons and fields, RTL, stacks at 390 px. |
| Delete | **Delete** on every row → in-app confirm. Unused → deleted (`PET_TYPE_DELETE`, `DELIVERY_AREA_DELETE`, `DELIVERY_WINDOW_DELETE` audited). Used → 409 `IN_USE` with counts in both languages: pet type (products, customers' pets, grooming packages), area (orders, bookings, delivery jobs), window (orders, stock holds); the dialog then offers **Deactivate instead**. The active toggle is kept. |
| Server | `DELETE /api/pet-types/:id` (products → delete), `DELETE /api/delivery-setup/areas/:id`, `/windows/:id` (delivery → delete) — these two used to deactivate silently; now they delete or refuse. Pet type rename now refuses empty names (400) and duplicates (409), and pet type create / update are audited (`PET_TYPE_CREATE`, `PET_TYPE_UPDATE`). |

### 3. Audit log filters (Setup & admin → Audit log)

| Area | Change |
|---|---|
| Filters | From / to (Qatar days), user (removed users marked), group (Sales, Stock & purchasing, Users, Accounting, Settings, Till / drawer, Other), action (only those present, readable bilingual label + code), location (all / organisation-wide / each location), record type, free-text search (record id, references and details in the summary / meta). Each alone or combined. **Clear filters**. |
| URL | Every filter is in the URL (`/audit?category=till&action=TILL_DRAWER_OPEN…`), so a filtered view can be reloaded or shared. |
| Paging | `GET /api/audit-logs/page` keyset paging (`createdAt, id`, newest first, 100 per page), "Load more" and scroll loading like the other history lists (`usePagedHistory`). |
| Posting log | Accounting group (and action `GL_POSTING`) also lists the journal posting log (`PostingAudit`) for users with Accounting → view, merged in the same paging. `TILL_DRAWER_OPEN`, `COMPANY_PROFILE_UPDATE` / logo actions, `ACCOUNTING_EXPORT` and the new `USER_*`, `PET_TYPE_*`, `DELIVERY_*_DELETE` actions are filterable. |
| Export | **Export CSV** → `GET /api/audit-logs/export` with the same filters (UTF-8 with BOM, Doha time, English or Arabic headers, formula-safe cells, max 10 000 rows); the export is itself audited (`AUDIT_EXPORT`). |
| Other endpoints | `GET /api/audit-logs/facets` (actions present, groups, record types, users, locations). The old `GET /api/audit-logs` list (array) still answers and accepts the new filters. Permission unchanged: Settings → view; non-admins see only their own location's rows. |
| Indexes | `AuditLog (createdAt, id)`, `(userId, createdAt)`, `(action, createdAt)`, `(branchId, createdAt)`, `(entityType, createdAt)`, `(entityId)`. |

### Demo data

`scripts/demo/staffRemoval.mjs`: a former shop assistant (Khalid Al Marri) parks a cart at the till
ten days ago and is removed by the owner three days ago → listed under **Show removed**, visible in
the audit log (`USER_REMOVE`, `HELD_CART_CREATE`). Removed with the rest of the demo.

## Other browser pop-ups still in the app (not changed)

`window.prompt`: Appointments (new service name / duration / price; refund amount; move booking),
Grooming desk (service price), Relocation desk (keep reason; refund amount), Online orders (refund
amount), Sales orders (cancel reason), B2B (cancel reason ×2). `confirm()`: Users (role change — an
existing test relies on it), Categories (delete), Branches (delete, asked twice). They work, but should
move to the same in-app dialog (`components/UxDialog.jsx`) in a later round.

## Tests

`SCRATCH/tests/fix-ux/ux/` (fresh seeded DB, server on 4960):

- `api-test.cjs` — delete without history (428 / 409 versions, row gone, audited, email reusable);
  remove with history (open till blocks with a bilingual message, then archived: inactive, tombstone
  email, old email kept, password cleared, session revoked, cannot sign in, hidden by default, listed
  with "Show removed", not counted, edit / reactivate / delete refused, the freed email works for a new
  user, past sale and audit rows still show the name); open delivery job blocks; guards (owner /
  yourself, sales user 403, supervisor 403 `OWNER_ONLY`, a second admin can go); pet types (rename,
  empty / duplicate / stale / missing version, used → 409 with count, unused deleted + audited);
  areas / windows (edit in dirhams, bad fee, end before start, stale, used by a delivery sale → 409
  with counts and no silent deactivation, unused deleted + audited, 403); audit filters each alone
  and combined (action, group, user, location, organisation-wide, record type, search by id and
  details, dates, impossible dates, bad cursor), keyset paging (7 per page = one 200-row page, also
  across audit rows + postings), legacy list, 403, CSV (= filtered rows, English / Arabic, audited).
- `ui-test.cjs` (Playwright, 1280 and 390 px, English and Arabic, 1024×768 touch) — the dialog for
  both cases, typed name, Escape, Enter, read-only removed rows, deactivate / set password dialogs,
  blocked dialog; inline edit of pet type / area / window with validation, Enter / Escape, 409
  reload; delete unused, refused with count → Deactivate instead; 44 px targets, no sideways scroll,
  RTL; audit filters each and combined, URL kept on reload, shared link, clear, Load more, CSV
  download. Any `window.prompt` / `confirm` / `alert` on these pages fails the test.

Results and the regression run are in the change report.

Screenshots: `SCRATCH/tests/fix-ux/shots/`.
