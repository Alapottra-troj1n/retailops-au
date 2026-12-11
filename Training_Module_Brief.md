# Training Module — Feature Brief

**RetailOps AU · Feature brief for product / owner review**

---

## The problem today

Every venue has training it must prove happened: the food-safety induction for a new casual, the RSA refresher for bar staff, the "how to use the slicer" sign-off, the WHS walkthrough. Today that lives in a folder of PDFs, a group chat, and a spreadsheet of who has read what — if it is tracked at all.

When the council inspector or a WorkSafe visit asks "show me that this person was trained on allergen handling", the manager has nothing to show but a text message. And nobody notices when an RSA lapses until it matters.

> RetailOps AU already replaces the paper compliance logs and the paper checklists. Training is the last paper folder in the back office.

## What it does

A manager builds a short course, assigns it to the right people, and sees who has done it. Staff complete it on their phone in a few minutes. Every completion becomes a permanent record with a signature and a date, and the app chases renewals itself.

| Step | What happens |
|---|---|
| **1. Build** | Manager adds a course: a PDF, a video link or written steps, plus an optional quiz. |
| **2. Assign** | To named people, to everyone in a role, or automatically to every new starter. |
| **3. Complete** | Staff read or watch, answer the quiz, tick the acknowledgement, sign. |
| **4. Record** | A locked record of what they saw, their score, their signature and the date. |
| **5. Renew** | If a course expires, the app reminds them and re-assigns it when it lapses. |

## Who uses it

**Owner**
- Sees the whole-venue training matrix
- Gets told when training is overdue
- Exports records for an audit
- Decides which custom roles can manage training

**Manager**
- Builds and edits courses
- Assigns training and sets due dates
- Waives a course for someone with a reason
- Completes their own assigned training too

**Staff**
- Sees "To do" and "Done" on their phone
- Opens a course, completes it, signs
- Gets a reminder before it is due
- Gets a heads-up before a certificate-style course expires

## Features in the first release

### Courses
*What a manager builds once and reuses.*

- Title, short description, and a category (Induction, Food safety, WHS, RSA, Customer service, Equipment, General).
- Content is one of: an uploaded PDF or image, a link (e.g. a YouTube video or supplier page), or written instructions typed into the app.
- Optional multiple-choice quiz with a pass mark — enough to prove the person understood, without anyone marking answers.
- A custom acknowledgement line ("I understand the allergen handling procedure") and an optional signature requirement.
- How long staff have to complete it (default 14 days) and how long it stays valid (e.g. RSA refresher every 12 months, or never expires).
- "Assign to every new starter" switch for inductions.
- Courses are archived, never deleted — old completion records always keep pointing at what was actually shown.

### Assigning
*Getting it to the right people without a spreadsheet.*

- Pick specific people, everyone with a role (all bar staff), or everyone.
- Set a due date; the app suggests one from the course's default.
- People who already have that course open are skipped and the manager is told ("3 already assigned").
- New starters automatically receive any course flagged for them the moment they join.
- A manager can waive a course for one person with a reason (e.g. holds an external certificate) — the waiver is recorded, not hidden.

### Completing on a phone
*Designed to be finished one-handed, in a few minutes, mid-shift or on the bus.*

- "Training" in the staff menu shows what is due, most urgent first, with due dates and an "overdue" badge.
- Open the course → read or watch → the "I have read this" box only unlocks after the content has been opened.
- Quiz shows one question at a time; the score appears at the end. A fail lets them try again, and every attempt is kept.
- Tick the acknowledgement, sign on screen if required, submit. Done.
- Managers complete their own training the same way — they are staff too.

### Records & the matrix
*The screen you show an inspector.*

- A grid of people × courses, each cell a colour-coded status (see below). Tap a cell to assign, waive or open the record.
- Each record stores a snapshot of the course as it was that day, the quiz score and answers, the signature image, and the date and time. Editing the course later never changes an old record.
- Filter records by person, course, date range or status; export to CSV.
- Records cannot be edited or deleted. A mistake is fixed by waiving or re-assigning, and the original stays.

### Reminders & renewals
*So nobody has to remember when the RSA lapses.*

- Staff: notified when assigned, 3 days before it is due, and 30 days before a completed course expires.
- Owners (and managers, if the owner turns it on): notified when someone completes a course and when something goes overdue.
- When a course expires, the app marks it expired and hands the person a fresh copy to complete — no manager action needed.
- All of this uses the same notification bell, push and email the rest of the app uses, with the same on/off switches in Settings.

### Permissions
*Same model as every other module.*

- Owners and managers manage training; staff only ever see their own.
- "Training" appears as a row in the custom-role permission grid: No access / View only / Add & edit / Full access.
- Every record belongs to one business — as with everything else in the app, a venue never sees another venue's data.

## What the matrix looks like

