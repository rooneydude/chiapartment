/**
 * Moves the clock of the tracker's own program (scraper/src/cli.ts) to the
 * instant in REHEARSAL_CLOCK, from where it runs on as clocks do. For the
 * rehearsal that runs the workflow's commands (refresh-rehearsal.test.ts):
 * those run in processes of their own, which a test's stand-in for the
 * clock does not reach. This file is loaded into them before anything else
 * (NODE_OPTIONS=--require), and moves the clock only in the process whose
 * program is cli.ts: npm and tsx, which start it, keep the machine's.
 *
 * Only what the program reads the time with is moved: `new Date()` and
 * `Date.now()`. A date made from a text or a number is what it always was.
 */
const to = process.env.REHEARSAL_CLOCK;
if (to !== undefined && /[\\/]scraper[\\/]src[\\/]cli\.ts$/.test(process.argv[1] ?? "")) {
  const RealDate = Date;
  const ahead = RealDate.parse(to) - RealDate.now();
  // Said, not passed over: a rehearsal that asked for another clock must not run on the machine's.
  if (Number.isNaN(ahead)) throw new Error(`REHEARSAL_CLOCK is not an instant: ${to}`);
  const MovedDate = function Date(...given) {
    if (new.target === undefined) return new RealDate(RealDate.now() + ahead).toString();
    return Reflect.construct(RealDate, given.length === 0 ? [RealDate.now() + ahead] : given, new.target);
  };
  Object.setPrototypeOf(MovedDate, RealDate);
  MovedDate.prototype = RealDate.prototype;
  MovedDate.now = () => RealDate.now() + ahead;
  globalThis.Date = MovedDate;
}
