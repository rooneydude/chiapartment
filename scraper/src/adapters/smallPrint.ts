/**
 * A leasing site's small print, read for the sentences that speak of the
 * lowest possible rent: the claim the dashboard repeats from a site whose
 * config says it makes it (publishes.rentIsLowest). What a sentence means
 * is left to a person. buildings.json records the sentences a person last
 * read on the site (publishes.lowestPossibleSentences); each run records the
 * ones the site has (BuildingSnapshot.observed); and where the two differ,
 * the building's page and the run's summary quote them for a person to
 * check (siteDisagreements in ../observed.ts).
 */

/** The Latin-1 signs and letters, U+00A0 to U+00FF in order, by their HTML names. */
const LATIN_1 =
  "nbsp iexcl cent pound curren yen brvbar sect uml copy ordf laquo not shy reg macr deg plusmn sup2 sup3 acute micro para middot cedil sup1 ordm raquo frac14 frac12 frac34 iquest Agrave Aacute Acirc Atilde Auml Aring AElig Ccedil Egrave Eacute Ecirc Euml Igrave Iacute Icirc Iuml ETH Ntilde Ograve Oacute Ocirc Otilde Ouml times Oslash Ugrave Uacute Ucirc Uuml Yacute THORN szlig agrave aacute acirc atilde auml aring aelig ccedil egrave eacute ecirc euml igrave iacute icirc iuml eth ntilde ograve oacute ocirc otilde ouml divide oslash ugrave uacute ucirc uuml yacute thorn yuml".split(
    " ",
  );

/** HTML entities by name: the Latin-1 signs and letters, and the marks and spaces small print uses. */
const NAMED_ENTITIES: Record<string, string> = {
  ...Object.fromEntries(LATIN_1.map((name, i) => [name, String.fromCharCode(0xa0 + i)])),
  ensp: "\u2002",
  emsp: "\u2003",
  thinsp: "\u2009",
  hairsp: "\u200a",
  zwsp: "\u200b",
  zwnj: "\u200c",
  zwj: "\u200d",
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
  lsquo: "\u2018",
  rsquo: "\u2019",
  sbquo: "\u201a",
  ldquo: "\u201c",
  rdquo: "\u201d",
  bdquo: "\u201e",
  lsaquo: "\u2039",
  rsaquo: "\u203a",
  // HTML5's other names for the same marks and spaces.
  OpenCurlyQuote: "\u2018",
  CloseCurlyQuote: "\u2019",
  OpenCurlyDoubleQuote: "\u201c",
  CloseCurlyDoubleQuote: "\u201d",
  lsquor: "\u201a",
  rsquor: "\u2019",
  ldquor: "\u201e",
  rdquor: "\u201d",
  NonBreakingSpace: "\u00a0",
  ZeroWidthSpace: "\u200b",
  NegativeVeryThinSpace: "\u200b",
  ThinSpace: "\u2009",
  VeryThinSpace: "\u200a",
  MediumSpace: "\u205f",
  NoBreak: "\u2060",
  prime: "\u2032",
  Prime: "\u2033",
  ndash: "\u2013",
  mdash: "\u2014",
  minus: "\u2212",
  hyphen: "\u2010",
  dash: "\u2010",
  hellip: "...",
  bull: "\u2022",
  dagger: "\u2020",
  Dagger: "\u2021",
  permil: "\u2030",
  trade: "\u2122",
  euro: "\u20ac",
  period: ".",
  comma: ",",
  colon: ":",
  semi: ";",
  excl: "!",
  quest: "?",
  dollar: "$",
  percnt: "%",
  ast: "*",
  num: "#",
  commat: "@",
  sol: "/",
  plus: "+",
  equals: "=",
  lpar: "(",
  rpar: ")",
  lsqb: "[",
  rsqb: "]",
  lowbar: "_",
  verbar: "|",
};

