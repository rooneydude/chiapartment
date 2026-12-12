# chiapartment

Track rental prices in specific Chicago apartment buildings over time — and see
each unit in 3D: where it sits in its building, rendered among the surrounding
skyline, with an approximate view from the unit's window.

**Dashboard:** https://rooneydude.github.io/chiapartment/

## Tracked buildings

| Building | Address | Floors |
|---|---|---|
| 1225 Old Town | 1225 N Wells St | 16 |
| Old Town Park I–III | 1140/1130 N Wells St, 168 W Oak St | 32/40/41 |
| The Leo | 741 N Wells St | 21 |
| Stead 220 | 220 N Ada St | 29 |
| The Sinclair | 1201 N LaSalle St | 35 |
| Exhibit on Superior | 165 W Superior St | 34 |

Configured in [`buildings.json`](buildings.json) — add a building by adding an
entry there.

## How it works

```
GitHub Actions "Refresh prices" (daily schedule, or the manual button)
  └─ scraper (adapter per leasing site)
       └─ data/snapshots/<timestamp>.json   ← committed, append-only history
            └─ build-data → static JSON → Vite dashboard → GitHub Pages
data/skyline.geojson ← OSM footprints+heights via Overpass (rare regeneration)
```

- **No database, no servers.** Price history is a folder of committed JSON
  snapshots; the dashboard is a static site reading compiled versions of them.
- **Refresh.** Once a day, as soon after 8 in the morning in Chicago as
  GitHub lets a run start. GitHub starts scheduled runs hours late (in
  Nov 2026 by 4½–14½ hours, and by how much has drifted from month to
  month), so no one time of day can be aimed at. Instead a run is asked
  for every hour, and each begins by asking whether the day's refresh is
  still to do (`.github/scripts/refresh-due.mjs`): the first to start at
  or after 8 am does it, and the others find it done and end in a few
  seconds, green. "Done" is a snapshot of every building taken since 8
  that morning, whether each could be read or not: a site that refuses
  the tracker is asked again the next day, not every hour. The one
  exception is a refresh that read none of the buildings with no site
  refusing — a dead network, a broken scraper: its run ends red, and the
  refresh is tried again, 50 minutes later at the earliest; after a
  second one that read nothing, not again that day. A scheduled refresh
  that fails before it has saved anything is tried again, each time
  after a longer wait, seven times in a day at most. Runs take turns,
  and none is cancelled for arriving while another is at work.
  Also on demand via the **Refresh prices** workflow in the Actions tab (or
  `npm run refresh` locally, `-- --commit` to also commit). A scheduled
  run that is started again from its page ("Re-run all jobs") refreshes
  too, whatever the day already holds. A commit that changes
  `.github/refresh-trigger` on the published branch starts one too (its
  words are flags: `capture`, `skyline`, `buildings=a,b`) — which is also
  how merging a change to the scraper can take a fresh snapshot at once.
  Each run appends one snapshot. Run-over-run deltas (new / removed / price changes) compare
  the last two **successful** scrapes per building; the weekday brief
  compares Chicago calendar days.
- **Deploy, and a look at the result.** Every refresh ends by rebuilding
  and publishing the site; so does every push to the published branch.
  Only one run at a time builds and publishes, and one more may wait its
  turn. (A third arriving takes the waiting one's place, and that run ends
  "cancelled" with nothing wrong: the next to run builds from the branch
  as it is by then.) Publishing pauses twenty seconds after it has
  uploaded the site and, if it fails, is tried once more a minute later:
  GitHub does not always know of an upload in the moment after taking it,
  and its publishing step asks only once (on 24 Nov 2026 two refreshes in
  a row failed at that step, the first of them in this way). After each
  deployment a second job — outside that queue — looks at the live site
  and fails, saying what it found, unless the page is the copy that was
  just built, or a later one, and holds the newest snapshot on the branch
  (`scraper/src/verify-live.ts`). A green run that published therefore
  means the page shows the newest data there is. (Most runs publish
  nothing: an hourly run that finds the day's refresh done ends green in
  seconds, and has not looked at the page.) A red **publish** job means
  publishing was not confirmed and the check has not looked at the page,
  which is most likely unchanged; a red **verify** job means the page is
  behind or could not be read. Neither ever means that data was lost:
  every snapshot is committed before anything is deployed, and the next
  deployment publishes all of them. When either job fails, the run's
  last job, the page alarm, tells the owner. It watches the page for
  five minutes, in case another deployment is on its way; if the page
  has not caught up by then, it opens an issue titled "Tracker problem
  …" that says what happened, what the page shows, and that nothing is
  lost (`scraper/src/page-alarm.ts`). It does not say the same thing
  twice in a day (one failure often shows in two runs), but anything
  else it has to say — other prices that could not be shown, another
  kind of failure — it says. An issue reaches a phone where the owner
  has the GitHub app and watches the repository, as the price alerts do.
