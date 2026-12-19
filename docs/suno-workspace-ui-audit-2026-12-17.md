# Suno workspace UI audit, December 17, 2026

The maintained Suno checkout started at `858d35d`. The reference was Veo's local `veobot/tokko-chatbot` checkout at `461feee`. The small Express demo, setup checkout and earlier UI branch are separate applications.

## Findings and fixes

| Screen | Finding | Change |
| --- | --- | --- |
| Dashboard | The router classified the default dashboard as a report. It bypassed the role-specific workspace before any team or client controls could render. | Both the bare workspace URL and the dashboard query now open the role-specific workspace. A lightweight context read loads team identifiers and names for authorized supervisors. The existing Suno operations report supplies daily figures. |
| Owner and Team Leader | The generic report replaced the leader filter, team cards, warnings and expandable sections. | Restored the work date, compact warnings, Page budgets, detailed results, advertising links, leader filter, team cards and individual results. Storage health remains Owner-only. A leader without members can see their team. Unset capacity is distinct from zero. |
| Manager and Member | Page selection, client search and the drawer were unreachable at home. | Restored the Page, search and date controls, daily results, progress, paginated contacts and client drawer. Opening a client links to Suno assignments and sales. |
| Navigation | Several pages rendered separate lists of links, and old financial URLs lost their current-page highlight. | The workspace switcher and sidebar use the same role-based menu. The Work menu follows Veo's ordering, with song work added. Old receipt and deal links resolve to Sales & payments. Earnings links use one destination. |
| AI chatbot | The route exported the retained interface directly and missed the dashboard width, heading, focus and input styling. | A page wrapper applies the shared dashboard styles and Veo's icon treatment. The verified chatbot source remains intact. |
| Calendars | Inquiry dates wrapped without weekday alignment or forward navigation. The work calendar showed rows only. | Monday-first, selectable grids use Veo's activity colors with unavailable dates disabled. Daily receipts and earnings remain separate by currency. The full date table remains available. |
| Setup preview | The preview maintained its own team layout. | The preview and authenticated dashboard share the team card renderer. The setup preview still uses isolated samples and cannot read live data. |

## Coverage

All 20 dashboard page paths in the Veo checkout exist in Suno. The two global stylesheets match after newline normalization. All 39 distinct literal class strings in the Veo dashboard layout occur in the Suno layout and shell. The corresponding checks matched the navigation, breadcrumb and sign-in class strings. These checks cover source structure only.

| Role | Veo destinations | Suno destinations |
| --- | ---: | ---: |
| Owner | 30 | 32 |
| Team Leader | 24 | 26 |
| Manager | 21 | 23 |
| Member | 18 | 20 |

Suno retains Campaigns, song work and direct sales. Its work calendar is available to staff as well as supervisors. Suno's New clients flow manages intake and handover. Suno uses its own operations report for Business Insights and its own planning controls. The differences include the following boundaries.

- Veo's milestone receipts, deal review, daily salary overrides and profit projections do not define Suno policy. Suno preserves verified song, tip, additional service and revision payments.
- The UI port does not install Veo's local test services, coordinator, archive jobs or new manual assignment API. No production data, login configuration, worker routing, message queues or database schema changes are required.
- The setup-only preview remains a limited demonstration. Use the authenticated workspace to assess live tools.

## Verification

- `npm run test:release` checks the retained chatbot hash manifest and runs the isolated regression suite. The focused checks include all four roles, the active menu and breadcrumb for every destination, mobile menu behavior, team scope, mixed currencies, contact search, the drawer, calendar dates, access errors and preview isolation.
- `npm run build` validates the Next.js production bundle.
- No browser was attached for this audit. Interactive checks use React rendering with isolated responses. A pixel comparison and live signed-in user flows remain unverified.

### Local results

The final production build passed and generated 36 static pages. It emitted 35 lint warnings in unchanged files. A temporary loopback server returned HTTP 200 for the sign-in page and all 20 dashboard URLs, served the 40 linked scripts and three stylesheets, rejected anonymous dashboard context, reports and contacts requests with HTTP 401, and returned HTTP 404 for the setup preview outside setup mode. HTTP 200 verifies the page entry point only.

The first full run began during the edits. It recorded 3,676 passes, a failed team-leader result assertion and seven skipped tests after a 10-second database setup timeout. The team calculation now includes a leader's own work in their direct team. A fresh run on the final files passed 293 tests across 62 suites, including both affected suites, all dashboard and component tests, and the two new calendar grid tests. That run used a 60-second setup timeout. Across the runs, each of the 453 test files passed at least once. The full suite did not pass in a single run. All 234 retained chatbot files matched their integrity manifest.

The changes are local. The production deployment and production data were left unchanged.
