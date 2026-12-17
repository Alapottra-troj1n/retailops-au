---
name: RetailOps AU
description: Rostering and daily operations for small Australian venues, on a phone mid-shift.
colors:
  # Canonical values are the hsl() triplets in app/globals.css; consumers write hsl(var(--token)).
  ops-indigo: "hsl(246 68% 52%)"
  ops-indigo-pressed: "hsl(246 68% 45%)"
  ops-indigo-deep: "hsl(247 60% 30%)"
  ops-indigo-wash: "hsl(243 100% 97%)"
  paper: "hsl(210 20% 98%)"
  card-white: "hsl(0 0% 100%)"
  ink: "hsl(222 47% 11%)"
  ink-muted: "hsl(215 16% 47%)"
  ink-chip: "hsl(215 20% 40%)"
  mist: "hsl(210 20% 96%)"
  mist-deep: "hsl(210 20% 94%)"
  hairline: "hsl(214 32% 91%)"
  approved-green: "hsl(152 76% 36%)"
  approved-green-wash: "hsl(149 80% 95%)"
  approved-green-text: "hsl(153 76% 26%)"
  approved-green-fill: "hsl(152 78% 29%)"
  pending-amber: "hsl(38 92% 50%)"
  pending-amber-wash: "hsl(48 96% 95%)"
  pending-amber-text: "hsl(26 90% 31%)"
  rejected-rose: "hsl(0 84% 60%)"
  rejected-rose-wash: "hsl(0 86% 97%)"
  rejected-rose-text: "hsl(0 74% 36%)"
  notice-blue: "hsl(220 90% 56%)"
  notice-blue-wash: "hsl(220 90% 96%)"
  notice-blue-text: "hsl(220 80% 36%)"
typography:
  display:
    fontFamily: "Inter, system-ui, -apple-system, sans-serif"
    fontSize: "clamp(1.25rem, 1rem + 1.2vw, 1.875rem)"
    fontWeight: 700
    lineHeight: 1.1
    letterSpacing: "-0.025em"
  headline:
    fontFamily: "Inter, system-ui, -apple-system, sans-serif"
    fontSize: "1.5rem"
    fontWeight: 700
    lineHeight: 1.2
    letterSpacing: "-0.025em"
  title:
    fontFamily: "Inter, system-ui, -apple-system, sans-serif"
    fontSize: "1.125rem"
    fontWeight: 600
    lineHeight: 1.25
    letterSpacing: "-0.01em"
  body:
    fontFamily: "Inter, system-ui, -apple-system, sans-serif"
    fontSize: "0.875rem"
    fontWeight: 400
    lineHeight: 1.5
  label:
    fontFamily: "Inter, system-ui, -apple-system, sans-serif"
    fontSize: "0.625rem"
    fontWeight: 900
    lineHeight: 1.2
    letterSpacing: "0.1em"
  mono:
    fontFamily: "ui-monospace, SFMono-Regular, Menlo, monospace"
    fontSize: "0.75rem"
    fontWeight: 600
    lineHeight: 1.2
rounded:
  sm: "6px"
  md: "8px"
  lg: "12px"
  xl: "16px"
  2xl: "24px"
  full: "9999px"
spacing:
  xs: "4px"
  sm: "8px"
  md: "12px"
  lg: "16px"
  xl: "24px"
  2xl: "32px"
  bar-clearance: "112px"
