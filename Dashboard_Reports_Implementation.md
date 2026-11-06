# Owner Dashboard Reports — Implementation Record

Built 2026-11-06 from the "Dashboard Features Update" brief (filters, bar-chart reports, trend, sales/labour, checklist waste).

## What the owner sees (`/owner/dashboard`)

1. **One filter row** above everything: Daily · Weekly (default) · Fortnightly · Monthly · Quarterly · Yearly · Custom, plus prev / next arrows, the range as words, and a "Today" button when you've stepped away. No card has its own period pills any more.
2. **KPI tiles**: total sales (card / cash / unsplit), labour cost (timesheet + estimated), labour % of sales with an on/above/below-target chip, and checklist completion.
3. **Labour vs revenue**: revenue and labour cost bars per bucket, labour % with an on/above/below-target chip and the target band. (Briefly dropped in the first build and restored 2026-11-06 at the owner's request.)
3b. **Sales report**: takings by tender: card / cash (/ unsplit) stacked per bucket, with share of sales and average per bucket.
4. **Labour**: rostered, clocked and timesheet hours per bucket.
5. **Trend report**: weekly (last 12 weeks) and monthly (last 12 months) sales and labour-cost totals ending with the selected period, with % change against the bucket before. Faded bars are still in progress.
6. **Checklist report**: completion % per bucket and done / not done / open / N/A counts, plus a **Waste** panel that says waste isn't recorded yet.
7. **Average labour time** (the existing per-employee card), now driven by the shared range.

Every chart has a **Table** toggle. On refetch the previous chart stays on screen, faded.

## Decisions (owner-confirmed 2026-11-06)

- **Waste: report only, no capture.** Nothing records waste: there's no checklist field and no compliance form, and the live DB was checked. The panel is an empty state. Capturing waste is a later decision; the options offered were a "Waste log" flag on compliance forms or a new task type.
- **Daily = a single bar** for the selected day, with prev/next to step days.

## Period rules (`lib/dashboard-period.ts`)

| Filter | Range | Bars |
|---|---|---|
| Daily | the day | 1 (the day) |
| Weekly | business week containing the anchor (`Business.pay_week_start_day`, Monday by default) | 7 days |
| Fortnightly | the anchor's week + the week before | 14 days |
| Monthly | calendar month | weeks, clipped to the month (so they add up to the month) |
| Quarterly | calendar quarter | 3 months |
| Yearly | calendar year | 12 months |
| Custom | from–to, swapped if inverted, capped at 366 days | ≤31 days → days, ≤92 → weeks, else months |

- Month/quarter steps go via the 1st of the month, so 31 Jan + 1 never lands in March.
- The trend ends at **today** when the selected range contains today, so future weeks aren't shown as empty.

## Data rules (`lib/dashboard-report.ts`)

- **Sales**: only **approved** ShiftSale rows count (`fetchApprovedRows`, falls back to all rows before migration 054). They give the card/cash split. A day with no approved shift sales uses its `SalesData` total, labelled **unsplit**. The two are never added together, because SalesData is the rollup of the same shifts.
- **Labour hours**: rostered = published, assigned shifts; clocked = attendance (in→out minus breaks; a past missed clock-out is capped at 8h by `calculateAttendanceHoursByDate`); timesheet = `actual_hours` on non-rejected timesheets.
- **Labour cost** = timesheet `gross_pay` (non-rejected). **Unpriced timesheets** (hours > 0 but $0 gross, written as "No Pay Rate Set" when an employee has no rate) are costed at hours × rate, using $30/h when there's no rate, as an estimate. They are not taken as $0: live data had 6.5h/day for one employee hidden this way. An employee-day with clocked hours and **no timesheet** is **estimated** as clocked hours × that day's rate (weekend multipliers apply), and shown separately as "estimated". A $0 Absent timesheet settles the day, so no estimate is added. Future days have no cost. If someone has no pay rate on file, $30/h is used and counted in `fallback_rate_days`; the UI says so.
- **Labour %** is null (shown "—") when there are no sales.
- **Checklist completion** = done ÷ (total − N/A), over tasks on published shifts.

## Files

- `lib/dashboard-period.ts`: ranges, steps, buckets, trend buckets, labels (pure)
- `lib/dashboard-report.ts`: per-day metrics, roll-ups, trend (pure)
- `app/api/analytics/dashboard-report/route.ts`: **new** `GET ?period=&anchor=&from=&to=` (analytics:read, owner/manager). All reads are paged (`fetchAllRows`), so a yearly view isn't cut off at 1,000 rows. Attendance is read across the whole window so the trend and the range cards cost each day the same way.
- `app/api/analytics/labour-vs-revenue/route.ts`: now computed by the shared engine (round 2).
- `app/api/analytics/labour-time-trend/route.ts`: now accepts `from`/`to` (wins over `period`), and its reads are paged.
- `components/dashboard/period-filter.tsx`, `report-cards.tsx`, `labour-time-card.tsx`
- `app/owner/dashboard/page.tsx`: rewritten; no longer calls `/dashboard/summary`, `/analytics/labour-vs-revenue` or `/analytics/sales-report`. Those routes are untouched and still used by the manager dashboard and `/owner/analytics`.
- `app/globals.css`: `--chart-1..3` series tokens (blue / orange / aqua), light and dark, checked with the dataviz palette validator. Aqua is under 3:1 on white, which is why the table views exist.
- Tests: `lib/__tests__/dashboard-period.test.ts`, `lib/__tests__/dashboard-report.test.ts` (44 tests; full suite 1814).

No migration.

## Verification

- vitest: full suite 1811/1811 pass. `tsc` is clean. eslint is clean on all new and changed files (the old dashboard page had 11 lint errors).
- **Live data** (Genesis Prime, read-only, the real route handler with only auth stubbed), every period: bar totals equal range totals; the 12 monthly labour figures add up to the yearly total ($83,800.26); responses take 1.3–2.7s. The labour-time route over a full year returns 365 points.
- Two bugs found by the live run and fixed: the trend ran into future weeks ("−100%"), and the monthly trend costed old months from timesheets only while the yearly cards estimated them (≈$55k apart).
- **Not done:** the browser check (layout, phone width, dark mode), because no owner login was available in the session.

## Round 2 (2026-11-06): phone layout + Labour vs Revenue accuracy

**Phone / x-axis** (owner: "x axis labels gather, no gap, too much on the phone"):
- One shared `BarPlot` measures its own width. The label interval comes from width ÷ label size, so labels never collide. Day bars use a two-line weekday/date label, week bars use their start date ("26 Oct"), and bar width comes from the space per category, so there's always a gap.
- KPI tiles are 2-up compact on phones (DESIGN.md metric card). Card padding is 16px on phones, plots are shorter, and the period picker is a 4-column grid at 40px targets on phones. Tap targets are ≥40px, grids use `minmax(0,1fr)` and cards `min-w-0`.
- Bars draw without the grow-in animation, so they don't replay on every filter change.
- Verified by rendering the real cards at a true 390px (iframe; headless Chrome won't go under ~500px wide) and at 1440px, with synthetic data. The temporary preview route was deleted.

**Labour vs Revenue accuracy.** A 30-day live comparison (Genesis Prime, 8 Oct – 6 Nov) against the raw tables:
- Revenue was already exact in the old endpoint and the new report (diff $0.00 every day).
- Labour: the new report took "No Pay Rate Set" $0 timesheets at $0 (understated by ~$195/day on 13 days). The old `/analytics/labour-vs-revenue` costed **today** at max(clocked, rostered), charging shift time not yet worked.
- Fix: unpriced timesheets are costed (above), and `/analytics/labour-vs-revenue` now runs on the same `buildDailyMetrics` engine with paged reads, keeping the same response shape for `/owner/analytics`. After the fix both agree on all 30 days: revenue $113,864.34, labour $12,660.07, 11.1% (the old endpoint said $13,174.62).

## Data issue noticed (not changed)

Since **2 Nov 2026**, every approved Sales Entry for Genesis Prime has `eftpos_sales = 0` (cash only), while earlier entries had both. That makes this week's sales $1,805.70 and labour 117% of sales, and sets off the High labour cost banner. It is probably related to Sales Entry round 5 (safe drop = counted cash). Worth checking whether card takings are still being captured.

## Gaps / next

- Waste capture (see Decisions).
- One Genesis Prime employee has no pay rate, so their hours are costed at the $30/h stand-in. Setting their rate fixes both the timesheets and the dashboard.
- Manager dashboard is unchanged (it still uses `/dashboard/summary`).
- The filter isn't kept in the URL, so a reload goes back to Weekly.