/** An entity's character; a name not known is left as written, and a number that is no character becomes a space. */
function decodeEntity(entity: string, name: string): string {
  if (name.startsWith("#")) {
    const code = /^#x/i.test(name) ? Number.parseInt(name.slice(2), 16) : Number.parseInt(name.slice(1), 10);
    const valid = Number.isInteger(code) && code > 0 && code <= 0x10ffff && (code < 0xd800 || code > 0xdfff);
    return valid ? String.fromCodePoint(code) : " ";
  }
  return NAMED_ENTITIES[name] ?? NAMED_ENTITIES[name.toLowerCase()] ?? entity;
}

/** The most of one text read, in characters: small print runs to a few hundred. */
const TEXT_READ_CHARS = 100_000;

/** An HTML entity: by number, decimal or hexadecimal, or by name. */
const ENTITY = /&(#\d{1,7}|#x[0-9a-f]{1,6}|[a-z][a-z0-9]{1,31});/gi;
/**
 * Elements that start a new line where a page shows them. Like every tag
 * pattern here, it takes a tag however long, and runs past no "<" or ">"
 * (TAG says why).
 */
const BLOCK_TAG = /<\/?(?:br|p|div|li|ul|ol|h[1-6]|tr|table|section|article|header|footer|blockquote|dl|dt|dd|hr)(?:[\s/][^<>]*)?>/gi;
/**
 * Any other tag: "<", a name, and what may follow it, as markup has them
 * ("rent < $2,000" is no tag), however long. Each part matches its own
 * characters, and none runs past a "<" or a ">": so each "<" is looked at
 * only as far as the next, and no run of text takes long to read.
 */
const TAG = /<\/?[a-z][a-z0-9-]*(?:[\s/][^<>]*)?>|<!--|-->/gi;
/**
 * A Markdown link or picture: its text (or picture's words) stands for it,
 * however long. Its words hold no square bracket, as Markdown reads them
 * (in "x[y[a](u)" the link is "[a](u)"), nor a line break, and its address
 * no round bracket or space: so, as with a tag, no run of text takes long
 * to read.
 */
const LINK = /!?\[([^[\]\n]*)\]\([^()\s]*\)/g;

/**
 * What hides words on a page, in the order a page reads it: a comment's
 * "<!--", or the opening or closing tag of a script or a style (whose words
 * a page does not show) or of struck-out text (del, s, strike).
 */
const HIDING = /<!--|<(\/?)(script|style|del|s|strike)(?:[\s/][^<>]*)?>/gi;
/** How a script's and a style's closing tag starts: its name, then a space, a "/" or a ">" (textEnd). */
const TEXT_CLOSES = new Map([
  ["script", /<\/script(?=[\s/>])/gi],
  ["style", /<\/style(?=[\s/>])/gi],
]);

/**
 * Where a script's or a style's text ends, looking from `from`: after its
 * first closing tag, which runs on to the next ">" whatever it holds, as a
 * page reads it (a script or a style holds text, not tags); -1 where none
 * closes it. A closing tag with no ">" after it ends nothing, nor can any
 * after it: so the text is looked through once.
 */
function textEnd(text: string, kind: string, from: number): number {
  const close = TEXT_CLOSES.get(kind)!;
  close.lastIndex = from;
  const start = close.exec(text);
  if (!start) return -1;
  const end = text.indexOf(">", close.lastIndex);
  return end < 0 ? -1 : end + 1;
}

/**
 * A text without what a page does not show, nor what it shows struck out,
 * each with all it holds: comments, scripts and styles, and del, s and
 * strike elements. Read once through, in order, as a page reads it: a
 * comment ends at the first "-->" after its "<!--" (at once, as "<!-->"
 * does), a script or a style at its first closing tag, and struck text at
 * the closing tag of its own kind that matches its opening one, struck text
 * of that kind within it counted in turn; a comment, a script or a style
 * within struck text is read as one. One left open hides the rest, as it
 * does on a page; a closing tag with none of its kind open is left, a tag
 * like any other.
 */
function withoutHidden(text: string): string {
  let out = "";
  let at = 0; // where the words shown go on from, once no struck text is open
  const open = new Map<string, number>(); // the struck text open, by kind
  let struck = 0; // and in all
  HIDING.lastIndex = 0;
  for (let m = HIDING.exec(text); m; m = HIDING.exec(text)) {
    const kind = m[2]?.toLowerCase();
    if (m[1] === "/") {
      const n = kind === undefined ? 0 : (open.get(kind) ?? 0);
      if (n > 0) {
        open.set(kind!, n - 1);
        struck -= 1;
        if (struck === 0) at = HIDING.lastIndex;
      }
      continue;
    }
    if (struck === 0) out += text.slice(at, m.index);
    if (kind === "del" || kind === "s" || kind === "strike") {
      open.set(kind, (open.get(kind) ?? 0) + 1);
      struck += 1;
      continue;
    }
    let end = -1;
    if (kind === undefined) {
      const close = text.indexOf("-->", m.index + 2);
      if (close >= 0) end = close + 3;
    } else {
      end = textEnd(text, kind, HIDING.lastIndex);
    }
    if (end < 0) return out;
    HIDING.lastIndex = end;
    if (struck === 0) at = end;
  }
  return struck > 0 ? out : out + text.slice(at);
}

/** A text without what Markdown strikes out ("~~…~~"); a "~~" with none after it is left, its mark taken out later. */
function withoutStruck(text: string): string {
  const parts = text.split("~~");
  return parts.filter((_, i) => i % 2 === 0 || i === parts.length - 1).join("");
}

/** A Markdown heading's marks: "#" to "######", then a space or the line's end. The line is a block of its own. */
const HEADING = /^[^\S\n]*#{1,6}(?=[^\S\n]|$)/;
/** The marks that may close a Markdown heading ("## Fees ##"). */
const HEADING_CLOSE = /[^\S\n]#+[^\S\n]*$/;
/** A list item's mark: "-", "*" or "+", or a number and "." or ")"; then a space, and words. It starts a block. */
const LIST_ITEM = /^[^\S\n]*(?:([-*+])|(\d{1,9})[.)])[^\S\n]+(?=\S)/;
/** A quotation's marks (">", "> >"). A quoted line starts a block, unless the line before it is quoted too. */
const QUOTE = /^[^\S\n]*>(?:[^\S\n]*>)*[^\S\n]?/;
/** A rule, or the line under a heading ("---", "* * *", "___", "==="): it ends the block before it, and is no words. */
const RULE = /^[^\S\n]*(?:(?:-[^\S\n]*){3,}|(?:\*[^\S\n]*){3,}|(?:_[^\S\n]*){3,}|=+[^\S\n]*)$/;

