/**
 * Reading a leasing site's small print for the one claim the dashboard
 * repeats from it: that each rent it lists is the lowest possible for the
 * apartment (publishes.rentIsLowest). The words are matched, not
 * understood, so a reading keeps the sentence it rests on, and a warning
 * built on it quotes that sentence for a person to judge.
 */

/** HTML entities small print uses, by name (others become a space, so a stray ";" never ends a sentence). */
const NAMED_ENTITIES: Record<string, string> = {
  nbsp: " ",
  ensp: " ",
  emsp: " ",
  thinsp: " ",
  hairsp: " ",
  zwsp: " ",
  zwnj: "",
  zwj: "",
  shy: "",
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  lsquo: "'",
  rsquo: "'",
  sbquo: "'",
  prime: "'",
  ldquo: '"',
  rdquo: '"',
  bdquo: '"',
  laquo: '"',
  raquo: '"',
  ndash: "-",
  mdash: "-",
  minus: "-",
  hyphen: "-",
  dash: "-",
  hellip: "...",
  period: ".",
  comma: ",",
  colon: ":",
  semi: ";",
  excl: "!",
  quest: "?",
  dollar: "$",
  percnt: "%",
  ast: "*",
  lpar: "(",
  rpar: ")",
};

function decodeEntity(name: string): string {
  if (name.startsWith("#")) {
    const code = /^#x/i.test(name) ? Number.parseInt(name.slice(2), 16) : Number.parseInt(name.slice(1), 10);
    const valid = Number.isInteger(code) && code > 0 && code <= 0x10ffff && (code < 0xd800 || code > 0xdfff);
    return valid ? String.fromCodePoint(code) : " ";
  }
  return NAMED_ENTITIES[name.toLowerCase()] ?? " ";
}

/**
 * Small print as plain words: tags out, a Markdown link reduced to its text,
 * every HTML entity decoded (named or numeric), soft hyphens and zero-width
 * joiners dropped, every kind of dash a hyphen and every kind of apostrophe
 * or quotation mark a plain one, Markdown marks out, and every run of space
 * (a line break, a no-break or zero-width space) one space.
 */
