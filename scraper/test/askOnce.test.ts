import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { parse } from "yaml";
import { BuildingSnapshotSchema, type NotAskedWhy } from "../../shared/src/types";
import { adapters } from "../src/adapters/index";
import type { Adapter } from "../src/adapters/types";
import { askAgainWords, asksOnce, askState, FAILED_ASKS_BEFORE_STOP, MIN_HOURS_BETWEEN_ASKS, stopState, type AskRecord } from "../src/askOnce";

const ROOT = join(import.meta.dirname, "..", "..");

/** The reader these records are asked about. */
const US = "rentable";

/** A run of a day of December 2026: at 8:20 in the morning in Chicago (14:20 UTC), or at the UTC time given. */
const at = (day: number, utc = "14:20:00"): string => `2026-12-${String(day).padStart(2, "0")}T${utc}Z`;
/** The same instant, as the clock of the run that decides whether to ask. */
const clock = (day: number, utc = "14:20:00"): Date => new Date(at(day, utc));

/** What a run can record of a building, as far as these rules go. */
const read = (when: string, adapter = US): AskRecord => ({ timestamp: when, status: "ok", adapter });
const refused = (when: string, adapter = US): AskRecord => ({ timestamp: when, status: "error", blocked: true, adapter });
/** Failed for an ordinary reason: a timeout, a 503, a page that changed. */
const failed = (when: string, adapter = US): AskRecord => ({ timestamp: when, status: "error", adapter });
/** A run that did not ask: why, and the run that settles it, where one does. */
const notAsked = (when: string, why: NotAskedWhy, since?: string, adapter = US): AskRecord => ({
  timestamp: when,
  status: "error",
  notAsked: { why, ...(since === undefined ? {} : { since }) },
  adapter,
});