/**
 * Lines as a page sets them out, each block one line: a paragraph, a
 * heading, a list item or a quotation, as Markdown and HTML show it. A line
 * broken within a paragraph goes on in it, as a space, so how the small
 * print is wrapped does not change it; a blank line, a heading, a rule, a
 * list item (one numbered other than 1 only where no paragraph is going
 * on, as in Markdown) or a quotation starts a new one. Heading, list and
 * quotation marks are taken out.
 */
function blocksOf(text: string): string[] {
  const blocks: string[] = [];
  let lines: string[] = [];
  let kind: "paragraph" | "item" | "quotation" | undefined;
  const end = (): void => {
    if (lines.length > 0) blocks.push(lines.join(" "));
    lines = [];
    kind = undefined;
  };
  for (const line of text.split("\n")) {
    if (!/\S/.test(line) || RULE.test(line)) {
      end();
      continue;
    }
    const heading = HEADING.exec(line);
    if (heading) {
      end();
      blocks.push(line.slice(heading[0].length).replace(HEADING_CLOSE, ""));
      continue;
    }
    const quote = QUOTE.exec(line);
    if (quote) {
      if (kind !== "quotation") end();
      kind = "quotation";
      lines.push(line.slice(quote[0].length));
      continue;
    }
    const item = LIST_ITEM.exec(line);
    if (item && (kind === undefined || kind === "item" || item[1] !== undefined || Number(item[2]) === 1)) {
      end();
      kind = "item";
      lines.push(line.slice(item[0].length));
      continue;
    }
    kind ??= "paragraph";
    lines.push(line);
  }
  end();
  return blocks;
}