- **Weekday brief.** Compiled at build time as
  [`brief.json`](https://rooneydude.github.io/chiapartment/data/brief.json)
  (also `focusDelta` on each `data/buildings/<id>.json`). Studios + 2-beds
  only: new / removed / price drops since the last successful scrape on a
  **prior Chicago calendar day**. Same-day extra refreshes do not reset
  “since yesterday.” On the day a site comes to be read another way (see
  below), the prior day's scrape was read the old way, so the building's
  first run read the new way reports no change, and a later run that day
  reports what changed since that first one. The existing Grok bot can
  keep reading live building JSON; `delta` is unchanged in shape
  (additive `beds` on price changes, plus floorplan identity for rows
  without a unit number, such as Stead 220's plan rows before it was read
  apartment by apartment and its plans that list no apartment since).
- **Nothing is filtered at scrape time.** Every unit a leasing site lists is
  recorded, at the rent and lease length the site itself advertises — so a
  row can be checked against the website at a glance. No lease-length cap,
  no move-in-date cut-off. (A 14-month cap ran from 8 Sep to 14 Nov 2026 and
  hid every 1225 unit that was not vacant yet; it is gone. Snapshots from
  that period carry the hidden units in `omitted[]`, and the compiler folds
  them back into each unit's history.) Rows a site lists without a price or
  a bed count ("Contact for Pricing", penthouse/townhome plans) are kept in
  `alsoListed[]` and shown under the table instead of vanishing.
- **Lease terms.** Where a site publishes them (1225 Old Town), each unit
  carries its full lease-term price table (`leaseTerms`: 2–18 months → rent,
  quoted for the unit's own earliest move-in day). The dashboard shows the
  advertised term, the 12-month price next to it
  (`focus.compareLeaseTermMonths`), the whole table when a row is opened,
  and can re-price the table at any lease length. Choosing a lease length
  is a view setting — it never changes what is stored. The Sinclair and
  Exhibit on Superior price each apartment for one 12-month lease and
  publish no other length, so their prices carry that length and no
  table. See *Data status* for what each building does and does not
  publish.
- **Move-in dates.** `availableDate` is the earliest move-in day as a
  Chicago calendar date; `availableNow` marks units the site says can be
  moved into today, and `vacantSince` says how long they have sat empty
  when the site tells. The table shows "Now" or the date and can filter by
  move-in window (default: any).
- **Lease start.** `focus.leaseStart` in `buildings.json` is the day the
  owner's lease is to start (19 Jul 2027). It is a view setting, like the
  lease length: nothing is filtered, dropped or re-priced by it. The
  dashboard says which listings of the sizes shopped for can start near
  that day (free up to 30 days before it, or up to 14 after — a rule of
  thumb) or, for most of the year, that none can yet, how close the
  closest are and what they cost; and when listings for that day should
  appear, going by how far ahead of a move-in day these buildings have
  listed apartments so far, with what that record is worth (each
  building's compiled record carries those lead times as `listingLead`;
  `shared/src/leaseStart.ts`). A building's table shows under each
  move-in date how many days early or late it is, can put the closest
  first, and gives the last day of a lease of each length. The price
  alert marks a new listing, a price drop or a changed move-in date on
  an apartment free near that day, and counts the apartments so marked.
  An apartment whose move-in day comes within reach of that day — a
  date that moved, or one the site gives for the first time — raises
  the alert by itself; the passing of time does not, nor does a date
  that goes missing for a run and comes back as it was. A reader can
  set another day on the dashboard; it is kept in that browser and used
  there until it has passed, and the alert goes on using the tracker's.
  Once the day has passed nothing is held against it.
- **Like-for-like changes.** A price change is only a price change when the
  two prices are comparable. If the site merely switches which lease length
  it headlines, the old term's price is looked up in the new lease table;
  if that is impossible — or the site flips between a rent range and a
  single price, which Old Town Park does for some plans within minutes —
  the change is recorded with `notComparable` and never alerted on.
- **A site read another way.** Each snapshot names the reader that read
  the site (`source.adapter`). When that changes — Stead 220 went from one
  row per floor plan to one per apartment — the first run read the new way
  is not compared with the last run read the old way: its `delta` starts
  afresh (`from: null`, as on a building's first run), and the alerts and
  the brief report no change for it; the next run is compared with it as
  usual. The data checks that compare two runs (a list emptied or halved,
  prices jumping, a concession) hold the latest to the last run of an
  earlier Chicago day or, when that was read another way, to the most
  recent earlier run read the way the latest was, within 14 runs, so a
  second run on the day of the change is held to the first. With no such
  run they hold it to the old reading, all but the concession check,
  which is skipped. The price chart draws a dashed line with a note
  saying how the site was read before and after; the card's sparkline
  keeps the plan prices of the runs before (`readSince` on the
  building's JSON names the first run read the way the latest was).
  1225 Old Town and The Leo carry such a line on 3 Aug 2026, when each
  came to be read by a reader of its own: until then 1225's rows were
  mostly floor plans, and The Leo's were apartments without their
  numbers. Read apartment by apartment, Stead 220 lists a plan with no
  apartment to offer as one row for the plan; that row and the plan's
  apartments are one listing: the plan is not new when its last
  apartment is let, nor gone when it comes to list one, and its last
  price comes from the last run that priced it or any of its apartments,
  the lowest of them.
- **Listed days.** The Listed column counts the days since the tracker
  first saw a unit listed, with a price or without (`perUnitMeta` on the
  building's JSON). It marks them “≥” when the unit may have been listed
  before then: it was in the tracker's first reading of the building, the
  reading before was done another way, or the building's last successful
  reading before was 4 or more Chicago days earlier. A unit that went
  missing from the tracker's readings and came back has no “≥”, since it
  was not listed all those days; the cell's title says when it was
  missing and when it was listed again. A reading that listed under half
  of what the one before did (when that was four or more: a partial
  read), or that was done another way than the unit's last listing, never
  counts it as missing. The row's detail says the same, and the Σ change
  is measured from the unit's first rent in the table.
- **Price alerts.** When a refresh finds a like-for-like focus-bed price
  drop or a new listing (a row without a unit number counts by its floor
  plan's name), the workflow opens a GitHub issue that states the lease
  term and move-in date.
  Alerts compare the last two **ok** scrapes per building, and only for
  buildings the latest run actually scraped, so neither a failed Leo run nor
  a single-building refresh re-announces old news. A unit that left and
  came back is announced as back, not new; one refusal by a site's bot
  protection does not open an issue (a streak does). Prefer `brief.json` for
  the morning digest — GitHub issues are a phone-push fallback. **To get
  issues as phone notifications:** install the GitHub mobile app and Watch
  this repository (Custom → Issues, or All Activity).
- **3D.** Building footprints come from OpenStreetMap (`npm run skyline`),
  extruded to their tagged heights; a tower with a configured
  `geometry.footprint` stands on that outline, with its base drawn on
  `geometry.baseOutline` at `geometry.baseHeightM` where those are set
  (The Sinclair's and Exhibit's garage podiums, up to their sixth-floor
  pool decks at 20.5 m), else on the OpenStreetMap lot around it. A band
  5 m wide on the ground rings the building, tower and base together. A
  tower that is not on the city map (Stead 220: its OpenStreetMap way,
  210269979, is missing from the map generated on 4 Aug 2026, and a fresh
  `npm run skyline` may bring it back) stands as a box at its address, and
  the panel says so, as it does when the city map fails to load. Every
  listed unit is marked on its tower, coloured by bed type; a legend counts them and says how sure each
  position is: **exact** (1225 Old Town, The Sinclair and Exhibit on
  Superior — from the building's own floor map on SightMap, which gives
  every apartment's floor and the way its windows look; the mark goes on
  the face of the drawn tower, or of its base, that looks that way, and
  its label says so when the apartment's wall is set well back from it),
  **side estimated** (the floor is parsed from the unit number, the side
  comes from the hand-made `unitMapping.stacks` table, which is mostly
  unverified), **side unknown** (a band round the floor) or **floor
  unknown** (a strip up a face, for a row that is a floor-plan stack
  rather than an apartment: a Stead 220 plan that lists none). Units
  outside the current filter are drawn hollow, not hidden. Hovering or
  clicking a mark shows the unit, rent and move-in date and selects its
  row. The scene is lit for today's sun over Chicago at the hour on the
  slider (or `?t=17.5` in the URL), so it shows which sides get light
  when; "view from unit" stands at the unit's facade looking outward, so
  neighbouring building masses show what would block the view. Where WebGL
  is not available the 3D panel says so and the rest of the page works.

## Commands

| Command | What it does |
|---|---|
| `npm run refresh` | Scrape all buildings → write a snapshot (no commit) |
| `npm run refresh -- --commit` | …and commit the snapshot |
| `npm run refresh -- --fixtures` | Offline run against `scraper/fixtures/` |
| `npm run refresh -- --capture` | Live run that saves raw responses as fixtures |
| `npm run skyline` | Regenerate `data/skyline.geojson` from Overpass |
| `npm run unitmap` | Rewrite `data/unitmaps/` from each SightMap building's floor map (`-- --buildings=a,b` for some; `-- --fixtures` offline) |
| `npm run dev` | Compile data + start the dashboard dev server |
| `npm run build` | Production build (what Pages deploys) |
| `npm test` / `npm run typecheck` | Vitest / tsc across workspaces |
| `npm run test:browser` | The dashboard in a real browser (after `npm run build`; needs Chromium: `npx playwright install chromium`) |

Node 22+. `npm install` once at the repo root (npm workspaces).

**What the tests cover.** `npm test` runs the scrapers against recorded
pages, the change detection and the compiler — and the refresh job itself.
Its flag handling is code (`scraper/src/ci-flags.ts`). Its commit-and-push
step (`.github/scripts/commit-snapshot.sh`) is run against real throwaway
repositories: a pull request merged during the scrape, another refresh run
that pushed first (the two runs' unit maps are merged by
`.github/scripts/merge-unitmap.mjs`; one that cannot be merged stays as it
landed and the prices go through), changes that do not go together with
what landed (the step stops and pushes nothing), a remote that refuses.
And the job is
rehearsed offline by running the workflow's own commands
(`scraper/test/refresh-rehearsal.test.ts`): the command and variables of
the first job's question (is the day's refresh still to do?), the
browser check, the flags, the scrape and the alert step, and of the
alarm for a day when nothing could be read, are read out of `refresh.yml`
and run with `bash -e` in a throwaway copy of the project. Not run by any
test: installing dependencies and the browser, and the skyline and unit-map
steps, which ask outside services — their command lines are pinned instead.
That test lists every step and job of the workflow, and its reader refuses
settings it does not reproduce (another shell or working directory,
workflow- or job-wide variables), so a change of that kind fails until it
has been looked at there. `npm run test:browser` drives the built dashboard
in Chromium against a few days of hand-made snapshots compiled by the real
compiler; the 3D view is judged by its picture. Both run on every pull
request. The two tries at publishing are GitHub's own steps under GitHub's
own conditions, which nothing here can run: the test holds their wiring —
every step, what it is handed, its conditions, and the permissions at the
top of the file — and says what each part is for; the pause and the wait
between the tries are run, with a stand-in for `sleep`. Whether the page
alarm runs is GitHub's to decide as well, and is held the same way; what
it does is run, with stand-ins for the site, for GitHub's list of issues
and for `gh` — one that works, one that fails and one that does not come
back. Every workflow file is also read by a YAML parser, and for the two
the tracker runs on (`deploy.yml`, `refresh.yml`) what the tests' own
line-by-line reader makes of each job and step is compared with it
(`scraper/test/workflows-yaml.test.ts`): a file that is not YAML is
refused by GitHub before any job runs. The check that
follows a deployment is rehearsed too, against a stand-in for the live
site: one that serves what was built, one that is a snapshot behind, one
whose copy arrives a moment late, one built from the wrong commit, and one
that takes the call and says nothing.

## Data status

What each leasing site publishes — and therefore what the tracker can show.
Verified against the live sites on 15 Nov 2026; The Sinclair and Exhibit on
Superior, added on 11 Dec 2026, against theirs that day; Stead 220 again on
12 Dec 2026, for its apartment-by-apartment reader.

| Building | Adapter | Units | Lease terms | Move-in dates | Notes |
|---|---|---|---|---|---|
| 1225 Old Town | `sightmap` | every unit, with sqft | ✅ full table per unit, 2–18 months, for the unit's move-in day | ✅ date per unit; "now" flagged; vacancy date from the marketing page when reachable | Rent is base rent. Required monthly charges on top (a utility bundle, electricity, renter's insurance) are recorded as `monthlyFees` when the feed puts amounts on them ($100–$230 until 16 Nov 2026) and named in `monthlyFeesUnpriced` when it only says "Varies" (since 17 Nov 2026). The marketing page (specials, "vacant since") answers GitHub's runners with HTTP 403 on some days; that is recorded in the snapshot's `gaps` and shown on the page. "18 Months" on the site is the *longest* lease at the cheapest price, not a requirement — often 12 months costs the same. |
| Old Town Park I–III | `oldtownpark` | every unit; interior + outdoor sqft | ❌ not published — only a rent **range** per unit (cheapest–dearest option). Per-term prices are in the leasing portal behind a bot challenge the tracker does not go around; every row deep-links there. | ✅ "Available" or a date per unit | "Jr. 2 Bed" / "1 Bed + Flex" / "Convertible" kept as `planType`. Penthouse / townhome rows have no published bed count → `alsoListed`. The site alternates between two pricing states for a few plans; the runner takes a second look and the pipeline never treats a range↔single flip as a price move. Rent is base rent: the page's own fee guide adds required monthly charges, recorded since 23 Nov 2026 — a $12 liability waiver as `monthlyFees`, allocated utilities and electricity named in `monthlyFeesUnpriced`. A guide row that names its towers is read on those towers' pages only, and one for a kind of suite is named, not summed; if the guide cannot be read the page says so. A unit the site has not priced yet prints “$-1”; it is listed without a price and said to have none. |
| The Leo | `leo` | every unit, with sqft | ❌ not published (one "starting at" price, which the site says may already include concessions) | ✅ "Available Now" (+ vacant since) or a date | Read from the page's embedded inventory in one request. A "JR 1 Bedroom" is filed as the site files it (0 bedrooms) under its own name. The site special is recorded as a notice. A page with an empty inventory is an empty building, not an error. When the site's bot protection refuses the request, that is recorded (`blocked`) and left alone — no browser, no retry; the next scheduled run asks again. |
| Stead 220 | `stead220` | every apartment the site offers, listed under its floor plan; no sqft | ❌ not published | ✅ per apartment: “now” (also a day that has come), a day, or “Contact for availability” (listed, no day) | Read, as reader `stead220-apartments`, from the data the site's server writes into its floor-plans page (each plan's apartments, with floor, status and move-in day) and into each plan's own page (its price list by floor): One request for the list, then one per plan with apartments to price, a second apart (at most 40). An apartment rents at its floor's price, else at the plan's “starting from” price, as the site's own table does (apartment 701 on 12 Dec 2026; logged when it happens); an apartment the site marks “not listed” is left out, as the site leaves it out. A plan whose price is withheld (“Contact for Pricing”), that is switched off or that lists no apartment → `alsoListed`. As a page loads, a visitor's browser asks the site for the same figures again, from `/api/`, which the site's `robots.txt` disallows — the tracker does not fetch it. On 15 Nov 2026 four of the thirteen plan prices in the server's copy differed from what a browser showed, and a plan a browser showed was missing from it; whether the two still differ cannot be checked without `/api/`. Neither date the site gives dates a change of price (a plan's `updatedAt` moves when any of its fields is edited), so none is recorded; rows read before the change carry that `updatedAt` as `sourceUpdatedAt`. Until then the reader recorded one row per floor plan, at its “starting from” price; the price chart marks the change. Whatever the bar across the top of the page says is recorded as a notice (“6 WEEKS FREE on select apartments”, 23 Nov 2026), unless it is only an invitation (“Now leasing in Fulton Market”, 15 Nov), which is logged and left out. |
| The Sinclair | `sightmap` | every unit, with sqft | ⚠️ one price per apartment, for a 12-month lease: the lease length the feed's flat pricing quotes (the site prints none beside the price). The site calls it the lowest possible rent and says the move-in date and lease length change the cost; it gives prices by lease length and move-in date only in its application portal, so there is no table to show | ✅ date per unit | Read from the SightMap feed behind the building's floor-plans page (bozzuto.com). Rent is base rent. Required monthly charges: the utility bundle, which the feed prices ($120–$220), as `monthlyFees`; electricity billed by a third party and renter's insurance, which it does not, named in `monthlyFeesUnpriced`. |
| Exhibit on Superior | `sightmap` + the building's Fees page | every unit, with sqft | ⚠️ one price per apartment, for a 12-month lease, the building's standard term; shorter leases are quoted case by case by the leasing office and not published | ✅ date per unit | Rent is base rent. The feed lists no monthly charges, so each run also reads the building's Fees page: a Utility & Service Amenity fee ($95–$195 by floor plan) and Zentro internet ($75–$95, no opt-out) are required, and recorded per floor plan as `monthlyFees` ($170–$290 together). That table is used only when every row adds up; otherwise the apartments stay at base rent and the page says the charges are missing. ComEd electricity and renter's insurance are extra. The building's floor “4M” (apartments 04M01–04M04) is where a fifth floor would be: the table shows it as 4M, and the floor filter and the 3D view count it as floor 5 (`unitMapping.namedFloors`). |

Each building's `publishes` block in `buildings.json` records these facts
for the dashboard: an empty cell reads "the site does not publish this"
only where the site really does not; otherwise it reads "not recorded in
this snapshot" (an older snapshot, or a detail request that failed). Its
`rentIsLowest` records a site that calls the rent it advertises for each
apartment the lowest possible for it (The Sinclair): the rent for a given
move-in date and lease length can be higher. The dashboard says so on the
building's card, in a row's detail, in the building's table (in the title
of each such rent and of the lease length it is quoted for), in the
lease-start table (in the title of each such rent, and under the table),
and on a “Cheapest” tile such a rent wins or names as the cheapest
regular one; the phone alert says so after each such rent (after a drop
to a price from a lease table, it names the advertised rent instead), and
`brief.json` marks the building (`rentIsLowest: true`) and any such drop
(`advertised: false`). Where a lease
length is picked and the site's lease table prices it, the price shown is
not the rent the claim is made of, so its title names the advertised rent
instead.

Whether a site makes that claim is for a person to judge, from its own
words: `lowestPossibleSentences` records the sentences of its small print
that speak of the lowest possible rent, as a person last read them there.
`rentIsLowest` is set only with such a sentence recorded, and sentences are
recorded only for a SightMap building, at most 20 (the most a run reads
from a site), each one sentence with the claim's words as a run reads it:
loading `buildings.json` refuses any other, and says why, as no run would
ever read it or see the claim go. Nothing reads what a sentence means:
with the site's sentence recorded, the flag taken out while the site still
makes the claim, or left in where the sentence recorded denies it, is not
seen. Whether a sentence makes the claim, and so whether the flag is set,
is for the person who records it.
Each SightMap run reads its feed's small print (the calculator, map and
pricing disclaimers and any unit disclaimers; not its fees' own notes nor
its pictures' captions), as a page shows it (not its comments, scripts,
styles or struck-out text, though words a style hides are still read; and
each paragraph as one, however its lines are wrapped), for the first 20
different sentences with the claim's words in them: "lowest possible", or "least",
"minimum" or "cheapest possible", run together or set apart by spaces,
hyphens, commas, brackets or quotation marks, with up to three words
between, figures and signs among them ("lowest rent possible", "lowest
12-month rent possible"), whatever the sentence says of them, a denial
included. A sentence that points back ("It is the lowest possible.") is
read with the one before it. Each is read whole, up to 2,000 characters; a
longer one is read to there, cut at a word. The run records them in its
snapshot (`observed.lowestPossibleSentences`, and any it cut short in
`observed.cutSentences`). Where one recorded is gone or
another is new, the building's page, its card and `brief.json` carry a
data warning that quotes every one and says what the dashboard says, and
the run's summary lists it (each sentence set as code, as it is written),
for a person to check the site and bring
`lowestPossibleSentences` (and `rentIsLowest`, if the claim has changed)
into line. Sentences are compared word for word, whatever their case,
spacing, quotation marks, closing stop (a sentence's own "…" among them)
or figures (a date or an amount may change from day to day); one the run
cut short matches one that starts with its words, and the warning quotes
it as far as it was read, with "…" after it. So any rewording of one of
the first 20 different sentences with the claim's words, in its first 2,000
characters, raises the warning, whatever it means; a sentence after the
20th, or a claim made in other words ("lowest available", "starting
price"), is not seen. The warning is worked out
against `buildings.json` each time the data is compiled, so it goes as
soon as the two agree, whichever is brought into line.
`scraper/src/adapters/smallPrint.ts` sets out how the small print is
read, and `scraper/test/small-print.test.ts` the texts it is held to; a
test holds each captured feed to the config.

The stack→facade maps in `buildings.json` are placeholder quadrant guesses
until refined per building (`unitMapping.stacks`). The three SightMap
buildings do not need them: `data/unitmaps/<id>.json` places every
apartment of the building, listed or not, from the floor map SightMap
draws for it — its floor (counted by storey, so Exhibit's “4M” is the
fifth) and the middle of the outer wall its windows are on, with the way
that wall faces. That is its longest outer wall, not counting any stretch
the floors above stand over (a garage, ramp or core beyond it; such a
wall is taken only when the apartment has no other), and of two about as
long, the one on the building's edge. The refresh job rewrites these
files each day (`npm run unitmap`); a map whose labels cannot be matched
to the feed's apartment numbers in one consistent way is not written, and
the file stays as it was. Where
the day's listings fit two spellings of the labels (The Sinclair's map
writes “213” for apartment 0213; on a day it lists nothing below floor 10
both “213” and “0213” fit), the file keeps the spelling it had, so that
its apartment numbers do not change with what happens to be listed, and
`check.undecided` says so.

**Price history is sacred.** `data/snapshots/` is append-only. Never delete,
rewrite, squash, or rebase those files away. Failed scrapes are recorded as
`status: "error"` so the dashboard can show last-good data. See [`AUDIT.md`](AUDIT.md).

## Adding/fixing a site adapter

1. Run **Refresh prices** with `capture: true` (or locally
   `npm run refresh -- --capture` from a network that can reach the sites).
   Raw HTML/JSON payloads land in `scraper/fixtures/<building-id>/`; a
   re-capture replaces the previous one (older captures worth keeping as
   regression cases live under `scraper/fixtures/legacy-2026-09/`). A
   SightMap building's floor map (the GeoJSON file its feed names, which a
   scrape does not fetch) is added to the manifest by hand; a re-capture
   keeps that entry while the feed it records still names the map, and
   otherwise leaves it out of the manifest and says so in the run's log, so
   that the tests never check a map the feed no longer draws.
2. Write an adapter in `scraper/src/adapters/` against those fixtures
   (`npm run refresh -- --fixtures` + tests to iterate offline), register it
   in `adapters/index.ts`, and point the building's `"adapter"` field at it.
3. Leave existing `data/snapshots/` files untouched. A new adapter only
   affects snapshots written after it ships.

Rules every adapter follows (and `scraper/test/site-adapters.test.ts`
enforces):

- **Record what the site says.** `price` is the site's own advertised rent,
  `leaseTermMonths` the term it is advertised for. Never re-price, never
  drop a unit because of its lease length or move-in date.
- **Never drop a row silently.** A row without a price or bed count goes to
  `ctx.reportAlsoListed(...)`; a building-wide special to
  `ctx.reportNotice(...)`.
- **"Today" is the Chicago day**, taken from `ctx.now()` so tests can pin it;
  dates are calendar days (`YYYY-MM-DD`), never timestamps.
- **Do not go around bot protection.** Where the data sits behind a
  challenge (SecureCafe / RentCafe), store the deep link and stop.
- **An empty page is not always an error.** Distinguish "the building lists
  nothing" (ok, 0 units) from "we were served something else" (throw).

The bundled `generic` adapter (JSON-LD → discovered JSON endpoints → DOM
heuristics) and `playwright-generic` (rendered pages + XHR capture) cover many
sites without custom code.

## Repo notes

- `data/skyline.geojson` uses **local meters** around a Chicago origin, not
  lon/lat — it's an internal format for the 3D scene; don't feed it to GIS
  tools.
- The deploy workflow targets the active development branch
  (`claude/repo-reset-4my0gv`); if the default branch changes (e.g. to
  `main`), update the branch list in `.github/workflows/deploy.yml` **before**
  switching the repo default, or Pages stops updating. The pre-reset branch
  `claude/chicago-apartment-3d-models-xs68so` is a different (SQLite-era)
  tree — do not point Pages at it.
- Snapshots of buildings whose scrape failed are recorded with
  `status: "error"` — history stays honest, and the dashboard simply shows
  the last good run.
- PRs run `.github/workflows/test.yml` (`typecheck` + `vitest`), including a
  parse of every committed snapshot so schema changes cannot silently drop
  history at compile time.