components:
  button-primary:
    backgroundColor: "{colors.ops-indigo}"
    textColor: "{colors.card-white}"
    typography: "{typography.body}"
    rounded: "{rounded.md}"
    padding: "8px 16px"
    height: "40px"
  button-primary-hover:
    backgroundColor: "{colors.ops-indigo-pressed}"
    textColor: "{colors.card-white}"
  button-secondary:
    backgroundColor: "{colors.mist}"
    textColor: "{colors.ink}"
    rounded: "{rounded.md}"
    padding: "8px 16px"
    height: "40px"
  button-outline:
    backgroundColor: "transparent"
    textColor: "{colors.ink}"
    rounded: "{rounded.md}"
    padding: "8px 16px"
    height: "40px"
  button-ghost:
    backgroundColor: "transparent"
    textColor: "{colors.ink-muted}"
    rounded: "{rounded.md}"
    padding: "8px 16px"
    height: "40px"
  button-success:
    backgroundColor: "{colors.approved-green-fill}"
    textColor: "{colors.card-white}"
    rounded: "{rounded.md}"
    padding: "8px 16px"
    height: "40px"
  button-danger:
    backgroundColor: "{colors.rejected-rose}"
    textColor: "{colors.card-white}"
    rounded: "{rounded.md}"
    padding: "8px 16px"
    height: "40px"
  button-small:
    rounded: "{rounded.sm}"
    padding: "0 12px"
    height: "32px"
  button-large:
    rounded: "{rounded.lg}"
    padding: "0 24px"
    height: "48px"
  input:
    backgroundColor: "{colors.card-white}"
    textColor: "{colors.ink}"
    typography: "{typography.body}"
    rounded: "{rounded.md}"
    padding: "8px 12px"
    height: "40px"
  card:
    backgroundColor: "{colors.card-white}"
    textColor: "{colors.ink}"
    rounded: "{rounded.lg}"
    padding: "24px"
  card-phone:
    backgroundColor: "{colors.card-white}"
    rounded: "{rounded.lg}"
    padding: "14px"
  chip-default:
    backgroundColor: "{colors.ops-indigo-wash}"
    textColor: "{colors.ops-indigo}"
    rounded: "{rounded.full}"
    padding: "2px 10px"
  chip-approved:
    backgroundColor: "{colors.approved-green-wash}"
    textColor: "{colors.approved-green-text}"
    rounded: "{rounded.full}"
    padding: "2px 10px"
  chip-pending:
    backgroundColor: "{colors.pending-amber-wash}"
    textColor: "{colors.pending-amber-text}"
    rounded: "{rounded.full}"
    padding: "2px 10px"
  chip-rejected:
    backgroundColor: "{colors.rejected-rose-wash}"
    textColor: "{colors.rejected-rose-text}"
    rounded: "{rounded.full}"
    padding: "2px 10px"
  chip-neutral:
    backgroundColor: "{colors.mist}"
    textColor: "{colors.ink-chip}"
    rounded: "{rounded.full}"
    padding: "2px 10px"
  nav-item-active:
    backgroundColor: "{colors.ops-indigo}"
    textColor: "{colors.card-white}"
    rounded: "{rounded.md}"
    padding: "10px 12px"
  tab-active:
    backgroundColor: "{colors.ops-indigo-wash}"
    textColor: "{colors.ops-indigo}"
    rounded: "{rounded.md}"
    padding: "8px 12px"
  sheet-dialog:
    backgroundColor: "{colors.card-white}"
    rounded: "{rounded.xl}"
    padding: "0"
---

# Design System: RetailOps AU

## Overview

**Creative North Star: "The Shift Clipboard"**

The manager's clipboard made digital: one sheet at a time, ticks and stamps, big legible figures, nothing decorative. Every screen is a task someone is doing mid-shift, usually one-handed on a phone, so the system optimises for reading a status at arm's length and pressing the one thing that matters. The ground is near-white paper, content sits on flat white cards with a hairline border, and a single saturated indigo — Ops Indigo — marks the action to take and the place you are in the navigation. Status is stamped, not painted: approved, pending and rejected each have a tinted chip with a darker text tone, and those hues are never borrowed for decoration.

Density is comfortable on desktop and deliberately generous on the phone: 40px controls, 44–48px tap targets in the bottom bar, bottom-sheet dialogs that rise from the thumb. Type is Inter throughout at a single voice — bold, tight-tracked headings; 14px body; tiny black-weight uppercase eyebrows for section labels — with a monospace exception reserved for the live clock. Motion is short and functional (150–300ms, one easing), and every animation collapses to a fade under reduced-motion.

The system is calm and precise. Emphasis is earned by the indigo and by weight, not by shadow, gradient or illustration. The auth, onboarding and pricing screens once carried their own violet and coral hexes; those were retargeted to the tokens in the RetailOps AU rebrand (2026-12-11), so there is one voice throughout.