Status colours used in each cell:

| Status | Meaning |
|---|---|
| Not assigned | This person has never been given this course |
| Assigned · due date | Open, not yet done |
| Overdue | Past its due date and not done |
| Completed · valid to | Done; shows expiry if the course expires |
| Expires in N days | Done, but renewal is coming up |
| Waived | Manager excused this person, with a recorded reason |

Example (illustrative data, not real staff):

| Staff | Food safety induction | RSA refresher | Slicer & deli equipment | WHS walkthrough |
|---|---|---|---|---|
| Priya N. — Deli, casual | Done · 4 Aug 26 | Not assigned | Done · 6 Aug 26 | Done · 4 Aug 26 |
| Marcus T. — Front end, part-time | Done · 12 Feb 26 | **Expires 8 Oct** | Not assigned | Done · 12 Feb 26 |
| Jordan L. — New starter, casual | Due 24 Sep | Not assigned | Due 24 Sep | **Overdue · 3 days** |
| Sam K. — Manager | Done · 1 Mar 26 | Waived | Done · 1 Mar 26 | Done · 1 Mar 26 |

## A day in the life

1. **Monday.** The owner of an IGA in Wagga adds a new casual, Jordan, to the app. Because "Food safety induction", "Slicer & deli equipment" and "WHS walkthrough" are flagged for new starters, Jordan's phone buzzes with three courses due in 14 days.
2. **Tuesday, on the bus.** Jordan opens Training, watches the 6-minute food-safety video, answers five questions (gets 4 of 5 — pass mark is 80%), ticks "I understand the allergen handling procedure", signs with a finger, and submits. The owner gets a "Jordan completed Food safety induction" notification.
3. **Following Monday.** Jordan has not opened the WHS walkthrough. The app nudges Jordan three days before it's due and, when it slips past, tells the manager it is overdue. The matrix cell turns red.
4. **October.** Marcus's RSA refresher is 30 days from expiring. He is reminded; if he lets it lapse, the app marks it expired and gives him a fresh copy to complete. Nobody had to keep a calendar.
5. **Any day the inspector visits.** The manager opens the matrix, taps Jordan's food-safety cell, and shows the record: the exact content Jordan saw, the score, the signature, the timestamp.

## How it fits with the rest of the app

**Sits beside**
- **Compliance** — logs are done on a shift; training is done once per person per period. Same "record you can show" standard, different rhythm.
- **Employees** — assignment picks from the existing staff list; the existing RSA / first-aid certificate uploads are unchanged.
- **Notifications & Settings** — reuses the existing bell, push, email and the owner's "notify managers" switches.

**Where it appears**
- Owner and manager sidebar: under **Operations**, next to Compliance and Visitor Logs.
- Staff menu: a **Training** item.
- Custom roles: a new **Training** row in the permission grid.
- Optional: a "Training due" tile on the staff dashboard and an "Overdue training" count for owners.

## Not in the first release

**Planned next (Phase 2)**
- **Training as a checklist task** — put a course on a shift's opening checklist so it must be done before clock-out, the way compliance logs already work.
- **Certificate on completion** — a course that issues a certificate shows on the employee's profile beside their RSA and first-aid documents, with the same expiry badge.
- **Roster guard** — warn when someone is rostered on a bar shift without a current RSA.

**Deliberately out of scope**
- Hosting or playing video inside the app (link to YouTube / Vimeo instead).
- Importing courses from an LMS (SCORM etc.).
- Free-text quiz questions that need a person to mark them.
- Tracking paid training hours through to payroll.
- A public course library shared across venues.

## Decisions needed

**1. Does a manager's own training need an owner's sign-off?**
Managers' leave already needs an owner. Training could follow the same rule, or a manager's own signature could be enough.
*Recommended: signature is enough. A manager's own record is still locked and visible to the owner.*

**2. Reminder timing**
Proposed: 3 days before due, and 30 days before a course expires. Both are easy to change before launch.
*Recommended: keep as proposed and adjust after the first month of use.*

**3. Show quiz answers to managers, or only the score?**
Answers are stored either way. Showing them helps coaching; hiding them keeps the record screen simpler.
*Recommended: show the score on the matrix, answers inside the full record.*

**4. Auto-assign when someone's role changes?**
First release auto-assigns to new starters only. Should a casual promoted to supervisor automatically get the supervisor courses?
*Recommended: Phase 2 — see how role-based assignment gets used first.*

## How we'll know it worked

- **Inductions done on time** — share of new starters who complete flagged courses before the due date.
- **Nothing lapses unnoticed** — zero expired courses older than 7 days without a renewal assignment.
- **Audit-ready in one tap** — a manager can open a specific person's record in under 30 seconds.

---

Product name as shipped: RetailOps AU. Companion technical specification for the engineering team: `Training_Module_Requirements.md`.
