/**
 * The small-print reader (scraper/src/adapters/smallPrint.ts): how it turns
 * a leasing site's small print into sentences of plain words, which of them
 * it keeps as speaking of the lowest possible rent, and when two sentences
 * are the same to it. What a kept sentence means is left to a person: these
 * tests hold the reader to finding the words, however they are set.
 */
import { describe, expect, it } from "vitest";
import { kept, lowestPossibleSentences, plainWords, sameSentence, sentencesOf } from "../src/adapters/smallPrint";

describe("plainWords", () => {
  it("takes out tags, a new line where an element starts one, and a Markdown link or picture down to its words", () => {
    expect(plainWords("<p>Base <b>Rent</b></p><br/>shown")).toBe("Base Rent\nshown");
    expect(plainWords("<div class='x'>Rent</div><span>shown</span><!-- note -->")).toBe("Rent\nshown");
    expect(plainWords("the [lowest possible](https://example.com/terms) rent")).toBe("the lowest possible rent");
    expect(plainWords("![a pixel](https://example.com/p.png) Rent")).toBe("a pixel Rent");
    // A "<" that starts no tag stays, and so does markup written as entities: the page shows it as text.
    expect(plainWords("Rent < $2,000 (fees > $100) a<b")).toBe("Rent < $2,000 (fees > $100) a<b");
    expect(plainWords("&lt;b&gt;Rent&lt;/b&gt;")).toBe("<b>Rent</b>");
  });

  it("decodes entities by number, and by name the Latin-1 signs and letters and the marks small print uses", () => {
    expect(plainWords("a&nbsp;b&#160;c&#xA0;d&#x00a0;e&NBSP;f")).toBe("a b c d e f");
    expect(plainWords("isn&#39;t isn&rsquo;t isn&#8217;t isn&apos;t isn&CloseCurlyQuote;t isn&rsquor;t")).toBe("isn't isn't isn't isn't isn't isn't");
    expect(plainWords("&OpenCurlyDoubleQuote;a&CloseCurlyDoubleQuote; b&NonBreakingSpace;c&ZeroWidthSpace;d e&NoBreak;f")).toBe('"a" b c d ef');
    expect(plainWords("&ldquo;low&rdquo; &amp; a&ndash;b&mdash;c &hellip;")).toBe('"low" & a-b-c ...');
    expect(plainWords("$1&comma;500&period; &dollar;2")).toBe("$1,500. $2");
    expect(plainWords("Caf&eacute; &Eacute;tage Tower&reg; &copy; 2026 &frac12; off &trade; &euro;5 &pound;")).toBe(
      "Caf\u00e9 \u00c9tage Tower\u00ae \u00a9 2026 \u00bd off \u2122 \u20ac5 \u00a3",
    );
    // Any other name is left as written, and a number that is no character becomes a space.
    expect(plainWords("a&bogus;b a&#0;b a&#xD800;b a&#1114112;b")).toBe("a&bogus;b a b a b a b");
    // Not an entity: left as it is.
    expect(plainWords("Rent & fees; a&b")).toBe("Rent & fees; a&b");
    // Encoded twice over: read as written.
    expect(plainWords("lowest&amp;nbsp;possible &amp;amp; AT&amp;T")).toBe("lowest possible & AT&T");
  });

  it("drops soft hyphens and zero-width joiners, and makes a zero-width space a space", () => {
    expect(plainWords("low\u00adest low\u200cest low\u200dest low\u2060est \ufefflowest low&shy;est")).toBe(
      "lowest lowest lowest lowest lowest lowest",
    );
    expect(plainWords("lowest\u200bpossible")).toBe("lowest possible");
  });

  it("makes every dash a hyphen and every apostrophe or quotation mark a plain one", () => {
    expect(plainWords("a\u2010b\u2011c\u2012d\u2013e\u2014f\u2015g\u2212h\ufe58i\ufe63j\uff0dk")).toBe("a-b-c-d-e-f-g-h-i-j-k");
    expect(plainWords("n\u2018t n\u2019t n\u201at n\u201bt n\u02bct n\u2032t n\u00b4t n`t \u2039a\u203a")).toBe(
      "n't n't n't n't n't n't n't n't 'a'",
    );
    expect(plainWords("\u201ca\u201d \u201eb\u201f \u00abc\u00bb d\u2033 &laquo;e&raquo;")).toBe('"a" "b" "c" d" "e"');
  });

  it("takes out Markdown's marks, keeps each line but no blank one, and makes every run of space in a line one space", () => {
    expect(plainWords("#### **bold** _it_ ~~gone~~ ~kept~ `code`\n> quote\nfees > $100 #1205")).toBe("bold it kept code\nquote\nfees > $100 #1205");
    // A mark is dropped, not made a space, so none is left before a stop.
    expect(plainWords("Rent shown is the lowest possible*. **Fees** apply_.")).toBe("Rent shown is the lowest possible. Fees apply.");
    expect(plainWords(" a\r\n\r\n\tb\u00a0\u202f\u2007c \rd ")).toBe("a\nb c\nd");
  });

  it("drops comments, scripts, styles and struck-out text with what they hold: the page does not say them", () => {
    expect(plainWords("lowest possible<!-- not --> rental price")).toBe("lowest possible rental price");
    expect(plainWords("Rent<!--\r\nnot\r\n--> shown")).toBe("Rent shown");
    // Empty comments; and one left open hides the rest, as on a page.
    expect(plainWords("a<!---->b<!-->c<!--->d")).toBe("abcd");
    expect(plainWords("Rent shown<!-- is the lowest possible")).toBe("Rent shown");
    expect(plainWords("Rent is <del>not </del>the lowest possible. <S>Fees</S> vary <strike>old</strike>new <DEL class='x'>gone</DEL>kept")).toBe(
      "Rent is the lowest possible. vary new kept",
    );
    // Struck text within struck text runs to its own end.
    expect(plainWords("<del>a <del>b</del> c</del>d")).toBe("d");
    // A script or a style holds text, not tags, nor comments: its own closing tag ends it.
    expect(plainWords("<script>var a = '<s>'; if (a < b) {}</script>Rent<style>p > a { }</style> shown")).toBe("Rent shown");
    expect(plainWords("<script>var a = '<!--';</script>Rent <SCRIPT type='x'>a</Script >shown<style>b</style foo>.")).toBe("Rent shown.");
    // A comment holds no tags; struck text holds comments, scripts and styles, and its own kind's closing tag in
    // one of them does not end it.
    expect(plainWords("<!-- <del> -->Rent <!-- <script> -->shown")).toBe("Rent shown");
    expect(plainWords("<del>a <!-- </del> --> b</del>Rent <s><script>'</s>'</script></s>shown")).toBe("Rent shown");
    // Struck text of one kind within another's: each ends at its own kind's closing tag, and another kind's with
    // none of it open ends nothing.
    expect(plainWords("<del>a <s>b</del> c</s>Rent shown")).toBe("Rent shown");
    expect(plainWords("<del>a </s> b</script></del>Rent shown")).toBe("Rent shown");
    // A comment left open within struck text hides the rest.
    expect(plainWords("Rent <del>a <!-- b</del> shown")).toBe("Rent");
    // Left open, each hides the rest.
    expect(plainWords("Rent <del>is not the lowest possible")).toBe("Rent");
    expect(plainWords("Rent shown<script>var a = 'the lowest possible rent'")).toBe("Rent shown");
    expect(plainWords("Rent shown<style>p::after { content: 'the lowest possible rent' }")).toBe("Rent shown");
    // Tags that only start alike are other tags; a closing tag with none open is a tag like any other.
    expect(plainWords("<span>Rent</span> <strong>is</strong> <sup>1</sup> <small>the</small> <samp>lowest</samp> <sub>possible</sub>")).toBe(
      "Rent is 1 the lowest possible",
    );
    expect(plainWords("</del>Rent</s> shown</script>")).toBe("Rent shown");
    // Markdown's struck text goes in pairs of marks: a "~~" with none after it strikes nothing.
    expect(plainWords("Rent is ~~not ~~the lowest possible ~~left")).toBe("Rent is the lowest possible left");
  });

  it("reads the first 100,000 characters of a text, and no more", () => {
    expect(plainWords(`${"x".repeat(100_000)} the lowest possible rent`)).toBe("x".repeat(100_000));
  });

  it("reads any text in well under a second, however it is made up", () => {
    // Runs of what starts a tag, a link or an entity, or of claims alike, each to the 100,000 characters read. Each
    // pattern is bounded, or matches its text one way only, so each of these takes a few milliseconds: the second
    // is room for a slow machine, and is passed by nothing that takes time growing with the square of the text.
    for (const [name, text] of [
      ["tag starts", "< a ".repeat(25_000)],
      ["names after <", "<a".repeat(50_000)],
      ["tags left open", `<a${" ".repeat(998)}`.repeat(100)],
      ["a tag left open", `<a${" ".repeat(99_998)}`],
      ["line breaks left open", `<br${" ".repeat(997)}`.repeat(100)],
      ["brackets", "[a ".repeat(33_400)],
      ["links begun", "[a](".repeat(25_000)],
      ["open brackets", "[".repeat(100_000)],
      ["ampersands", "&a".repeat(50_000)],
      ["claims", "Rent is not the lowest possible ".repeat(3_200)],
      [
        "claims alike",
        Array.from({ length: 19 }, (_, i) => `Plan ${String.fromCharCode(65 + i)} has the lowest possible rent. `).join("") +
          "Plan S has the lowest possible rent. ".repeat(2_600),
      ],
      ["claim words apart", "lowest a b c ".repeat(7_700)],
      ["claim words apart, with figures and signs", "lowest 1 (2) $3, ".repeat(5_800)],
      ["comments left open", "<!--".repeat(25_000)],
      ["comments", "<!-- a -->".repeat(10_000)],
      ["struck text left open", "<del>".repeat(20_000)],
      ["struck text in struck text", `${"<s>".repeat(16_000)}${"</s>".repeat(12_000)}`],
      ["scripts left open", "<script>".repeat(12_000)],
      ["scripts", "<script>a</script>".repeat(5_500)],
      ["struck tags begun", "<s".repeat(50_000)],
      ["struck tags left open", `<s${" ".repeat(998)}`.repeat(100)],
      ["struck text of two kinds", `${"<s>".repeat(10_000)}${"</del>".repeat(14_000)}`],
      ["claim words apart, by commas and brackets", "lowest (, ".repeat(10_000)],
      ["tildes", "~~".repeat(50_000)],
    ] as const) {
      const start = performance.now();
      lowestPossibleSentences([text]);
      expect(performance.now() - start, name).toBeLessThan(1000);
    }
  });
});