describe("stopState and askState: the whole table, a building's records from the newest back", () => {
  it("never asked: ask", () => {
    expect(stopState([], US)).toBeNull();
    expect(askState([], US, clock(27))).toEqual({ ask: true });
  });

  it("ok yesterday: ask", () => {
    const records = [read(at(26)), read(at(25))];
    expect(stopState(records, US)).toBeNull();
    expect(askState(records, US, clock(27))).toEqual({ ask: true });
  });

  it("ok today: asked-today", () => {
    const records = [read(at(27)), read(at(26))];
    expect(stopState(records, US)).toBeNull();
    // Under three hours later; and at 9:30 that evening in Chicago, well past the six hours and another day by UTC.
    expect(askState(records, US, clock(27, "17:00:00"))).toEqual({ ask: false, why: "asked-today", since: at(27) });
    expect(askState(records, US, clock(28, "03:30:00"))).toEqual({ ask: false, why: "asked-today", since: at(27) });
    // The next morning it asks again.
    expect(askState(records, US, clock(28))).toEqual({ ask: true });
  });

  it("error today: asked-today", () => {
    // Whatever came of it, it was the day's one ask: a reading that failed is not made again that day.
    const records = [failed(at(27)), read(at(26))];
    expect(stopState(records, US)).toBeNull();
    expect(askState(records, US, clock(27, "17:00:00"))).toEqual({ ask: false, why: "asked-today", since: at(27) });
    expect(askState(records, US, clock(28, "03:30:00"))).toEqual({ ask: false, why: "asked-today", since: at(27) });
    expect(askState(records, US, clock(28))).toEqual({ ask: true });
  });

  it("asked at 23:57 and now 00:10 the next day: asked-today (the six hours)", () => {
    // 23:57 on 26 Dec in Chicago is 05:57 UTC on the 27th; 00:10 on the 27th there is 06:10 UTC.
    const records = [read(at(27, "05:57:00")), read(at(25))];
    expect(askState(records, US, clock(27, "06:10:00"))).toEqual({ ask: false, why: "asked-today", since: at(27, "05:57:00") });
    // Another calendar day, and still not: to the second before the six hours are over, and no longer.
    expect(askState(records, US, clock(27, "11:56:59"))).toEqual({ ask: false, why: "asked-today", since: at(27, "05:57:00") });
    expect(askState(records, US, clock(27, "11:57:00"))).toEqual({ ask: true });
    // A reading that failed at 23:57 holds the next day's back as long.
    expect(askState([failed(at(27, "05:57:00"))], US, clock(27, "06:10:00"))).toEqual({ ask: false, why: "asked-today", since: at(27, "05:57:00") });
  });

  it("refused yesterday: refused", () => {
    const records = [refused(at(26)), read(at(25))];
    expect(stopState(records, US)).toEqual({ why: "refused", since: at(26) });
    expect(askState(records, US, clock(27))).toEqual({ ask: false, why: "refused", since: at(26) });
    // Refused on its very first reading, the same.
    expect(askState([refused(at(26))], US, clock(27))).toEqual({ ask: false, why: "refused", since: at(26) });
  });

  it("refused, then eight not-asked days: still refused, the same since", () => {
    // Refused on the 19th; each run from the 20th to the 27th recorded that it did not ask, and since when.
    const eight = [27, 26, 25, 24, 23, 22, 21, 20].map((day) => notAsked(at(day), "refused", at(19)));
    const records = [...eight, refused(at(19)), read(at(18))];
    expect(stopState(records, US)).toEqual({ why: "refused", since: at(19) });
    expect(askState(records, US, clock(28))).toEqual({ ask: false, why: "refused", since: at(19) });
    // Each day's record carries the stop forward: with the refusal's own file lost, or any other one, it stands, the same.
    for (let lost = 0; lost < records.length; lost++) {
      const rest = records.filter((_, i) => i !== lost);
      expect(stopState(rest, US), `without the record of ${records[lost]!.timestamp}`).toEqual({ why: "refused", since: at(19) });
    }
    // A record that does not name the run that settled it is dated by itself: no older one is looked for.
    expect(stopState([notAsked(at(27), "refused"), notAsked(at(26), "refused", at(19)), refused(at(19))], US)).toEqual({ why: "refused", since: at(27) });
  });

  it("refused, then a named re-ask that failed ordinarily: still refused", () => {
    // Refused on the 19th, not asked on the 20th and 21st, asked again by a person on the 22nd: a timeout.
    const records = [failed(at(22)), notAsked(at(21), "refused", at(19)), notAsked(at(20), "refused", at(19)), refused(at(19)), read(at(18))];
    expect(stopState(records, US)).toEqual({ why: "refused", since: at(19) });
    expect(askState(records, US, clock(23))).toEqual({ ask: false, why: "refused", since: at(19) });
    // Later on the day of that ask too, the refusal is the reason given, not the day's ask.
    expect(askState(records, US, clock(22, "20:00:00"))).toEqual({ ask: false, why: "refused", since: at(19) });
    // Asked again the day after the refusal, with no run in between to carry it forward: the same.
    expect(stopState([failed(at(20)), refused(at(19)), read(at(18))], US)).toEqual({ why: "refused", since: at(19) });
    // It goes on standing through the runs that then do not ask, and through a second failed ask.
    const later = [notAsked(at(25), "refused", at(19)), failed(at(24)), notAsked(at(23), "refused", at(19)), ...records];
    expect(askState(later, US, clock(26))).toEqual({ ask: false, why: "refused", since: at(19) });
    // Five failed asks by a person after a refusal: refused it stays, since the refusal, and is not taken for "failing".
    const five = [failed(at(24)), failed(at(23)), failed(at(22)), failed(at(21)), failed(at(20)), refused(at(19)), read(at(18))];
    expect(stopState(five, US)).toEqual({ why: "refused", since: at(19) });
    // Asked again and refused again: it stands since the later refusal.
    expect(stopState([notAsked(at(23), "refused", at(22)), refused(at(22)), notAsked(at(21), "refused", at(19)), refused(at(19))], US)).toEqual({
      why: "refused",
      since: at(22),
    });
  });

  it("refused, then a named re-ask that read: ask (the next day)", () => {
    const records = [read(at(22)), notAsked(at(21), "refused", at(19)), notAsked(at(20), "refused", at(19)), refused(at(19)), read(at(18))];
    expect(stopState(records, US)).toBeNull();
    expect(askState(records, US, clock(23))).toEqual({ ask: true });
    // Later on the day of that reading nothing more is asked: the day's one ask has been made.
    expect(askState(records, US, clock(22, "20:00:00"))).toEqual({ ask: false, why: "asked-today", since: at(22) });
    // The refusal is behind a good run for good: failures after it are counted afresh.
    expect(stopState([failed(at(24)), failed(at(23)), ...records], US)).toBeNull();
    expect(askState([failed(at(24)), failed(at(23)), ...records], US, clock(25))).toEqual({ ask: true });
  });

  it("four failures in a row: ask", () => {
    const records = [failed(at(26)), failed(at(25)), failed(at(24)), failed(at(23)), read(at(22))];
    expect(stopState(records, US)).toBeNull();
    expect(askState(records, US, clock(27))).toEqual({ ask: true });
    // Four with nothing read before them, the same.
    expect(askState(records.slice(0, 4), US, clock(27))).toEqual({ ask: true });
  });

  it("five failures in a row: failing, since the fifth", () => {
    const records = [failed(at(27)), failed(at(26)), failed(at(25)), failed(at(24)), failed(at(23)), read(at(22))];
    expect(stopState(records, US)).toEqual({ why: "failing", since: at(27) });
    expect(askState(records, US, clock(28))).toEqual({ ask: false, why: "failing", since: at(27) });
    // The first five readings there ever were, the same: nothing need have been read before.
    expect(stopState(records.slice(0, 5), US)).toEqual({ why: "failing", since: at(27) });
    // Asked again by a person on the two days after, and failed: seven in a row, and stopped since the fifth of them.
    expect(stopState([failed(at(29)), failed(at(28)), ...records], US)).toEqual({ why: "failing", since: at(27) });
    expect(askState([failed(at(29)), failed(at(28)), ...records], US, clock(30))).toEqual({ ask: false, why: "failing", since: at(27) });
  });

  it("five failures, then not-asked days, then a failed re-ask: failing, the same since", () => {
    const five = [failed(at(23)), failed(at(22)), failed(at(21)), failed(at(20)), failed(at(19)), read(at(18))];
    const records = [failed(at(27)), notAsked(at(26), "failing", at(23)), notAsked(at(25), "failing", at(23)), notAsked(at(24), "failing", at(23)), ...five];
    expect(stopState(records, US)).toEqual({ why: "failing", since: at(23) });
    expect(askState(records, US, clock(28))).toEqual({ ask: false, why: "failing", since: at(23) });
    // And through the days that then do not ask again.
    expect(askState([notAsked(at(28), "failing", at(23)), ...records], US, clock(29))).toEqual({ ask: false, why: "failing", since: at(23) });
    // With any one record lost, the stop stands, the same.
    for (let lost = 0; lost < records.length; lost++) {
      const rest = records.filter((_, i) => i !== lost);
      expect(stopState(rest, US), `without the record of ${records[lost]!.timestamp}`).toEqual({ why: "failing", since: at(23) });
    }
    // A re-ask that is refused outright is the newer word: refused, since that run.
    expect(stopState([refused(at(27)), ...records.slice(1)], US)).toEqual({ why: "refused", since: at(27) });
    // Only a reading that succeeds lifts it.
    expect(stopState([read(at(27)), ...records.slice(1)], US)).toBeNull();
    expect(askState([read(at(27)), ...records.slice(1)], US, clock(28))).toEqual({ ask: true });
  });

  it("an ok in the middle resets the count", () => {
    const records = [failed(at(29)), failed(at(28)), failed(at(27)), read(at(26)), failed(at(25)), failed(at(24)), failed(at(23)), failed(at(22))];
    expect(stopState(records, US)).toBeNull();
    expect(askState(records, US, clock(30))).toEqual({ ask: true });
    // Seven failures in eight days, and never five in a row. Without the good run they are seven in a row.
    const withoutIt = records.filter((r) => r.status !== "ok");
    expect(stopState(withoutIt, US)).toEqual({ why: "failing", since: at(27) });
  });

  it("records by another adapter end the walk", () => {
    // What another reader of the same building was told does not bind this one.
    expect(stopState([refused(at(26), "generic")], US)).toBeNull();
    expect(askState([refused(at(26), "generic")], US, clock(27))).toEqual({ ask: true });
    // Nor is what this reader was told before the other reader's time looked for.
    expect(stopState([read(at(26), "generic"), refused(at(25))], US)).toBeNull();
    expect(stopState([failed(at(26), "generic"), notAsked(at(25), "refused", at(24)), refused(at(24))], US)).toBeNull();
    expect(stopState([notAsked(at(26), "refused", at(24), "generic"), refused(at(24))], US)).toBeNull();
    expect(askState([notAsked(at(26), "refused", at(24), "generic"), refused(at(24))], US, clock(27))).toEqual({ ask: true });
    // Failures are this reader's own to count: its two, not the other's four before them.
    const mixed = [failed(at(27)), failed(at(26)), failed(at(25), "generic"), failed(at(24), "generic"), failed(at(23), "generic"), failed(at(22), "generic")];
    expect(stopState(mixed, US)).toBeNull();
    expect(askState(mixed, US, clock(28))).toEqual({ ask: true });
    // Five of its own since the other reader's last record do stop it.
    const five = [failed(at(27)), failed(at(26)), failed(at(25)), failed(at(24)), failed(at(23)), read(at(22), "generic")];
    expect(stopState(five, US)).toEqual({ why: "failing", since: at(27) });
    // Another reader's ask today is not this reader's ask.
    expect(askState([read(at(27), "generic")], US, clock(27, "17:00:00"))).toEqual({ ask: true });
    // The same records, asked about the reader that wrote them.
    expect(stopState([refused(at(26), "generic")], "generic")).toEqual({ why: "refused", since: at(26) });
    expect(askState([read(at(27), "generic")], "generic", clock(27, "17:00:00"))).toEqual({ ask: false, why: "asked-today", since: at(27) });
  });

  it("asked-today and history-unreadable records are passed over", () => {
    // A second and a third run on the day of a reading each recorded that it did not ask. The day's ask is the reading.
    const day = [notAsked(at(28, "03:00:00"), "asked-today", at(27)), notAsked(at(27, "17:00:00"), "asked-today", at(27)), read(at(27))];
    expect(stopState(day, US)).toBeNull();
    expect(askState(day, US, clock(28, "04:00:00"))).toEqual({ ask: false, why: "asked-today", since: at(27) });
    // Five hours after the last of them, in the small hours of the next day in Chicago: it asks. A run that did not
    // ask is no ask to count six hours from.
    expect(askState(day, US, clock(28, "08:00:00"))).toEqual({ ask: true });
    // They are not answers: a refusal behind them stands, since its own run.
    const behind = [notAsked(at(28), "history-unreadable"), notAsked(at(27, "17:00:00"), "asked-today", at(27)), refused(at(27))];
    expect(stopState(behind, US)).toEqual({ why: "refused", since: at(27) });
    expect(askState(behind, US, clock(29))).toEqual({ ask: false, why: "refused", since: at(27) });
    // They are not failures: four failed readings and any number of runs that did not ask are not five.
    const four = [
      notAsked(at(27), "history-unreadable"),
      failed(at(26)),
      notAsked(at(25, "17:00:00"), "asked-today", at(25)),
      failed(at(25)),
      failed(at(24)),
      notAsked(at(23, "17:00:00"), "asked-today", at(23)),
      failed(at(23)),
      read(at(22)),
    ];
    expect(stopState(four, US)).toBeNull();
    expect(askState(four, US, clock(28))).toEqual({ ask: true });
    // Nor do they break a run of failures: a fifth failed reading makes five in a row, with such runs between them.
    expect(stopState([failed(at(27, "20:30:00")), ...four], US)).toEqual({ why: "failing", since: at(27, "20:30:00") });
    // They are not asks: with nothing else on record, the reader has never asked.
    expect(askState([notAsked(at(27), "history-unreadable"), notAsked(at(26), "history-unreadable")], US, clock(27, "17:00:00"))).toEqual({ ask: true });
  });

  it("a clock that ran backwards: not asked", () => {
    // The newest ask on record is dated a day after the clock of the run that decides.
    const records = [read(at(28)), read(at(26))];
    expect(askState(records, US, clock(27))).toEqual({ ask: false, why: "asked-today", since: at(28) });
    // By a second, or by months: no day and no six hours are counted from a time that has not come.
    expect(askState([read(at(27, "14:20:01"))], US, clock(27, "14:20:00"))).toEqual({ ask: false, why: "asked-today", since: at(27, "14:20:01") });
    expect(askState([failed("2027-06-01T14:20:00Z")], US, clock(27))).toEqual({ ask: false, why: "asked-today", since: "2027-06-01T14:20:00Z" });
    // A stop is read off the records alone, whatever the clock says.
    expect(askState([refused(at(28))], US, clock(27))).toEqual({ ask: false, why: "refused", since: at(28) });
  });

  it("a run on recorded pages is passed over, whatever came of it: it asked no source", () => {
    /** The record such a run writes: marked, whatever it read. */
    const offline = (record: AskRecord): AskRecord => ({ ...record, offline: true });
    // Refused on the 24th, not asked on the 25th, and on the 26th a run on recorded pages that read: the refusal stands.
    const behind = [offline(read(at(26))), notAsked(at(25), "refused", at(24)), refused(at(24))];
    expect(stopState(behind, US)).toEqual({ why: "refused", since: at(24) });
    expect(askState(behind, US, clock(27))).toEqual({ ask: false, why: "refused", since: at(24) });
    expect(stopState([offline(read(at(26))), refused(at(25))], US)).toEqual({ why: "refused", since: at(25) });
    // The same after five readings that failed: only a reading of the source lifts a stop.
    const five = [failed(at(27)), failed(at(26)), failed(at(25)), failed(at(24)), failed(at(23))];
    expect(stopState([offline(read(at(28))), ...five], US)).toEqual({ why: "failing", since: at(27) });
    expect(stopState([read(at(28)), ...five], US)).toBeNull();
    // It is not the day's reading: with nothing else on record the reader has never asked, and yesterday's reading is the newest.
    expect(askState([offline(read(at(27)))], US, clock(27, "17:00:00"))).toEqual({ ask: true });
    expect(askState([offline(read(at(27))), read(at(26))], US, clock(27, "17:00:00"))).toEqual({ ask: true });
    // And it hides none: this morning's reading behind it is the day's.
    expect(askState([offline(read(at(27, "16:00:00"))), read(at(27))], US, clock(27, "17:00:00"))).toEqual({ ask: false, why: "asked-today", since: at(27) });
    // It is no reading that failed: five of them are not five, and one among four that failed does not make five.
    const fiveOffline = [27, 26, 25, 24, 23].map((day) => offline(failed(at(day))));
    expect(stopState(fiveOffline, US)).toBeNull();
    expect(askState(fiveOffline, US, clock(28))).toEqual({ ask: true });
    expect(stopState([failed(at(28)), offline(failed(at(27))), failed(at(26)), failed(at(25)), failed(at(24)), read(at(23))], US)).toBeNull();
    // Nor does it break a run of failures, read or not: five failed readings with such runs between them are five.
    expect(stopState([failed(at(29)), offline(read(at(28))), failed(at(27)), failed(at(26)), offline(failed(at(25, "20:00:00"))), failed(at(25)), failed(at(24))], US)).toEqual({
      why: "failing",
      since: at(29),
    });
    // It is no refusal: what recorded pages say of a refusal is not the source's word.
    expect(stopState([offline(refused(at(27))), read(at(26))], US)).toBeNull();
    expect(askState([offline(refused(at(27))), read(at(26))], US, clock(28))).toEqual({ ask: true });
    // Whichever reader it ran: under another reader's name it does not end the walk short of this reader's refusal.
    expect(stopState([offline(read(at(27), "generic")), refused(at(26))], US)).toEqual({ why: "refused", since: at(26) });
    expect(stopState([read(at(27), "generic"), refused(at(26))], US)).toBeNull();
    // Only a record that says so is passed over: one that says it was not such a run (none is written so) is a reading.
    expect(stopState([{ ...read(at(27)), offline: false }, refused(at(26))], US)).toBeNull();
    expect(askState([{ ...read(at(27)), offline: false }], US, clock(27, "17:00:00"))).toEqual({ ask: false, why: "asked-today", since: at(27) });
  });

  it("a reading is counted from the instant it was over, where its record gives it: not from the time its run started", () => {
    // A run that started at 23:59 on the 27th in Chicago (05:59 UTC on the 28th) and reached the source at 00:02.
    const late: AskRecord = { ...read(at(28, "05:59:00")), askedAt: at(28, "06:02:00") };
    const held = { ask: false, why: "asked-today", since: at(28, "05:59:00"), at: at(28, "06:02:00") };
    // Six in the morning of the 28th there: by the run's own time another day, and six hours and a minute on. By the
    // reading, the same day and two minutes short of six hours.
    expect(askState([late], US, clock(28, "12:00:00"))).toEqual(held);
    expect(askState([read(at(28, "05:59:00"))], US, clock(28, "12:00:00"))).toEqual({ ask: true });
    // At 8:17 that morning, and at half past eleven that night: the 28th has had its reading.
    expect(askState([late], US, clock(28, "14:17:00"))).toEqual(held);
    expect(askState([late], US, clock(29, "05:30:00"))).toEqual(held);
    // The morning after: asked.
    expect(askState([late], US, clock(29))).toEqual({ ask: true });
    // The six hours are counted from it too, to the second: asked at 22:09:30 by a run that started at 21:59:30.
    const evening: AskRecord = { ...failed(at(28, "03:59:30")), askedAt: at(28, "04:09:30") };
    expect(askState([evening], US, clock(28, "10:00:00"))).toEqual({ ask: false, why: "asked-today", since: at(28, "03:59:30"), at: at(28, "04:09:30") });
    expect(askState([evening], US, clock(28, "10:09:29"))).toMatchObject({ ask: false, why: "asked-today" });
    expect(askState([evening], US, clock(28, "10:09:30"))).toEqual({ ask: true });
    // A stop is dated by its run, whatever instant the record gives: the run is what a later record names.
    expect(stopState([{ ...refused(at(28, "05:59:00")), askedAt: at(28, "06:02:00") }], US)).toEqual({ why: "refused", since: at(28, "05:59:00") });
    const five = [27, 26, 25, 24, 23].map((day) => ({ ...failed(at(day)), askedAt: at(day, "14:25:00") }));
    expect(stopState(five, US)).toEqual({ why: "failing", since: at(27) });
    // An instant that cannot be read is no proof that the day's reading has not been made.
    for (const askedAt of ["", "at noon", "2026-12-28T06:02:00", "2026-12-28", 1798437720000 as unknown as string]) {
      expect(askState([{ ...read(at(26)), askedAt }], US, clock(29)), JSON.stringify(askedAt)).toEqual({ ask: false, why: "history-unreadable" });
    }
    // An instant ahead of the clock does not open the door, as a run's time ahead of it does not.
    expect(askState([{ ...read(at(26)), askedAt: at(30) }], US, clock(28))).toEqual({ ask: false, why: "asked-today", since: at(26), at: at(30) });
  });
});

