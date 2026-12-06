# Toasts, English / Arabic labels, till customer and payment fields

What the client asked for, and what changed:

| # | Client note | Change |
|---|-------------|--------|
| 4 | "Once a customer is selected the fields to add a new customer should be hidden." | The till's **Add customer** button shows only while the sale is for a walk-in. Choosing a customer hides it. Pressing **×** to go back to walk-in brings it back. After a new customer is added, it is selected and the button hides. |
| 6 | "Toast messages are not working at multiple places … a toast message on top right is very important." | One toast stack for the whole staff app. It sits at the **top right** in English and in Arabic, above dialogs and the till. Every save shows the result there, even on screens that only had a message at the top of the page. |
| 7 | "Users are confused which field is English and which is Arabic." | Every English / Arabic field pair is labelled **Name (English)** / **Name (Arabic)**. In Arabic the labels are **الاسم (بالإنجليزية)** / **الاسم (بالعربية)**. The same pattern is used for description, title, features, "what is included", terms and opening hours. Arabic boxes type right-to-left, English boxes left-to-right. |
| 11 | "What's the difference between Paid now and Amount received?" | The till shows one amount box for each situation. See below. |

## Toasts

- **Kinds.** Success (green) and info (blue) close after 4–5 seconds. Errors (red) stay for 9 seconds or until closed.
- **Close button.** 44 × 44 px, labelled "Close message" / "إغلاق الرسالة".
- **Screen readers.** The stack is `aria-live`. Errors use `role="alert"`.
- **No repeats, no pile-up.** The same message twice (for example, a double tap on Save) shows once. At most 4 toasts show at a time, and the newest are kept.
- **Server messages.** Error toasts show the server's message in the screen's language (`errorEn` / `errorAr`).
- **For developers:**
  - `useToast().showToast(text, "success" | "error" | "info")`.
  - `notify.success / error / info` from `client/src/lib/notify.js` also works outside React.
  - `window.ncNotify` does the same from the browser console.
- **Automatic toasts.** The API client (`client/src/api/client.js`) shows a toast for every save (POST / PUT / PATCH / DELETE) made in the staff app:
  - **Success** shows "Saved." / "Changes saved." / "Deleted.".
  - **Refusal** shows the server's message.
  - **Fallback only.** These toasts are dropped when the screen shows its own toast for the action, so nothing is said twice.
  - **Opting out.** Pass `toast: false` for background calls, or `toast: "errors"` to keep only the error toast.
  - **Never toasted:** sign-in / sign-out, the public website (`/`, `/shop…`, `/grooming`, …), price quotes, and "seen" markers.
  - **Errors only:** file uploads, payment checks and the drawer-open slip.
- **Inline messages stay.** Inline field errors and the messages next to buttons are unchanged.

### Pages covered by the toast walk (automated)

Each page gets one real save and one refused save. The refusal is a stubbed 400 with `errorEn` / `errorAr`. After each, a toast must be visible at the top right with nothing covering it.

| Page | Save used |
|------|-----------|
| Settings → Company details | Save company details |
| Products | Disable / enable a product |
| Categories | Add category |
| Customers | Quick add customer |
| Purchases → Suppliers | Add supplier |
| Users | Add user |
| Locations | Add location |
| Pet types | Add pet type |
| Delivery areas | Add area |
| Delivery windows | Add window |
| Promotions | Add offer |
| Coupons | Create coupon batch |
| Transfers | Save transfer |
| Expenses (Reports → Expenses) | Save expense |
| Grooming packages | Add package |
| Grooming hours | Add hours |
| Vehicles | Add vehicle |

The till is covered too:

- the add-customer dialog (an error toast above the open dialog);
- the sale itself ("Sale INV-… done — 50.00 QAR");
- holding a cart.

Other screens (sales orders, B2B, purchase orders, supplier bills, van returns, accounting and so on) get the automatic toast from the API client without page changes.

## English / Arabic labels: forms changed

| Form | Fields |
|------|--------|
| Product form | Name, Variant name, Short title, Description, Features (`dir` added on the English fields and the variant fields) |
| Units ("Sold by") dialog | Name |
| Pet types / delivery areas / delivery windows (add and inline edit) | Name |
| Grooming packages | Name, What is included |
| Promotions | Name |
| Coupons | Campaign name |
| Locations page (add + edit) and Settings → Locations | Name (the Arabic field was labelled just "Name") |
| Settings → Shop website | Opening hours |
| Accounting: journal, chart of accounts, fixed assets | Description, Name |
| Company details | Company name (already "(English)" / "(Arabic)"; `dir` added) |
| Till → T&C | Terms |

The wording lives in `client/src/i18n/translationsTu.js`. It is merged last, so it replaces the older keys. Receipt settings already show a section heading with "English" / "Arabic" boxes and `dir`, so they were left as they are.

## Till payment fields

**What the two boxes were:**

- **Amount received** was the cash handed over. It was used only to show the change.
- **Paid now** sat in Payment options. It was the part payment, and the rest was left as due on the customer's account.

Both could be filled at once, and nothing tied them together.

**Now there is one box for each situation:**

- **Cash:**
  - **Amount received.** The change is shown when it is enough.
  - **Short, with a customer approved for credit** whose credit limit allows it: a tick box shows **"Leave QAR 20.00 as due on <customer>'s account"**. The sale is saved only when it is ticked. Then *paid = amount received* and the rest goes on the customer's account.
  - **Short, otherwise:** a red line says how much is short and why. For example: "choose the customer", "<name> is not approved to buy on credit", or "passes <name>'s credit limit (QAR x left)". The sale is not saved.
  - **Empty box:** a full payment, as before.
- **Card / Online:**
  - **Normal case:** a full payment, with no amount box.
  - **Credit-approved customer:** a **Customer pays only part** button opens **Amount paid now** with **Pay in full** next to it. The same "Leave QAR X as due" tick is used.
- **Split payment** (Payment options) is unchanged. It must add up to the total, and a part payment cannot be combined with a split, as before.
- **On account (credit)** still puts the whole bill on the account.
- The **Paid now** box in Payment options is gone.

The server is unchanged: a part payment is still `amountPaid` < total with a customer. The credit check (approved + limit) is applied on the till screen.

## How to test

The harness is in `SCRATCH/tests/fix-tu/`. Each run uses a fresh seeded DB and the built client.

```
bash tu/run.sh api   # bilingual refusals of the walked forms, part payment / split via API
bash tu/run.sh ui    # toasts, the form walk, till customer picker, till payments, labels
```

Viewports:

- EN 1280
- till 1366 × 768 touch
- AR 1366
- EN and AR 390 phone
- 1024 touch

Screenshots go to `shots/tu/`.