describe("sentencesOf", () => {
  it("ends a sentence at a full stop, ! or ? followed by a space, and at every semicolon", () => {
    expect(sentencesOf("Rent varies. Fees apply! Why? Call us; we answer.")).toEqual([
      "Rent varies.",
      "Fees apply!",
      "Why?",
      "Call us;",
      "we answer.",
    ]);
    expect(sentencesOf("Rent is $1.5k.")).toEqual(["Rent is $1.5k."]);
    expect(sentencesOf("")).toEqual([]);
  });

  it("starts one at a new line, unless the line starts with a word in lower case", () => {
    expect(sentencesOf("Pets not allowed\nThe lowest possible rent is shown")).toEqual(["Pets not allowed", "The lowest possible rent is shown"]);
    expect(sentencesOf("Base Rent shown is the\nlowest possible rental price.\n$500 off")).toEqual([
      "Base Rent shown is the lowest possible rental price.",
      "$500 off",
    ]);
  });

  it("keeps a closing quotation mark or bracket with its sentence", () => {
    expect(sentencesOf('He said "Rent is the lowest possible." Fees vary.')).toEqual(['He said "Rent is the lowest possible."', "Fees vary."]);
    expect(sentencesOf("(Rent varies.) Fees apply.")).toEqual(["(Rent varies.)", "Fees apply."]);
  });

  it("does not end one at an abbreviation's full stop, nor before a word in lower case or a figure, nor at an entity's ;", () => {
    expect(sentencesOf("Rent is approx. the lowest possible.")).toEqual(["Rent is approx. the lowest possible."]);
    expect(sentencesOf("Rents start at approx. $1,500. Fees vary.")).toEqual(["Rents start at approx. $1,500.", "Fees vary."]);
    // After a word not listed as an abbreviation: a figure or a word in lower case follows on.
    expect(sentencesOf("Specials end Dec. 31. Pricing as of Nov. and Dec. may vary.")).toEqual([
      "Specials end Dec. 31.",
      "Pricing as of Nov. and Dec. may vary.",
    ]);
    // A figure in money starts a sentence of its own.
    expect(sentencesOf("Rent shown is the lowest possible. $500 off select homes.")).toEqual([
      "Rent shown is the lowest possible.",
      "$500 off select homes.",
    ]);
    expect(sentencesOf("Apt. No. 1205 is shown. Rent varies.")).toEqual(["Apt. No. 1205 is shown.", "Rent varies."]);
    // Before a word with a capital, too.
    expect(sentencesOf("Rent shown for Apt. No. A5 is the lowest possible. Fees vary.")).toEqual([
      "Rent shown for Apt. No. A5 is the lowest possible.",
      "Fees vary.",
    ]);
    expect(sentencesOf("Base Rent in the U.S. Market is the lowest possible.")).toEqual(["Base Rent in the U.S. Market is the lowest possible."]);
    expect(sentencesOf("Rent shown for a Jan. Move-in is the lowest possible. Rent for a Sept. Move-in varies.")).toEqual([
      "Rent shown for a Jan. Move-in is the lowest possible.",
      "Rent for a Sept. Move-in varies.",
    ]);
    expect(sentencesOf("Rents shown are for e.g. A 12 mo. Lease. Fees vary.")).toEqual(["Rents shown are for e.g. A 12 mo. Lease.", "Fees vary."]);
    expect(sentencesOf("Rent (incl. Parking) is shown. Fees vary.")).toEqual(["Rent (incl. Parking) is shown.", "Fees vary."]);
    // An entity left as written: its ";" ends nothing.
    expect(sentencesOf("Rent &check; Shown. Fees vary.")).toEqual(["Rent &check; Shown.", "Fees vary."]);
  });
});