**Key Characteristics:**
- One chromatic accent (Ops Indigo) for actions and location; status hues reserved for status.
- Flat white cards with a hairline border on a near-white ground; shadow only on state.
- Inter only; hierarchy by weight and size, tightened tracking on headings, black-weight uppercase micro-labels.
- Phone-first ergonomics: bottom app bar, bottom-sheet dialogs, 40px inputs at 16px on phones.
- Status chips with contrast-safe text tones; large tabular figures on metric cards.

## Colors

A near-white ground, one saturated indigo, and a fixed set of status hues, each with a wash, a text tone and (for green) a fill.

### Primary
- **Ops Indigo** (hsl(246 68% 52%), renders #4231D8): the only action colour. White on it measures 7.9:1; as text on its own wash, 7.0:1. Primary buttons, links, the active nav item on desktop (as a filled row) and phone (as tinted icon + bold label), the selected status tab (10% wash + indigo text), focus rings (at 20% alpha), the join-code and "Document" markers.
- **Ops Indigo, pressed** (hsl(246 68% 45%)): hover/pressed fill for the primary button.
- **Ops Indigo, deep** (hsl(247 60% 30%), `--brand-deep`): a surface, never an action — the full-bleed brand panel on the sign-in, password and onboarding screens, carrying white text at 13:1.
- **Ops Indigo Wash** (hsl(243 100% 97%)): the default chip background, the selected tab, avatar circles, "next shift" highlight cards (used at 5–15% alpha over white).

### Neutral
- **Paper** (hsl(210 20% 98%), ≈ #F9FAFB): the page and sidebar ground.
- **Card White** (#FFFFFF): every card, dialog, input and the desktop top bar.
- **Ink** (hsl(222 47% 11%), ≈ #0F1729): headings, body text, card titles.
- **Ink Muted** (hsl(215 16% 47%), ≈ #65758B): secondary text, descriptions, icons at rest, placeholder.
- **Ink Chip** (hsl(215 20% 40%)): text on the neutral chip and on muted pills — one step darker than Ink Muted so it clears 4.5:1 on Mist.
- **Mist** (hsl(210 20% 96%)): secondary button fill, neutral chip, muted panels inside cards, skeleton shimmer.
- **Mist Deep** (hsl(210 20% 94%)): sidebar hover and the open-group background.
- **Hairline** (hsl(214 32% 91%), ≈ #E1E7EF): every border, divider and input stroke. It is the project-wide default border colour.

### Status (Tertiary)
Each status has three jobs and three tokens. The **accent** (`--success`, `--warning`, `--danger`, `--info`) is for icons, dots, rings and borders. The **wash** (`-light`) is the chip or panel background. The **text tone** (`-fg`) is the label on that wash — the accent itself fails 4.5:1 there.
- **Approved Green** (hsl(152 76% 36%)) · wash hsl(149 80% 95%) · text hsl(153 76% 26%) · **fill** hsl(152 78% 29%) behind white on the Approve button.
- **Pending Amber** (hsl(38 92% 50%)) · wash hsl(48 96% 95%) · text hsl(26 90% 31%). Also the warning edge on pending approval rows (at 50% alpha).
- **Rejected Rose** (hsl(0 84% 60%)) · wash hsl(0 86% 97%) · text hsl(0 74% 36%). Danger button fill, destructive ghost buttons, error text under inputs.
- **Notice Blue** (hsl(220 90% 56%)) · wash hsl(220 90% 96%) · text hsl(220 80% 36%): informational notes. A true blue, a clear step away from Ops Indigo; use it only for info banners, never for actions.

### Named Rules
**The One Accent Rule.** Ops Indigo is the only colour that says "press this" or "you are here". Status hues never mark actions; the Approve button is the single exception and uses the green *fill* token, not the accent.

**The Text-Tone Rule.** Status text on a status wash always uses the `-fg` token. The raw accent is for icons, dots and borders only; it measures ~2:1 as text on its own wash.

**The Token Rule.** Colours are written as `hsl(var(--token))` or `hsl(var(--token) / alpha)`. The legacy violet `#3724B3` / `#261C7F` and coral `#FF4A4A` have been removed from the app; do not reintroduce them. Two places cannot read a CSS variable and carry the brand as the hex `#4231D8` instead — the PWA `theme_color` (`public/manifest.json`, `BRAND_HEX` in `lib/brand.ts`) and the HTML e-mails in `lib/notifications.ts`. Change them together with `--brand`.

## Typography

**Display Font:** Inter (with system-ui, -apple-system, sans-serif) — served locally as a variable font.
**Body Font:** Inter (same face).
**Label/Mono Font:** ui-monospace stack, only for the live clock in the top bar.

**Character:** One typeface, one voice. Hierarchy comes from weight (400 → 500 → 600 → 700 → 900) and size, with negative tracking on anything 18px and above and wide tracking on the tiny uppercase eyebrows. It reads like a well-set form, not a brochure.

### Hierarchy
- **Display** (700, ~20–30px clamp, 1.1, -0.025em): the landing page and dialog-free hero moments only. Inside the app nothing exceeds 30px except the metric value.
- **Headline** (700, 24px, 1.2, -0.025em): the page title in the desktop header (`h1`). Hidden on phones, where the top bar carries the business name instead.
- **Title** (600, 18px, 1.25): card and dialog titles; the metric value steps this up to 20–30px bold with `tracking-tight`.
- **Body** (400, 14px, 1.5): the working size for everything in the app — table cells, list rows, form values, dialog copy. 16px is the document default and the landing page; phone inputs are forced to 16px to stop iOS zooming.
- **Label** (900, 10–11px, 0.1em, UPPERCASE): section eyebrows ("Details", "Supporting document", "Offered By"), day-of-week markers, status column headers. Set in Ink Muted; in Ops Indigo when it labels the selected thing.
- **Small** (500–600, 12–13px): metadata lines, chip text (12px/500), helper and error text (12px), nav labels in the bottom bar (10px, 500 → 700 when active).

### Named Rules
**The Weight-Not-Colour Rule.** Emphasis within text is 600/700 weight or Ink vs Ink Muted, never a colour change. The only coloured text is a link, a selected label, or a status text tone.

**The Eyebrow Rule.** A section inside a card is introduced by a 10px, black-weight, widely tracked uppercase label, not by a heading.

## Layout

**Desktop (≥1024px):** a left sidebar (collapsed rail by default, expands to full labels; the choice is remembered across pages) beside a column with a white top bar (business name, live clock pill, avatar menu) and a scrolling main area padded 24px, page title as a 24px headline with a one-line description. Content is a stack of cards; metric cards run 4-up, secondary metrics 3-up.

**Phone (<1024px):** no sidebar. A fixed bottom app bar holds four module tabs plus "More" (which opens a bottom drawer with the grouped module map and a search box). Main content is padded 16px with a 112px bottom clearance so the bar never covers the last card. Page titles are dropped; the top bar carries the business name. Metric cards go 2-up and use their compact variant; tables become stacked cards; every dialog that holds a form becomes a bottom sheet.

**Spacing rhythm:** Tailwind's 4px scale. Card padding 24px desktop / 14–16px phone; gaps between list cards 10–12px; gaps inside a row 8–12px; section gaps 16–32px. Controls sit on a 40px line (buttons, inputs), 32px for small buttons, 48px for large; the bottom-bar tabs are 48px tall.

**Breakpoints:** 640px (sheet → centred dialog), 768px (phone input sizing), 1024px (bottom bar ↔ sidebar; `useIsMobile`).

## Elevation & Depth

Flat by default. Surfaces are separated by the Hairline border and by Paper-vs-white contrast, not by shadow. Shadows are a response to state or to floating: the primary button carries a faint resting shadow that deepens on hover; the clock pill, sidebar's active row and the pending approval row carry an extra-small one; dialogs and the More drawer are the only heavily lifted surfaces, over a 40% black, blurred overlay. The bottom app bar is translucent white (95%) with a strong backdrop blur so content is felt beneath it.

### Shadow Vocabulary
- **Rest, primary** (`box-shadow: 0 1px 3px 0 rgb(0 0 0 / 0.1), 0 1px 2px -1px rgb(0 0 0 / 0.1)`): primary and danger buttons at rest.
- **Hover, primary** (`0 4px 6px -1px rgb(0 0 0 / 0.1), 0 2px 4px -2px rgb(0 0 0 / 0.1)`): primary button hover; sidebar active row, tinted Ops Indigo at 20%.
- **Hairline lift** (`0 1px 2px 0 rgb(0 0 0 / 0.05)`): the clock pill, pending approval rows, segmented controls.
- **Floating** (`0 25px 50px -12px rgb(0 0 0 / 0.25)`): dialogs, sheets and the More drawer.

### Named Rules
**The Flat-By-Default Rule.** A card at rest has a border and no shadow. Shadow appears only for hover, for something floating above the page, or for the one selected navigation row.

## Shapes

Gently rounded throughout, with the radius tracking the size of the thing: 6px on small buttons, 8px on buttons, inputs and nav rows, 12px on cards and the base radius token (`--radius: 0.75rem`), 16px on dialogs and sheet tops, 24px on the phone drawer. Chips, avatars, the clock pill and the status dot are full pills or circles. Borders are 1px Hairline everywhere; there are no 2px strokes except the focus ring. Nothing is clipped diagonally and nothing uses a gradient as a surface; the only gradient is the skeleton shimmer.

## Components

Calm and precise: quiet surfaces, exact alignment, restrained motion; the only emphasis is the indigo on the primary action.

### Brand mark
- **Mark:** a shop awning over a tick on a 15/64-radius tile (`BrandMark` in `components/brand/logo.tsx`). `tone="brand"` is an Ops Indigo tile with a white glyph; `tone="inverse"` is a white tile with an indigo glyph, for the deep-indigo panel. Never recolour it, and never rebuild it from letters.
- **Wordmark:** "RetailOps" in Ink, "AU" in Ops Indigo (white at 70% on the deep panel), 700 weight, tight tracking. `BrandLockup` sets mark and wordmark together at `sm` / `md` / `lg`.
- **Rasters:** `public/icons/icon-192x192.png` and `icon-512x512.png` are full-bleed squares with the glyph inside the maskable safe zone; `app/favicon.ico` is the rounded tile at 16/32/48. Regenerate all three from the same drawing if the mark changes, and bump `CACHE_NAME` in `public/sw.js` so installed apps drop the old artwork.

### Buttons
- **Shape:** rounded (8px); 40px tall, 16px horizontal padding, 14px/500 label with a 16px icon at 8px gap. Small: 32px, 6px radius, 12px label. Large: 48px, 12px radius, 16px label. Icon-only: 40×40.
- **Primary:** Ops Indigo fill, white label, resting shadow; hover to the pressed indigo with a deeper shadow. Press scales to 98%.
- **Success:** Approved Green *fill* with white label — used for Approve and other confirmations. **Danger:** Rejected Rose fill, white label.
- **Secondary:** Mist fill, Ink label. **Outline:** transparent, Hairline border, Ink label, Mist on hover. **Ghost:** transparent, Ink Muted label, Mist on hover; destructive ghosts use Rejected Rose text. **Link:** Ops Indigo text, underline on hover.
- **Focus:** 2px ring in Ops Indigo at 20% with a 2px offset. **Disabled:** 50% opacity, no pointer events.
- **Phone rule:** dialog footers stack buttons full-width at 44px (`h-11`).

### Chips (status badges)
- **Style:** full pill, 2px × 10px padding, 12px/500 text, no border.
- **Roles:** default = Ops Indigo Wash + Ops Indigo (Invited); approved/active/paid/published = green wash + green text; pending = amber wash + amber text; rejected/failed = rose wash + rose text; inactive/draft = Mist + Ink Chip; outline = Hairline border + Ink; ghost = text only.

### Cards / Containers
- **Corner Style:** 12px.
- **Background:** Card White on Paper.
- **Shadow Strategy:** none at rest (see Elevation); `animate-slide-up` on mount.
- **Border:** 1px Hairline. Pending approval rows swap it for Pending Amber at 50%; "today" and "next shift" cards use Ops Indigo at 20–35% with a 5–10% wash.
- **Internal Padding:** 24px (header/content/footer); 14–16px on phones. Metric cards: title in 12–14px Ink Muted, value 20–30px bold, icon in a Ops Indigo Wash circle.

### Inputs / Fields
- **Style:** 40px, 8px radius, Card White fill, 1px Hairline stroke, 12px horizontal padding, 14px text; label above at 14px/500 with a rose asterisk when required; hint at 12px Ink Muted below.
- **Focus:** ring in Ops Indigo at 20% and border to Ops Indigo. **Error:** rose border and 12px rose message. **Phone:** 16px text to prevent zoom. Password fields hide the browser's reveal control and use the app's own eye toggle.

### Navigation
- **Desktop sidebar:** Paper ground; rows 8px-rounded with a 20px icon and 14px label; active row is a Ops Indigo fill with white bold text and a indigo-tinted shadow; hover is Mist Deep. Groups expand in place with children indented; a search box sits at the top.
- **Phone bottom bar:** fixed, translucent white with backdrop blur, Hairline top border, 12px top padding, four 48px-tall tabs (20px icon over a 10px label) plus More; active tab is Ops Indigo, icon scaled 110%, label bold. The More drawer is a 24px-radius sheet with a drag handle, an uppercase header, search, grouped module list and a red Sign Out row.
- **Top bar:** business name at left; a pill with a pulsing green dot and the monospace live clock (hidden on phones); avatar button at right.
- **Status tabs:** segmented pills; selected = Ops Indigo Wash + indigo bold text with a solid-indigo count badge; others Ink Muted with a Mist count.

### Bottom-Sheet Dialog (signature)
Any dialog holding a form or a long read uses `variant="sheet"`: below 640px it docks to the bottom edge, full width, 16px top radius, a Mist drag handle, and rises with a decelerating 300ms motion; at ≥640px it becomes a centred 16px-radius panel that scales in. Shared header (title + one-line description), scrolling body (16–24px side padding), and a footer whose buttons stack full-width at 44px on phones. Overlay is 40% black with a small blur; scrollbars are hidden inside dialogs.

### Metric Card (signature)
A card whose value is the largest type on the page: 12–14px muted title, 20–30px bold value, optional trend line, icon in a tinted circle at right. A `compact` variant tightens it to a single row on phones so four cards cost less than half a screen.

## Do's and Don'ts

### Do:
- **Do** write every colour as `hsl(var(--token))`; add alpha with `/ 0.x`, never a second hex.
- **Do** put status text in the `-fg` tone on its wash (green 5.7:1, amber 6.8:1, rose 7.2:1, info 7.0:1) and keep the raw accent for icons, dots and borders.
- **Do** reach for `variant="sheet"` with `DialogHeader` / `DialogBody` / `DialogFooter` for any dialog that holds a form; stack footer buttons full-width at 44px on phones.
- **Do** keep tap targets at 44–48px on phones and inputs at 16px text below 768px.
- **Do** introduce sections inside a card with the 10px black-weight uppercase eyebrow, and show the biggest number on a screen as the metric value.
- **Do** mirror a change made to an owner page onto its manager twin (roster, leave, team/employees).

### Don't:
- **Don't** add a resting shadow to a card or list row; the border is the edge. Shadow means hover, floating, or the one selected nav row.
- **Don't** introduce a second accent. Notice Blue is for information banners only.
- **Don't** hard-code brand or status hexes (the retired `#3724B3`, `#261C7F`, `#FF4A4A`, `#FBA8BA` included); use the tokens.
- **Don't** use the raw `--warning`, `--success` or `--danger` accent as text on a light surface.
- **Don't** design against the `.dark` token set: it is declared in `globals.css` but not wired to any setting or toggle, so nothing has been verified on it.
- **Don't** put a page title on phone screens; the top bar's business name is the only heading there, and the card content leads.