/** A block's words, its markup taken out: see plainWords. */
function wordsOf(block: string): string {
  return block
    .replace(LINK, "$1")
    // Twice: small print encoded twice over ("&amp;nbsp;") reads as it was written.
    .replace(ENTITY, (entity, name: string) => decodeEntity(entity, name))
    .replace(ENTITY, (entity, name: string) => decodeEntity(entity, name))
    .replace(/[\u00ad\u200c\u200d\u2060\ufeff]/g, "")
    .replace(/\u200b/g, " ")
    .replace(/[\u2010-\u2015\u2212\ufe58\ufe63\uff0d]/g, "-")
    .replace(/[\u2018\u2019\u201a\u201b\u2039\u203a\u02bc\u2032\u00b4]/g, "'")
    .replace(/(?<=\p{L})`(?=\p{L})/gu, "'")
    .replace(/[\u201c\u201d\u201e\u201f\u00ab\u00bb\u2033]/g, '"')
    .replace(/[*_`~]+/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * Small print as plain words, as a page shows them: comments, scripts,
 * styles and struck-out text (<del>, <s>, <strike>, Markdown's "~~") out
 * with what they hold (text a style hides is still read: no style is
 * applied); other tags out; and each block one line, as Markdown and HTML
 * set it out (blocksOf): an element that starts a new line, as a paragraph
 * or a line break does, a blank line, a heading, a list item or a
 * quotation starts a new one, and a line broken within a paragraph goes on
 * in it, as a space. Within a line: a Markdown link or picture reduced to
 * its words, HTML entities decoded (by number, and by name the Latin-1
 * signs and letters and the marks and spaces small print uses; any other
 * name left as written), and decoded again where the text was encoded
 * twice over ("&amp;nbsp;"), soft hyphens and zero-width joiners dropped,
 * every kind of dash a hyphen and every kind of apostrophe or quotation
 * mark a plain one, Markdown's marks out ("**", "_", "`", "~", and the
 * marks of a heading, a list item or a quotation), and every run of space
 * one space. No line is blank. Only the first 100,000 characters of a text
 * are read.
 */
export function plainWords(text: string): string {
  const markup = withoutStruck(withoutHidden(text.slice(0, TEXT_READ_CHARS).replace(/\r\n?/g, "\n")))
    .replace(BLOCK_TAG, "\n\n")
    .replace(TAG, " ");
  return blocksOf(markup)
    .map(wordsOf)
    .filter((line) => line.length > 0)
    .join("\n");
}

/** A word whose full stop does not end the sentence ("Apt. No. A5", "approx. $1,500", "e.g. a 12 mo. lease", "a Jan. Move-in"). */
const ABBREVIATION =
  /(?:^|[\s(])(?:approx|incl|excl|est|apt|apts|bldg|ste|fl|no|nos|st|ave|blvd|rd|dr|sq|ft|mo|mos|yr|yrs|wk|wks|min|max|vs|etc|dept|tel|ph|jr|sr|mr|mrs|ms|e\.g|i\.e|u\.s|jan|feb|mar|apr|jun|jul|aug|sep|sept|oct|nov|dec)\.$/i;

/**
 * Plain words split into sentences. A new line (a new block, as plainWords
 * sets them out) starts one, unless it starts with a word in lower case (a
 * sentence a tag or a blank line breaks, as "<br>" may). Within a line, one
 * ends at ".", "!", "?" or ";" followed by a space, but not at an
 * abbreviation's full stop ("approx. $1,500", "Apt. No. 1205"), nor at the
 * ";" of an entity left as written, and, but for ";", not before a word in
 * lower case or a figure, after an abbreviation not listed ("Dec. 31",
 * "Nov. and Dec. may vary").
 */
export function sentencesOf(words: string): string[] {
  const out: string[] = [];
  for (const line of words.replace(/\n(?=\p{Ll})/gu, " ").split("\n")) {
    let start = 0;
    for (const m of line.matchAll(/([.!?;])["')\]]*\s+/g)) {
      const at = m.index;
      const cut = at + m[0].length;
      if (m[1] === ";") {
        if (/&[a-z][a-z0-9]{1,31}$/i.test(line.slice(Math.max(0, at - 33), at))) continue;
      } else {
        if (/^[\p{Ll}\d]/u.test(line.slice(cut))) continue;
        if (m[1] === "." && ABBREVIATION.test(line.slice(Math.max(0, at - 10), at + 1))) continue;
      }
      out.push(line.slice(start, cut).trim());
      start = cut;
    }
    out.push(line.slice(start).trim());
  }
  return out.filter((s) => s.length > 0);
}

/**
 * The claim's words: "lowest", "least" (not "at least"), "minimum" or
 * "cheapest", then "possible": run together, or set apart by spaces,
 * hyphens, commas, brackets or quotation marks, with up to three words
 * between ("lowest rent possible", "lowest monthly rent possible"), figures
 * and signs among them ("lowest 12-month rent possible", "lowest rent ($)
 * possible"). A word between and what sets words apart share no character,
 * so a run of them reads only one way, and no run of text takes long to
 * read.
 */
const CLAIM_WORDS =
  /\b(?:lowest|(?<!\bat\s{1,3})least|minimum|cheapest)(?:[\s,()[\]"-]*|(?:[\s,()[\]"-]+[\p{L}\p{N}'$%./&+#]+){1,3}?[\s,()[\]"-]+)possible\b/iu;
/** A sentence that starts by pointing back, as "It is the lowest possible." does: kept with the sentence before it. */
const POINTS_BACK = /^["'(]*(?:it|this|that|these|those|they|which|such|said)\b/i;
/**
 * The longest sentence a run reads, in characters: a longer one is read to
 * there, cut at a word, and the cut recorded with it (readSmallPrint), not
 * marked in its words. Generous: small print's sentences run to a few
 * hundred characters; this only bounds what a text with no stops could be.
 */
export const SENTENCE_READ_CHARS = 2_000;
/** The most sentences read from one site's small print. */
export const SENTENCES_KEPT = 20;

/** A sentence as a run reads it: its words, and whether it was cut short (past SENTENCE_READ_CHARS). */
export interface ReadSentence {
  text: string;
  cut: boolean;
}

/**
 * A sentence as a run reads it: whole, up to SENTENCE_READ_CHARS; a longer
 * one cut at the last space in its last 40 characters (or else where it
 * reaches it), by whole characters, and so marked.
 */
export function bounded(sentence: string): ReadSentence {
  const chars = Array.from(sentence);
  if (chars.length <= SENTENCE_READ_CHARS) return { text: sentence, cut: false };
  const head = chars.slice(0, SENTENCE_READ_CHARS);
  const space = head.lastIndexOf(" ");
  return { text: (space >= head.length - 40 ? head.slice(0, space) : head).join("").trimEnd(), cut: true };
}

/** A sentence as compared with another (sameSentence): its words as compared, and whether a run cut it short. */
interface SentenceKey {
  key: string;
  cut: boolean;
}

/**
 * A sentence's key: its plain words in lower case, without quotation marks
 * (an apostrophe within a word is kept), each figure "#" (a run of digits,
 * with any ".", ",", ":" or "/" between them), each run of space one space,
 * and no space, bracket or stop at either end (a sentence's own "…" among
 * them: NFKC makes it "...", a closing stop like any other).
 */
function keyOf(sentence: string, cut: boolean): SentenceKey {
  return {
    key: plainWords(sentence)
      .normalize("NFKC")
      .toLowerCase()
      .replace(/"|(?<!\p{L})'|'(?!\p{L})/gu, " ")
      .replace(/\d+(?:[.,:/]\d+)*/g, "#")
      .replace(/\s+/g, " ")
      .replace(/^[\s(]+|[\s.!?;:,)]+$/g, ""),
    cut,
  };
}

/** How much of a sentence cut short must be there, as compared, for it to match one that starts with its words. */
const CUT_MATCH_CHARS = 60;

function sameKey(x: SentenceKey, y: SentenceKey): boolean {
  if (x.key === y.key) return true;
  const startsWith = (whole: string, part: string) => part.length >= CUT_MATCH_CHARS && whole.startsWith(part);
  return (x.cut && startsWith(y.key, x.key)) || (y.cut && startsWith(x.key, y.key));
}

/**
 * Whether two sentences of small print are the same to the tracker: the
 * same words in the same order, whatever their case, spacing, closing stop
 * or quotation marks, and whatever figures they hold (a date or an amount
 * may change from day to day; the words around it are what is checked).
 * Where a run cut the first short (aCut: it was past 2,000 characters), it
 * matches one that starts with its words, if at least 60 characters of
 * them are there. A sentence's own "…" is a closing stop, not a cut.
 */
export function sameSentence(a: string, b: string, aCut = false): boolean {
  return sameKey(keyOf(a, aCut), keyOf(b, false));
}

/** What a run reads of a site's small print on the lowest possible rent (readSmallPrint). */
export interface SmallPrintReading {
  /** The sentences, as plain words, each whole unless cut short. */
  sentences: string[];
  /** The ones cut short (past SENTENCE_READ_CHARS), by their place in `sentences`, in order: none, mostly. */
  cut: number[];
}

/**
 * The sentences of a site's small print that speak of the lowest possible
 * rent, as plain words: each with the claim's words in it ("lowest
 * possible"; or "least", "minimum" or "cheapest possible"; or up to three
 * words between, figures and signs among them, as in "lowest rent possible"
 * or "lowest 12-month rent possible"), whatever it says of them, for a
 * person to read. Only the words a page shows are read (plainWords): not
 * its comments, scripts or styles, nor its struck-out text. A sentence that
 * points back ("It is the lowest possible.") is read with the one before
 * it. Each is read whole, up to 2,000 characters; a longer one is cut short
 * there (bounded), and the reading says which. Each is kept once
 * (sameSentence), in the order read, and no more than 20.
 *
 * The Sinclair's: "Base Rent shown is the lowest possible rental price for
 * the selected apartment home."
 */
export function readSmallPrint(texts: readonly string[]): SmallPrintReading {
  const sentences: string[] = [];
  const cut: number[] = [];
  const keys: SentenceKey[] = [];
  for (const text of texts) {
    const all = sentencesOf(plainWords(text));
    for (let i = 0; i < all.length && sentences.length < SENTENCES_KEPT; i++) {
      const sentence = all[i]!;
      if (!CLAIM_WORDS.test(sentence)) continue;
      const read = bounded(i > 0 && POINTS_BACK.test(sentence) ? `${all[i - 1]} ${sentence}` : sentence);
      const key = keyOf(read.text, read.cut);
      if (keys.some((k) => sameKey(k, key))) continue;
      if (read.cut) cut.push(sentences.length);
      sentences.push(read.text);
      keys.push(key);
    }
  }
  return { sentences, cut };
}

/** The sentences alone of what a run reads (readSmallPrint): for a person to read, or to check one recorded. */
export function lowestPossibleSentences(texts: readonly string[]): string[] {
  return readSmallPrint(texts).sentences;
}
