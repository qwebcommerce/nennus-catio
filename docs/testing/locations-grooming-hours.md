# Locations grouping and grooming hours

## 1. Settings → Locations

**Where:** Settings → Locations (and the same order on Setup & admin → Locations).

- Locations are shown in separate sections, each with a heading and a count:
  **Shops** first, then **Warehouses**, **Factories**, **Other places**, and **Vans** last.
  Each location is its own card (Arabic / English name, Save).
- The **Main location** choice appears only on active shops, warehouses, factories and other places.
  Vans show no main control (the Vans section says vans can't be the main location);
  an inactive location says it can't be the main location.
- Picking another location as main still saves at once (only one main location).

**Check:** add a van, a warehouse and a second shop; open Settings → the shops come first, the vans last,
no radio on the vans; tick the second shop as main → "Main location saved"; tick the main branch again.

## 2. Grooming hours

**Where:** Customers & services → Grooming setup (packages & hours), section **Grooming hours**.
Needs the Grooming permission (edit to add / change, delete to delete).

Rules (checked by the server, the screen shows its reason in Arabic or English):

| Case | Result |
|---|---|
| Same day, same hours as an active slot | refused: "Monday 09:00-12:00 overlaps the existing hours 09:00-12:00 …" |
| Same day, hours that overlap or sit inside an active slot | refused, naming the slot |
| Same day, hours that only touch (09:00-12:00 and 12:00-15:00) | allowed – a day can have several slots |
| Same hours on another day | allowed |
| End not after start, time not HH:MM, capacity not 1–1000 | refused before anything is saved |
| A closed (inactive) slot | does not block; reopening it is checked again |

To take more bookings at the same time, raise **Bookings at the same time** (capacity) instead of adding a second slot.
Two people adding overlapping hours at the same moment: only one is saved.

- The list is sorted by day, then start time.
- **Edit** opens the row in place: day, from, to, capacity. Enter saves, Escape cancels. If someone else changed the
  row meanwhile, the screen says so and reloads it.
- An edit may not strand upcoming bookings. Bookings that depend on the slot (their time is in it and no other open
  slot covers them) must still fit inside the new day and hours, and the new capacity must hold the most of them
  that run at the same time. Otherwise the row shows *"… can't be changed like this: N upcoming booking(s) would fall
  outside the hours"* or *"The capacity can't go down to N …"* and nothing changes. Closing (deactivating) the slot is
  always allowed, because it keeps the bookings already made.
- **Delete** opens a dialog. If no upcoming booking falls in those hours it deletes the slot. If upcoming bookings fall
  in them (and no other open slot covers them), the dialog shows how many and offers **Deactivate instead**: the slot
  stops taking new bookings and the bookings already made stay. It can be deleted once those bookings are done,
  cancelled or moved. Bookings are not linked to a slot row, so nothing else changes.
- Hours saved before this rule that overlap carry a **⚠ Overlaps …** badge and a note above the list. Nothing is
  deleted automatically: edit or delete one of them. Editing an overlapping row must move it clear of the others.
- Every add, edit and delete is in the Audit log as *Grooming hours added / updated / deleted* (group Sales).

**Check:** add Mon 09:00-12:00 → added; add Mon 09:00-12:00 again → refused naming 09:00-12:00; add Mon 12:00-15:00 → added;
edit the 12:00 row to start 11:00 → refused in the row; change capacity → saved; book a grooming in a slot next week,
then Delete that slot → the dialog shows 1 booking and offers Deactivate instead; Edit that slot to start after the
booking → refused with 1 booking outside the hours; lower its capacity below the bookings at the same time → refused.

## Automated tests

`tests/fix-loc/loc/` (API + Playwright, EN 1280, AR 390, 1024 touch): grouping order, no main control for vans /
inactive, setting main; overlap cases (duplicate, partial, contained, touching, other day), parallel creates (one wins),
edit with overlap and versions (428 / 409), delete (unused, used → refused with count, deactivate, past bookings),
legacy overlap badges, audit rows and labels.
