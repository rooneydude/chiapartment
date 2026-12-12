# chiapartment audit — 15 Nov 2026

Full audit of the tracker against the live leasing sites, prompted by the
owner's worry that it "isn't working properly", plus the fixes it led to.
Every building's site was read live on 15 Nov 2026 and compared, unit by
unit, with what the tracker had stored and published. The previous audit
(8 Sep 2026) is kept below for the record; where the two disagree, this one
wins — in particular the 14-month lease filter that audit endorsed is gone.

## Verdict

The tracker was running every day and its history is intact, but **what it
showed was materially wrong for five of the six buildings**:

| Building | What the site listed on 15 Nov | What the tracker showed | Why |
|---|---|---|---|
| 1225 Old Town | 15 units | **7** — and 4 of those 7 at a different price than the site | A 14-month lease filter dropped every future-move-in unit and re-priced the rest |
| Old Town Park I–III | 58 units, 32 with a future move-in date | 58 units, **no future move-in date** on any of them | The date format the site prints (`12/10/2026`) was not understood |
| The Leo | 2 units | 2 units, but the cheaper one filed as a 1-bedroom, so the studio view showed **nothing** | "JR 1 Bedroom" read as "1" |
| Stead 220 | 14 priced plans | 13, **4 at stale prices**, 1 missing | The page the tracker reads is a 1–5 day delayed copy of the building's price list |
| every building | — | every move-in date **one day early** ("Sep 21" for 22 Sep) | Calendar dates were formatted through a time zone |

Lease terms — the thing the owner most wanted to see — were recorded for no
unit at all in a usable form: 1225 publishes a full lease-length price table
per unit and the tracker threw it away; the other three sites do not publish
lease lengths, and the tracker did not say so.

All of this is fixed on this branch, verified against the live sites the same
day, and covered by tests built from that day's real pages. **It goes live
when this branch is merged into the default branch** — the scheduled refresh
runs the default branch's code.

## What was wrong, building by building

### 1225 Old Town (SightMap)

- `focus.maxLeaseTermMonths: 14` was meant to hide "teaser" 18-month prices.
  In practice every unit on this site is advertised with "18 Months" (it is
  simply the longest lease at the lowest price — for 9 of 15 units a 12- or
  13-month lease costs the same), so the filter put **every** unit through a
  re-pricing path each day.
- That path asked SightMap's lease-price API without a move-in date. For a
  unit that is not vacant yet the API then answers with an empty table, and
  the unit was dropped as "over the cap". Result: **every future-move-in unit
  was missing from all 64 daily snapshots from 12 Sep to 14 Nov** (424
  omitted unit-rows since the filter went in on 8 Sep), including 2 of the 3
  two-bedrooms on 14 Nov — the dashboard's "cheapest 2 BR" read $5,071 while
  the site offered $4,874.
- Units that survived were stored at the cheapest price within 14 months,
  and which lease length that was hopped between 8 and 14 months from day to
  day. 49 of the 122 price changes recorded for this building since 8 Sep
  coincide with such a switch — false drops and rises, some of them alerted
  on.
- Not stored at all: the lease-length price table (17 lengths, 2–18 months,
  different for each move-in date), the mandatory $100–$230 monthly utility
  bundle the site adds to its headline price, the site-wide special, and the
  day a vacant unit actually became vacant.
- 7 of the 250 apartments on the site's floor plate are drawn as rectangles
  rather than polygons and were skipped by the 3D position map (one of
  them, 0509, is listed today).

### Old Town Park I, II, III

- Future move-in dates are printed as `M/D/YYYY`. The parser only understood
  "Available" and month names, so **not one future date was recorded** in
  any snapshot through 14 Nov (8,085 unit rows).
- For five floor plans the site alternates between two prices — a range
  (`$3,355 – $3,709`) one minute, a single different figure the next. Each
  flip was recorded as a price change: 108 of them so far. The underlying
  per-lease-length prices live in the leasing portal, which sits behind a
  Cloudflare challenge the tracker does not try to pass, so neither state can
  be called the true one.
- Penthouse and townhome rows (no bed count on the page) were dropped without
  a trace; square footage silently included the terrace; "Jr. 2 Bed",
  "1 Bed + Flex" and "Convertible" were flattened to a bed count.

### The Leo

- Unit 602 is a "JR 1 Bedroom" (508 sq ft, the cheapest apartment in the
  building; the site's own structured data counts it as 0 bedrooms). The
  tracker took the digit in the label and filed it as a 1-bedroom, so with
  the owner's studio + 2-bedroom focus the building showed "0 of 2".
- Both units say "Available Now" on the site; the tracker showed "Sep 21"
  and "Nov 9" — the day each became vacant, shifted a day early.
- On 12 Nov both rents fell by exactly the same ratio (×17/18) the day a
  "half a month free" banner went up; the site says its prices "may include
  concessions". The tracker reported two ordinary price drops and recorded no
  special.
- The scrape failed on 16 of 115 runs — almost certainly the site's bot
  protection, though the old error messages did not record what was served.
  On each failure the old code made six more attempts with a headless
  browser; that rescued no run since early September. A sold-out building
  would have been recorded as a permanent scrape failure.

### Stead 220

- The site lists floor-plan stacks ("Unit 01" … "Unit 13") with a "starting
  from" price, not apartments; it publishes no square footage, no lease
  lengths and no move-in dates (every active plan carries the same
  "Available Now" label). That part was handled correctly.
- But the page the tracker reads is a **delayed copy** of the building's own
  price list. Twelve dated price edits reached the snapshots 21–118 hours
  late (median about 68). On 15 Nov four of thirteen tracked prices differed
  from what a visitor's browser shows, and a re-listed $2,450 studio — the
  cheapest in the building — was missing.
- Plans switched to "Contact for Pricing" (two studios today) were dropped
  and then reported as "removed"; when a price came back they were announced
  as new — seven such events for studios so far.
- Eleven requests per run, ten of them to plan pages that hold nothing the
  tracker can use (and, before the browser fills them in, placeholder prices).

### Everything downstream

- Calendar dates were formatted in Chicago time from midnight UTC, so every
  move-in date on the site showed the previous day.
- A building page opened pre-filtered to the owner's sizes even when that
  left it empty.
- The alert job created its issue before the snapshot was pushed, alerted on
  every single-day bot refusal, and re-announced other buildings' changes on
  a single-building refresh.
- The scheduled run is set for 14:00 UTC, but in November GitHub started it
  between 18:30 and 23:20 UTC (4½–9 hours late; verified in the run history).

## What changed

**Nothing is filtered at scrape time any more.** Every unit a site lists is
stored at the price the site itself advertises, so any number can be checked
against the website at a glance. The lease length the owner compares at
(`focus.compareLeaseTermMonths`, default 12) is a view setting.

Scrapers
- 1225: every unit, with its advertised lease length, the **full lease-length
  price table** for its own move-in date, the move-in date, mandatory monthly
  fees, an apply link, the site special and (when the marketing page answers)
  the day a vacant unit became vacant. 15/15 units, 17 lease lengths each.
- Old Town Park: move-in dates for every unit; interior and outdoor area kept
  apart; the printed price wins over hidden attributes; unit types kept;
  penthouse / townhome rows listed separately; a deep link per unit into the
  leasing portal; a second look, 75 seconds later, whenever a plan appears to
  have flipped between its two pricing states. One tower with an empty page
  is recorded as fully leased; all three empty in the same run (as on 1 Oct)
  is recorded as a site outage, not three sell-outs.
- The Leo: junior one-beds classified as the site classifies them and shown
  under their own name; "available now" with the vacancy date; the special
  and the concession disclaimer recorded; an empty building is an empty
  building; a refusal by the bot protection is recorded as exactly that and
  left alone — one request, no browser, no retry.
- Stead 220: one request; "Contact for Pricing" and switched-off plans kept
  on the record; each price carries the day the building last edited it.

Pipeline
- Price changes are like for like: the same lease length where the site
  publishes one, never a range against a single figure. What cannot be
  compared is recorded as such and never alerted on.
- Move-in date changes are tracked. A plan whose price is withdrawn is still
  listed (with the price it last carried); a unit that leaves and returns is
  "back", not "new".
- Warnings for a collapsed scrape (missing lease tables or dates), for every
  unit repricing by the same ratio (a concession, not a rent change), and for
  snapshot files that no longer parse.
- `brief.json` carries every focus-size listing with lease terms and move-in
  dates.

Dashboard
- Columns for lease length and move-in date; a row opens into the lease-length
  price table, the fees, and a link to the unit on the leasing site.
- Filters for move-in window and lease length that default to "everything";
  hidden rows are counted, never silent.
- Each building page says in plain words what its site does and does not
  publish, and a dash is footnoted as "the site does not say".
- Dates are calendar dates. Stale or failed data is banner-flagged.

Operations
- Refresh is scheduled at :17 rather than on the hour (GitHub's documented
  remedy for late scheduled runs), pushes data before alerting, survives a
  concurrent commit, lists each building's result on the run page and turns
  red when nothing at all could be read.

History is untouched: no committed snapshot was changed or removed, and all
117 still load. Units the old filter hid are restored to the per-unit history
at build time from the `omitted` records those snapshots already carried.

## What each site publishes — and what cannot be had

| | Units | Lease lengths | Move-in dates | Not obtainable |
|---|---|---|---|---|
| 1225 Old Town | every unit | ✅ full table per unit and move-in date | ✅ | — |
| Old Town Park | every unit | ❌ a price or range only | ✅ | per-term prices (leasing portal, Cloudflare-protected) |
| The Leo | every unit | ❌ one "starting at" rent | ✅ | lease lengths, gross rent before concessions |
| Stead 220 | floor-plan stacks | ❌ | ❌ ("Available Now" on everything) | sq ft, dates, lease lengths, true inventory (RentCafe, Cloudflare-protected) |

Bot protection was met at three places (Old Town Park's SecureCafe portal,
RentCafe for Stead, and intermittently The Leo). In each case it was recorded
and left alone.

## Decisions for the owner

1. **Merge this branch** to make any of it live. Until then the scheduled
   refresh keeps running the old scraper on the default branch. The merge
   itself starts a refresh (this branch changes `.github/refresh-trigger`),
   so the first snapshot from the new scraper lands a few minutes later
   without anyone pressing a button.
2. **Stead 220's live prices.** The current, per-floor rents are served by
   the site's own JSON endpoint under `/api/`, which every visitor's browser
   calls — and which the site's `robots.txt` asks robots not to fetch. The
   tracker does not use it. Using it would fix the 1–5 day lag and give
   per-floor rents (up to three per stack); it is the owner's call, not an
   implementation detail. (During this audit one automated check made five
   requests to that endpoint before reading `robots.txt`; none since.)
   Since 12 Dec 2026 the per-floor rents, and each plan's apartments, are
   read from the pages the site's server sends, which robots.txt allows
   (b3e756a; see the entry of that day). What is left of this decision is
   `/api/` itself, from which a browser asks for the same figures again as
   the page loads: on 15 Nov its figures and the server's copy differed
   for four of the thirteen plans.
3. **Junior one-beds count as studios.** The Leo's site counts them as 0
   bedrooms, so they now appear in the studio view, labelled "Jr 1 Bedroom".

## What to expect on the first run after merging

- 1225 goes from 7 to all listed units. They are not announced as new — the
  old snapshots recorded them as omitted — and their prices are compared with
  the old ones at the same lease length.
- Old Town Park units gain move-in dates; that is not reported as a date
  change.
- The Leo's "1 BR" line in the floor-plan chart steps up on 15 Nov because
  the junior one-bed now has a line of its own. The first alert names that
  unit once — "#602 (Jr 1 Bedroom) now counted as a studio" — because
  studios are a size being watched.
- The price chart for 1225 shades 15–16 Nov (and any further days until the
  merge): runs of the old and the new scraper alternate there.
- `data/unitmaps/1225-old-town.json` is deliberately the published branch's
  copy, so the daily job's edits to it cannot conflict with the merge. The
  first refresh after merging rewrites it (adding unit 0509, which the old
  scraper never mapped; until then that one unit's 3D position is a side
  estimate).

## How it was verified

- Each site read live on 15 Nov 2026 and compared field by field with the
  adapter's output: 1225 15/15 units, Old Town Park 19/19/20 (+2 penthouse /
  townhome rows), The Leo 2/2, Stead 13 priced plans + 2 unpriced — matching
  the page the tracker is allowed to read.
- A full run of the finished scrapers on 16 Nov 2026 (the committed
  snapshot `2026-11-16T17-01-38Z`): 6 of 6 buildings, 86 priced listings
  plus 4 listed without a price; every 1225 unit with its lease table, fees
  and move-in date; every Old Town Park and Leo unit with a move-in date.
  Compiled against the old history it raises no warning; the alert it would
  have sent names two real price drops (checked against the stored ranges)
  and the Leo junior one-bed.
- 285 automated tests, most of them run against pages captured that day
  (kept under `scraper/fixtures/`, with the August captures as a second set),
  plus `tsc` and a production build.
- The CI changes were simulated locally (run summary, health gate, push
  rebase-and-retry against a concurrent commit).
- The first run of the new scraper against the old history was replayed:
  it raises no alert and reports no new unit, no price change and no date
  change that did not happen.

## Independent review of the new pipeline

After the rewrite, a separate adversarial review tried to break the
change-detection code and had to reproduce every claim by running it. It
confirmed thirteen defects — two serious — all fixed since, each with a test:

- With a full lease table on both days, prices were compared at yesterday's
  lease length. When the cheapest lease simply changed length that reported a
  "+61%" rise that never happened, and hid real cuts. Advertised rent is now
  compared with advertised rent.