describe("askState: what one day's asking is", () => {
  it("counts days on Chicago's calendar, not on the one the runs are stamped by", () => {
    // 9 in the evening of the 26th in Chicago is 03:00 UTC on the 27th; 9 the next morning there is 15:00 UTC, the same day by UTC.
    expect(askState([read(at(27, "03:00:00"))], US, clock(27, "15:00:00"))).toEqual({ ask: true });
    // 8:20 in the morning of the 27th in Chicago, and 11:30 that night there, which is the 28th by UTC.
    expect(askState([read(at(27))], US, clock(28, "05:30:00"))).toEqual({ ask: false, why: "asked-today", since: at(27) });
    // Half an hour later it is the 28th in Chicago too, and more than six hours on.
    expect(askState([read(at(27))], US, clock(28, "06:00:00"))).toEqual({ ask: true });
  });

  it("holds through the day the clocks are set back, which has 25 hours", () => {
    // 1 Nov 2026 in Chicago: asked at half past midnight (05:30 UTC). At 23:30 that night (05:30 UTC on the 2nd), 24 hours on, it is still that day.
    const records = [read("2026-11-01T05:30:00Z")];
    expect(askState(records, US, new Date("2026-11-02T05:30:00Z"))).toEqual({ ask: false, why: "asked-today", since: "2026-11-01T05:30:00Z" });
    expect(askState(records, US, new Date("2026-11-02T06:00:00Z"))).toEqual({ ask: true });
  });

  it("is six hours, and five failed readings in a row, as the notes on the building and the run's own words say them", () => {
    expect(MIN_HOURS_BETWEEN_ASKS).toBe(6);
    expect(FAILED_ASKS_BEFORE_STOP).toBe(5);
  });

  it("does not ask where the time of the newest ask cannot be read as an instant", () => {
    // No time at all, words, a file's name, a day that is none, a day without a time, a time without its zone.
    for (const timestamp of ["", "yesterday", "2026-12-26T14-20-00Z", "2026-13-45T14:20:00Z", "2026-12-26", "2026-12-26T14:20:00", "20261226"]) {
      expect(askState([read(timestamp)], US, clock(28)), JSON.stringify(timestamp)).toEqual({ ask: false, why: "history-unreadable" });
      expect(askState([failed(timestamp), read(at(20))], US, clock(28)), JSON.stringify(timestamp)).toEqual({ ask: false, why: "history-unreadable" });
    }
    // What a file can hold in place of a time, whatever the types say.
    for (const timestamp of [undefined, null, 1798381200000, {}]) {
      expect(askState([read(timestamp as unknown as string)], US, clock(28)), JSON.stringify(timestamp)).toEqual({ ask: false, why: "history-unreadable" });
    }
    // Nor where the clock of the run itself is no time.
    expect(askState([read(at(26))], US, new Date(Number.NaN))).toEqual({ ask: false, why: "history-unreadable" });
    // A time written with its fraction of a second, or with its distance from UTC, is read.
    expect(askState([read("2026-12-27T14:20:00.123Z")], US, clock(27, "17:00:00"))).toEqual({ ask: false, why: "asked-today", since: "2026-12-27T14:20:00.123Z" });
    expect(askState([read("2026-12-27T08:20:00-06:00")], US, clock(27, "17:00:00"))).toEqual({ ask: false, why: "asked-today", since: "2026-12-27T08:20:00-06:00" });
    expect(askState([read("2026-12-26T08:20:00-06:00")], US, clock(27))).toEqual({ ask: true });
    // Only the newest ask's time is read: an older record's is not looked at.
    expect(askState([read(at(26)), read("yesterday")], US, clock(27))).toEqual({ ask: true });
  });
});