export function plainWords(text: string): string {
  return text
    .replace(/<[^>]*>/g, " ")
    .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/&(#\d{1,7}|#x[0-9a-f]{1,6}|[a-z][a-z0-9]{1,31});/gi, (_match, name: string) => decodeEntity(name))
    .replace(/[\u00ad\u200c\u200d\u2060\ufeff]/g, "")
    .replace(/\u200b/g, " ")
    .replace(/[\u2010-\u2015\u2212\ufe58\ufe63\uff0d]/g, "-")
    .replace(/[\u2018\u2019\u201a\u201b\u02bc\u2032\u00b4]/g, "'")
    .replace(/(?<=\p{L})`(?=\p{L})/gu, "'")
    .replace(/[\u201c\u201d\u201e\u201f\u00ab\u00bb\u2033]/g, '"')
    .replace(/[*_#`~>]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/** A word whose full stop does not end the sentence ("Apt. No. 1205", "approx. $1,500", "e.g. a 12 mo. lease"). */
const ABBREVIATION =
  /(?:^|[\s(])(?:approx|incl|excl|est|apt|apts|bldg|ste|fl|no|nos|st|ave|blvd|rd|dr|sq|ft|mo|mos|yr|yrs|wk|wks|min|max|vs|etc|dept|tel|ph|jr|sr|mr|mrs|ms|e\.g|i\.e|u\.s)\.$/i;

/**
 * Plain words split into sentences: each ends at ".", "!", "?" or ";"
 * followed by a space, but not at an abbreviation's full stop ("approx.
 * $1,500", "Apt. No. 1205"), and, but for ";", not before a word in lower
 * case or a figure, after an abbreviation not listed ("Dec. 31", "Nov. and
 * Dec. may vary").
 */
export function sentencesOf(words: string): string[] {
  const out: string[] = [];
  let start = 0;
  for (const m of words.matchAll(/([.!?;])["')\]]*\s+/g)) {
    const at = m.index;
    const cut = at + m[0].length;
    if (m[1] !== ";") {
      if (/^[\p{Ll}\d]/u.test(words.slice(cut))) continue;
      if (m[1] === "." && ABBREVIATION.test(words.slice(Math.max(0, at - 10), at + 1))) continue;
    }
    out.push(words.slice(start, cut).trim());
    start = cut;
  }
  out.push(words.slice(start).trim());
  return out.filter((s) => s.length > 0);
}

/** The claim's words: "lowest possible", "least possible" or "minimum possible" (spaced, hyphenated or run together), or "lowest rent possible". */
const CLAIM = /\b(?:(?:lowest|least|minimum)[\s-]*possible|lowest[\s-]+(?:rents?|prices?|rates?)[\s-]+possible)\b/gi;
/** Said before the claim, in its clause: the rent it is said of. */
const RENT_BEFORE = /\b(?:rents?|prices?|pricing|rates?|rental (?:prices?|rates?|amounts?))\b/i;
/** Said right after the claim: the rent it qualifies ("the lowest possible monthly rent", "the lowest possible rental price"). */
const RENT_AFTER =
  /^[\s"'(]*(?:(?:monthly|base|rental|net|effective|total|gross|starting|current|advertised|listed|quoted)[\s"']+)*(?:rents?|rental|prices?|pricing|costs?|payments?)\b/i;
/**
 * What may follow a claim said of its subject ("is the lowest possible for
 * the apartment", "…possible only for a 12-month lease", "…possible.",
 * "…possible rates"). Any other word is taken for the thing the claim
 * qualifies (a level, a fee, a deposit).
 */
const SAID_OF_SUBJECT =
  /^[\s"')\]]*(?:$|[^\p{L}\s]|(?:for|to|in|on|at|with|without|per|of|from|when|if|and|or|but|nor|than|as|by|under|over|during|until|unless|upon|after|before|across|throughout|within|among|including|excluding|regardless|that|which|only|just|even|also|too|ever|always|rates?|available|offered|shown|listed|quoted|here|today|now|currently|based|depending|subject)\b)/iu;
/** Where a sentence's subject changes: the rent said before such a break is not what the claim after it is said of. */
const CLAUSE_BREAK = /:|,\s*(?:and|but|so|or|while|whereas|although|though|yet|plus)\b/gi;
/** A claim with nothing before it in its clause but these words is said of what came before ("…varies by date. It is the lowest possible."). */
const HEADLESS =
  /^(?:\s*\b(?:it|this|that|these|they|which|is|are|was|were|be|being|been|reflects?|represents?|shows?|the|a|an|its|their|always|also|currently|here|shown|listed|quoted)\b)*\s*$/i;
/**
 * A word that denies what follows it. "not" before "including", "shown" or
 * the like modifies a noun ("fees not included") and denies nothing; "no"
 * denies here only as "no longer" ("No. 1205", "no fees"); a denied
 * guarantee is DENIED_GUARANTEE's.
 */
const DENIAL =
  /\b(?:not(?!\s+(?:includ\w*|inclusive|counting|shown|listed|applicable|refundable)\b)|never|neither|nor|cannot|no(?=\s+longer\b))\b|n't\b/gi;
/**
 * A word that denies what follows it, after the claim: there "not shown"
 * and "not listed" deny it ("The lowest possible rent is not shown").
 */
const DENIAL_AFTER = /\b(?:not(?!\s+(?:includ\w*|inclusive|counting)\b)|never|neither|nor|cannot|no(?=\s+longer\b))\b|n't\b/gi;
/**
 * A plain denial reaches the claim only across none of these: a new
 * clause. Not "or": a denial reaches across it ("is not final or the
 * lowest possible").
 */
const SCOPE_BREAK = /\b(?:and|but|so|while|whereas|although|though|yet|plus|which|because|since)\b|[;:]/i;
/** Words for a guarantee, a promise or a warranty. */
const GUARANTEE = String.raw`(?:guarantee[ds]?|guaranty|promise[ds]?|warrant(?:s|ed|y|ies)?|assure[ds]?|assurances?|certif(?:y|ies|ied)|representations?)`;
/**
 * A guarantee denied: a denial, then up to three words that start no new
 * clause, then the guarantee ("cannot guarantee", "is not always
 * guaranteed", "can't promise", "no guarantee", "no express or implied
 * warranty", "nor pricing is guaranteed").
 */
const DENIED_GUARANTEE = new RegExp(
  String.raw`(?:\b(?:not|never|neither|nor|cannot|no)\b|n't\b)(?:\s+(?!(?:and|but|so|while|whereas|although|though|yet|plus|which|because|since|that)\b)[\p{L}'-]+){0,3}?\s+${GUARANTEE}\b`,
  "giu",
);
/**
 * A denied guarantee reaches the claim across the list of what it does not
 * guarantee ("We cannot guarantee availability or that the rent shown is
 * the lowest possible", "No representation or warranty is made that…"),
 * and stops only where a new clause starts: a comma and a conjunction not
 * followed by "that", or "but", "while" and the like.
 */
const GUARANTEE_SCOPE_BREAK = /,\s*(?:and|or|so|plus)\b(?!\s+that\b)|\b(?:but|while|whereas|although|though|yet|because|since|however)\b|[;:]/i;
/** How many words a plain denial may stand from the claim ("isn't always going to be the lowest possible"). */
const DENIAL_REACH_WORDS = 5;

const wordCount = (text: string): number => (text.match(/[\p{L}\d][\p{L}\d'.$,-]*/gu) ?? []).length;

/** Whether a denial in `lead` (the sentence before the claim) reaches the claim. */
function denied(lead: string): boolean {
  for (const m of lead.matchAll(DENIED_GUARANTEE)) {
    if (!GUARANTEE_SCOPE_BREAK.test(lead.slice(m.index + m[0].length))) return true;
  }
  for (const m of lead.matchAll(DENIAL)) {
    const between = lead.slice(m.index + m[0].length);
    if (SCOPE_BREAK.test(between)) continue;
    // A denial before the claim's subject ("Parking not available, rent shown is…") is about something else.
    if (RENT_BEFORE.test(between)) continue;
    if (wordCount(between) <= DENIAL_REACH_WORDS) return true;
  }
  return false;
}

/**
 * Whether the words after a claim that leads its clause deny it: "The
 * lowest possible rent is not guaranteed", "…may not be available". A
 * denial counts there before any comma or new clause ("The lowest possible
 * rent is shown, not the average" says it).
 */
function deniedAfter(rest: string): boolean {
  for (const m of rest.matchAll(DENIAL_AFTER)) {
    const upTo = rest.slice(0, m.index);
    return !/,/.test(upTo) && !SCOPE_BREAK.test(upTo) && wordCount(upTo) <= DENIAL_REACH_WORDS;
  }
  return false;
}

/** Whether one sentence of plain words says it of a rent; `before` is the sentence before it, for a claim said of what came before. */
function says(sentence: string, before: string): boolean {
  for (const m of sentence.matchAll(CLAIM)) {
    const lead = sentence.slice(0, m.index);
    const after = sentence.slice(m.index + m[0].length);
    const ownRent = /[\s-](?:rents?|prices?)[\s-]/i.test(m[0]);
    // The rent the claim qualifies, where one follows it: "…possible monthly rent".
    const rentNoun = ownRent ? "" : after.match(RENT_AFTER)?.[0];
    const rentAfter = rentNoun !== undefined;
    if (!rentAfter && !SAID_OF_SUBJECT.test(after)) continue; // "the lowest possible level", "…possible deposit"
    if (denied(lead)) continue;
    const breaks = [...lead.matchAll(CLAUSE_BREAK)];
    const last = breaks[breaks.length - 1];
    const clause = last ? lead.slice(last.index + last[0].length) : lead;
    const previous = last ? lead.slice(0, last.index) : before;
    const rentBefore = RENT_BEFORE.test(clause);
    // "The lowest possible rent is not guaranteed": the claim leads its clause and what follows denies it.
    if (rentAfter && !rentBefore && deniedAfter(after.slice(rentNoun.length))) continue;
    if (rentAfter || rentBefore || (HEADLESS.test(clause) && RENT_BEFORE.test(previous))) return true;
  }
  return false;
}

/** What a site's small print says of its rents. */
export interface RentIsLowestReading {
  /** A sentence of it calls the rent it lists the lowest possible for the apartment. */
  says: boolean;
  /**
   * The sentence the reading rests on, as plain words: the first that says
   * it, or where none does, the first with the claim's words in it (a
   * denial, say). Absent where no sentence has them.
   */
  sentence?: string;
}

/** The longest sentence a reading keeps, in characters. */
const SENTENCE_KEPT_CHARS = 240;
const kept = (sentence: string): string =>
  sentence.length <= SENTENCE_KEPT_CHARS ? sentence : `${sentence.slice(0, SENTENCE_KEPT_CHARS - 1).trimEnd()}…`;

/**
 * Whether small print calls the rent it lists the lowest possible for the
 * apartment, as The Sinclair's does: "Base Rent shown is the lowest possible
 * rental price for the selected apartment home ... Monthly cost varies based
 * on Move-In Date and Lease Term."
 *
 * A sentence says it where it has "lowest possible" (or "least" or
 * "minimum possible", or "lowest rent possible"), said
 *   - of a rent, price or rate named before it in the same clause ("Base
 *     Rent shown is the lowest possible"), or of one in the sentence before
 *     when nothing else comes first ("…varies by date. It is the lowest
 *     possible."), or
 *   - qualifying a rent, price, cost or payment right after it ("the lowest
 *     possible monthly rent"),
 * and not qualifying anything else ("fees at the lowest possible level")
 * nor denied:
 *   - by "not", "never", "neither", "nor", "cannot", "no longer" or a word
 *     ending "n't" up to five words before it in the same clause, with no
 *     rent named between ("Parking not available, rent shown is…" says it);
 *   - by a denied guarantee, promise or warranty anywhere before it until a
 *     new clause starts ("We cannot guarantee availability or that the
 *     rent shown is the lowest possible", "No representation or warranty
 *     is made that…");
 *   - or, where the claim leads its clause ("The lowest possible rent…"),
 *     by such a word up to five words after it, before any comma ("…is not
 *     guaranteed", "…may not be available").
 * Other words for the claim ("lowest available", "starting price", "best
 * possible", or "lowest possible" said of no rent: "The figure shown is the
 * lowest possible") are not taken for it: a site that changes its words is
 * reported, with the sentence, for a person to read.
 */
export function readRentIsLowest(texts: readonly string[]): RentIsLowestReading {
  let mention: string | undefined;
  for (const text of texts) {
    const all = sentencesOf(plainWords(text));
    for (let i = 0; i < all.length; i++) {
      const sentence = all[i]!;
      if (!new RegExp(CLAIM.source, "i").test(sentence)) continue;
      if (says(sentence, all[i - 1] ?? "")) return { says: true, sentence: kept(sentence) };
      mention ??= kept(sentence);
    }
  }
  return mention === undefined ? { says: false } : { says: false, sentence: mention };
}