describe("lowestPossibleSentences", () => {
  const sinclair = "Base Rent shown is the lowest possible rental price for the selected apartment home.";

  it("keeps The Sinclair's sentence, once though its small print says it in two places", () => {
    const calculator = `*${sinclair} Monthly cost varies based on Move-In Date and Lease Term. Pricing and availability are subject to change.`;
    const pricing = `<p>${sinclair}</p><p>Pricing and availability are subject to change.</p>`;
    expect(lowestPossibleSentences([calculator, pricing])).toEqual([sinclair]);
    expect(lowestPossibleSentences(["Pricing and availability are subject to change.", "", "Rent varies."])).toEqual([]);
  });

  it("keeps every sentence with the claim's words, whatever it says of them: a person reads them", () => {
    for (const sentence of [
      sinclair,
      "Rent shown is not the lowest possible.",
      "We cannot guarantee that the rent shown is the lowest possible.",
      "Select a lease term to see the lowest possible rent.",
      "Fees are kept at the lowest possible level.",
      "Is this the lowest possible rent?",
      "The lowest possible lease price is shown.",
      "The lowest pricing possible is shown.",
      "The lowest monthly rent possible is shown.",
      "The lowest rent shown where possible.",
      "Rent shown is the least possible.",
      "Rent shown is the minimum possible.",
      "Rent shown is the cheapest possible.",
      "Rent shown is the LOWEST-POSSIBLE.",
      "Rent shown is the lowestpossible.",
      // Figures and signs among the words between, set apart by commas, brackets or quotation marks too.
      "Base Rent shown is the lowest 12-month rent possible.",
      "Base Rent shown is the lowest rent ($) possible.",
      "The lowest 12 month rent possible.",
      "The lowest, and best, rent possible.",
      "The lowest 1-bedroom rent possible.",
      "The lowest $1,500.00 rent possible.",
      'The lowest "base" rent "possible" is shown.',
      "Rent shown is the lowest, possible.",
    ]) {
      expect(lowestPossibleSentences([sentence]), sentence).toEqual([sentence]);
    }
  });

  it("keeps no sentence without them", () => {
    for (const sentence of [
      "Rents start at $1,500.",
      "The lowest rent available is shown.",
      "The best possible price is shown.",
      // "at least" is no claim, though "possible" follows within three words.
      "Give notice of at least sixty days where possible.",
      // Four words between are too many, figures among them.
      "The lowest rent is shown where possible.",
      "The lowest 12 month base rent possible.",
      "The lowest rent possibly shown.",
    ]) {
      expect(lowestPossibleSentences([sentence]), sentence).toEqual([]);
    }
  });

  it("finds the words however the small print is set: entities, spaces, line breaks, markup, Markdown, quotes, dashes, case", () => {
    const plain = "Base Rent shown is the lowest possible rental price.";
    for (const text of [
      "Base Rent shown is the lowest&nbsp;possible rental price.",
      "Base Rent shown is the lowest&#160;possible rental price.",
      "Base Rent shown is the lowest&#xA0;possible rental price.",
      "Base Rent shown is the lowest&NBSP;possible rental price.",
      "Base Rent shown is the lowest\u00a0possible rental price.",
      "Base Rent shown is the lowest\u202fpossible rental price.",
      "Base Rent shown is the lowest\u200bpossible rental price.",
      "Base Rent shown is the low\u00adest possible rental price.",
      "Base Rent shown is the lowest\r\npossible rental price.",
      "Base Rent shown is the\r\nlowest possible rental price.",
      "Base Rent\r\n\r\nshown is the lowest possible rental price.",
      "Base Rent shown is the lowest possible<br>rental price.",
      "Base Rent shown is the lowest<br/>possible rental price.",
      "<p>Base Rent shown is the lowest possible rental price.</p>",
      "<p>Base Rent shown</p><p>is the lowest possible rental price.</p>",
      "Base Rent shown is the **lowest possible** rental price.",
      "Base Rent shown is the _lowest_ possible rental price*.",
      "Base Rent shown is the lowest possible rental price.*",
      "Base Rent shown is the [lowest possible](https://example.com) rental price.",
      "#### Base Rent shown is the lowest possible rental price.",
      "Base Rent shown is the LOWEST POSSIBLE rental price",
      "  base rent shown is the lowest possible rental price!  ",
    ]) {
      const found = lowestPossibleSentences([text]);
      expect(found, JSON.stringify(text)).toHaveLength(1);
      expect(sameSentence(found[0]!, plain), JSON.stringify(found[0])).toBe(true);
    }
    for (const text of [
      "Base Rent shown is the lowest-possible rental price.",
      "Base Rent shown is the lowest\u2013possible rental price.",
      "Base Rent shown is the lowest\u2011possible rental price.",
      'The "lowest possible" rent is shown.',
      "The \u201clowest possible\u201d rent is shown.",
      "The 'lowest possible' rent is shown.",
    ]) {
      expect(lowestPossibleSentences([text]), JSON.stringify(text)).toHaveLength(1);
    }
  });

  it("keeps no claim the page does not show: commented out or struck out", () => {
    // The sixth check's cases: the claim commented out, the page's own words kept.
    expect(lowestPossibleSentences([`*Prices include fees. <!-- ${sinclair} --> Lease terms are subject to change.`])).toEqual([]);
    expect(
      lowestPossibleSentences([`*Prices include fees.\r\n<!--\r\n${sinclair}\r\n-->\r\nBase Rent shown is the starting rental price.`]),
    ).toEqual([]);
    for (const text of [`<del>${sinclair}</del>`, `<s>${sinclair}</s>`, `<strike>${sinclair}</strike>`, `~~${sinclair}~~`, `<script>// ${sinclair}</script>`]) {
      expect(lowestPossibleSentences([text]), text).toEqual([]);
    }
    // Words struck out of it are not read into it.
    expect(lowestPossibleSentences(["Base Rent shown is <del>not</del> the lowest possible rental price."])).toEqual([
      "Base Rent shown is the lowest possible rental price.",
    ]);
  });

  it("keeps with a sentence that points back the one before it", () => {
    expect(lowestPossibleSentences(["Pricing is subject to change. Base Rent shown varies by move-in date. It is the lowest possible."])).toEqual([
      "Base Rent shown varies by move-in date. It is the lowest possible.",
    ]);
    expect(lowestPossibleSentences(["This is the lowest possible rent."])).toEqual(["This is the lowest possible rent."]);
  });

  it("keeps a sentence over 240 characters cut at a word, by whole characters, marked “…”", () => {
    const long = `Base Rent shown is the lowest possible rental price for the selected apartment home, ${"and the parking pass is extra ".repeat(8)}to the end.`;
    const [cut] = lowestPossibleSentences([long]);
    expect(Array.from(cut!).length).toBeLessThanOrEqual(240);
    // Its first 239 characters end "... is extra and ": cut at that last space.
    expect(cut).toMatch(/ is extra and…$/);
    expect(long.startsWith(cut!.slice(0, -1))).toBe(true);
    // A character beyond the 16-bit range is kept whole, or not at all, wherever the cut falls.
    const whole = (text: string) => Array.from(text).every((c) => c.length === 2 || !/[\ud800-\udfff]/.test(c));
    for (let at = 225; at < 245; at++) {
      const text = `${"a".repeat(at)}\ud83c\udfe0${"b".repeat(300)}`;
      expect(whole(kept(text)), `at ${at}`).toBe(true);
      expect(Array.from(kept(text)).length).toBeLessThanOrEqual(240);
    }
    // No space in its last 40 characters: cut where it reaches 239, and marked.
    expect(kept("x".repeat(300))).toBe(`${"x".repeat(239)}…`);
    // No space is left before the mark.
    expect(kept(`${"a".repeat(230)}  ${"b".repeat(20)}`)).toBe(`${"a".repeat(230)}…`);
    expect(kept("short")).toBe("short");
  });

  it("keeps each sentence once, and no more than 20", () => {
    const many = Array.from({ length: 25 }, (_, i) => `Plan ${String.fromCharCode(65 + i)} has the lowest possible rent.`).join(" ");
    const found = lowestPossibleSentences([many]);
    expect(found).toHaveLength(20);
    expect(found[0]).toBe("Plan A has the lowest possible rent.");
    expect(found[19]).toBe("Plan T has the lowest possible rent.");
    // Figures apart, the same sentence: kept once.
    expect(lowestPossibleSentences(["Rent for unit 1205 is the lowest possible. Rent for unit 0910 is the lowest possible."])).toEqual([
      "Rent for unit 1205 is the lowest possible.",
    ]);
  });
});

