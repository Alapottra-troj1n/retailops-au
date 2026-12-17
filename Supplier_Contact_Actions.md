# Supplier card: Call, Email, Copy (2026-12-17)

**Request:** on the supplier cards (Order Guide → Suppliers), add copy for the phone number and email, open an email directly, and a call option.

**Where:** `app/manager/order-guide/suppliers/page.tsx`. The owner page `app/owner/order-guide/suppliers/page.tsx` re-exports it, so both roles get the same cards.

## What changed
| File | Change |
|---|---|
| `components/order-guide/supplier-contact.tsx` (new) | `SupplierContactRow({ kind: "phone" \| "email", value, supplierName })`. It shows the number or address as a link (tap = call / open mail), then a **Call** or **Email** button and a **Copy** button. Copy uses the Clipboard API, with a hidden-textarea fallback for http or older Safari. It shows a toast and a ✓ for 1.5s; on failure, the toast says to press and hold. A missing value shows a quiet "No phone" / "No email" with no buttons. Buttons are 40px tall on phones and 32px from `sm`, with labels that name the supplier. |
| same file | `telHref(phone)`: keeps digits and a leading +, and drops spaces, dashes and brackets. Letters become keypad digits, so a word number like "1300 FRESH 1" dials 1300 373741. |
| `app/manager/order-guide/suppliers/page.tsx` | The phone/email cells were replaced by two rows, one per line. Side by side, the buttons left no room for the address. The cut-off chip stays below them. The unused `Phone`/`Mail` icon imports were removed. |
| `lib/__tests__/supplier-contact.test.ts` (new) | `telHref` cases. |

**Email** opens `mailto:<address>` with no subject or body; the person's mail app takes over.

## Verification
- `tsc` is clean and all 2106 tests pass.
- The lint warnings left in the page are older ones: unused `CardDescription`/`CheckCircle`, and unescaped quotes around the notes.
- Not checked in a browser or on a phone. Call needs a device that can place calls; on a laptop, `tel:` opens whatever calling app is set (FaceTime, Teams, and so on).
