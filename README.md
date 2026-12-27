# cce-transit-tables
Nightly GTFS preprocessing for Site Due Diligence (Central Coast Economics).
Downloads the public county GTFS feeds, computes per-stop AM (7–9a) / PM (4–6p) peak
departure counts on a representative weekday, and publishes compact JSON tables the
cloud engine consumes (`tables/<county>.json`). Parity source: the desktop engine's
`transit/gtfs.ts` — the headway math (120min ÷ departures; ≤30-min frequency test)
is applied downstream from these counts, identically in both engines.
Runs nightly via GitHub Actions; run locally with `npm ci && node preprocess.mjs`.
Data: publicly published GTFS from the agencies listed in `transitFeeds.json` (94 feeds
across 51 California counties as of 2026-09-15; the file is synced from the app's
`src/shared/transitFeeds.json` and carries the reasons for the 7 counties left unwired).

**Flapping feeds (2026-10-19).** A feed that fails some nights and recovers on its own keeps
its county's previous table (held, never published partial) but no longer turns the run red,
when it has 7+ nights of history, has not failed 3 nights in a row, and failed at most half of
the last 14 nights (`flap.mjs`; per-feed results in `state/feed-history.json`). The rule
starts counting from the first nightly after deploy, so it takes effect after about a week.
`npm test` runs its checks.

**Per-feed hold (2026-10-21).** A feed that contributed last night and fails tonight no longer
holds its whole county. Its own stops (each stop's `feedSource`) are carried from the previous
table and every other feed publishes fresh; the table records `carried` (feed label to the first
night it was carried). After 7 nights of carrying, the table also lists the feed in
`carriedPastLimit` and the run is red unless the outage is acknowledged; the feed's stops stay and
the county's other feeds go on updating (2026-12-26; before that the county was held whole). The
run still goes red unless the failure is acknowledged or flapping (`carry.mjs`, `test-carry.mjs`).

Each table also records `service`, one entry per feed label: the first and last days the feed's own
timetable has service, the weekday counted (`ref`), and whether any of the seven days from the build
has service (`inWeek`). The app uses it to say which agency's timetable is out of date and since when
(`service.mjs`). Tables built before 2026-12-26 do not have it.

**The best single route (2026-12-26).** `am` and `pm` add up every route at a stop, and stay as they
are. `rAm` and `rPm` on each stop are ONE route's departures in the same two windows: the route with
the most in its thinner window. The AHSC proximity rule needs two departures on the same route in
each window, which the totals cannot show. The table's `routeCounts` lists the feeds whose every
stop here has the two numbers. A feed carried from an older table is left off that list, and its
stops have no `rAm` or `rPm`: read that as unknown, never as met (`route.mjs`, `test-route.mjs`).

**Leaving an agency out (2026-12-26).** Put the feed's id in `leftOut` in `transitFeeds.json`, here and in
the app, for an agency that does not allow this use of its feed. The next run does not read it and takes
its stops out of the table before anything else, so a county held or carried that night is held without
them (`leftout.mjs`, `test-leftout.mjs`). One id is enough for an agency that has one per county.
**The app must be live with the change before it is merged here:** it is the app that tells a reader near
the agency's region that its timetable is not included. Earlier tables stay in this repository's history.

**Fallback URL (2026-10-22).** A feed in `transitFeeds.json` may carry `fallbackUrl`: a second
host of the same feed, tried only after `url` fails all its attempts (`fallback.mjs`,
`test-fallback.mjs`). The run log says when a table was built from it. Long Beach Transit uses it
(official Google Drive link first, then the Mobility Database hosted copy, mdb-1198). Since 2026-12-26 the
table says so too: `fallback` gives the feed and the first night of the run of such nights, and
`state/feed-history.json` keeps the first address's own record under `<county>/<feed> primary`. A fallback
that ends before the day the feed was last read to is a failed night, and last night's stops are carried.
`state/tables-index.json` lists both kinds of feed by county: `late` (carried past the limit) and `fallback`.

**No 511.org files (2026-12-26).** 511.org's terms allow personal, non-commercial use only unless MTC
agrees in writing, and some Mobility Database copies are copies of 511.org's files. Until that is
agreed, no `url` or `fallbackUrl` may read one (`test-registry.mjs`). SamTrans therefore reads the file
on its own site, whose timetable ended 2026-11-14; the table's `service` says so. A catalog copy may
be read only if its number is on that test's list, and the nightly job runs the test before it downloads
anything. San Mateo's table was put back by hand on 2026-12-26 with
the SamTrans stops of the agency's own file, read that day, so that a failed night cannot carry 511.org's stops.
The file is used under the agency's Developer License Agreement: dated copy in `licenses/samtrans-2026-12-26.txt`.