- A listing that sat on the site without a price was invisible to every
  comparison: getting its price back was never announced. It is now ("has a
  price again: $1,950, was $2,250 on Oct 27").
- Old Town Park's range ↔ single-price flips swallowed real price moves that
  landed on a flip day (46 in the history, 6 of them cuts on studio / 2-bed
  units). A flipped unit is now compared with the last time it was priced
  the same way.
- A same-ratio repricing of every unit was alerted as plain price drops; it
  now has its own section and says it is probably a concession.
- Smaller ones: warnings that vanished after a second run the same day; a
  chart line stepping on the two days the stored number changed meaning (now
  marked); the daily brief replaying yesterday's news for a building that was
  not re-scraped; dates invented from text such as "December 2026" or
  "1-2 weeks"; an outage missed when one tower's request failed outright; a
  partial second look replacing a full first one; a damaged snapshot file
  silencing alerts; alert wording (UTC date in the title, scraped text pasted
  unescaped).

## Independent review of the scrapers

A second adversarial review took the four site scrapers and tried to make
each return wrong data while still reporting success — by editing single
rows of the captured pages in the ways leasing sites really change them. It
confirmed ten weaknesses. None was producing wrong data on 15 Nov; each
would have, the day a site changed. All are closed, each with a test:

- **Old Town Park — the rent was any dollar amount in the row.** A promo tag
  such as "$1,000 Rent Credit" next to a unit would have been stored as its
  rent (a 57% "price drop"); a struck-through "was" price became a price
  range; a page served without whitespace fused the rent with the date into
  a six-digit rent. The rent is now read from the price element only, and
  the date only from a label that is a date.
- **Old Town Park — a hidden number stood in for a withheld price.** A row
  whose price slot prints words ("Call for Details") was given the page's
  hidden attribute as its rent unless the words matched one of three known
  phrases. Any price slot that prints words is now listed without a price,
  with the slot's own text as the note.
- **Old Town Park — a renamed page hook meant an empty tower recorded as
  "ok".** Every unit row on the page is now read wherever it sits, and a
  page whose rows cannot be read fails loudly instead of returning a shorter
  list.
- **1225 — a unit with no number, or a plan with no whole-number bed count,**
  was dropped silently or (worse) made the whole run invalid. Such units are
  now listed under "also listed" with the reason.
- **The Leo — a lease-term table would not have been read.** The site does
  not publish one today; had it switched one on (its widget is the same one
  1225's site uses, which does), the table would have been dropped without
  a word. It is now read in the widget's real format. Unit records the
  scraper cannot read are no longer just counted in a log line, and an
  apartment the site's catalogue marks available but its unit list omits is
  reported.
- **Stead 220 — a plan's identity hung on incidental card markup.** It now
  comes from the page's own data record.
- **Specials longer than 300 characters were dropped whole.** They are
  shortened at a word boundary instead.
- **Only one scraper recognised a bot-protection refusal as a refusal.** All
  four now do, the same way: recorded as "refused", not retried in the run,
  never worked around.
- **One malformed row could discard a whole run** (all six buildings). A row
  that does not fit the snapshot format now costs that row only.

## Independent review of the dashboard

A third adversarial review drove the dashboard itself in a real browser —
six buildings, three screen sizes, both themes, every filter and sort — and
compared what it rendered with the compiled data, cell by cell. Every table
cell matched (168 rows checked), calendar days were right in three time
zones, and filters, sorting and links did what they said. It also confirmed
eighteen defects, three of them serious. All are fixed and were re-checked
in the browser:

- **A snapshot from the previous scraper kept 8 of 1225's 15 apartments out
  of the table, the counts and the "cheapest" figures**, and labelled its
  capped rents "exactly as the site advertises". They are ordinary rows
  everywhere now, at the rent the site advertised; rows recorded the old way
  say so.
- **Without WebGL a building page went completely white**, and the
  dashboard itself could not start without downloading the 3D library. The
  3D view, the chart and each page now fail on their own; the dashboard's
  own script is about 60 kB compressed and needs neither library.
- **One building's data file failing to load took the whole dashboard
  down**, and the failure stuck until a reload. Buildings load
  independently now; a failed one gets its own card with "Try again".
- **"The site does not publish X" was inferred from X being absent in the
  latest snapshot** — false whenever a snapshot simply lacked it. Each
  building's config now states what its site publishes; anything else reads
  "not recorded in this snapshot".
- **Listings with no move-in date were counted as "later"**; the dashboard
  now keeps three buckets (now, later, no date on record).
- **Change summaries used the wrong words**: a switch between a rent range
  and a single price was called a "lease-term switch", a re-listed unit was
  counted as "new", a building-wide concession was promoted as the "biggest
  recent drop". Each now says what it is.
- **Stead 220's price history was wrong where it mattered**: a flat
  sparkline drawn from one penthouse, and no chart line for its cheapest
  studio or two-bedroom. Charts now follow the listings the filters show.
- **The unit table did not fit** on 1024–1320 px screens or, for Stead, on
  a phone (columns cut off with nothing to say so); it fits from 360 px up.
- **Rows and sort headers were mouse-only**; they are real buttons now.
  Secondary text in the light theme went from 3.5:1 to 5.3:1 contrast.
- Smaller ones: a building switched by URL showing the previous building's
  rows; a tab left open for days blaming the refresh job for its own stale
  copy; the stale-data banner quoting the wrong age; a move-in date change
  that was only counted, never shown; "Listed" sorting against its arrow;
  the plan name unreadable on a phone.

## The 3D view

- **New rendering.** Glass-and-mullion facades with floor lines, a sky and
  ground lit for the real position of the sun over Chicago at the chosen
  hour (a slider in the view, 5 am to 11 pm), soft shadows, lit windows at
  night, streets, parks and trees from OpenStreetMap.
- **Every listed unit is on its tower**, coloured by bed type, with a
  legend. A mark says how sure its position is — and for every building
  except 1225 the honest answer is "the floor is right, the side is an
  estimate": the stack-to-side tables in `buildings.json` were never
  verified against floor plans. 1225's positions are exact (from its unit
  map). Units outside the filter are drawn hollow rather than hidden.
- **Street names lie on the ground** along their streets, so they no longer
  print across the tower; "reset view" brings back the whole-tower view.
- Not done: the stack-to-side tables are still unverified guesses (a
  per-building job with the leasing sites' floor plans), and the default
  camera does not yet turn to the side with the most listed units.

## Addendum — the day of the merge (17 Nov 2026)

- **The first refresh after the merge failed, because of a bug in this
  audit's own workflow change.** The new check on the "buildings" input
  rejected an empty list — which is the normal case — so the run stopped
  before scraping anything, and every scheduled run would have too. It had
  not been tested with an empty value. It was fixed within five minutes (pull
  request #92, opened by the repository's Cursor agent) and the refresh that
  followed succeeded: 5 of 6 buildings read, The Leo refused.
- **1225 stopped publishing the amount of its utility bundle that day.** Its
  feed had priced it at $100–$230 a month; from 17 Nov it says "Varies", and
  the site headlines base rent alone. The scraper now records required
  monthly charges that have no amount (`monthlyFeesUnpriced`) and the row
  detail names them, so base rent is not mistaken for the monthly bill.
- **1225's own website answers GitHub's runners with HTTP 403** (it answered
  normally from elsewhere the same hour). Special offers and "vacant since"
  dates come from that page. Nothing works around the refusal; the snapshot
  now records what the run could not read (`gaps`) and the building's page
  says so, instead of yesterday's offer silently disappearing.

- **20 Nov 2026 — the two untested areas are under test.** The three
  scheduled runs after the merge (17, 18, 19 Nov) each read six of six
  buildings. The failure of 17 Nov came from shell written inside the
  refresh workflow, which nothing tested; that logic is now code with tests
  (`ci-flags.ts`, `commit-snapshot.sh`) and the whole job is rehearsed
  offline on every pull request. The dashboard, until then checked only by
  hand-run browser scripts, has a committed browser suite (`web/e2e`) that
  runs in CI; breaking the listing of left-out units, or removing the
  boundary round the 3D view, fails it.

  Two independent reviews of that work, before it was merged, found
  nothing broken in what the job does today, and several places where the
  new tests — and then one of my fixes — promised more than they did.

  First review:

  1. *Nothing ran the program the job runs.* The tests called functions;
     the job runs commands. Re-adding the very line that failed on 17 Nov
     to the program's entry point left every test green. The rehearsal now
     reads the command and variables of the browser check, the flags, the
     scrape, the alert step and the alarm out of `refresh.yml` and runs
     them with `bash -e` in a throwaway copy of the project; re-adding that
     line, renaming a variable on one side only, or dropping the scrape's
     arguments now fails it.
  2. *Two overlapping refresh runs lost the later run's snapshot* — older
     than this work, and real: every run rewrites the unit map, so the
     second push's retry met a conflict and the step failed. The script's
     own comment said that could not happen.
  3. *"Starts without the 3D and chart libraries" passed with both compiled
     into the start-up file.* It now requires them to exist as files of
     their own and holds the start-up scripts to a size budget.
  4. *The 3D test passed with nothing drawn on the tower and the sun fixed
     at noon.* It now compares pictures: pointing at each unit's row must
     change the picture, differently for every unit, and the scene must be
     much darker at 11 PM than at 1 PM and at noon.

  Second review, of those fixes:

  5. *My fix for 2 was wrong.* I had the later run's unit map replace the
     earlier one's whole, on the belief that the file is regenerated each
     run. It is not: it accumulates the positions of units seen listed, so
     that rule silently dropped whatever the earlier run had just learned —
     and my test asserted the loss. The two files are now merged by unit
     (`.github/scripts/merge-unitmap.mjs`): what either run learned is
     kept, a unit both placed is the later run's. Only the skyline, which
     is regenerated whole, is replaced whole.
  6. *The rehearsal read the commands but not the settings around them.* A
     step made conditional, given another shell or working directory, or a
     job-wide setting would have stopped the scrape on GitHub with every
     test green. The reader now refuses settings it does not reproduce,
     and the test pins every step and job and each condition.
  7. *The 3D test would have failed on a missing optional file* (the
     browser logs the 404 as an error, and the test had begun to treat
     console errors as failures). That line is no longer counted.
  8. *Sentences here and in the README said more than the code did* — for
     one, that the rehearsal runs every step's command (it runs five; the
     rest are named with the reason they are not run). Reworded.

  Third review, of the commit step alone:

  9. *The stricter merge could cost a run its prices.* A hand edit that
     leaves a unit map unreadable, landing while a run is under way, made
     the new merge refuse — and the step then pushed nothing, where the
     old one would have pushed the snapshot. The workflow's own rule is
     that positional data never blocks prices. The merge program now keeps
     to it: where two unit maps cannot be merged (one is unreadable, they
     are in different versions of the format) it leaves the one that
     landed exactly as it is, drops this run's, and puts a warning on the
     run's page. The prices go through.
  10. *What the step sets up for a race ran before every push*, and under
      `set -e` could have stopped a run nothing raced with. Its failure is
      now a warning, and the step goes on to push.
  11. *The tests ran the script from outside the checkout it works in*, so
      three ways of breaking it went unnoticed. They now run it the way the
      workflow does, from inside a checkout that holds it — including a
      case where what lands replaces the script while it runs.
  12. Smaller: the settings were written where a linked worktree does not
      read them; a per-cent sign in the checkout's path broke the merge
      program's command line; unit maps in two versions of the format were
      joined; no test pinned the order of units in a merged map.

  Fourth review, of my first answer to 9:

  13. *That answer could undo what had landed.* I had first made the step
      replace its commit by one carrying the snapshot alone whenever the
      rest did not go together with what landed. Where a pull request had
      left a link or a file at `data/snapshots`, that commit replaced it
      with a folder; where the folder had been moved, it put the snapshot
      in the old place and called the run a success; and it also ran when
      a pull had merely failed. I took it out. What it was for is covered
      by 9, inside the merge program, with nothing that rebuilds a commit.
      Every other case in which this run's files do not go together with
      what landed — a pull request removed the unit map, a recorded
      response was changed on both sides, the snapshots folder moved —
      stops the step, pushing nothing, as it did before any of this work.
  14. *Its tests never read the snapshot they said had been pushed.* The
      commit-step tests now compare what is on the branch, byte for byte,
      with what each side wrote.

  Fifth review, of the commit step as simplified: nothing serious, and
  four smaller notes, each taken up.

  15. A file that exists but cannot be staged (one git has since been told
      to ignore, say) stopped the step before it committed anything. The
      step now warns and goes on with what was staged.
  16. The two merge rules stayed written in the checkout's settings, where
      they would have changed a person's later merges had the step ever
      been run in a checkout that is kept. They are now handed to the
      step's own `git pull` and stored nowhere.
  17. Two messages said more than was known: the error after a failed pull
      named a cause that may not have happened, and the merge program's
      warning spoke of the prices before their push had been tried. Each
      now says only what was done. The warning is also kept to one line
      whatever the files hold, so that a file cannot write a line of its
      own into the run's log.

  A last, short check of those four changes found nothing serious
  either; its notes were about wording, one test that did not try a
  carriage return, and a checkout path Node cannot load a program from
  (now known before the push and said, instead of surfacing mid-retry).

  What the commit step does differently from before this work, in full:
  two overlapping refresh runs no longer cost the later one its snapshot
  (their unit maps are merged, the later skyline wins); a unit map that
  cannot be merged stays as it landed instead of being merged line by
  line; a step that stops says why on the run's page and leaves the
  checkout on the run's own commit; and a missing skyline file, or a file
  that cannot be staged, no longer keeps the run's other files from being
  committed. Nothing else changed.

  Not run by any test, and said so in the rehearsal: installing
  dependencies and the browser, and the skyline and unit-map steps, which
  ask outside services.

- **23 Nov 2026 — merged; the refresh on the new workflow worked, the
  deployment after it did not take.** The scheduled runs of 20, 21 and 22
  Nov each read six of six buildings. The merge started a refresh on the
  changed workflow: flags, scrape (six of six), the new commit step and the
  alert step all succeeded, and the snapshot of 10:28 UTC is on the branch.
  The site, though, went on serving the build made a moment before that
  snapshot existed. The merge had asked for two deployments of the same
  commit — the deploy workflow's own, and the one the refresh ends with —
  and the second, which carried the snapshot, cancelled the first while it
  was publishing. GitHub Pages kept the first one's content and reported
  the second a success. Nothing in the run was red. Until then the timing
  had happened to keep the two apart; the refresh is quicker now.
  Deployments now wait for one another instead of cancelling. (This
  session may not start a workflow by hand, so the site caught up with the
  next deployment, fourteen minutes later, rather than at once.)

  What let it pass unseen is that nothing looked at the page itself. Now
  something does. Every build of the site's data is stamped with the time
  it was made, and after every deployment a last job reads the live site
  and fails, saying what it found, unless the site carries this build's
  stamp or a later one (`scraper/src/verify-live.ts`). The stamp rather
  than the newest snapshot, so that a deployment which changes only the
  code is held to the same test. It goes on looking for twelve minutes —
  the site's own answers allow a copy to be reused for ten
  (`cache-control: max-age=600`) — and no single look may take longer than
  twenty seconds, so the check itself always ends. It refuses to pass on
  an empty hand-over, so a broken wire between the jobs cannot turn it into
  a check that always passes. On 23 Nov it would have ended the run red,
  with the reason.

  Two independent reviews followed, of the workflow and of the check and
  its tests. Neither found a way for a stale page to pass, a current one
  to fail, or the check to hang. What they did find, and what was done:

  - The queue was held by the whole run, check included, so a deployment
    that failed its check would have held up the one that would put the
    page right. Building and publishing are now one job, one run at a
    time, and the check runs after it, outside the queue. The refresh
    workflow's own queue was moved the same way, to its scrape job.
  - A page built from the wrong commit (the commit the run started from,
    in place of the branch with the day's snapshot) carries the right
    stamp and the wrong data, and the stamp alone would pass it. The check
    now also reads the newest snapshot on the branch and holds the page to
    it: green means the page shows the newest data there is.
  - Tests that did not hold what they said: that the build checks out the
    branch (another job's checkout could stand in for it; each job's text
    is now read on its own, and every step of both jobs is listed in
    order); that the check waits between its looks (nothing noticed when
    it did not; it is now held with a wait the test controls, and once by
    the clock); what the request itself looks like.
  - The failure line said "about 12 minutes" whatever the looking took,
    and opened and closed the same way whatever was found. It now says how
    long the looking really took, and which of three things was found: an
    older copy (the page is behind); this run's copy without the newest
    snapshot (another deployment has not arrived); or a site that could
    not be read (nothing is known about the page). A failed request says
    why, as far as Node knows.
  - Numbers out of range, and hand-overs that are not what they should be
    (an address with no scheme, a build time of "1"), are refused by name.

- **23 Nov 2026 — the data checked against the sites again, a week on.**
  One scrape from this session (six of six buildings) with every raw
  response kept, and what the tracker recorded compared with it field by
  field, by code written for the comparison rather than the scrapers' own.
  1225 Old Town: 16 of 16 units identical, all 272 lease-term prices
  included. Old Town Park: all 51 rows accounted for, every rent, date and
  area as the page prints it. The Leo (one unit) and Stead 220 (16 plans):
  identical. No wrong figure anywhere. (For Stead 220 that held only for
  the plan rows the tracker kept. The floor-plans page kept from that
  scrape already listed each plan's apartments, 28 of them, with status
  and move-in day; 1210 was free from 30 Dec. The tracker did not read
  them until 12 Dec, and the comparison did not look for them.)

  What the comparison did find is things the sites say that the tracker
  did not record:

  - Old Town Park's pages carry a fee guide. Three charges are required
    every month on top of every rent: a $12 liability waiver, allocated
    utilities, and electricity. None was recorded, so these towers showed
    rent alone beside a building whose required charges were named. They
    are recorded now: the $12 is added up in a row's detail, the other two
    are named. (The detail's sentence used to add "which is the figure the
    leasing site headlines". That was true of 1225 only, and is gone.) The
    guide is one table for all three towers, and some of its rows say whom
    they are for: a row that names its towers is read on those towers'
    pages only, and a row for one kind of suite is named and kept out of
    the sum. If the guide cannot be read on a page that lists apartments,
    the building's page says so, since rent with nothing beside it would
    look like the whole bill.
  - Stead 220's page has a bar across the top that read "6 WEEKS FREE on
    select apartments". On 15 Nov it read "Now leasing in Fulton Market",
    and the audit of that day rightly found no offer there; nothing was
    watching the bar when one appeared. Whatever the bar says is now a
    notice, unless it is only an invitation of that kind, which is logged
    and left out. (The first rule written was the other way round, recording
    the bar only when it used one of a dozen words; a review found nine
    ordinary ways of wording an offer that it would have missed.)
  - A newly listed Old Town Park unit can appear before the site has
    priced it, and the page then prints "$-1". It was listed without a
    price, as it should be, under a note that read "1 Bed — $-1". The note
    now says the site shows no usable price.

  Left as they are, and why: the one-time application and administrative
  fees and the optional parking and pet prices that 1225 and Old Town Park
  publish (not part of a month's rent, and the snapshot has no place for
  them); Old Town Park's plan names, which are the site's internal codes
  ("S1-1" where the page prints "Plan S1"); and a priced row that is
  listed apart for want of a bed count (a townhome), which shows its rent
  without the required charges beside it.

  Dependencies: eight small updates that the package registry's advisory
  check asked for (seven patch-level, and undici from 7.29 to 7.30), none
  of which changes anything here (every test, the build and the browser
  tests pass on them; an independent check found exactly those eight
  entries changed, each matching the registry). Two more that it
  lists need major upgrades, of the test runner and of the validation
  library. Both concern input a stranger controls, which neither is given
  here; they are left for a change of their own.

- **24 Nov 2026 — two refreshes scraped and committed, and neither
  reached the page.** The scheduled run of 23 Nov started at 01:42 UTC on
  the 24th, eleven and a half hours late, and that of 24 Nov at 23:29 UTC.
  Each read six of six buildings and committed its snapshot. Each then
  failed at the publishing step, so the check after it, which looks at
  the page, never ran. Both runs were red, and nothing in the tracker
  told the owner. The page went on serving the build of 23 Nov 17:48
  UTC: one snapshot behind from 01:43 UTC on the 24th, two from 23:32,
  and still so when this was written, early on the 25th.

  - Run 45306974744: the publishing step asked GitHub for the site's
    archive 0.3 s after the upload step had stored it, and was told there
    was none ("Found 0 artifact(s)"). The archive was there: GitHub listed
    it the next day.
  - Run 45510402909: the archive was listed and a deployment was made
    from it; five seconds later GitHub reported that deployment failed
    ("try again later"). It does not say why.

  The first is a known fault. The publishing step asks for the archive
  once (the action's source, at the version used here, has no second
  look), and GitHub does not always know of an archive in the moment
  after taking it: an open report on the action's own tracker
  (actions/deploy-pages 451), where a change that would have it look
  again, for fifteen seconds, was proposed on 12 Nov and is not merged.
  The cause on this side: since 23 Nov the upload and the publishing have
  been consecutive steps of one job — so that one queue covers the build
  and the publishing, see above — where before they were two jobs with a
  job's start-up between them.

  The run records bear that out. Under the two-job layout, from August
  to 23 Nov, 143 runs ended green, and in no run of that layout did the
  publishing step fail (three times it was cut short by a newer run,
  under the old cancelling rule); in the two runs that were measured it
  asked for the archive 8.5 and 9.0 s after the upload had stored it.
  Under the one-job layout it asked 0.3 to 0.5 s after, in all five runs
  there have been, and two of the five failed: the first of them the run
  with the shortest gap of all.

  The second failure is another open report there (418), and its cause
  is not known. It may be the same lateness met further along (GitHub had
  taken more than twice as long as usual to finish storing that archive:
  0.9 s, against 0.3 to 0.4), or have nothing to do with timing: three
  runs that asked sooner than it did were green. Whether GitHub itself
  was in trouble at either time is not known either; its status page
  cannot be read from here.

  What was done. The job stays one job; the reasons for that stand. It
  now pauses twenty seconds after the upload, for the first kind of
  failure, and if publishing fails it waits a minute and tries once
  more. Only the first try may fail without ending the job: with both
  failed the run is red, as before. The second try sends the same
  archive under the same deployment id (the commit's), so it is known to
  help when the archive was not listed, and only hoped to when GitHub
  fails the deployment itself; where it does not, the next refresh,
  which is a new commit, publishes everything. Whichever try publishes,
  the check after it reads the page.

  The archive is now named after the attempt. By the report on the
  action's tracker, a job run again by hand uploads a second archive to
  the same run, and under one name for both the publishing step finds
  two and refuses them; if so, "re-run the deployment", the remedy the
  first error message recommends, would have failed here as well. That
  was not tried.

  How far it is known to work. The conditions that decide whether the
  second try runs are in GitHub's own language, which nothing in this
  repository can run. So the tests hold the wiring (every step, what it
  is handed, its conditions) and say what each part is for; and the
  conditions, the ids and the hand-over of the address were run on
  GitHub's own runners before this was merged, with a stand-in for the
  publishing step (pull request 105, run 45515495271): a first try that
  fails before it has an address, and one that fails after giving one,
  each followed by a second that works — the job is green and hands on
  the second's address; a first try that works — nothing else runs;
  both failing — the job is red, and the job that depends on it is
  skipped.

  Not exercised before merging, because each takes the real thing: an
  archive under its new name sent to GitHub Pages (every deployment from
  the merge's own onward depends on it; the action's source and another
  project's runs say it is accepted); a second try against the real
  publishing step; a job run again by hand; and whether twenty seconds
  is always enough.

  An independent review found no way for a page that was not published,
  or is behind, to pass as green. It did find statements here and in the
  code that said more than had been seen, which are put right above, and
  tests that held less than they claimed: a setting added to one of
  GitHub's own steps (a time limit, another token, a checkout of part of
  the tree), a permission removed, a key written twice — none of these
  failed a test. The reader the tests use now hands over what each step
  is given and refuses what GitHub would refuse; the top of both workflow
  files and each job's own settings are held whole; and the pause and
  the wait are run, with a stand-in for `sleep`. Of the reviewer's 134
  deliberate breaks 126 now fail a test, where 78 did; the eight left
  are the same thing to GitHub (a value in quotes, a comment, the same
  keys in another order, a one-line command written as a block, an id
  that nothing asks for). The author's own 34 fail as before.

  Left as it is: the queue holds one deployment waiting, and a third
  arriving takes its place (that run ends "cancelled"; the page still
  ends right, because whichever runs next builds from the branch as it
  is by then). GitHub can keep more waiting (`queue: max`). That is not
  used: it has only been read about, and a key GitHub refused would stop
  every deployment and, very likely, every refresh with them.

- **9 Dec 2026 — the tracker tells its owner when a run could not update
  the page.** On 24 Nov two runs ended red and the page stayed behind
  for a day (the entry above); the runs said so to anyone who opened
  them, and nothing said so to the owner. Now the deploy workflow ends
  with a job, the page alarm, that runs only when publishing, or the
  check after it, failed (`scraper/src/page-alarm.ts`). It was written
  on 30 Nov, reviewed twice by 1 Dec, and merged on 9 Dec.

  It does not speak at once. Another deployment may be waiting its turn
  (a merge that also starts a refresh asks for two), so it looks at the
  page ten times over five minutes and says nothing if the page catches
  up: if it serves this run's copy or a later one, with the newest
  snapshot on the branch, which is what the check itself asks. A run
  that failed before it had built its copy never said when that copy
  was built. It is watched all the same, held to the moment the alarm
  began: a copy built after that is a later deployment's.

  It does not say the same thing twice in a day. One failure often
  shows in two runs; the second finds the first one's issue, with the
  same title and the same words, and stays silent. Anything else it has
  to say, it says, on the same day too: other prices that could not be
  shown, another kind of failure. (As first written it spoke once a day
  and no more, whatever it had to say: a morning's "the prices on the
  page are the newest there are" would have stood alone over an
  evening's prices that could not be published. The second review
  caught that before it was merged.)

  Otherwise it opens an issue, "Tracker problem <day>: …", in the
  owner's words: what happened, what the page shows now, what the
  newest prices collected are, that nothing is lost, and what happens
  next. The words go by what the alarm itself reads from the page, at
  its last look. When the page shows the newest prices it says so, and
  says "a newer copy of the page could not be published": at most a
  change to the page itself did not get out, and after a merge of notes
  or tests not even that. An issue reaches a phone where the owner has
  the GitHub app and watches the repository, as the price alerts do.

  An alarm must not be what fails silently. It tries three times to
  open the issue. `gh` is given a minute for each try and is stopped if
  it has not finished; before the second and the third try GitHub is
  asked whether the try that seemed to fail had opened the issue after
  all, and once more after the third, before it gives up. And the job's
  last step runs only when a step before it failed —
  the install, the program, all three tries — and says with `gh` alone
  that the page may be behind and the alert could not be written.
  Everything the program waits for has a limit of its own (a look at
  the page, a question to GitHub, a try at the issue): about thirteen
  minutes if every one of them runs out. The run's log says first what
  the run is held to, and has every look as it was found and what
  GitHub answered.

  The job asks for the right to open issues itself, so the two jobs
  before it stay without it; the refresh hands that right on when it
  calls the deployment.

  How far it is known to work. In the tests: the words, the "caught up"
  rule, what counts as said already, the three tries and the questions
  between them (33 unit tests); `gh` itself, run against programs that
  work, fail and do not come back; the alarm step's own command, read
  out of the workflow and run with stand-ins for the site, for GitHub's
  list of issues and for `gh` — once exactly as the workflow writes it,
  which holds it to ten looks half a minute apart and three tries of a
  minute each; and the wiring, held whole. 156 deliberate breaks of the
  wiring and the logic are each caught by a test (three of them got past
  the tests first written for the second review's fixes, and showed what
  those tests did not hold). That GitHub hands an issue's words back as
  they were sent, which "the same words" rests on, was checked against
  the real thing: the price alert of 30 Nov (issue 112), written again
  from the same data, is byte for byte what GitHub has stored.

  Whether GitHub runs such a job is not something a test here can run,
  so its parts were run on GitHub's own runners, with stand-ins for the
  two jobs before it (pull request 110, in temporary workflows since
  removed):

  - in a workflow started directly (run 46468458943): publishing fails,
    so the check is skipped, and the alarm runs; the check fails, and the
    alarm runs, handed how each job ended and what the publishing job
    wrote before the other failed; nothing fails, and the alarm is
    skipped;
  - inside a called workflow, which is how every refresh runs it (run
    46485644835): the same three, with the same results;
  - a called workflow's job that asks for the right to open issues has
    it when the caller hands it on (asked to open an issue with no title,
    it was refused for the missing title, HTTP 422), and the job beside
    it, which asks for nothing, has not (HTTP 403). A caller that does
    not hand the right on is refused by GitHub before any job runs (run
    46468458960, "startup failure"): this is why refresh.yml hands it
    on, for without that line the whole refresh would be refused;
  - the program, on a real runner (run 46681041145; two small changes
    made after it — a last look for the issue after the third try, and
    Node's reason in the log when `gh` cannot be run — have not been on
    one), looked at the real page three times, two seconds apart, was
    answered by the real GitHub that nothing of the kind had been said
    that day, and
    called `gh issue create` with the right title, file and repository —
    `gh` being a stand-in, so that no issue was opened. Run exactly as
    the job writes it, it said it would keep to ten looks half a minute
    apart and three tries of a minute each, and stopped at the first
    look: the page had caught up;
  - in the same run, with a stand-in `gh` that failed every time: three
    tries, the step red, and then the job's last step, copied word for
    word, ran and called `gh` with its title, its words and the
    repository. And with a stand-in `gh` that did not come back: each of
    the three tries was stopped when its time was up (three seconds
    there, where the job gives a minute), and the step ended red twelve
    seconds after the alarm was raised.

  In the first of those runs an earlier form of the program, followed by
  a `gh issue create` of the same form, did open one issue, marked as a
  test (issue 111, closed at once): the token, the right and the call
  work.

  Not exercised on GitHub: the real job after a real failure; the real
  `gh` called by the program as it now is, and by the last step; the
  whole five-minute watch; the answer "said already" from the real
  GitHub (there was no such issue to find); a run that is cancelled (the
  alarm is written not to run then, by GitHub's own account of
  `failure()`); and whether an issue's notification reaches the owner's
  phone, which only the owner can see.

  One thing went wrong on the way, and changed the tests. The last step
  was first written on one line, with a colon and a space inside it
  ("Tracker problem: the page …"). That is not YAML, and GitHub refuses
  a workflow file that is not: deploy.yml refused is no deployment and,
  since the refresh calls it, no refresh. The tests' own reader, which
  goes line by line, took the line for a command. It was caught here by
  a second look, not by a test. So every workflow file is now parsed by
  a YAML parser in the tests (`yaml`, a new development dependency), and
  for deploy.yml and refresh.yml what the reader makes of each job and
  step is compared with what the parser makes of it.

  It was reviewed twice, independently, before it was merged. The first
  review (two reviewers, 24 findings; the nine rated medium were each
  challenged by a third reviewer, stood, and were rated low) found no
  realistic way for a page that is behind to go unreported, and none for
  the change to stop a refresh or a deployment. What it did find: two
  issues for one failure, an alarm half a minute before a waiting
  deployment put the page right, one try and nothing behind it, old
  prices spoken of when only the page had changed, a title too like a
  price alert's, a first rehearsal that had left the called workflow
  out. The second, of the rework (two reviewers, 13 findings; the seven
  rated medium were each challenged by a third reviewer and stood, two
  of them rated low), again found nothing that would stop a refresh or a
  deployment. It found the once-a-day rule described above; a `gh` that
  could hang with no limit; a run that failed before its build spoken of
  at once; "a change to the page" claimed where there may have been
  none; tests that would not have noticed a `gh` whose failure was
  ignored, a watch cut short, or words taken from an earlier look; and
  sentences in this entry that said more than the rehearsals had shown.
  All of it is answered above. A third, narrower check of those fixes (9
  Dec; two reviewers, seven findings, all rated low) found no way for a
  page that is behind to go unreported. Two of its points changed the
  program (a last look for the issue after the third try; Node's reason
  in the log when `gh` cannot be run at all); the others are in the list
  below.

  Left as they are:

  - A refresh that fails before its deployment starts — in practice,
    before it has saved anything — is red and raises no alarm, and
    neither does a day on which no refresh starts at all. The alarm is
    for a run that got as far as publishing.
  - A job that GitHub itself stops at its time limit ends "cancelled",
    which is not an alarm, and that goes for the alarm's own job; until
    it is stopped (six hours) a hung publishing job holds the queue.
  - The alarm knows the branch as it was when its job started. Prices
    collected while it watches the page are not in its words; if the run
    that collected them fails too, that run's alarm says so.
  - When the alarm's own install fails, the last step speaks at once,
    and each time: it does not watch the page first, and does not know
    what has been said already.
  - A second failure on the same day that has nothing new to say — the
    same kind, the same prices on the page, nothing collected since — is
    not said again, even if the first issue was closed in between. Two
    runs of one failure both speak when what each read differs (a page
    that could not be read, for two different reasons), each saying what
    it saw.
  - After a run that failed before its build, a deployment that was
    already waiting may build in the seconds before the alarm starts to
    watch. Its copy is as good, and is not taken for it: the alarm is
    then raised for a page that is right.
  - When GitHub cannot be asked whether an issue is there, the alarm
    takes it not to be: after a try that had opened the issue and lost
    the answer, that is a second issue, the same as the first.
  - Nothing closes the issue, or says when the page is right again: the
    next refresh puts the page right, and the dashboard shows when its
    data is from.
  - A building whose site refuses the tracker is reported by the price
    alert, from the second night on.

- **9 Dec 2026 — the daily refresh is aimed at the Chicago morning.**
  The refresh was asked for once a day, at 14:00 UTC and from 17 Nov at
  14:17: eight in the morning in Chicago, or nine in summer. GitHub
  starts scheduled runs late, and this one later every month. By its own
  record of the 120 scheduled runs since 10 Aug, the day's refresh
  started, on Chicago's clock, at a median of 9:48 in the morning in
  August, 12:45 in the afternoon in September, 1:41 in October, 3:33 in
  November and 4:01 in the first eight days of December. In November it
  started between 12:30 in the afternoon and 10:44 at night, which is 4½
  to 14½ hours after it was asked for, and never in the morning. The run
  asked for on 1 Dec started at 6:30 the next morning, so that day had
  no refresh at all, and the one asked for on 2 Dec never started.
  Moving the minute off the hour on 17 Nov did not help.

  No one time of day can be aimed at while the lateness itself drifts.
  So a run is now asked for every hour, and each begins by asking
  whether the day's refresh is still to do
  (`.github/scripts/refresh-due.mjs`). The first run to start at or
  after 8 in the morning in Chicago does it; the rest find it done and
  end in a few seconds, green. "Done" means the branch holds a snapshot
  of every building taken since 8 that morning — whether each building
  could be read or not, so that a site which refuses the tracker is
  asked again the next day and not every hour. A snapshot of only some
  buildings (a manual run for two of them) is not the day's refresh. Nor
  is one that read none of the buildings with no site refusing the
  tracker: that is a dead network or a broken scraper, not a morning's
  reading. The refresh is tried again — not within 50 minutes of that
  snapshot, on whichever side of 8 in the morning it was taken, so that
  the try comes once the trouble may have passed, and not before the
  wait that failed runs call for is over (its own run ended red, and is
  one of them) — and after a second such snapshot nothing more is tried
  until the next morning. (Where a site did refuse, nothing is tried
  again that day: a refusal is recorded, not argued with.) A run
  somebody asked for, by hand or with the trigger file, is always due;
  so is a scheduled run that somebody starts again from its page
  ("Re-run all jobs"), which GitHub runs under the same event with an
  attempt number above 1.

  If a scheduled refresh fails before it has saved anything, the next
  try waits about an hour, the one after it two, and so on: seven tries
  in a day at most, where a run every hour would have made twenty-four,
  each asking six leasing sites for something it could not save. How
  many have failed is asked of GitHub; if GitHub cannot be asked, none
  is assumed to have. And the program that decides may never itself be
  the reason there is no refresh: whatever goes wrong in it, it says so
  and falls back on a plainer rule, and failing that the refresh goes
  ahead.

  "One refresh at a time" now means the whole run, not the scrape job
  alone. What is on the branch decides whether a refresh is due, so of
  two runs that GitHub starts together the second has to wait until the
  first has committed, or both would scrape. (The queue had been moved
  to the scrape job on 23 Nov so that a refresh need not wait out
  another's deployment and its check; with all but one run a day ending
  in seconds, that wait is rare, and about half an hour at its longest.)
  Every run that arrives meanwhile waits its turn, and decides afresh
  when the turn comes (`queue: max`). Left to itself GitHub lets one run
  wait and ends the others "cancelled"; with a run asked for every hour,
  and late ones started together, that would have been a row of
  cancelled runs on the days that go badly.

  How far it is known to work. The program is run by its tests the way
  the workflow runs it, with stand-ins for the clock and for GitHub's
  answer: the hour itself, summer time and both days the clocks change,
  partial and unreadable snapshots, the wait after failures, a GitHub
  that is down, wrong, or silent. In the rehearsal of the job the real
  scraper takes a snapshot and the first job then finds the refresh
  done: the file name and the list of buildings that one program writes
  are what the other reads. The workflow's wiring is held whole, and
  read a second time the way GitHub reads it, as YAML. Of 75 deliberate
  breaks of the program and the wiring, 74 failed a test at once; the
  other showed a test that held too little (a folder holding nothing but
  files that are not snapshots), and all 75 fail now.

  What GitHub's own runners showed before the merge (pull request 110, 9
  Dec, with six workflows written for the purpose and removed again). A
  run whose first job says "nothing to do" ends "success", with the
  three jobs after it skipped; one whose first job says a refresh is due
  goes on to them. That is what makes an hourly run that does nothing
  green. The real program, on a runner at 12:18 in the afternoon in
  Chicago, said "A refresh is due: no snapshot has been taken yet for
  Wed, Dec 9; the newest is from Dec 8, 6:47 PM." — and that was so: the
  run asked for at 8:17 that morning had not started. Set back to 24
  Nov, a day on which a scheduled refresh did fail, it asked GitHub and
  said "1 scheduled refresh has failed since 8 AM (the last started at
  Nov 24, 5:29 PM); the next try waits until Nov 24, 6:19 PM"; set fifty
  minutes later, it found that day's refresh done; and with a token
  GitHub refused, it said so, assumed no failure, and went ahead. Three
  runs put in one queue with `queue: max` ran one after another, half a
  minute each, and none was cancelled.

  Not known until it has run for some days: when GitHub will in fact
  start the hourly runs — an hour apart, or several at once, or fewer
  than asked for — and so how soon after 8 the refresh lands. The runs'
  start times are the measure.

  Left as it is: a refresh whose prices were saved but could not be
  published is not published again by the hourly runs, which find the
  day's refresh done: the page alarm says so, and the next day's refresh
  publishes everything. And the queue of deployments still holds one
  waiting (24 Nov, above): deployments are one or two a day, and
  `queue: max` has been seen at work on a whole run's queue, not on one
  job's.

- **9 Dec 2026 — the tracker knows the day the lease is to start.** The
  owner's lease is to start on 19 Jul 2027 (`focus.leaseStart` in
  `buildings.json`). Like the lease length, that day is a way of looking
  at what was recorded: nothing is filtered, dropped or re-priced by it.

  What it shows. The dashboard has a panel for the day: which studios
  and 2 BRs on the market can start near it — free up to 30 days before
  it, or up to 14 days after; a rule of thumb, and called one — or, as
  today, that none can yet, with the six listings closest to it and what
  they cost. Today the latest move-in date on offer in those sizes is 23
  Feb 2027, 146 days before the start. A building's table says under
  each move-in date how many days early or late it is, can put the
  closest first, and gives the last day of a lease of each length (12
  months from 19 Jul 2027 run to 18 Jul 2028). The price alert marks
  (🎯) a new listing, a price drop or a changed move-in date on an
  apartment free near the day, puts those lines first and counts the
  apartments so marked in its title. An apartment whose move-in day
  comes within reach of the day — a date that moved, or one the site
  gives for the first time — raises the alert by itself, which no other
  date change does; the passing of time raises nothing. A reader can set
  another day on the dashboard: it is kept in that browser and used
  there until it has passed, and the panel says that the phone alert
  goes on using the tracker's. Once the day has passed, nothing is held
  against it.

  When listings for that day should appear. No site prices a July
  move-in in December: a building lists an apartment some weeks before
  it falls free, and quotes a rent for that date only. So the panel says
  when to expect them, from the tracker's own record of how far ahead of
  its move-in day each apartment was when it was first seen listed. So
  far that is 17 apartments (9 at 1225 Old Town, 5 at Old Town Park I,
  one each at Old Town Park II, III and The Leo), from 12 to 97 days
  ahead, half of them 63 days or more. On that record an apartment free
  on 19 Jul itself would be listed from about 13 Apr 2027, and half of
  such apartments by 17 May; one free up to 30 days earlier, which also
  counts as near, from about 14 Mar. Seven more apartments were listed
  only once they could be moved into. The panel says what the record is
  worth for as long as that is true: it is small, and none of it is from
  March to July.

  What counts as "first seen listed": only a first sighting that the
  runs before it can vouch for. Nothing is taken from a building's first
  run, or from the first run by another reader; from a run that comes
  four days or more after the last good one, the building not having
  been read in between; from a run in which most of the listings look
  new, which is a change in how the building is read and not a wave of
  listings; or of an apartment that was on the site in the fortnight
  before, in any form.

  An independent review (two reviewers; each finding of weight was then
  attacked by another, and all five stood) found the first version of
  that record wrong. 23 of its 40 "first listings" were 1225 Old Town's
  whole stock on the tracker's first day, which was read as floor plans
  in the morning and as apartments in the afternoon. With them the panel
  said "half by 28 May"; without them it is 17 May. The rules above are
  the fix. The review also found that the two dates spoke only of an
  apartment free on the day itself, though one free a month earlier
  counts as near; that the panel said "the market" where it meant
  studios and 2 BRs; that "since 3 Aug" overstated a record that is four
  months long at one building and three weeks at the others; and that a
  move-in date moving into reach of the day was neither marked nor
  announced. Each is put right and held by a test, as are the smaller
  points: a start day that has passed, an apartment free now counted
  from the reader's own today, the 12-month price beside a rent
  advertised at another length, and tests that depended on the owner's
  own day being in the config. One thing the review named as unchecked
  turned out to be a fault: a year typed key by key passes through the
  years 2, 20 and 202, and each was taken as the start day. Only a whole
  day, today or later, is taken now, and the field keeps its place while
  it is typed in.

  How it was checked. 39 new tests and five new ones in a browser: the
  panel read against the compiled data;
  the sentence about when to expect listings, rendered from a known
  record, on the day it names and the day before; a day typed key by
  key; a tracker that names no day; the day itself and the day after; a
  reader who looks two days after the last reading. The tests have their
  own start day, so they do not move when the owner changes theirs. Of
  100 deliberate breaks to the new code, 93 failed a test at once; the
  other seven showed tests that held too little (and, once, a comparison
  that did nothing, which is gone), and all 100 fail now. The panel was
  also looked at on the real data, wide and at a phone's width.

  Not done, and why. A later start is not priced: a site quotes a rent
  for the move-in date it lists, and the tracker does not guess what it
  will ask in July. Whether next spring's listings follow an autumn
  record cannot be known before the spring. Rows in the panel that are
  equally close are put in order of advertised rent, not of the 12-month
  price. The reader's own day does not reach the phone alert, which is
  written by the scheduled job and cannot know it.

- **9 Dec 2026 — a last independent look at the three changes before the
  merge.** The page alarm, the hourly schedule and the lease-start view
  were written one after another on one branch, so the whole was read
  once more by two reviewers who had seen none of it — one on the
  schedule, one on the lease-start view — each told to try to break it
  on the real data. They named twelve faults. The four they rated
  highest were each handed to another reviewer to refute; none was
  refuted, though three were judged slighter than first rated.

  Changed because of it.

  - The phone alert said nothing when an apartment that was already
    listed was first given a move-in date near the start day: to the
    tracker a date that appears is not a date that changed. It raises
    the alert now, with a line of its own ("move-in not given → Jul 12,
    2027"). Where that can happen today is narrower than the review
    took it to be. Its counts (43 such events at Old Town Park III, 26
    each at I and II, 20 at Stead 220) turned out, run by run, to be
    the tracker itself reading the sites another way: on 3 Aug, 8 Sep
    and 15–19 Nov. Under the present scraper, in the 22 readings since
    19 Nov, every listing at five of the six buildings has a move-in day
    or "now"; only Stead 220 lists rows with none — its three penthouse
    rows, one of them a studio. So the new line is for those and for
    whatever is listed that way next spring. And a date that goes
    missing for a run and comes back as it was is not news: "what it
    was" is the last day the tracker had for the apartment while it
    stayed listed, not only the run before's.
  - The alert's title counted marked lines, so an apartment with a price
    drop and a changed date was two "near your start date". It counts
    apartments.
  - A move-in date that merely arrived (free on the 23rd, and on the
    23rd the site says "now") raised the alert by itself. Time passing
    raises nothing now; the line still rides along when something else
    raises the alert.
  - A reader's own start day that had passed went on hiding the
    tracker's, on the panel and in every building's table. The page
    goes back to the tracker's day once the reader's has passed; and
    where it is the tracker's day that has passed, the note no longer
    says that the phone alert goes by it.
  - Under a lease table, the day a lease would begin was called "the day
    of this snapshot" when it was the reader's today, and "this
    apartment's move-in date" when that date had already come. Each is
    called what it is.
  - A morning on which no building could be read counted as the day's
    refresh. It no longer does, unless a site refused the tracker (the
    entry on the schedule, above).
  - What the first job had to assume on the way to its answer (GitHub
    could not be asked; the list of buildings could not be read) was
    said in the log only. It is a warning on the run now, and a line on
    its summary page.

  Left as it is, and why.

  - A refresh that is saved but not published is not republished by the
    hourly runs (above). The page alarm tells the owner, nothing is
    lost, and the next refresh publishes it. Having the hourly runs
    republish is a change to how deployments queue, better made on its
    own than at the end of this one.
  - When GitHub cannot be asked how many runs failed, none is assumed
    to have, so a refresh that fails before saving anything is then
    tried again by the next run GitHub starts; and a run that was
    cancelled or timed out is not counted as failed. Both err on the
    side of trying again.
  - The first job reads the branch as it is, and the scrape job after it
    the commit the run started from. They differ only if something lands
    on the branch in the seconds between, and then the commit step
    merges or stops, as it does for any two runs.
  - The first job can itself fail to start (GitHub's checkout, the
    download of Node). That run is red and counts as a failed try: the
    next waits its hour.
  - An apartment that moves out of reach of the start day raises
    nothing. Its changed date rides along with the next alert, without
    the mark.
  - When the tracker itself begins to read a building's move-in dates (a
    change to the scraper), every apartment near the day gets a "not
    given →" line, once.

  How it was checked. 14 more tests (526 in all) and two more in a
  browser (21). Of 52 deliberate breaks of these fixes, 50 failed a test
  at once; the other two showed tests that held too little (which run's
  day the new line speaks of; which earlier day counts when a date goes
  missing), and all 52 fail now. Two things were replayed on the real
  record of 146 snapshots. The first job's new rule was run beside the
  old one at 584 moments — a minute, an hour, four hours and twelve
  hours after each snapshot — and gave the same answer every time, as it
  should on a record in which every refresh read at least one building.
  And the alert was run after each of the 145 later snapshots with a
  start day ten days ahead of it, so that whatever was free then counted
  as near. The rule as it stood before this review would have raised the
  alert for nearness alone 3 times, twice for a date that had merely
  arrived (Old Town Park III #0808 on 23 Nov, #0901 on 26 Nov). The rule
  as it is now: 8 times. One is a date that really moved (The Leo #1307,
  9 Oct; the old rule had it too). Two are the scraper beginning to read
  a building's dates (The Leo on 8 Sep, two lines; every building on 15
  Nov, twelve). Five are the previous scraper recording a day for an Old
  Town Park apartment it had recorded none for. None is from the present
  scraper's three weeks. Without the look back to the last day the
  tracker had, it would have been 10.

- **9 Dec 2026 — the fixes themselves, looked at once more.** Fixes are
  new code, so the seven above went to two more reviewers who had seen
  none of it — one on the alert and the dashboard, one on the first job
  — with the same instruction: break it on the real data. They named
  five faults. The one rated above "low" was handed to another reviewer
  to refute, and stood.

  Changed because of it.

  - A scheduled run that its owner starts again from its page ("Re-run
    all jobs") was judged as a run GitHub had started. On a day whose
    refresh counts as done, or on which nothing more is tried, it would
    have ended green having done nothing — where before the hourly
    schedule a re-run always refreshed and published. GitHub runs such a
    run under the same event, and only its attempt number, above 1, says
    that a person did. The first job reads it now, and that run is
    always due. (That GitHub hands a re-run its event and a higher
    attempt number is from its documentation, and `deploy.yml` has named
    its upload by that number since 25 Nov; this use of it has not been
    seen on a runner.)
  - The wait before the second try of a refresh that read no building
    was there only when GitHub listed the first try as a failed
    scheduled run of the same refresh day. Started by hand, or a few
    minutes before 8, or with GitHub not answering, the first try was
    followed by the second within minutes — the day's only other try,
    spent before the trouble can have passed. The wait is counted from
    the snapshot itself now, which is on the branch: 50 minutes.
  - The README said such a refresh is "tried once more about an hour
    later, and not a third time that day". A try that fails before it
    saves anything is not a second reading, and is tried again under its
    own rule. The README, the workflow and the program's header say what
    the program does.
  - After seven failed tries the run said that the next waits until past
    noon, when at 8 a new day's refresh is due and none of the failures
    count. A wait that would outlast the refresh day is said by what
    ends it.
  - The alert's count of apartments near the start day could include one
    that no line marked, where two rows share one key in a run (a plan
    listed twice, with no unit numbers). Nothing is made of such rows by
    nearness now: which of the two a day belonged to cannot be said.
  - Small things in the first job. A note is one line whatever an
    error's own words hold (a line break cut the warning short). The
    reason for going ahead when nothing can be worked out is on the
    summary page too. A summary page that cannot be written no longer
    fails the job, the answer being with the workflow by then. And a
    test that could fail in the second before 8 in the morning in
    Chicago no longer can.

  Left as it is, and why.

  - Two rows that share one key in a run are compared with one another
    from run to run: the comparison keeps one row for each key. An
    unchanged page with two such rows at two prices would show a price
    drop on every run, on the dashboard and in the alert. This is older
    than these changes, and has not happened since the tracker's first
    day (3 Aug, under the reader it had then). Of the present adapters
    only Stead 220's gives rows without unit numbers, one for each stack
    ("Large Studio - Unit 01"), and it would take the site listing one
    stack twice at two prices. Making a key stand for one listing in a
    run touches how listings are normalised, compared, kept in the
    history and shown, and is better made and reviewed on its own.

  What held. The reviewers ran the alert as it was before the seven
  fixes and as it was after them over all 145 later snapshots, with the
  tracker's start day and with none: the same title and words every
  time. With a start day 0 to 30 days ahead of each run they found the 8
  alerts for nearness alone that the entry above counts, and no other;
  and 2,520 made-up continuations of the real record (nothing changed;
  every date that has come turned to "now"; a run that loses every date
  and the next that has them back; every building failing for a run)
  raised nothing. The first job was replayed at every hour from 10 Aug
  to 9 Dec (2,928 moments) against the rule written out a second time by
  the reviewer: no difference. Nine kinds of unreadable snapshot, the
  days the clocks change in 2026 and in 2027, and 7:59:59 against
  8:00:00 were as they should be.

  How it was checked. 4 more tests (530 in all). Of 22 deliberate breaks
  of these fixes, all 22 failed a test at once. And before against
  after, on the real record of 146 snapshots: the alert after each of
  the 145 later ones with eight start days (1,160 alerts), and the first
  job at 584 moments, gave the same answers — as they should on a record
  with no refresh that read nothing and, since its first day, no two
  rows under one key.

  A third look, and the last. The changes above were new code again, and
  went to one more reviewer who had seen none of it, with the same
  instruction. Four faults, each rated "low" — so none went to a second
  reviewer to be refuted — and all four are put right.

  - The run said that the second try "waits until 9:10", a time the
    program does not keep when failed runs call for a longer wait. It
    says what it knows: "the next try is not before 9:10".
  - The 50 minutes ended at 8 in the morning with the refresh day: a
    refresh that read nothing at 7:58 was followed by the new day's
    first try at 8:17. They are kept on whichever side of 8 the snapshot
    was taken — unless a refresh taken since read the buildings (or was
    refused by a site), which shows that the trouble has passed. A
    snapshot of only some buildings shows nothing of the kind. And a
    file dated after the run's own clock by more than those 50 minutes
    (a broken clock, a commit made by hand) holds nothing up: without
    that, it would stop every scheduled refresh until its date.
  - After two refreshes that read nothing, a run after midnight said
    "the next is tried tomorrow morning" of a morning a few hours off.
    It says what ends the wait: 8 AM, when the next day's refresh is
    due.
  - The fix for two rows under one key had a hole of its own. Where a
    row's history ran back, through runs that gave it no day, to a run
    with two rows under its key, a day given to it was reported as given
    for the first time ("not given → Jul 10"). Which of the two rows it
    had been cannot be said, so neither can the day it had, and nothing
    is made of it.

  What held, by that reviewer's own checks: 4,560 made-up troubled days
  on which no day lost its refresh and no site was asked more often than
  before; the first job at 1,022 moments of the real record, answer for
  answer as before the second round's fixes; a run started again by hand
  due in every state; the 50 minutes exact at both edges; and 75,911
  made-up sequences of alerts with no crash, and no difference where no
  key is listed twice.

  How these four were checked — by tests and by replay, not by a fourth
  reviewer: three rounds had gone from twelve faults to five to four
  small ones. 2 more tests (532 in all), and new cases in others. Of 32
  deliberate breaks of the second and third rounds' fixes, all 32 failed
  a test. Before against after on the real record: the same 1,160
  alerts, and the same answer from the first job at the same 584
  moments, as there should be on a record with no refresh that read
  nothing. And 1,500 made-up stretches of three days — hourly runs that
  start late or not at all, a stretch in which nothing can be read, a
  run by hand, a run that fails before it saves — were played against
  the first job as it was and as it is. As it was, 175 scheduled runs
  went ahead within 50 minutes of a refresh that had read nothing, every
  one of them across 8 in the morning. As it is, none did; 80 fewer
  refreshes read nothing, 21 fewer days were left without a reading, and
  in no stretch were more days left without one than before.

- **11 Dec 2026 — two more towers: The Sinclair and Exhibit on
  Superior.** Asked to add a building, I looked for towers like the ones
  already tracked, near Old Town and River North, studios to two-beds,
  that publish their apartments in a form the tracker can read without
  going round anything. Two publish through SightMap, the feed 1225 Old
  Town is read from: The Sinclair, 1201 N LaSalle St (Gold Coast, 35
  storeys), and Exhibit on Superior, 165 W Superior St (River North, 34).
  Two others were looked at and left out. 868 N Wells and The Elizabeth
  (Fulton Market) publish prices per floor plan only, with no apartment
  numbers, and keep their apartments in a RentCafe portal; 868's listing
  there answered with a bot challenge.

  What the reader had to learn.

  - Both feeds set one price per apartment for one lease length, 12
    months ("flat pricing"), and offer no other. The reader asked the
    per-apartment leasing service for two or three tables per apartment
    and got back one empty row each time, and recorded no lease length.
    It now takes the feed's lease length for every price (an apartment's
    own still wins) and asks for no tables when there is no choice to
    make; the run log says why, once. The building's own website is read
    for specials and "vacant since" dates only where the config names
    the page (1225 Old Town, unchanged); guessing a page on the other
    sites would fetch a 404 and report a gap that is not one.
  - The Sinclair's feed prices its utility bundle ($120–$220) and names
    electricity and renter's insurance without an amount. Exhibit's
    feed lists no charges at all, but its Fees page requires a utility
    fee ($95–$195 by floor plan) and Zentro internet ($75–$95, no
    opt-out). Each run reads that page and adds the two for the
    apartment's floor plan ($170–$290), so Exhibit's rents are not
    understated next to the others. The table is used only when every
    row adds up; a changed page, a refusal or a failed request leaves
    the apartments at base rent, and the building's page says the
    charges are missing. A floor plan the page has no row for is named
    the same way.
  - Nothing is guessed about which side of these towers an apartment is
    on: that comes from the floor map (next entry).

  The reading. A live run of the whole refresh in a scratch copy of the
  repository, at 12:12 UTC on 11 Dec, read all eight buildings. The
  Sinclair listed 14 apartments: 2 studios ($2,412–$2,642), 9 one-beds
  ($3,257–$4,345), 2 two-beds ($5,348–$6,748) and a three-bed penthouse
  ($14,245); 10 could be moved into that day and the other four by 20
  Dec. Exhibit listed 18: 3 studios ($2,350–$2,398), 3 one-beds
  ($2,740–$2,830) and 12 two-beds ($3,420–$4,450); 7 could be moved into
  that day, and 11 have dates from 6 Jan to 12 Mar 2027. Every price is
  for 12 months; every apartment carries its building's required
  charges.

- **11 Dec 2026 — the 3D view places every apartment of the three
  SightMap towers from the building's own floor map.** Until now a tower
  stood on OpenStreetMap's outline, and an apartment's side came from a
  table of guesses by stack: quadrant guesses for 1225, nothing yet for
  the two new towers. OpenStreetMap draws The Sinclair and Exhibit as
  one outline per lot, so The Sinclair stood as a 93 × 106 m slab and
  Exhibit stood across its east wing.

  What changed.

  - Each of the three towers is drawn on the rectangle its apartments
    fill on SightMap's floor plans. The rest of its lot stays in the
    city as a base: 1225's podium up to its first apartments on the
    fourth floor (15.6 m), Exhibit's east wing at 11.2 m (the top of its
    second floor) and The Sinclair's lot at the skyline's 10 m default,
    since OpenStreetMap gives it no height. Both of those were too low,
    and drawn on the whole lot: the review below found garage podiums
    under floor-6 pool decks, now drawn on their own outlines at 20.5 m.
  - SightMap's floor map draws every apartment of the building, listed
    or not, as an outline on its floor. Each run turns it into
    `data/unitmaps/<id>.json`: every apartment's floor and the middle of
    its outer wall, with the way that wall faces. Floors are counted by
    storey up from the lowest numbered one, so Exhibit's "4M" is the
    fifth (its label is kept). An outer wall is the part of an
    apartment's outline that no other apartment on its floor stands in
    front of, looked at every half metre; the longest stretch facing one
    way, at least 1.5 m, is the one taken. The map is refused, and that
    building's file left as it was, when its storeys cannot be counted
    or a numbered floor is not where the count puts it, or when its
    labels do not match the feed's apartment numbers by one rule for the
    whole building ("as on the map", or padded to four digits for The
    Sinclair, whose map prints "213" for "0213"). A listed apartment
    that is not on the map is named in the file and in the run log.
  - The view marks each apartment on the face of the drawn tower that
    looks the way its outer wall does, and the selected apartment's
    beacon, floor band and window view are taken from that mark. An
    apartment in the base is drawn on the base, with its floor banded
    round the base. One that the drawn outline cannot hold, or whose
    wall looks a way no face does, says so instead of being forced onto
    a face. Where the drawn face stands well in front of the apartment's
    wall (1225's top floors step back about 30 m from its north face),
    the label says how far.
  - A fixture capture keeps the fixture entries added by hand (these
    floor maps) instead of dropping them.

  Checked. The maps rebuilt from the live feeds match the ones built
  from the captured fixtures apartment for apartment: 1225, 250
  apartments on floors 4–16; The Sinclair, 390 on 33 floors (2–35; its
  sixth floor has none); Exhibit, 298 on 33 storeys (2–4, 4M, 6–34).
  Every apartment listed that day is on its building's map (13, 14 and
  18), and each one is marked on the face its wall looks out of.
  Exhibit's 0205 and 0208 are in the east wing and are drawn on it.
  Screenshots of the three towers, an apartment selected in each, were
  looked at; the page logged no errors.

  What is still approximate. Each tower is one box, full height, so an
  apartment on a floor that steps back is marked on the face in front
  of it, with the setback in its label. Buildings without a floor map
  keep their stack guesses, labelled "side estimated".

- **11 Dec 2026 — an independent review of the two new towers and the
  floor-map 3D view, and its findings fixed.** Four reviewers each tried
  to break one part (the data and its wording, the floor-map tool, the
  3D layout, the outlines and bases), and for each part a second agent
  tried to refute every finding. Of 20 findings, 18 held and all 18 are
  fixed; 2 were refuted.

  What changed.

  - Walls onto a garage, car ramp or core counted as outer walls, since
    SightMap's floor map draws only apartments. Twelve podium apartments
    were marked on the wrong side: The Sinclair's 0203–0504 on the east
    face, 12 m from their windows, and Exhibit's 0302, 0402, 04M02 and
    0206. A wall that at least three floors above stand over is now used
    only when an apartment has no other; of two outer walls about as
    long, the one on the building's edge wins. Those 12 changed side on
    the three live maps. One more apartment moved: 1225's 0426, still
    facing west, is now marked at the middle of its main west wall. Its
    old mark, the middle of both its west-facing stretches together, lay
    2 m inside the apartment; the 2 m stretch that the floors above stand
    over no longer counts. The mark moved 2.3 m, 1 m of it along the
    wall. No other apartment changed.
  - The Sinclair's and Exhibit's bases were the whole OpenStreetMap lot,
    at 10 m and 11.2 m. Both are garage podiums under a sixth-floor pool
    deck: each is now drawn on its own outline (`geometry.baseOutline`)
    at 20.5 m, the sixth floor's floor in the floor model. Six of The
    Sinclair's floor-2 marks had stood partly inside the old base, their
    window views starting inside it. The floor filter's band wraps the
    base on the floors that have apartments in it (Exhibit's 0205–0210),
    the ground halo rings tower and base, and a base gets no rooftop
    plant.
  - Exhibit's floor "4M" (04M01–04M04, where a fifth floor would be) had
    no floor in the table, sorted last, and vanished under any floor
    filter. `unitMapping.namedFloors` maps it to storey 5: the table says
    "4M", and the sort and filter count it as 5.
  - The Sinclair's notes said it offers no choice of lease length and
    quotes each price for a 12-month lease. The site says the rent shown
    is the lowest possible and that the move-in date and lease length
    change it, with other prices only in its application portal. The
    notes now say that; the row detail and the card did not until the
    next round (below). Exhibit's Junior
    Convertibles were labelled "Convertible", a larger plan with a higher
    fee; they are now "Junior Convertible". A floor filter's count says
    how many listings it hides only because no floor is known for them
    (Stead 220's).
  - The compass named the stack table's side for an apartment drawn as a
    band round its floor. It now names only the side the mark claims.
  - A tower given a footprint but no `osmWayId` was missing from the
    other buildings' scenes when the city map had no outline for it, and
    was drawn twice in every scene when the city map had tagged an outline
    under it. It is now drawn once, on its footprint, everywhere. No
    building is configured that way today. `buildings.json` now refuses
    an outline point more than 300 m from the address (a [lat, lon] pair
    written backwards), an outline that encloses almost no area, and a
    base as tall as the tower. The skyline warning and two comments that
    misdescribed what reads the outline were corrected.
  - On a day The Sinclair lists nothing below floor 10 (a few days in a
    hundred), every listed label matched its number, and the map's 83
    three-digit labels ("213" for 0213) lost their padding until a lower
    apartment was listed again. The map now keeps the spelling its last
    file used when the listings cannot settle it, and says so in
    `check.undecided`. A fixture capture now leaves out a hand-added floor
    map once the re-recorded feed names a different one, and says so;
    the tests read the map at the address the feed names.
  - Stead 220, which is not on the city map, stood as a 35 × 25 m box at
    its address with no word why; the panel now says so. A city map that
    fails to load (an error, or a file that is not a city map) is said,
    rather than treated as one that is not published.

  Refuted. 1225's floors 11–16 stop 30 m short of its north face (the
  floor-11 pool deck); the tower is one box, and those apartments' labels
  give the setback, as this file says above. The lease-start panel's
  "near" window is a fixed rule of thumb (30 days before, 14 after), and
  says so; the move-in windows the two new feeds publish (13 and 90 days)
  are not read.

  Checked. Each fix has tests. Each fix's new unit tests were run against
  the commit before it, and fail there; the browser tests of the new
  wording, the 4M cell and the filter's count were not run that way, and
  the stand-in note's test was failed by breaking each half on purpose.
  Typecheck, 632 unit tests, the build and 24 browser tests pass.
  Screenshots of Exhibit's podium, and its floor-2 band round tower and
  base, were looked at; the page logged no errors.

  Still assumed. The Sinclair's podium outline is the lot's OpenStreetMap
  corners cut at the tower's faces; its floor map has no apartments
  north of its second-floor ones to confirm where the garage ends.

- **11 Dec 2026 — those fixes checked again, and what that found,
  fixed.** Four more reviewers each took one part (the floor-map tool,
  the 3D outlines and layout, the data and its wording, the docs),
  checked every fix above against the code and the data, and looked for
  new faults; for each part a second agent tried to refute every
  finding. They checked the fixes for the 18 findings above and two
  changes made alongside them (the stand-in note and the floor filter's
  count): 19 of those 20 held, and The Sinclair's wording held only in
  its notes. Eight new findings held, all minor. All nine are fixed.

  What changed.

  - The ground halo was 5 m out from the convex hull of the building's
    tower and base. At The Sinclair the halo reached 30 m from the
    building (the hull alone 28 m), across its neighbours. The halo is
    now a band 5 m wide round the building's own outline, tower and base
    joined, rounded at its outside corners. For every tracked building it
    reached no more than 5 m from the building, but for up to 5 cm more at
    The Sinclair (see the next round).
  - The Sinclair's site calls each rent it lists the lowest possible for
    the apartment, and says the move-in date and lease length change the
    cost. The row's detail, the building's card and the lease-start table
    now say so, from `publishes.rentIsLowest` in `buildings.json`. A
    SightMap run whose feed's small print no longer agrees with that says
    so in its log, and a test holds each captured feed to it: only The
    Sinclair's says it.
  - A floor filter whose range holds none of the building's floors (a
    lowest floor above the top one, or above the highest chosen) said some
    listings were hidden "only because no floor is known for them". It now
    says that none of the building's floors is in that range.
  - The test of a tower given only its own outline passed plan metres
    where longitude and latitude belong, so it never checked where the
    tower stands. It now gives a real outline, and checks the tower is
    drawn on it, in its own scene and in another building's.
  - Docs and comments. The point each floor-map apartment is marked at is
    now described by the rule it is made by, in the README and the code.
    Three statements above were corrected: how many apartments the wall
    rule moved, The Sinclair's wording, and the footprint fault. Stead
    220's absence from the city map is now given as what is known: its
    OpenStreetMap way is missing from the map generated on 4 Aug 2026,
    though an earlier generation had it. Comments on outlines, bases and
    a missing city map were corrected.

  Checked. The halo's and the floor filter's new tests, and the browser
  tests that look for The Sinclair's new wording, fail on the code before
  each fix; the outline test fails on a deliberately misplaced tower that
  the old test passed. Typecheck, 643 unit tests, the build and 26
  browser tests pass. The halo was looked at in screenshots of The
  Sinclair, Exhibit and 1225, before and after; the page logged no
  errors.

- **11 Dec 2026 — a third check, and what it found, fixed.** Three
  reviewers each took one part of the round above (the halo, The
  Sinclair's wording and the floor filter, the docs), checked it against
  the code, the data and the captured feeds, and looked for new faults;
  for each part a second agent tried to refute every finding. Eighteen
  findings held and none was refuted; all were minor (one was filed as
  medium and judged low). All are fixed, though the fourth check found
  more to do in several of the fixes (see the next round).

  What changed.

  - The halo's outline is the tower's and the base's outlines joined.
    An outline that touched itself, ran back along itself or narrowed to
    a needle was lost from the join: the halo fell back to the convex
    hull, out over the neighbours, or, where a part was lost from a join
    that still made one outline, rang the rest alone. A corner on its own
    outline's edge now counts as on it, the join is used only where it
    takes in the ground inside both parts, and otherwise the halo rings
    their convex hull, never one part alone. `buildings.json` now
    refuses an outline that touches or crosses itself. Every tracked
    building's ground outline is as it was, and none of the 919
    outlines on the city map touches itself.
  - The band was joined from its pieces with a 25 cm snap, which bent
    its edge between 4.73 m and 5.29 m out on the city map's outlines,
    where a step in an outline was about as deep as the band. Round the
    tracked buildings, the only ones the page draws a halo round, it
    lay between 4.92 m and 5.05 m out: 8 cm short at 1225, 5 cm over at
    The Sinclair. With a 5 mm snap its edge lies between 4.957 m and
    5.004 m out, on every outline on the city map.
    Where a neighbour stands within 5 m of the building, the band runs
    under its edge, hidden by its block.
  - No test checked that the halo reaches 5 m, so a halo with notches
    passed the suite. The tests now follow the band's edge every 5 cm
    and require the ground 4.7 m out from every wall and round every
    outside corner to be in it. The test of a tower given only its own
    outline now also requires it once among a scene's towers, and checks
    its own scene without the city map's outline, to 1 µm rather than
    0.5 m.
  - The Sinclair's caveat. The lease-start note said another move-in
    date or lease length "can cost more", as if the rent shown were that
    date's; the site says only that each rent is the lowest possible. It
    now says that the rent for a given move-in date and lease length, the
    one shown included, can be higher, and says "the sites" where two
    buildings' sites say it. The caveat now also goes with The Sinclair's
    rents on the phone alert, on a "Cheapest" tile one of them wins, in
    the title of each of them in its table, and in `brief.json`
    (`rentIsLowest`, an added field).
  - A feed whose small print disagreed with `publishes.rentIsLowest` was
    reported only in the run's log. It is now kept in the snapshot
    (`mismatches`; the next round keeps what the site says, `observed`,
    in its place), shown as a data warning on the building, and listed
    in the run's summary. The check now reads the feed's calculator, map
    and pricing disclaimers and any unit disclaimers (not its fees' own
    notes nor its pictures' captions), as plain words (tags, Markdown
    marks, line breaks and no-break spaces taken out), one sentence at a
    time, and does not count a sentence where "not", "never", "no longer"
    or a word ending "n't" stands up to three words before "lowest
    possible". It did not take "cannot" or "neither" for a denial, nor
    one further back ("We do not guarantee that the rent shown is…"),
    decoded no entity but the no-break space's, and counted a sentence
    that said it of something other than a rent where a rent was named
    elsewhere in it (see the next round).
  - A floor range between two floors (1.5 to 1.7) said its listings were
    hidden "only because no floor is known". The count, and the band the
    3D view draws round the floors chosen, now go by the whole floors a
    range takes in. The band is no longer drawn for a range that takes
    in no floor (it was a slab on the roof for one past the top floor),
    nor above the roof.
  - Three branches no test reached now have tests: the lease-start
    note's cut-off at the six closest listings, the card's wording when
    the feed gives no lease length, and the floor filter's lower bound.
  - Docs. Three statements in the entries above were corrected: how
    1225's 0426 moved, what reached 30 m at The Sinclair, and what the
    second check counted; its "five comments" were six, and the count is
    gone. A test name and a test comment said more than, or other than,
    their tests showed. Two commit messages say more than their commits
    did, and stay as they are: 6c929d7 says its tower was checked in its
    own scene "with and without the OSM outline", but checked it only
    with; 8f8a675's title says the caveat went "beside each" rent, though
    it went to the three places its message names.

  Checked. Each fix's new and changed tests fail on the code before it,
  but for two checks that hold on both by design: that the join is kept
  where its snap only moves a wall in, and that a run's summary says
  nothing of a disagreement where there is none. Tests of what no test
  checked before fail on copies of the code broken on purpose: the
  halo's reach and the outline test on five (a band 1 m wide along
  short walls, one 4.8 m wide, a tower listed twice, a tower moved in
  its own scene, a neighbour moved 40 cm), the lease-start note's
  cut-off and the card's wording on five more, and the floor filter's
  tests on five broken versions of the whole-floor rule, one without its
  lower bound. Four of the first ten also failed the tests before: the
  band 4.8 m wide, the neighbour moved 40 cm, and the lease-start table
  cut at five rows or at seven. Typecheck, 655 unit tests, the build and
  30 browser tests pass. In screenshots of The Sinclair, 1225 and
  Exhibit before the halo's fix and after, 1225's halo changed faintly,
  in 24 pixels along its edge on the street side, by up to 12 of 255 in
  a colour; The Sinclair's and Exhibit's did not. (This said at first
  that only The Sinclair's changed, in 14 pixels at its edge: those were
  a place label drawn half a pixel off, as it is from one screenshot to
  the next, and 1225's change was under the threshold counted.) In plan
  the halo's edge moved by up to 8 cm at 1225 and at Old Town Park I,
  and by 5 cm at The Sinclair. The page logged no errors.

- **11 Dec 2026 — a fourth check, and what it found, fixed.** Four
  reviewers each took one part of the round above (the halo; The
  Sinclair's caveat and the small-print check; the floor filter; the
  docs), checked it against the code, the data and the captured feeds,
  and looked for new faults; for each part a second agent tried to
  refute every finding. Of 21 findings, 20 held: one medium, one filed
  as medium and judged low, the rest low. The one refuted said
  `buildings.json` should not refuse a corner written twice in a row;
  such a corner bent the floor band and the parapet before, so the
  refusal stands, and its message now names the point. All 20 are
  fixed; one, that the halo's ground check was untested, only in part
  (see Checked).

  What changed.

  - The warning that a site's small print disagrees with
    `publishes.rentIsLowest` was a sentence fixed when a run read the
    site. Once `buildings.json` was corrected, the page, the card and
    `brief.json` went on saying the opposite of what the dashboard did,
    until the site was next read (medium). A run now records what the
    site says (`observed` in its snapshot; no snapshot had carried
    `mismatches`), and the warning is worked out against
    `buildings.json` each time the data is compiled.
  - The small-print check took "lowest possible" said of a fee or a
    deposit for the claim, wherever a rent was named in the sentence.
    It missed "the lowest rent possible", the words split by Markdown,
    every HTML entity but the no-break space's, and denials such as
    "cannot" or "We do not guarantee that the rent shown is…". It is now
    a module of its own: it reads the small print as plain words,
    sentence by sentence, and takes the claim only where it is said of
    a rent, price or rate and not denied. The warning quotes the
    sentence it rests on, where one has the claim's words (not where a
    site words the claim otherwise). It was held to 180 sentences. The
    next check found it still misread claims and denials. It now leaves
    what a sentence means to a person (see the next entry), and the test
    of 180 sentences went with the old reader.
  - The caveat now goes with The Sinclair's rent on a Cheapest tile's
    "regular … from" line, and into the title of its lease cell, which
    said only that the rent shown is for a 12-month lease. The titles
    on such rents share one wording; the lease cell, the card, the row
    detail, the Cheapest tile's line, the lease-start note and the phone
    alert each word it for their place.
  - The halo's outline join merged any two corners under 25 cm apart,
    two of one outline's among them: a narrow neck was cut, and a strip
    narrower than 25 cm lost. Where only a corner of a tower reached a
    few centimetres into its base, the join cut the overlap down to a
    touch at that corner, and the halo fell back to their convex hull.
    The join now merges corners under 25 cm apart only where they
    belong to different outlines, and the ground outline tries an exact
    join before the hull. No tracked building's halo changed.
  - The floor filter's band. Its heights now come from one helper with
    unit tests. The 3D tests now check that a range past the top floor
    draws what one left open does (the helper's unit tests pin that to
    the roof), that changing the lowest floor alone moves the band, and
    that Exhibit's base is ringed on floor 2 only when its floor map
    puts apartments there. A test comment said the picture had no marks
    (The Leo's two are drawn, muted), and a test gave Exhibit apartments
    it does not have; both are corrected.
  - Text a floor box cannot read as a number (1e999, or letters in some
    browsers) filtered nothing and stayed in the box; "✕ show
    everything" did not clear it, and was not offered at all once the
    other filters were cleared. This predates the round. The box is now
    marked in red, with a title saying it filters nothing, and "show
    everything" is offered and clears it. Found while testing that: a
    floor clicked twice at once in the 3D view stayed filtered, as the
    second click went by the filter from before the first. It now goes
    by the filter as it is.
  - Tests the check found weaker than claimed now reach what they
    missed: the weekday brief's mark on a building never read, or read
    with nothing yet to compare, and the title of a rent shown where
    the lease length chosen has no price.
  - Docs. Six statements in the entry above were corrected, or now
    point here: which breaks the tests before already caught, what the
    halo's screenshots showed, how far the old band was off round the
    halos the page draws, what the small-print check reads, that the
    snapshot's `mismatches` gave way to `observed`, and that this check
    found more to do.

  Checked. Typecheck, 687 unit tests, the build and 34 browser tests
  pass. Each fix's tests were run against copies of its code broken on
  purpose: the warning's on 8, the small-print check's on 43 (42 failed
  a test at first; the last does now, with a test added for it), the
  caveat's on 12, the join's on 19, and the floor filter's and its
  boxes' on 17. Four breaks of the join still pass: its ground check
  made coarser (a 2 m or 3 m grid, or 1 m or 2 m in from the walls)
  would miss lost ground up to about 5 m across, and no tracked
  building is that narrow anywhere but at a 1.1 m edge on one corner
  of The Leo. (This said at first that they would only differ on a
  part about 2.5 m wide. The next round's tests catch all four.) Of
  the floor filter's, one still passes: the 3D view shortening the
  band by 1.5 m on its own. The browser tests compare pictures with
  each other, not with heights; the heights are the helper's, and its
  unit tests catch the same 1.5 m there.

- **12 Dec 2026 — a fifth check, and what it found, fixed.** Four
  reviewers each took one part of the round above (the halo; the caveat
  and the small-print check; the floor filter; the docs), checked it
  against the code, the data and the captured feeds, and looked for new
  faults; for each part a second agent tried to refute every finding.
  Of 26 findings, all low, 25 held. The one refuted said this file's
  "held to 180 sentences" was loose; it was exact. The commit message
  behind it (adc9820) is the loose one: of "the independent check's 140
  sentences" it names, 20 were in no test of that reader.

  What changed.

  - The halo. Since the round above, one outline's own corners met only
    where they touch. A base corner within 25 cm of two tower corners
    could then be taken to the farther one, and the join parted: in some
    orders of the corners the ground fell back to the convex hull, and
    the halo reached up to 13.5 m from the building on one side instead
    of 5 m. The ground now tries a third join before the hull, at 25 cm
    with each part's own corners that near taken as one. (The next check
    found that this join dropped a fin or strip narrower than 25 cm, and
    pinched shut a neck that narrow; see the next entry.) The band round
    the ground joined its strips by the same rule, so two corners a few
    millimetres apart (a chamfer) could leave it in two, or with a
    sliver of a hole drawn twice; it now takes a strip's own corners
    under 5 mm apart as one. `buildings.json` now refuses an outline
    with two corners in a row under 1 cm apart, or a closing point a few
    millimetres off the first, and names the distance: such a corner
    threw the floor band and the parapet off by up to a metre, as an
    exact repeat, refused since the third check's round and named since
    the round above, did. (1 cm was too close: `buildings.json` writes
    seven decimals, and one unit of the seventh is 11 mm of latitude, so
    a corner copied one unit north was accepted, and the floor band then
    stood up to 1.8 m from the walls instead of 0.85 m. The next round
    set 3 cm.) In the check's own probes the ground is now never the
    hull in 400 random cases (13 before), the halo reaches at most
    5.21 m (13.54 m before), and none of 810 chamfered bands falls back
    or has a gap (161 and 16 before). No tracked building's halo
    changed.
  - The floor tests. The test of a floor clicked twice at once waited
    between the clicks, so whether it caught the old fault depended on
    timing; it now double-clicks, and caught it in 4 runs of 4. The
    base's band is now checked on floor 20 too, where Exhibit's base
    has no apartments, and the red border of a floor box that is not a
    number is checked.
  - The small print. The check of whether a site's small print makes
    the claim still misread it: as made where "lowest possible" was a
    goal, a comparison or a question, or was said of parking; denials
    such as "unable to guarantee" or "by no means" went unseen; and
    forms such as "lowest pricing possible", a "<" in the text, or an
    entity encoded twice were missed. It no longer reads meaning. It
    keeps the sentences that speak of the lowest possible rent, and
    `buildings.json` records the ones a person last read on the site
    (`publishes.lowestPossibleSentences`). Where one recorded is gone or
    another is new, the building's page and the run's summary quote them
    for a person to judge, so the warning always quotes. The summary
    escapes Markdown and HTML in a quote (an entity-encoded link or
    image in the small print became a live one there). Its patterns are
    bounded: some shapes of feed text took seconds at 100,000 characters
    or less, and now take under 40 ms. (The bounds left in the words a
    tag with over 1,000 characters after its name, or a name of over 31
    letters. The next round dropped them: what keeps the patterns fast
    is that no part of one runs past the mark that would end it, such as
    the next "<" or ">".) A sentence that points back ("It is the lowest
    possible.") is quoted with the one before, the Latin-1 names are
    decoded, and a quote is cut at a space where there is one in its
    last 40 characters, and otherwise inside a word, but never inside a
    character. (The next round reads each sentence whole, up to 2,000
    characters.)
  - The caveat. At a building whose site makes the claim and gives a
    lease table (none does today), a price from the table was titled as
    the rent the site calls the lowest possible. Its title now names the
    advertised rent instead, the lease cell adds the claim only for the
    advertised length, and in the lease-start table the title is on the
    rent, not on the cell that also holds the comparison price. Warning
    and notice banners now wrap a long unbroken run of letters: one in a
    quoted sentence made a phone's page 516 px wider than the screen.
  - Docs. The README and the `rentIsLowest` doc now list every place
    the caveat appears, and plainWords' doc says what it decodes. Five
    statements in the entry above were corrected: which sentences the
    warning quoted, where the caveat's wording is kept, what the 3D test
    checks of a range past the top floor, how the unreadable floor box
    behaved, and what the coarser ground checks would miss.

  Checked. Typecheck, 697 unit tests, the build and 35 browser tests
  pass. Each fix's tests were run against copies of its code broken on
  purpose: the halo's on 27, the floor tests' on 3, the small print's
  on 47 and the caveat's on 10. All but four failed a test. Of the four,
  the band's join at 2 mm instead of 5 mm leaves no gap or fallback in
  any probe, but moves the band 1 to 5 mm in 14 of the 400 random cases;
  the ground check's grid starting at its box's corner instead of half a
  metre in changes which strips under about 1 m deep it finds, either
  way, but not the 2 m wing it promises to find; and two of the small
  print's patterns as first drafted in this round run slower, still
  within a second, and read some rare texts otherwise: the tag pattern
  left in the words a tag with a "/" and more straight after its name,
  and the link pattern took a "[" into a link's words. (This said at
  first that the four change nothing the tests can see, and that the two
  patterns were put back as they were, which only run slower. As they
  were before this round, they fail a timing test and a content test.
  Tests in the next round catch both drafts.) Limits that stay: a slot
  exactly as wide as a join's snap (to about 1e-12 m) can still leave a
  sliver in the band, as before; a base whose neck, narrower than 25 cm,
  has both corners within 25 cm of one tower corner still falls back to
  the hull in 4 of 32 orders of the corners (no tracked building has
  one); and a claim in other words ("lowest available", "starting
  price") is not read as one, though the sentence it replaced is quoted
  as gone. (The next check found the neck limit wider: a neck narrower
  than 25 cm anywhere on either part gave the hull wherever the parts
  needed the third join, in 60 of 72 orders of one case. The next round
  fixed that; the neck beside a tower corner still gives the hull in 4
  of 32. This also said that GitHub still made a bare web address in a
  quoted sentence a link in the run's summary; the next round quotes
  each sentence as code.)

- **12 Dec 2026 — a sixth check, and what it found, fixed.** Four
  reviewers each took one part of the round above (the halo and the
  outlines; the small print; the caveat and the page on a phone; the
  docs), checked it against the code, the data and the captured feeds,
  and looked for new faults; for each part a second agent tried to
  refute every finding. All 31 findings held, one only in part: of its
  points on the warning's wording, the one that it speaks in the present
  of a reading that may be days old was refuted, as the page shows the
  reading's date beside it. One was filed as medium and judged low; the
  rest are low. What they found in commit messages, which cannot be
  changed, is put right here.

  What changed.

  - The outlines. `buildings.json` writes seven decimals, and one unit
    of the seventh is 11 mm of latitude here but 8.3 mm of longitude, so
    the 1 cm limit on a corner written again let through a corner copied
    one unit north, and the floor band then stood up to 1.8 m from the
    walls instead of 0.85 m. The limit is now 3 cm (the shortest edge
    tracked is 1.873 m, on Exhibit's base). The distance named is
    rounded down, and "under 0.1 mm" below that, so a corner refused
    never reads as at the limit (it read "10.0 mm" at 9.95 mm).
  - The halo. The third join took a part's own corners under 25 cm apart
    as one wherever they lay. That dropped any fin or strip narrower
    than 25 cm, which then stood up to 7.97 m out of the ground in the
    check's random cases, past the 5 m halo; and it pinched shut any
    neck that narrow, so where the parts needed that join the halo
    ringed the hull (in 60 of 72 orders of one case). It now takes them
    as one only where the other part has a corner within 25 cm, and no
    join may leave a corner of either part more than half a metre out of
    the ground. In all 6,000 of the check's random cases, in every order
    of both parts, none now gives the hull (2,936 orders did), and no
    part stands more than 34 cm out of the ground (a chamfer's corner,
    as before). One shape gives the hull in 4 orders more than before: a
    step 24.9 cm deep whose base corner lies 3 cm from the step's outer
    corner (of 486 step shapes beside the base's corner, each in 24
    orders, 1,192 orders give the hull against 1,188). A rule that
    joined it would give the hull in 20 of 28 orders of a chamfered
    tower in the check's cases, which this rule joins in all 28. The
    tests now fail with the third join at 20, 24 or 30 cm, or with the
    ground check's grid 1.2 m apart or 65 or 70 cm in from the walls.
  - The small print's flag. `publishes.rentIsLowest` was no longer held
    to the site: with no sentence recorded, the dashboard could go on
    saying the site makes the claim, and no warning would show (filed as
    medium and judged low: each such path needs a mistaken edit of the
    settings first). `buildings.json` now refuses the flag without a
    recorded sentence of the site's saying so, and refuses small print
    no run could read: sentences at a building not read through
    SightMap, more than the 20 a run reads, or words a run would read
    otherwise. The warning quotes every sentence gone and every one new
    (it quoted three and a count), and its wording has the dashboard
    report the site's claim, not make it.
  - The small print, as read. A comment, a script, a style and struck
    text are left out, as a page leaves them: their words were read, so
    a claim the site commented out still counted. Claim words may have
    figures, signs or commas between them ("the lowest 12-month rent
    possible" was missed). A paragraph reads as one however its lines
    are wrapped: 1225's small print comes wrapped at about 80
    characters, The Sinclair's is from the same template, and a wrap
    before a capital split the claim's sentence, so the warning would
    quote a fragment as gone. Each sentence is read whole, up to 2,000
    characters, and a cut is recorded apart from its words
    (`cutSentences`); a change past the old 240-character cut went
    unseen. The tag and link patterns take markup however long. Tests
    now catch the reader's breaks that passed every test in the check,
    but for dropping the tag pattern's limits, which is now the code,
    and catch the fifth round's two drafted patterns.
  - The run's summary quotes each sentence as Markdown code. Escaped
    text still let marks work there: read as GitHub Markdown by pandoc,
    a test summary had four links, two maths spans and an emoji, so a
    quote was not the site's words. The README now says the check reads
    the first 20 sentences with the claim's words, and that one after
    the 20th is not seen.
  - The caveat. The phone alert and `brief.json` put the claim on any
    drop's new price, though a drop can end at a price from the lease
    table. Now only the advertised rent carries it: after a drop to
    another price the alert names the advertised rent, and the brief
    marks the drop `"advertised": false`. The card, the lease-start
    note, the run's summary, the README and the docs said "each rent it
    lists", which takes a lease-table price back in; they now say "the
    rent it advertises for each apartment". A row whose apartment has a
    lease table says the claim in a line under it, and an advertised
    range shows whole at its own length in the table, the row detail and
    the 3D label. None of this shows today: The Sinclair's feed gives no
    lease table.
  - The page on a phone. The sites' own words (types, plan names, notes,
    specials, fees) wrap, and the dashboard's cards fit 320 px (they ran
    40 px off it). A long unbroken run in a site's name no longer
    scrolls the page sideways (by up to 728 px) from the tiles, the
    cards' prices, the lease-start table or the chart's legend. The
    chart's Floorplans / Units switch is never cut off: on a building
    read once or never, the Units view could not be reached on a phone
    at all, a fault on the live page. The unit tables fit their box on a
    phone, from 641 to 767 px, and from 768 px up: 1225's ran up to
    72 px past on a phone, 67 at 641 and 61 at 768, and priced for 12
    months even a desktop had to scroll it. Lease and move-in stay on
    one line where there is room, and Stead 220's plan names stay inside
    their button.
  - Docs. Statements in the two entries above were corrected in place:
    that the test of 180 sentences went with the old reader, the
    Cheapest tile's own wording of the caveat, what the third join
    dropped, since when an exact repeat was refused, that 1 cm was too
    close, what the tag patterns' bounds left in, how a quote was cut,
    what the four surviving breaks change, how far the neck limit
    reached, and that a bare web address in a quote is no longer made a
    link. Two commit messages read wrongly on their own. The "old" times
    in 58c15af's are a draft's: the reader it replaced took 1.3 to 5.4 s
    on brackets, links and tag starts, and 4 to 8 ms on the other three
    shapes listed, where the new one takes 1 to 40 ms. In 6d9d31b's,
    "HEAD" is 47bd904 and "the parent" is ea0e4ce, as the check it
    answers used the words; its own parent is 47bd904.

  Checked. Typecheck, 727 unit tests, the build and 41 browser tests
  pass. The browser tests added in this round have not run in CI, which
  runs them only on a pull request and the default branch. Each fix's
  tests were run against copies of its code broken on purpose: 262
  breaks, of which 257 failed a test (a8e8179's phone rules were each
  taken out too, and are not counted). The five that pass: a part's own
  corners that meet kept apart, which the schema never lets happen; the
  ground check's grid from its box's corner, which misses no 2 m wing in
  900,000 cut; the "…" taken out of the reader's stops, which changed
  nothing and is now gone; and the narrow phone's page margin, or its
  cell padding, left off alone, caught in DejaVu Sans, the font CI most
  likely uses, but not in this machine's Inter. Limits that stay: a
  corner copied from a coarser source more than 3 cm off is taken as a
  corner, and can still throw the band out; the 24.9 cm step above, and
  a neck narrower than 25 cm beside the other part's corner (the hull in
  4 of 32 orders); nothing reads what a sentence means, so a flag left
  with a denial recorded, a claim in other words and a sentence after
  the 20th go unseen; words a style hides are read; the quotes were
  checked with pandoc's reading of GitHub Markdown, not GitHub's own;
  where 1225's table has a PRICED row and a Convertible, it runs 12 and
  3 px past its box at 320 and 360 px in DejaVu Sans (it fits in Inter);
  and from 641 to 767 px Stead 220's plan names take two lines, which
  its table needs at 641 px (at 667 px too in DejaVu Sans), and which
  elsewhere cost it 20 px of height.

- **12 Dec 2026 — Stead 220 read apartment by apartment.** An
  independent check of the day's reading against the live sites found
  Old Town Park I–III and The Leo exact, and Stead 220 wrong in a way
  that began after the 15 Nov audit, and that the 23 Nov check missed.
  The site now lists, under each floor plan, the apartments it offers,
  each with its own floor, rent and move-in day; the tracker still
  recorded one row per plan, at the plan's
  “starting from” price. On 12 Dec that was 13 rows for 26 apartments
  (b3e756a's message says 29: the check's count took in the three
  “Contact for pricing” plans, which list no apartment). A plan's row
  stood at its cheapest apartment's rent, so its other apartments were
  missing, and plan 10's row showed $3,150 available now, while 1210, the
  apartment at that rent, is free from 30 Dec, and the two free now, 2410
  and 2710, rent for $3,275 and $3,495. On 15 Nov the rents by floor were
  already published, but only from `/api/`, which is why that audit left
  them to the owner (Decision 2); the lists of apartments were in neither
  the server's copy of the pages nor `/api/`. By 23 Nov the floor-plans
  page's copy listed them (28 apartments that day), and by 12 Dec the
  plan pages' copies carried their price lists by floor, so the tracker
  can read both without `/api/`.

  What changed.

  - The reader (b3e756a). It follows the site's own scripts, read as
    text and never run. Each plan's apartments come from the data on the
    floor-plans page, each apartment's rent from its plan page's price
    list by floor, else from the plan's “starting from” price, as the
    site's own table does (apartment 701 today: the list keys its floor
    as “701”, not 7). “Now”, or a day that has come, is available now; a
    later day is that day; “Contact for availability” is listed with no
    day; an apartment the site marks “not listed” is left out, as the
    site leaves it out. A withheld price stays withheld. A plan page
    whose price list is empty or missing is not read for rents, since
    the site then fills its table from built-in placeholder figures. One
    request for the list, then one per plan with apartments to price, a
    second apart, at most 40. The reader's id is now
    `stead220-apartments`.
  - Two runs read by different readers are not compared (82f2df4).
    Otherwise the first run read the new way would have counted 23 of
    the 26 apartments as new and all 10 plan rows as gone (the three
    penthouses were recorded by number before too); among studios and
    2-beds, the alert would have announced 10 new apartments, and the
    brief 10 new and 4 removed. That
    run's `delta` now starts afresh, the alerts and the brief report no
    change for it, and the concession check is skipped; the other data
    checks still compare the two runs. (Since 863c06a, below, a later run
    that day is held to the first run read the new way, and the brief
    reports what changed since it.)
  - The price chart marks a change of reader with a dashed line and a
    note saying how the site was read before and after (c2fc6af). The
    same rule now marks 3 Aug 2026 on 1225 Old Town's and The Leo's
    charts, when each came to be read by a reader of its own: until then
    1225's rows were mostly floor plans, and The Leo's were apartments
    without their numbers.
  - The card's sparkline keeps a plan's price for the runs before a
    change of reader (0348604); `readSince` on the building's JSON names
    the first run read the way the latest was. Today's sparkline is
    unchanged for every building.
  - The Listed column marks with “≥” the days of a unit first seen on
    that run, or on the tracker's first reading of the building, since
    it may have been listed for longer (6e4bf07). The cell's title and
    the row's detail say which. Today that covered 51 rows: all 13 of
    Stead 220's, there since the tracker's first reading of it on 3 Aug;
    all of The Sinclair's and Exhibit on Superior's, first read on 12 Dec
    (they were added on 11 Dec); three of 1225 Old Town's, first seen at
    its change of reader on 3 Aug; and three of Old Town Park's (2603
    and 0622 at I, 3712 at II), there since the tracker's first reading.
    None of The Leo's. Under the rule that
    replaced it (2a9625c, 194a12a, below) it is 49: Stead 220's Unit 01
    plan and Old Town Park I's 2603 each went missing for a time and came
    back.
  - Docs. Stead 220's notes on its page, its row in the README's table,
    and a README section on a site read another way. The notes no longer
    say the page is a 1–5 day delayed copy whose rows carry the day the
    building last edited each price: neither date the site gives dates a
    change of price (a plan's `updatedAt` moves when any of its fields is
    edited, and a floor's `effectiveDate` can move while its rent stays
    the same: penthouse 2809's floor 28 was $3,410 on 15 Nov, dated 9 Jul,
    and on 12 Dec, dated 11 Dec; plan 8's floors 23, 25 and 27 were
    $2,640, $2,670 and $2,700 at both their 13 Nov and 4 Dec dates), so
    no row carries one now. What a visitor sees can still differ from
    what the tracker reads: as a page loads, the browser asks the site
    for the same figures again, from `/api/`, which robots.txt asks
    robots to keep out of, and shows those. On 15 Nov four of the
    thirteen plan prices in the server's copy differed from what a
    browser showed; whether they still can is not known.

  Checked. Typecheck, 743 unit tests, the build and 42 browser tests
  pass. The reader's tests replay the 12 Dec pages and pin all 26
  apartments, rents and move-in days against an independent reading of
  the raw pages. A rehearsal in a scratch copy of the data took the
  replayed reading as the next morning's run: no change reported, no
  alert, the brief quiet, the chart's note, the sparkline at $2,575;
  and a made-up run the day after was compared as usual (one apartment
  new, 1210 gone, 701 down to $2,550, alerted as "1 drop, 1 new"). A
  browser test opens the building's page on the day of the change and
  checks the same against a control read one way throughout, which shows
  "2 new" and "1 removed". Each change's tests were run against copies
  of its code broken on purpose: 20 breaks, each failed a test.

  Limits that stay. The tracker cannot see what a browser is shown after
  the page loads. The run of the change gives Stead 220 no alert and no
  line in the brief, even for an apartment that is really new or cheaper
  that day; the table shows it without a NEW badge, and the next run is
  compared as usual (in the brief too, since 863c06a). “≥” says only
  that a unit may have been listed before the tracker first saw it, not
  for how long. An apartment's first-seen day starts at the change
  (a penthouse's does not: each was recorded by number before); the
  plan rows before it stay in the chart's Floorplans view under their
  plans' names. Apartment 701 is recorded at its plan's starting
  price, as the site's own table shows it, while the site's price list
  keys its floor as “701”. The 3D view's map of the building's stacks
  has no stack 13, whose plan lists no apartment today; an apartment of
  it would be placed on the east face, the map's default. More than 40
  plan pages with apartments to price fail the run, as the page's form
  would then have changed. The site publishes no square footage and no
  lease lengths.

- **12 Dec 2026 — a seventh check, of Stead 220's change, and what it
  found, fixed.** Four reviewers each took one part of the change above
  (the reader; the build, the alerts and the brief; the page; the docs),
  checked it against the code, the snapshots and the site's pages as
  kept on 15 Nov, 23 Nov and 12 Dec, and looked for new faults; for each
  part a second agent tried to refute every finding. All 22 findings
  held, seven only in part. Three are medium, two in the reader and one
  on the page; one filed as high was judged medium, and five filed as
  medium were judged low. The rest are low. What they found in commit
  messages, which cannot be changed, is put right here.

  What changed.

  - The reader, when the site's data changes form (46713a9). A change
    like those between September and November was read as a good run,
    with no gap and no data check, and the next comparison would have
    sent false news to the phone: a floor written as "12", or the rent
    under another name, priced all 26 apartments at their plans'
    starting prices, 13 of them below what the site shows; apartment
    numbers under another name read the building as fully let; a status
    left out or written another way set 25 or 26 of the 26 apart; and a
    move-in day under another name, or written as a timestamp, was lost
    without a word. A floor in plain digits is now read as the site
    reads it. The run fails, before any plan page is asked for, when the
    lists name apartments but none with a readable number, when most of
    them have a status the reader does not know, or when no apartment to
    price is on a floor it can read; and it fails when every priced
    apartment, two or more, would take its plan's starting price. What
    touches only some apartments is said on the building's page.
  - What the reader asks for, and the site's own price rule (fdc61ee).
    Nothing made sure the reader never asks for `/api/`: a plan number
    such as `../api/trpc/units.list` in the page's data would have
    become a request there, and a plan page that redirected there would
    have been followed. A plan's page is now asked for only at
    `/floorplans/` and its digits (a plan numbered any other way is not
    asked for, and the building's page says so), and no redirect is
    followed: a page that redirects fails the run. The site withholds
    the price of penthouses 2801, 2804, 2806 and 2807 by number, which
    the reader knew only from the plan's card; it now applies the site's
    rule itself. An apartment the site lists under two plans was kept
    under whichever came first in the data, so a reordering could read
    as a change of rent; it is now kept under the lower-numbered plan,
    and the building's page names both.
  - The day of a change of reader (863c06a). The brief's baseline, the
    last run of an earlier day, was read the old way all that day, so a
    later run that day reported nothing for the building until the next
    day; and the data checks held it to the old reading, without the
    concession check, on the day the new reader was least proven. The
    brief now compares a later run with the first run that day read the
    new way, and the data checks hold a run to the most recent earlier
    run read the way it was, within 14 runs, so a run back on an old
    reader is held to that reader's last run.
  - A plan listed on its own, and its apartments (a1879aa). Read
    apartment by apartment, Stead 220 shows a plan with no apartment to
    offer as one row keyed by the plan's name, and its apartments by
    number, so the two never matched. A plan whose last apartment was
    let showed as NEW, and counted as new on the page, in the phone
    alert and in `brief.json`; a plan that came to list one counted as
    removed; and its "last listed with a price" passed over its
    apartments to the plan's own row from before the change, older by
    the day. A plan's row now counts as listed before, or still listed,
    when the other run lists any row of the same plan (name and bed
    count), and its last price comes from the last run that priced the
    plan or any of its apartments, the lowest of them.
  - First seen, and time missing (2a9625c, 194a12a). The page worked
    out “≥” from the building's runs: a unit in its first run, or in the
    first run of the latest stretch read one way. That missed a unit
    first seen where readers alternated, or after days in which the
    building could not be read, though either may have been listed
    before; it gave “≥” to a unit that had gone and come back (Old Town
    Park I's 2603, missing from 21 Nov to 5 Dec), whose days then
    overstated its time listed; and it counted a unit first listed
    without a price, as a withheld-price plan's apartments at Stead 220
    are, from the day it was priced. Other titles on the row still
    called the first sighting the first listing. The build now records,
    for every listing, the first run that listed it in any form; why
    that day may be early (the tracker's first reading, a reading done
    another way than the one before, or a last successful reading 4 or
    more Chicago days before, as the lead times count it); and its
    times missing from the readings, where a partial reading, or one
    done another way, never counts a unit missing. The page words it:
    “≥” only where the unit may have been listed earlier and has not
    been missing since; the cell's title and the row's detail say when
    it was first seen, why it may have been listed before, and when it
    was missing; the BACK and Σ titles say first seen, not first listed,
    and why; and the header says what “≥” means. A new browser test
    checks every one of these titles; before, none checked the
    header's, nor the BACK and Σ titles of a unit that may have been
    listed earlier.
  - Words (b8ac29c). The Leo's chart note said that before 3 Aug the
    tracker recorded floor plans; nine of that morning's ten rows are
    the Leo reader's apartments of that evening, one for one by size and
    rent, so it now says "apartments, without their numbers". The page
    and the phone alert called a Stead plan's `updatedAt` the day the
    building set its price; that date moves when any of the plan's
    fields is edited (plan 10's moved from 4 to 9 Dec at $3,150), so
    they now say the building last edited the floor plan then, and that
    the price is the plan's "starting from" figure. The reader's notes
    cited penthouse 2802 as a floor whose date moved with no change of
    rent; its rent had gone from $3,795 on 15 Nov to $3,785, dated
    11 Dec. They now cite 2809 and plan 8.
  - Docs. The README now says how the brief and the data checks treat
    the day of a change, that a plan listed on its own and its
    apartments are one listing, and what the Listed column's days and
    “≥” mean. It no longer says 1225 and The Leo were first read
    apartment by apartment on 3 Aug, and its 3D legend's strip up a face
    is for a plan that lists no apartment, not for a site that lists
    plan stacks. Decision 2 now notes that its per-floor rents no longer
    need `/api/`. Statements above were corrected in place: the 23 Nov
    check's “identical” for Stead 220, which held only for its plan
    rows, while the page already listed 28 apartments; and in the entry
    above, when the lists of apartments and the price lists by floor
    came, what The Leo's rows were before 3 Aug, which rows carry “≥”
    (51 then, where it named The Leo and left out Stead 220 and Old Town
    Park; 49 now), what “≥” says, the penthouse cited, and what the day
    of the change still lacks. Two commit messages read wrongly on their
    own: 6e4bf07's says every apartment is first seen on the day of the
    change, but 23 of the 26 are, as the three penthouses keep 3 Aug;
    and b3e756a's "13 plan pages it links to" are the 13, of the 16 it
    links to, with apartments to price.

  Checked. Typecheck, 773 unit tests, the build and 44 browser tests
  pass. The browser tests added or changed in this round have not run in
  CI, which runs them only on a pull request and the default branch.
  Each fix's tests were run against copies of its code broken on
  purpose: 86 breaks, each failed a test. The page's own wording was
  worked out against today's data for all eight buildings: 49 rows carry
  “≥”; Old Town Park I's 2603 reads “131d”, missing from the tracker's
  readings from 21 Nov and listed again on 6 Dec; Old Town Park II's
  3004 and 3611 were first seen on 2 Dec, with no price or bed count
  until 3 Dec; and 1225's 0509, 0812 and 0918 read “≥130d”, as the
  reading before them was done another way.

  Limits that stay. In the brief, when a site comes to be read another
  way after a run that day read the old way, that run's news (which its
  alert told) is not carried past the change. A unit's time missing
  counts only the readings done: days in which the building could not
  be read are not, and a gap under 4 days is taken as watched, as the
  lead times take it. Before 15 Nov the tracker did not record a unit
  listed without a price, so such a unit reads as missing then; hence
  "missing from the tracker's readings", not "off the site".

---

# Previous audit — 8 Sep 2026

> Kept for the record. Superseded by the 15 Nov 2026 audit above wherever the two disagree — in particular, the 14-month lease filter described here has been removed.

Audit of [rooneydude/chiapartment](https://github.com/rooneydude/chiapartment) (live: https://rooneydude.github.io/chiapartment/#/). Default / Pages production branch is `claude/repo-reset-4my0gv`.

**Scope:** architecture, scraper reliability, snapshot history integrity, product gaps for Jonathan (studios + 2-beds, weekday briefs, Leo / OTP / 1225 / Stead), code quality, and a prioritized backlog. No redesign. Committed `data/snapshots/*.json` were not modified.

**Verified (not assumed) against origin HEAD `1a431b6` (snapshot 2026-09-08T10:59:10Z), PR #34, Actions logs, and the live Pages JSON.**

---

## History-preservation status: SAFE (with caveats)

| Check | Result |
|---|---|
| Snapshots are append-only committed JSON | **Yes.** `refresh()` only writes a new file. Git history is the database. |
| Failed scrapes do not overwrite last-good prices | **Yes.** `status: "error"` + `units: []`. `build-data` serves the last `ok` run and flags `scrape-error`. |
| PR #34 lease-cap does **not** rewrite past snapshots | **Yes.** Filter is scrape-time only. 7 Sep still has the eight 18-month teasers; 8 Sep omits them. |
| `build-data` never writes back into `data/snapshots/` | **Yes.** Output is gitignored `web/public/data/`. |
| Retention | **All 47 snapshots kept** (2026-08-03 → 2026-09-08, ~1.7 MB). No pruning. |
| Schema tripwire | **This PR adds** `scraper/test/snapshots-history.test.ts` so tightening `SnapshotSchema` cannot silently skip historical files at compile time. |

**Do not:** delete, squash, rebase-away, or rewrite `data/snapshots/`. Do not back-apply the 14-month cap onto old 1225 rows. Do not make new unit fields required without `.optional()` / defaults — `build-data` **skips** snapshots that fail Zod parse (history would vanish from the dashboard while files still sit in git).

**Current methodology discontinuity (not data loss):** from 8 Sep, 1225 omits units whose only advertised price needs >14 months. Deltas, “gone” badges, and the `count-drop` warning compare 14 → 6 listings as if inventory vanished. Those units’ earlier prices remain in `perUnit` / old snapshots, including 18-month teasers that are **not** comparable to shoppable 12-month quotes.

---

## 1. Architecture

```
GitHub Actions "Refresh prices"  (cron 14:00 UTC daily + manual + .github/refresh-trigger push)
  └─ scraper adapters (cheerio / SightMap API / Playwright)
       └─ data/snapshots/<ISO>.json     ← committed, append-only
            └─ npm run build:data       ← compile per-building JSON (gitignored)
                 └─ Vite static app     ← HashRouter, base /chiapartment/
                      └─ GitHub Pages   (workflow deploy, not branch-from-folder)
```

No database, no server. Price “API” is the compiled static files:

- `https://rooneydude.github.io/chiapartment/data/config.json` — buildings + `health.buildings[id]` warning counts
- `https://rooneydude.github.io/chiapartment/data/buildings/<id>.json` — latest units, run-over-run `delta`, `perUnit`, `perFloorplan`, `perUnitMeta`, `runs`, `lastAttempt`, `warnings`

| Layer | Key files |
|---|---|
| Config | `buildings.json` (`focus.beds: [0, 2]`, `maxLeaseTermMonths: 14`) |
| Adapters | `sightmap` (1225), `oldtownpark` (OTP I–III), `leo`, `stead220`; unused: `generic`, `playwright-generic` |
| Pipeline | `scraper/src/run.ts`, `build-data.ts`, `alerts.ts`, `unitmap.ts`, `skyline.ts` |
| Model | `shared/src/types.ts` (`Snapshot` vs compiled `BuildingHistory`) |
| Deltas | `shared/src/delta.ts` — keyed by `unitNumber`; floorplan-only rows excluded |
| Web | `web/src/routes/{Dashboard,BuildingPage}.tsx` + 3D scene |
| Workflows | `refresh.yml` (scrape + commit + alert issues + chained deploy), `deploy.yml` (Pages) |

OTP towers share `group: old-town-park` but **not** a scrape cache: `adapterOptions.towerPath` differs, so each tower is fetched separately (correct).

---

## 2. Reliability

### PR #34 (merged 8 Sep 10:53Z) — verified

- Leo: parse Jonah `#jd-fp-data-script-app` JSON first; detect Imunify360; 3 Chromium attempts; `domcontentloaded` + tracker abort (no `networkidle`).
- Refresh: retry failed buildings after 8s.
- 1225: skip over-cap units when the leasing matrix has no ≤14-month price.
- UI: `lastAttempt`, scrape-failed banner vs last-good copy; Stead sparkline falls back to floorplan mins.

### Post-merge refresh (Actions `34218249186`, snapshot `2026-09-08T10-59-10Z`)

| Building | Result | Notes |
|---|---|---|
| The Leo | **4 listings, health 0** | Recovered. Plain-HTTP path succeeded from GH Actions this run (~0.8s). |
| 1225 Old Town | 6 listings, **health 1** | 8 units skipped (18-month teasers, no in-cap matrix). `count-drop` 14→6. **Not a scrape failure** (`lastAttempt.status: ok`). |
| OTP I / II / III | 18 / 21 / 27 ok | OTP II 22→21 (one unit actually gone). |
| Stead 220 | 15 ok | 3 real unit numbers (PH); rest floorplan/stack. |

### Leo error history (9 / 47 runs)

Same message family since 3 Aug: `no floorplan cards parsed` or Playwright `page.content` mid-navigation. Last failure 7 Sep. Imunify360 on GitHub IPs remains the residual risk; PR #34 mitigates, does not eliminate. Follow-up if it flakes again: self-hosted runner or allowlist — **not** rewriting snapshots.

### Other reliability notes

- **HTTP:** 3 retries, 30s timeout, backoff on 429/5xx (`http.ts`). Playwright-generic still uses `networkidle` (unused by current buildings).
- **Schedule:** `0 14 * * *` (every day, not weekdays). GitHub cron is often late: many “morning” runs landed 16:30–18:40 UTC (11:30–13:40 CDT), some at 23:xx. Not a data-loss issue; it **is** a problem for a 8am weekday brief.
- **Workflow always greens** if any buildings scrape: a Leo miss still commits + deploys stale Leo. After PR #34 the dashboard says so; before, only `⚠ data`.
- **Double deploy:** snapshot push triggers `deploy.yml` *and* `refresh.yml` calls it via `workflow_call`. `concurrency: pages` cancels in-progress. Wasteful, not harmful.
- **Partial snapshot:** `2026-08-18T15:16:51Z` contains **only 1225** (capture trigger). Other buildings simply have no point that run (`missing=1`). Uneven calendar, not corruption.
- **Aug 7→10 gap (~72h):** before daily cron (`b81ba2f`). No gap >36h since daily started.

---

## 3. Data integrity

### Snapshot format

```text
{ schemaVersion: 1, timestamp, buildings: [{ buildingId, status, error?, source, units[] }] }
```

Unit rows: `unitNumber | null`, `floorplanName`, `beds`, `baths`, `sqft`, `price`, optional `priceMax` / `leaseTermMonths` / `specials` / `url`, `availableDate`. Older rows without `leaseTermMonths` still parse (field is optional) — 5,479 listings across four key-shapes; none fail current Zod.

### Per-unit history

Compiled only from **ok** runs. Identity = `unitNumber`.

| Building | Unit-level series | Floorplan-only |
|---|---|---|
| 1225 | Yes (SightMap numbers) | Early noise only |
| OTP I–III | Yes | No |
| Leo | Yes (after first real adapter) | First snapshot had some plan-level rows |
| Stead 220 | Sparse (PH `2802`-style only) | **Dominant** — alerts/deltas ignore these |

`perUnitMeta.firstSeen` / `firstPrice` never overwrite. Unit maps (`data/unitmaps/`) merge, never replace.

### Deltas

`build-data` diffs consecutive **ok** runs (Leo 8 Sep delta is vs 6 Sep, skipping the 7 Sep error). `alerts.ts` diffs consecutive **snapshot files**; if yesterday was `error`, that building is skipped and a recovery-day drop can be missed.

Floorplan-only listings never appear in new/removed/price-change. Stead price moves are largely invisible to alerts and the “biggest recent drop” tile.

### Lease-term handling

Only 1225 exposes terms. Cap is 14 months, applied **at scrape**:

1. Advertised term ≤14 → keep advertised price.
2. Term >14 + matrix has ≤14 price → quote cheapest in-cap (often *higher* than the teaser).
3. Term >14 + no in-cap price → **omit the unit** (PR #34). Previously the teaser was kept.

8 Sep skip list (still present, with 18-month prices, in the 7 Sep snapshot): `#0523,0812,0817,0917` studios, `#1503` 2BR, plus 1BR/3BR teasers. Dashboard “gone” = those eight. Focus inventory on 1225 is now **two studios, zero 2-beds**.

`count-drop` cannot tell “lease-cap omit” from “partial scrape.” Health badge is `⚠ data`, not `⚠ scrape failed` (correct after PR #34), but the tooltip still says “possible partial scrape.”

### `focus.beds`

UI, cheapest tiles, alerts, and dashboard badges filter to studios + 2BR. 1BRs are scraped and stored (good — history stays complete) but omitted from briefs/alerts.

---

## 4. Product gaps (Jonathan)

**What works today**

- Six buildings, real prices, 3D + table + charts.
- Focus beds [0, 2]; 2BR tile shows `/person split`.
- Last-good vs last-attempt after a failed scrape (PR #34).
- GitHub issues on focus-bed drops / new listings / scrape errors → phone via GitHub mobile Watch.
- Compiled JSON is enough raw material for a weekday brief (full `runs` + `perUnit` back to 3 Aug).

**Gaps**

1. **No weekday brief.** Alerts are per-refresh GitHub issues (20+ left OPEN). They mix drops with scrape errors, never close, and are run-over-run (a same-day extra refresh makes “since yesterday” wrong). Cron is daily including weekends and often late.
2. **1225 look-through-teaser vs shoppable.** Cheapest-studio tile is now honest ($2,390 @ 12mo, unit 0624) but the building looks half-empty and “5 gone” in focus. Historical charts still mix teaser mins into floorplan series.
3. **Stead is a stack catalog**, not a unit tracker. No drop alerts, weak 3D unit pick. Fine if Jonathan only needs a starting-at price; not fine for “did 2204 drop.”
4. **Leo studio coverage is thin** (often zero studios on market; current four listings are 1BR+2BR). When Leo fails, a whole building disappears from the morning picture unless you notice the banner.
5. **OTP is the healthiest feed** (stable counts, real unit numbers, ranges, dates) — should be the backbone of any brief.
6. **README data-status table was stale** (claimed `playwright-generic` for Leo/1225, “no unit numbers” on Leo). Corrected in this PR. Stack maps are still mostly quadrant guesses except 1225 SightMap sidecar.

---

## 5. Code quality, CI, branches, docs

| Topic | Finding |
|---|---|
| Tests | Solid fixture + unit coverage (`vitest`: adapters, lease-cap, build-data warnings, alerts, parse, geo). **No test workflow existed** — PRs could merge with a red suite; Pages-only CI. This PR adds `.github/workflows/test.yml`. |
| Typecheck | `npm run typecheck` across workspaces; not run in old CI. |
| Default branch | `claude/repo-reset-4my0gv` — agent leftover. `deploy.yml` hardcodes it + `main`. Renaming without updating workflow **stops Pages**. |
| Pages API `source.branch` | Still `claude/chicago-apartment-3d-models-xs68so` (pre-reset SQLite app, last commit 31 Jul). Live site is **workflow** deploy, so this is dormant — but flipping Pages back to “branch” would publish the **wrong repo**. Delete or archive that branch only after confirming workflow-only Pages. |
| Docs | README told adapters to “delete sample snapshots” — **history hazard**. Removed in this PR. |
| Issues | Price-alert issues accumulate forever (no `price-alert` label close, no digest). |
| Branch protection | Could not read (token 403); assume unprotected default + Actions `contents: write` can push snapshots directly. |

---

## 6. Backlog

Effort: **S** = small PR, **M** = a few files / careful data semantics, **L** = product work. History risk: **none** / **low** (optional new fields only) / **high** (touches snapshots).

### P0 — do soon; none need snapshot rewrites

| ID | Item | Effort | History risk | PR now? |
|---|---|---|---|---|
| P0.1 | Run tests + typecheck on every PR (and optionally on push) | S | none | **Yes — this PR** |
| P0.2 | Forbid deleting/rewriting snapshots in README + schema parse test over all committed files | S | none | **Yes — this PR** |
| P0.3 | Treat 1225 `count-drop` as explained: record scrape-time `omitted[]` (term, advertised price) as an **optional** snapshot field; don’t fire `count-drop` when omit accounts for the delta. **Do not rewrite 7 Sep.** | M | low (additive) | Not this pass — wait until the badge is confusing Jonathan |
| P0.4 | Coordinated default-branch rename to `main`: update `deploy.yml`, repo default, Pages; do **not** delete snapshot history | S ops | none if fast-forward only | Separate ops PR; don’t rush |

### P1 — product / reliability

| ID | Item | Effort | History risk | PR now? |
|---|---|---|---|---|
| P1.1 | Weekday brief: weekday cron (`0 13 * * 1-5`) + one markdown issue (or discussion) that diffs **calendar yesterday vs today** on `focus.beds`, then close or skip stale alerts. Read compiled history; don’t mutate snapshots. | M | none | No |
| P1.2 | Alerts: diff last two **ok** runs per building (match `build-data`), include Stead floorplan identity (`floorplanName`+beds) as a second key | S | none | No |
| P1.3 | Snapshot metadata: `buildingsFilter`, adapter versions — optional fields so partial runs are obvious | S | low | No |
| P1.4 | If Leo fails again from GH IPs: self-hosted runner / allowlist. Keep writing `status: error`. | ops | none | Only if it flakes post-#34 |
| P1.5 | Chart / sparkline: keep historical units that are not currently listed (or a “include off-market” toggle) so 1225 teasers remain visible as history, labeled by term | M | none (compile/UI only) | No |
| P1.6 | Auto-close or collapse old `Price alert` issues; add label | S | none | No |

### P2 — polish

| ID | Item | Effort | History risk |
|---|---|---|---|
| P2.1 | Deduplicate refresh→deploy double workflow | S | none |
| P2.2 | Align `playwright-generic` wait with `domcontentloaded` (unused today) | S | none |
| P2.3 | Real stack facings beyond guesses; Stead per-unit if RentCafe ever SSR’s them | M | none |
| P2.4 | Archive `claude/chicago-apartment-3d-models-xs68so` after Pages source is confirmed workflow-only | ops | none |
| P2.5 | Don’t `git add scraper/fixtures` on scheduled runs (capture-only) | S | none (fixtures ≠ prices) |
| P2.6 | `health` as `{ warnings, scrapeStatus }` so a count-drop isn’t the same badge shape as a WAF miss | S | none |

---

## What this PR changes (history-safe)

- Adds this audit.
- Adds CI tests so schema/adapter regressions fail the PR, not silent Pages.
- Adds a parse-all-snapshots test (compile-time skip detector).
- Corrects README adapters + **never delete snapshots**.

No snapshot files touched. No adapter behavior change. No backfill of 1225 teasers.