describe("stopState and askState: what they take for a record", () => {
  it("takes a record that names no reader for the asking reader's own", () => {
    const unnamed = ({ adapter: _, ...rest }: AskRecord): AskRecord => rest;
    expect(stopState([unnamed(refused(at(26)))], US)).toEqual({ why: "refused", since: at(26) });
    expect(stopState([unnamed(notAsked(at(27), "refused", at(26)))], US)).toEqual({ why: "refused", since: at(26) });
    // It does not end the walk short of a refusal, as another reader's record would.
    expect(stopState([unnamed(failed(at(27))), refused(at(26))], US)).toEqual({ why: "refused", since: at(26) });
    expect(stopState([failed(at(27), "generic"), refused(at(26))], US)).toBeNull();
    // It is an ask like any other, and a failure like any other.
    expect(askState([unnamed(read(at(27)))], US, clock(27, "17:00:00"))).toEqual({ ask: false, why: "asked-today", since: at(27) });
    const five = [failed(at(27)), unnamed(failed(at(26))), failed(at(25)), unnamed(failed(at(24))), failed(at(23))];
    expect(stopState(five, US)).toEqual({ why: "failing", since: at(27) });
  });

  it("takes a run for refused only when it says so, and a run that did not ask only when it says why", () => {
    // `blocked: false` is a failure like any other.
    expect(stopState([{ ...failed(at(27)), blocked: false }, read(at(26))], US)).toBeNull();
    // A good run ends the walk whatever else its record says.
    expect(stopState([{ ...read(at(27)), blocked: true }, refused(at(26))], US)).toBeNull();
    // A record that says both that it did not ask and that it was refused (none is written so) did not ask: what it
    // says of the stop is what counts, and its own date is not that of a refusal.
    expect(stopState([{ ...notAsked(at(28), "asked-today", at(27)), blocked: true }, read(at(27))], US)).toBeNull();
    expect(stopState([{ ...notAsked(at(28), "refused", at(26)), blocked: true }, read(at(27))], US)).toEqual({ why: "refused", since: at(26) });
  });

  it("takes the records as snapshots have them, read through the schema", () => {
    const listing = "https://www.rentable.co/chicago-il/1250-lasalle";
    const record = (timestamp: string, entry: Record<string, unknown>): AskRecord => {
      const b = BuildingSnapshotSchema.parse({ buildingId: "1250-lasalle", units: [], ...entry });
      return { timestamp, status: b.status, blocked: b.blocked, notAsked: b.notAsked, adapter: b.source.adapter };
    };
    const source = (requests: number): Record<string, unknown> => ({ adapter: US, fetchedUrl: listing, requests });
    const records = [
      record(at(30), { status: "error", notAsked: { why: "refused", since: at(27) }, error: "nothing was requested in this run", source: source(0) }),
      record(at(29), { status: "error", error: "HTTP 503", source: source(1) }),
      record(at(28), { status: "error", notAsked: { why: "refused", since: at(27) }, error: "nothing was requested in this run", source: source(0) }),
      record(at(27), { status: "error", blocked: true, error: "HTTP 403", source: source(2) }),
      record(at(26, "20:00:00"), { status: "error", notAsked: { why: "asked-today", since: at(26) }, error: "nothing was requested in this run", source: source(0) }),
      record(at(26), { status: "ok", source: source(2), alsoListed: [] }),
    ];
    expect(stopState(records, US)).toEqual({ why: "refused", since: at(27) });
    expect(askState(records, US, clock(31))).toEqual({ ask: false, why: "refused", since: at(27) });
    expect(stopState(records.slice(4), US)).toBeNull();
    expect(askState(records.slice(4), US, clock(26, "23:00:00"))).toEqual({ ask: false, why: "asked-today", since: at(26) });
    expect(askState(records.slice(4), US, clock(27))).toEqual({ ask: true });
    // A record as build-data and the alert hand it over: a snapshot's entry, whole, with the snapshot's time.
    const whole = { ...BuildingSnapshotSchema.parse({ buildingId: "1250-lasalle", units: [], status: "error", blocked: true, source: source(2) }), timestamp: at(27), adapter: US };
    expect(stopState([whole], US)).toEqual({ why: "refused", since: at(27) });
    // Handed over whole, an entry brings what it says of its reading with it: a run on recorded pages is passed over,
    // and a reading is counted from the instant its record gives.
    const rehearsed = { ...BuildingSnapshotSchema.parse({ buildingId: "1250-lasalle", units: [], status: "ok", offline: true, source: source(2) }), timestamp: at(28), adapter: US };
    expect(stopState([rehearsed, whole], US)).toEqual({ why: "refused", since: at(27) });
    const late = { ...BuildingSnapshotSchema.parse({ buildingId: "1250-lasalle", units: [], status: "ok", askedAt: at(28, "06:02:00"), source: source(2) }), timestamp: at(28, "05:59:00"), adapter: US };
    expect(askState([late], US, clock(28, "14:17:00"))).toEqual({ ask: false, why: "asked-today", since: at(28, "05:59:00"), at: at(28, "06:02:00") });
  });
});