describe("sameSentence", () => {
  const sinclair = "Base Rent shown is the lowest possible rental price for the selected apartment home.";

  it("is the same words in the same order, whatever their case, spacing, quotation marks or closing stop", () => {
    expect(sameSentence(sinclair, "base rent  shown is the \u201clowest possible\u201d rental price for the selected apartment home")).toBe(true);
    expect(sameSentence(sinclair, `${sinclair}!`)).toBe(true);
    expect(sameSentence(sinclair, "Base Rent shown is the lowest&nbsp;possible rental price for the selected apartment home.")).toBe(true);
    expect(sameSentence(sinclair, "Base Rent shown is the lowest possible rental price for this apartment home.")).toBe(false);
    expect(sameSentence(sinclair, "Base Rent shown is not the lowest possible rental price for the selected apartment home.")).toBe(false);
  });

  it("is the same whatever figures they hold: a date or an amount may change from day to day", () => {
    expect(sameSentence("Pricing as of 12/11/2026 is the lowest possible.", "Pricing as of 12/12/2026 is the lowest possible.")).toBe(true);
    expect(sameSentence("Rents from $1,500.00 are the lowest possible.", "Rents from $2,075 are the lowest possible.")).toBe(true);
  });

  it("matches a sentence cut short to one that starts with its words, if 60 characters of it are there", () => {
    const long = `${sinclair} ${"Monthly cost varies based on Move-In Date and Lease Term. ".repeat(5)}`.replace(/\. /g, ", ");
    const cut = kept(long);
    expect(cut.endsWith("…")).toBe(true);
    expect(sameSentence(cut, long)).toBe(true);
    expect(sameSentence(long, cut)).toBe(true);
    expect(sameSentence(cut, long.replace("selected", "chosen"))).toBe(false);
    // 60 characters of it or more: "base rent shown is the lowest possible rental price for the selected" is 68, and 59
    // without "selected". Too little of it to go by.
    expect(sameSentence("Base Rent shown is the lowest possible rental price for the selected…", sinclair)).toBe(true);
    expect(sameSentence("Base Rent shown is the lowest possible rental price for the…", sinclair)).toBe(false);
    expect(sameSentence("Base Rent shown is the lowest possible…", sinclair)).toBe(false);
    // Not cut short, a sentence is the same only in full.
    expect(sameSentence("Base Rent shown is the lowest possible rental price for the selected.", sinclair)).toBe(false);
  });
});
