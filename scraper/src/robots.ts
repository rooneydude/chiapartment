/**
 * A site's robots.txt, read as RFC 9309 has it: the file in which a site
 * tells programs what they may read. For a reader that asks for the file
 * before it asks for a page, so that a page the site asks programs to keep
 * out of is not requested.
 */

interface Rule {
  allow: boolean;
  /** The path pattern, written as the path it is compared with is (sameWriting). */
  pattern: string;
}

/**
 * One writing for the two sides of a comparison (RFC 9309, section 2.2.2):
 * a character outside ASCII as the percent-escapes of its UTF-8 bytes; the
 * escape of a letter, a digit, "-", ".", "_" or "~" as that character; any
 * other escape with its digits in capitals. "%2F" stays apart from "/".
 */
function sameWriting(text: string): string {
  return text
    .replace(/[^\u0000-\u007f]+/g, (run) =>
      Array.from(new TextEncoder().encode(run), (byte) => `%${byte.toString(16).toUpperCase()}`).join(""),
    )
    .replace(/%[0-9a-f]{2}/gi, (escape) => {
      const char = String.fromCharCode(Number.parseInt(escape.slice(1), 16));
      return /[A-Za-z0-9._~-]/.test(char) ? char : escape.toUpperCase();
    });
}

/**
 * Does the pattern match the path? It is held to the start of the path;
 * "*" stands for any run of characters, none included, and a "$" at its end
 * for the end of the path (anywhere else "$" is itself). Without the "$" it
 * need only match how the path begins.
 *
 * Worked through piece by piece and not as a regular expression: the file
 * is the site's to write, and a pattern of many "*" must not be able to
 * hold a run for minutes.
 */
function matches(pattern: string, path: string): boolean {
  const toEnd = pattern.endsWith("$");
  const pieces = (toEnd ? pattern.slice(0, -1) : pattern).split("*");
  const first = pieces[0] ?? "";
  if (!path.startsWith(first)) return false;
  if (pieces.length === 1) return !toEnd || path.length === first.length;
  // Each piece between two "*" is taken where it first comes after the one
  // before it, which leaves the most of the path for the pieces after it.
  let at = first.length;
  for (const piece of pieces.slice(1, -1)) {
    const found = path.indexOf(piece, at);
    if (found < 0) return false;
    at = found + piece.length;
  }
  const last = pieces[pieces.length - 1] ?? "";
  return toEnd ? path.length - last.length >= at && path.endsWith(last) : path.indexOf(last, at) >= 0;
}

/**
 * The product name a User-agent line gives: its leading letters, "-" and
 * "_", in lower case. What follows them (a version, a comment in brackets)
 * is not part of the name.
 */
const namedIn = (value: string): string => (/^[A-Za-z_-]*/.exec(value)?.[0] ?? "").toLowerCase();

/**
 * May a program that calls itself `productToken` read `path`, by this
 * robots.txt? `path` is the path of the address with its query string, as it
 * is requested ("/chicago-il/1250-lasalle").
 *
 * The file is groups: one or more User-agent lines, then the Allow and
 * Disallow lines for the programs they name. The groups that name this
 * program (in any case) are the ones used, all of them together; where none
 * does, the groups for "*"; where there are none of those either, nothing is
 * asked of it and everything is allowed. Of the patterns that match the
 * path the longest decides, and of an Allow and a Disallow as long as each
 * other the Allow. A path no pattern matches is allowed, and an empty
 * pattern ("Disallow:") matches nothing. Comments ("#") and lines that are
 * not these three (Sitemap, Crawl-delay) are passed over, and such a line
 * between two User-agent lines does not part them. In a path a capital is
 * not its small letter. The file itself, /robots.txt, may always be read.
 *
 * Only the text is judged. A page answered in the file's place (a check for
 * humans, an error page) holds no rule and so allows everything: whether an
 * answer is the file at all is for the caller to settle before it asks here.
 */
export function robotsAllows(robotsTxt: string, productToken: string, path: string): boolean {
  const us = namedIn(productToken.trim());
  const target = sameWriting(path.startsWith("/") ? path : `/${path}`);
  if (target === "/robots.txt") return true;

  const ours: Rule[] = [];
  const everyones: Rule[] = [];
  /** Some group names this program: its rules are the ones used, though it has none. */
  let named = false;
  /** Whom the group being read is for. */
  let forUs = false;
  let forAll = false;
  /** The line before this one (of the three kinds read) was a User-agent line. */
  let naming = false;

  for (const raw of robotsTxt.replace(/^\uFEFF/, "").split(/\r\n|\r|\n/)) {
    const text = raw.split("#", 1)[0] ?? "";
    const colon = text.indexOf(":");
    if (colon < 0) continue;
    const key = text.slice(0, colon).trim().toLowerCase();
    const value = text.slice(colon + 1).trim();
    if (key === "user-agent") {
      // After a rule, a User-agent line starts a new group; after another
      // User-agent line, it names one more program the same group is for.
      if (!naming) {
        forUs = false;
        forAll = false;
      }
      naming = true;
      if (value === "*") forAll = true;
      else if (us !== "" && namedIn(value) === us) {
        forUs = true;
        named = true;
      }
    } else if (key === "allow" || key === "disallow") {
      naming = false;
      if (value === "") continue;
      const rule: Rule = { allow: key === "allow", pattern: sameWriting(value) };
      if (forUs) ours.push(rule);
      if (forAll) everyones.push(rule);
    }
  }

  let decides: Rule | null = null;
  for (const rule of named ? ours : everyones) {
    if (!matches(rule.pattern, target)) continue;
    if (
      decides === null ||
      rule.pattern.length > decides.pattern.length ||
      (rule.pattern.length === decides.pattern.length && rule.allow)
    ) {
      decides = rule;
    }
  }
  return decides === null || decides.allow;
}