describe("stopState and askState: one pass, and no record asked for past the one that settles the answer", () => {
  /**
   * Records handed over one at a time, as a reader of snapshot files hands
   * them: which were asked for, and whether the reader was let go. After the
   * last one it ends, or fails the way a file that cannot be read does.
   */
  const oneByOne = (records: AskRecord[], then: "ends" | "fails" = "ends"): { records: Generator<AskRecord>; seen: string[]; done: () => boolean } => {
    const seen: string[] = [];
    let done = false;
    function* newestFirst(): Generator<AskRecord> {
      try {
        for (const record of records) {
          seen.push(record.timestamp);
          yield record;
        }
        if (then === "fails") throw new Error("the next snapshot cannot be read");
      } finally {
        done = true;
      }
    }
    return { records: newestFirst(), seen, done: () => done };
  };

  it("stops at the record that settles whether the reader has stopped, and lets the records go", () => {
    const cases: [string, AskRecord[], number, ReturnType<typeof stopState>][] = [
      ["a run that did not ask because of a stop", [notAsked(at(30), "refused", at(27)), notAsked(at(29), "refused", at(27)), refused(at(27))], 1, { why: "refused", since: at(27) }],
      ["a refusal behind a failed ask", [failed(at(29)), notAsked(at(28), "asked-today", at(27)), refused(at(27)), read(at(26)), refused(at(25))], 3, { why: "refused", since: at(27) }],
      ["a good run", [failed(at(30)), read(at(29)), refused(at(27))], 2, null],
      ["another reader's record", [refused(at(30), "generic"), refused(at(27))], 1, null],
      ["a good run behind five failures", [failed(at(30)), failed(at(29)), failed(at(28)), failed(at(27)), failed(at(26)), read(at(25)), refused(at(24))], 6, { why: "failing", since: at(30) }],
    ];
    for (const [what, records, asked, stop] of cases) {
      // Past the record that settles it the reader would fail: it is never asked that far.
      const lazy = oneByOne(records, "fails");
      expect(stopState(lazy.records, US), what).toEqual(stop);
      expect(lazy.seen, what).toEqual(records.slice(0, asked).map((r) => r.timestamp));
      expect(lazy.done(), what).toBe(true);
    }
  });

  it("reads to the oldest record only where nothing settles it sooner: five failures are not the answer while one before them may be a refusal", () => {
    const records = [failed(at(30)), failed(at(29)), failed(at(28)), failed(at(27)), failed(at(26)), failed(at(25))];
    const lazy = oneByOne(records);
    expect(stopState(lazy.records, US)).toEqual({ why: "failing", since: at(29) });
    expect(lazy.seen).toEqual(records.map((r) => r.timestamp));
    expect(lazy.done()).toBe(true);
    const behind = oneByOne([...records, refused(at(24)), read(at(23))], "fails");
    expect(stopState(behind.records, US)).toEqual({ why: "refused", since: at(24) });
    expect(behind.seen).toHaveLength(7);
  });

  it("decides whether to ask in the same single pass", () => {
    const cases: [string, AskRecord[], Date, number, ReturnType<typeof askState>][] = [
      ["read today", [read(at(27)), refused(at(26))], clock(27, "17:00:00"), 1, { ask: false, why: "asked-today", since: at(27) }],
      ["read yesterday", [notAsked(at(26, "17:00:00"), "asked-today", at(26)), read(at(26)), refused(at(25))], clock(27), 2, { ask: true }],
      ["stopped", [notAsked(at(27), "failing", at(20)), failed(at(20))], clock(28), 1, { ask: false, why: "failing", since: at(20) }],
      // A failed reading today is the day's ask, and still not the answer: a refusal behind it would be the reason to give.
      ["failed today, read before", [failed(at(27)), failed(at(26)), read(at(25)), refused(at(24))], clock(27, "17:00:00"), 3, { ask: false, why: "asked-today", since: at(27) }],
      ["failed today, refused before", [failed(at(27)), notAsked(at(26), "refused", at(25)), refused(at(25))], clock(27, "17:00:00"), 2, { ask: false, why: "refused", since: at(25) }],
    ];
    for (const [what, records, now, asked, answer] of cases) {
      const lazy = oneByOne(records, "fails");
      expect(askState(lazy.records, US, now), what).toEqual(answer);
      expect(lazy.seen, what).toEqual(records.slice(0, asked).map((r) => r.timestamp));
      expect(lazy.done(), what).toBe(true);
    }
    // Each record is asked for once: what is handed over can be read a single time, and is.
    const once = oneByOne([failed(at(27)), failed(at(26)), failed(at(25)), failed(at(24)), read(at(23))]);
    expect(askState(once.records, US, clock(28))).toEqual({ ask: true });
    expect(once.seen).toEqual([at(27), at(26), at(25), at(24), at(23)]);
  });

  it("lets a failure to hand over the next record out to its caller, and only where the answer was not reached before it", () => {
    // Four failed readings, and then a file that cannot be read: whether a fifth failure or a refusal lies behind it is not known.
    const unknown = [failed(at(27)), failed(at(26)), failed(at(25)), failed(at(24))];
    expect(() => stopState(oneByOne(unknown, "fails").records, US)).toThrow("the next snapshot cannot be read");
    expect(() => askState(oneByOne(unknown, "fails").records, US, clock(28))).toThrow("the next snapshot cannot be read");
    expect(() => askState(oneByOne([], "fails").records, US, clock(28))).toThrow("the next snapshot cannot be read");
    // Behind a good run, or a record of a stop, it is never come to.
    expect(askState(oneByOne([read(at(27))], "fails").records, US, clock(28))).toEqual({ ask: true });
    expect(askState(oneByOne([notAsked(at(27), "refused", at(20))], "fails").records, US, clock(28))).toEqual({ ask: false, why: "refused", since: at(20) });
  });
});

describe("a reader's life, run by run: what the rules add up to", () => {
  /** A run of numbers that looks random and is the same every time (mulberry32). */
  const numbers = (seed: number): (() => number) => {
    let a = seed >>> 0;
    return () => {
      a = (a + 0x6d2b79f5) >>> 0;
      let t = a;
      t = Math.imul(t ^ (t >>> 15), t | 1);
      t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
      return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
  };
  /** The Chicago calendar day of an instant, worked out apart from the code under test. */
  const chicagoDay = (ms: number): string => new Date(ms).toLocaleDateString("en-CA", { timeZone: "America/Chicago" });
  const stamp = (ms: number): string => new Date(ms).toISOString().replace(/\.\d{3}Z$/, "Z");
  const HOUR = 3_600_000;

  it("never lets a run that was not told to ask do so twice in a day or after a stop, whatever went before, and says why each time", () => {
    for (const seed of [1, 2, 3, 4, 5, 6]) {
      const next = numbers(seed);
      // The records, newest first, as each run leaves them; and beside them the plain facts, kept without the rules.
      const history: AskRecord[] = [];
      let lastAsk: number | null = null;
      let stop: { why: "refused" | "failing"; since: string } | null = null;
      let failuresSinceRead: string[] = [];
      let asks = 0;
      let unasked = 0;
      // From late October 2026, so that the day the clocks are set back (1 Nov) is among them.
      let now = Date.parse("2026-10-25T12:00:00Z");
      for (let run = 0; run < 1500; run++) {
        // Minutes to hours after the run before, or most of a day or two.
        now += Math.round((next() < 0.5 ? 0.1 + next() * 8 : 8 + next() * 32) * HOUR);
        const timestamp = stamp(now);
        const where = `seed ${seed}, run ${run} at ${timestamp}`;
        const named = next() < 0.08;
        const answer = askState(history, US, new Date(now));
        expect(stopState(history, US), where).toEqual(stop);

        // What the rules must say, from the plain facts.
        const sameDayOrTooSoon = lastAsk !== null && (chicagoDay(lastAsk) === chicagoDay(now) || now - lastAsk < 6 * HOUR);
        const expected = stop
          ? { ask: false, why: stop.why, since: stop.since }
          : sameDayOrTooSoon
            ? { ask: false, why: "asked-today", since: stamp(lastAsk!) }
            : { ask: true };
        expect(answer, where).toEqual(expected);

        if (!named && !answer.ask) {
          unasked++;
          history.unshift({ timestamp, status: "error", notAsked: { why: answer.why, ...(answer.since === undefined ? {} : { since: answer.since }) }, adapter: US });
          continue;
        }
        // Asked: by the rules, or by a person who named the building, whatever the rules say.
        asks++;
        lastAsk = now;
        const outcome = next();
        if (outcome < 0.45) {
          history.unshift(read(timestamp));
          stop = null;
          failuresSinceRead = [];
        } else if (outcome < 0.95) {
          history.unshift(failed(timestamp));
          failuresSinceRead.push(timestamp);
          if (!stop && failuresSinceRead.length >= 5) stop = { why: "failing", since: failuresSinceRead[4]! };
        } else {
          history.unshift(refused(timestamp));
          stop = { why: "refused", since: timestamp };
        }
      }
      // The run of numbers did go through every state: asked, not asked, stopped both ways.
      expect(asks, `seed ${seed}`).toBeGreaterThan(200);
      expect(unasked, `seed ${seed}`).toBeGreaterThan(200);
      expect(new Set(history.flatMap((r) => (r.notAsked ? [r.notAsked.why] : []))), `seed ${seed}`).toEqual(new Set(["refused", "failing", "asked-today"]));
    }
  });
});

describe("asksOnce: which adapters ask once", () => {
  const added: string[] = [];
  const register = (key: string, adapter: Adapter): void => {
    adapters[key] = adapter;
    added.push(key);
  };
  afterEach(() => {
    for (const key of added.splice(0)) delete adapters[key];
  });

  it("is an adapter registered as one that asks once, and no other", () => {
    register("test-asks-once", { id: "test-asks-once", asksOnce: true, scrape: async () => [] });
    register("test-asks-as-ever", { id: "test-asks-as-ever", scrape: async () => [] });
    expect(asksOnce("test-asks-once")).toBe(true);
    expect(asksOnce("test-asks-as-ever")).toBe(false);
  });

  it("is none of the readers of the buildings' own sites: they are asked as before, a refusal included", () => {
    for (const key of ["generic", "playwright-generic", "oldtownpark", "stead220", "sightmap", "leo"]) {
      expect(adapters[key], key).toBeDefined();
      expect(asksOnce(key), key).toBe(false);
    }
  });

  it("says no, and does not throw, for a name that is no adapter's", () => {
    for (const key of ["", "no-such-adapter", "Rentable ", "__proto__", "constructor", "toString", "hasOwnProperty"]) {
      expect(asksOnce(key), JSON.stringify(key)).toBe(false);
    }
    // One taken out of the registry again is no adapter either.
    register("test-here-and-gone", { id: "test-here-and-gone", asksOnce: true, scrape: async () => [] });
    delete adapters["test-here-and-gone"];
    expect(asksOnce("test-here-and-gone")).toBe(false);
  });
});

describe("askAgainWords: how a person asks again", () => {
  it("is one wording, with the building named", () => {
    expect(askAgainWords("1250-lasalle")).toBe("start the “Refresh prices” run by hand with this building named (buildings: 1250-lasalle)");
    expect(askAgainWords("the-leo")).toBe("start the “Refresh prices” run by hand with this building named (buildings: the-leo)");
    // It goes after a few words of the sentence it is in.
    expect(`To ask again, ${askAgainWords("1250-lasalle")}.`).toBe(
      "To ask again, start the “Refresh prices” run by hand with this building named (buildings: 1250-lasalle).",
    );
  });

  it("names the run and its box as the workflow has them", () => {
    const workflow = parse(readFileSync(join(ROOT, ".github", "workflows", "refresh.yml"), "utf8")) as {
      name: string;
      on: { workflow_dispatch: { inputs: Record<string, unknown> } };
    };
    // The run a person starts by hand, by the name GitHub lists it under, and the box of its form the building's id goes in.
    expect(askAgainWords("1250-lasalle")).toContain(`“${workflow.name}”`);
    expect(Object.keys(workflow.on.workflow_dispatch.inputs)).toContain("buildings");
    expect(askAgainWords("1250-lasalle")).toContain("(buildings: 1250-lasalle)");
  });
});
