/**
 * The small-print reader (scraper/src/adapters/smallPrint.ts): how it turns
 * a leasing site's small print into sentences of plain words, which of them
 * it keeps as speaking of the lowest possible rent, and when two sentences
 * are the same to it. What a kept sentence means is left to a person: these
 * tests hold the reader to finding the words, however they are set.
 */
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  bounded,
  lowestPossibleSentences,
  plainWords,
  readSmallPrint,
  sameSentence,
  SENTENCE_READ_CHARS,
  sentencesOf,
} from "../src/adapters/smallPrint";

/** The small print of each SightMap feed captured as a fixture, by feed and field, as the site wrote it. */
function capturedSmallPrint(): [string, string][] {
  const fixtures = join(__dirname, "..", "fixtures");
  const out: [string, string][] = [];
  for (const file of [
    "the-sinclair/00-app-api-v1-m1ywyg77wq0-sightmaps-12856.json",
    "exhibit-on-superior/00-app-api-v1-40vl6g8lvle-sightmaps-92401.json",
    "1225-old-town/00-app-api-v1-60p7xoklv7n-sightmaps-87594.json",
  ]) {
    const { data } = JSON.parse(readFileSync(join(fixtures, file), "utf8")) as { data: Record<string, unknown> };
    const pricing = (data.pricing_disclaimer as { pricing_disclaimer?: Record<string, unknown> } | undefined)?.pricing_disclaimer;
    for (const [field, text] of Object.entries({
      calculator_disclaimer: data.calculator_disclaimer,
      disclaimer: data.disclaimer,
      disclaimer_short: data.disclaimer_short,
      "pricing_disclaimer.long_description": pricing?.long_description,
      "pricing_disclaimer.short_description": pricing?.short_description,
    })) {
      if (typeof text === "string" && text.trim() !== "") out.push([`${file.split("/")[0]} ${field}`, text]);
    }
  }
  return out;
}

describe("plainWords", () => {
  it("takes out tags, however long, a new line where an element starts one, and a Markdown link or picture down to its words", () => {
    expect(plainWords("<p>Base <b>Rent</b></p><br/>shown")).toBe("Base Rent\nshown");
    expect(plainWords("<div class='x'>Rent</div><span>shown</span><!-- note -->")).toBe("Rent\nshown");
    // A "/" straight after a tag's name, with more after it, is still part of the tag.
    expect(plainWords('Rent <a/href="x">shown</a> <b//>note')).toBe("Rent shown note");
    expect(plainWords("the [lowest possible](https://example.com/terms) rent")).toBe("the lowest possible rent");
    expect(plainWords("![a pixel](https://example.com/p.png) Rent")).toBe("a pixel Rent");
    // A "<" that starts no tag stays, and so does markup written as entities: the page shows it as text.
    expect(plainWords("Rent < $2,000 (fees > $100) a<b")).toBe("Rent < $2,000 (fees > $100) a<b");
    expect(plainWords("&lt;b&gt;Rent&lt;/b&gt;")).toBe("<b>Rent</b>");
    // However long a tag's name or what follows it, or a link's words or address.
    const long = "x".repeat(1_200);
    expect(plainWords(`Rent <a title="${long}">shown</a> <${"a".repeat(43)}>here</${"a".repeat(43)}>`)).toBe("Rent shown here");
    expect(plainWords(`Rent varies<p style="${long}">Lowest possible rent is shown.`)).toBe("Rent varies\nLowest possible rent is shown.");
    const words = "lowest possible ".repeat(30).trim();
    expect(plainWords(`the [${words}](https://example.com/${long}) rent`)).toBe(`the ${words} rent`);
    // A link's words hold no square bracket, as Markdown reads them: the link here is "[a](u)".
    expect(plainWords("x[y[a](u) z")).toBe("x[ya z");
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

  it("takes out Markdown's marks, and makes every run of space one space", () => {
    expect(plainWords("#### **bold** _it_ ~~gone~~ ~kept~ `code`\n> quote\nfees > $100 #1205")).toBe("bold it kept code\nquote fees > $100 #1205");
    // A mark is dropped, not made a space, so none is left before a stop.
    expect(plainWords("Rent shown is the lowest possible*. **Fees** apply_.")).toBe("Rent shown is the lowest possible. Fees apply.");
    expect(plainWords(" a\r\n\r\n\tb\u00a0\u202f\u2007c \rd ")).toBe("a\nb c d");
  });

  it("sets each block on a line of its own, and goes on with a paragraph over a line broken in it", () => {
    // A line broken within a paragraph is a space, as Markdown and HTML show it: before a capital, a figure, a
    // quotation mark, a sign or a bracket too.
    expect(plainWords("Base Rent shown is the lowest possible rental price for the selected\r\nApartment Home.")).toBe(
      "Base Rent shown is the lowest possible rental price for the selected Apartment Home.",
    );
    expect(plainWords('fees. Base\nRent for\n12 months, the\n"lowest"\n$1,500\n(base) rent\ra&#10;B')).toBe(
      'fees. Base Rent for 12 months, the "lowest" $1,500 (base) rent a B',
    );
    // A blank line, and an element that starts a new line, start one.
    expect(plainWords("Pets not allowed\n\nThe lowest possible rent\n \t\nshown\r\ra")).toBe("Pets not allowed\nThe lowest possible rent\nshown\na");
    expect(plainWords("a<br>B<p>c</p>D<li>e</li>")).toBe("a\nB\nc\nD\ne");
    // A heading is a line of its own, without its marks; "#" with no space after it is no heading mark.
    expect(plainWords("#### All fees paid to property unless indicated by \u2b82 symbol.\r\n\r\n*Total Monthly Leasing Price includes\r\nbase rent")).toBe(
      "All fees paid to property unless indicated by \u2b82 symbol.\nTotal Monthly Leasing Price includes base rent",
    );
    expect(plainWords("Rent\n## Fees ##\nBase rent\n#\n#1205 is\nlisted\n####### seven")).toBe("Rent\nFees\nBase rent\n#1205 is listed ####### seven");
    // A list item starts one, without its mark, and goes on over a line broken in it; a number other than 1
    // starts one only where no paragraph is going on, as in Markdown.
    expect(plainWords("Fees:\n- Parking is\nextra\n* Storage $50\n+ Bike $10\n1. First\n2) Second\n-5 degrees\n1.5 baths")).toBe(
      "Fees:\nParking is extra\nStorage $50\nBike $10\nFirst\nSecond -5 degrees 1.5 baths",
    );
    expect(plainWords("a lease of\n12. months\n\n12. Twelfth\n1) First")).toBe("a lease of 12. months\nTwelfth\nFirst");
    expect(plainWords("Fees are:\n1. Parking\n2. Storage")).toBe("Fees are:\nParking\nStorage");
    // A quotation starts one, without its marks, and goes on over the lines after it until a blank line or a block.
    expect(plainWords("Note\n> Rent is\n>> the lowest\npossible\n\n> Fees\n- vary")).toBe("Note\nRent is the lowest possible\nFees\nvary");
    // A rule, or the line under a heading, ends the block before it and is no words. Under a heading, it makes
    // the paragraph above it the heading, as Markdown does: "d" and "Title" are one line.
    expect(plainWords("a\n---\nb\n***\nc\n___\nd\nTitle\n=====\nBody\n--\ne\n* * *\nf")).toBe("a\nb\nc\nd Title\nBody -- e\nf");
  });

  it("reads the small print the sites serve the same however it is wrapped, but for a heading's own line", () => {
    const texts = capturedSmallPrint();
    expect(texts.map(([name]) => name)).toEqual([
      "the-sinclair calculator_disclaimer",
      "the-sinclair pricing_disclaimer.long_description",
      "the-sinclair pricing_disclaimer.short_description",
      "exhibit-on-superior disclaimer_short",
      "1225-old-town calculator_disclaimer",
      "1225-old-town disclaimer_short",
      "1225-old-town pricing_disclaimer.long_description",
      "1225-old-town pricing_disclaimer.short_description",
    ]);
    // 1225's calculator disclaimer is a heading, a blank line and a paragraph wrapped at about 80 characters:
    // read as one paragraph, as if unwrapped.
    const wrapped = texts.find(([name]) => name === "1225-old-town calculator_disclaimer")![1];
    expect(wrapped.split("\r\n").length).toBe(13);
    const [heading, paragraph] = wrapped.split("\r\n\r\n");
    expect(plainWords(wrapped)).toBe(plainWords(`${heading}\n\n${paragraph!.replace(/\r\n/g, " ")}`));
    expect(plainWords(wrapped).split("\n")).toHaveLength(2);
    // Wrapped again at any space, by any line break, each reads as it did: the same sentences. A heading is one
    // line in Markdown, so a line break in its own line is left out.
    let wraps = 0;
    for (const [name, text] of texts) {
      const read = sentencesOf(plainWords(text));
      for (let at = text.indexOf(" "); at >= 0; at = text.indexOf(" ", at + 1)) {
        if (/^[ \t]*#{1,6}[ \t]/.test(text.slice(text.lastIndexOf("\n", at) + 1))) continue;
        for (const lineBreak of ["\r\n", "\n"]) {
          wraps++;
          const rewrapped = `${text.slice(0, at)}${lineBreak}${text.slice(at + 1)}`;
          expect(sentencesOf(plainWords(rewrapped)), `${name} wrapped at ${at}`).toEqual(read);
        }
      }
    }
    expect(wraps).toBe(1_332);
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
    // Its closing tag is its name and then a space, a "/" or a ">", and runs on to the next ">", whatever it holds.
    expect(plainWords("<script>a</scripts>b</script>Rent <style>c</styles>e</style\n<i>shown<script>d</script <b>.")).toBe("Rent shown.");
    // However long their tags.
    const long = "x".repeat(1_200);
    expect(plainWords(`Rent <script data-x="${long}">var a = 'the lowest possible rent';</script ${long}>shown`)).toBe("Rent shown");
    expect(plainWords(`Rent <style media="${long}">p::after { content: 'not' }</style ${long}>shown <del title="${long}">not </del>here`)).toBe(
      "Rent shown here",
    );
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
    // Runs of what starts a tag, a link or an entity, or of claims alike, each to the 100,000 characters read. No
    // pattern runs past what ends its part (a tag's past a "<" or a ">", a link's words past a square bracket, its
    // address past a round one or a space), or each matches its text one way only, so each of these takes a few
    // milliseconds: the second is room for a slow machine, and is passed by nothing that takes time growing with
    // the square of the text.
    for (const [name, text] of [
      ["tag starts", "< a ".repeat(25_000)],
      ["names after <", "<a".repeat(50_000)],
      ["tags left open", `<a${" ".repeat(998)}`.repeat(100)],
      ["a tag left open", `<a${" ".repeat(99_998)}`],
      ["line breaks left open", `<br${" ".repeat(997)}`.repeat(100)],
      ["tags begun", "<a ".repeat(33_000)],
      ["line breaks begun", "<br ".repeat(25_000)],
      ["a long tag name left open", `<${"a".repeat(99_999)}`],
      ["brackets", "[a ".repeat(33_400)],
      ["links begun", "[a](".repeat(25_000)],
      ["a link's words left open", `[${"a".repeat(99_999)}`],
      ["a link's address left open", `[a](${"b".repeat(99_996)}`],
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
      ["struck tags begun, with a space", "<s ".repeat(33_000)],
      ["script closings begun", `<script>${"</script ".repeat(11_000)}`],
      ["struck text of two kinds", `${"<s>".repeat(10_000)}${"</del>".repeat(14_000)}`],
      ["claim words apart, by commas and brackets", "lowest (, ".repeat(10_000)],
      ["tildes", "~~".repeat(50_000)],
      ["lines", "a\n".repeat(50_000)],
      ["blank lines", "\n".repeat(100_000)],
      ["list items", "- a\n".repeat(25_000)],
      ["numbers in a paragraph", "a\n2. b\n".repeat(14_000)],
      ["quoted lines", "> a\n".repeat(25_000)],
      ["headings", "# a\n".repeat(25_000)],
      ["a rule begun", `${"- ".repeat(49_000)}x`],
      ["heading marks", `# ${" #".repeat(49_000)}x`],
      ["quotation marks", `${"> ".repeat(49_000)}x`],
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
    // After a word not listed as an abbreviation, a figure or a word in lower case follows on, and after one listed
    // (as "Dec." and "Nov." are), anything.
    expect(sentencesOf("Rent for Rm. 3 is the lowest possible. Fees vary.")).toEqual(["Rent for Rm. 3 is the lowest possible.", "Fees vary."]);
    expect(sentencesOf("Rent for the Pkg. fee is the lowest possible. Fees vary.")).toEqual([
      "Rent for the Pkg. fee is the lowest possible.",
      "Fees vary.",
    ]);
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
      // "possible" a word of its own, not the start of one.
      "Rent shown is the lowest possibleness.",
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
      "Base\r\nRent shown is the lowest possible rental price.",
      "Base Rent shown is the\nLowest possible rental price.",
      'Base Rent shown is the lowest possible\n"rental" price.',
      "> Base Rent shown is the lowest\n> possible rental price.",
      "- Base Rent shown is the lowest\npossible rental price.",
      "1. Base Rent shown is the lowest possible rental price.",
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
    // Whatever word points back, in a quotation mark or a bracket or not; a word that only starts like one does not.
    for (const pointer of [
      "It is the lowest possible.",
      "This is the lowest possible.",
      "That is the lowest possible.",
      "These are the lowest possible.",
      "Those are the lowest possible.",
      "They are the lowest possible.",
      "Which is the lowest possible.",
      "Such rent is the lowest possible.",
      "Said rent is the lowest possible.",
      "(It is the lowest possible.)",
      '"It is the lowest possible."',
      "'It is the lowest possible.'",
    ]) {
      expect(lowestPossibleSentences([`Base Rent shown varies. ${pointer}`]), pointer).toEqual([`Base Rent shown varies. ${pointer}`]);
    }
    expect(lowestPossibleSentences(["Base Rent shown varies. Items shown are the lowest possible."])).toEqual(["Items shown are the lowest possible."]);
  });

  it("reads a sentence whole, the claim's words and any change in it past 240 characters too", () => {
    // The sixth check's cases: a long sentence cut at 240 characters lost what came after, so a claim made or
    // withdrawn there passed unseen.
    const opening = `Base Rent shown, which includes the required monthly fees ${"and the charges listed in the lease ".repeat(5)}for the home you select,`;
    expect(opening.length).toBeGreaterThan(240);
    const claim = `${opening} is the lowest possible rental price.`;
    const denial = `${opening} is not the lowest possible rental price.`;
    expect(lowestPossibleSentences([claim])).toEqual([claim]);
    expect(lowestPossibleSentences([denial])).toEqual([denial]);
    expect(sameSentence(claim, denial)).toBe(false);
    // Pointing back to a long sentence, the two are read whole together.
    const before = `Rents ${"and the charges listed in the lease ".repeat(8)}change daily.`;
    expect(lowestPossibleSentences([`${before} It is the lowest possible.`])).toEqual([`${before} It is the lowest possible.`]);
    expect(sameSentence(`${before} It is the lowest possible.`, `${before} It is not the lowest possible.`)).toBe(false);
    expect(readSmallPrint([claim, denial])).toEqual({ sentences: [claim, denial], cut: [] });
  });

  it("reads a sentence past 2,000 characters to there, cut at a word by whole characters, and says it cut it", () => {
    expect(SENTENCE_READ_CHARS).toBe(2_000);
    const long = `Base Rent shown is the lowest possible rental price for the selected apartment home, ${"and the parking pass is extra ".repeat(70)}to the end.`;
    expect(long.length).toBeGreaterThan(2_000);
    const read = readSmallPrint([`${long} Plan B has the lowest possible rent. ${long}`]);
    // Read once, cut short, its cut recorded by its place; not marked in its words.
    expect(read.sentences).toHaveLength(2);
    expect(read.cut).toEqual([0]);
    const [cut, plan] = read.sentences as [string, string];
    expect(plan).toBe("Plan B has the lowest possible rent.");
    expect(Array.from(cut).length).toBeLessThanOrEqual(2_000);
    // Its first 2,000 characters end "... the parking pass is ex": cut at the last space before it.
    expect(cut).toMatch(/ the parking pass is extra and the parking pass is$/);
    expect(long.startsWith(cut)).toBe(true);
    expect(bounded(long)).toEqual({ text: cut, cut: true });
    // A character beyond the 16-bit range is kept whole, or not at all, wherever the cut falls.
    const whole = (text: string) => Array.from(text).every((c) => c.length === 2 || !/[\ud800-\udfff]/.test(c));
    for (let at = 1_985; at < 2_005; at++) {
      const { text, cut: wasCut } = bounded(`${"a".repeat(at)}\ud83c\udfe0${"b".repeat(300)}`);
      expect(whole(text), `at ${at}`).toBe(true);
      expect(Array.from(text).length).toBeLessThanOrEqual(2_000);
      expect(wasCut).toBe(true);
    }
    // No space in its last 40 characters: cut where it reaches 2,000. No space is left at the cut.
    expect(bounded("x".repeat(2_100))).toEqual({ text: "x".repeat(2_000), cut: true });
    expect(bounded(`${"a".repeat(1_990)}  ${"b".repeat(20)}`)).toEqual({ text: "a".repeat(1_990), cut: true });
    // Up to 2,000 characters, whole; a sentence's own "..." is no cut.
    expect(bounded("x".repeat(2_000))).toEqual({ text: "x".repeat(2_000), cut: false });
    expect(bounded("Rent is the lowest possible\u2026")).toEqual({ text: "Rent is the lowest possible\u2026", cut: false });
    // Its last space 40 characters back or nearer: cut there; further back, cut where it reaches 2,000.
    expect(bounded(`${"a".repeat(1_960)} ${"b".repeat(100)}`)).toEqual({ text: "a".repeat(1_960), cut: true });
    expect(bounded(`${"a".repeat(1_959)} ${"b".repeat(100)}`)).toEqual({ text: `${"a".repeat(1_959)} ${"b".repeat(40)}`, cut: true });
    // As a run reads it: a claim of 2,000 characters whole, of 2,001 cut.
    const claim2000 = `Rent is the lowest possible ${"x".repeat(1_971)}.`;
    expect(Array.from(claim2000).length).toBe(2_000);
    expect(readSmallPrint([claim2000])).toEqual({ sentences: [claim2000], cut: [] });
    const claim2001 = `${claim2000.slice(0, -1)}x.`;
    expect(readSmallPrint([claim2001])).toEqual({ sentences: [claim2001.slice(0, 2_000)], cut: [0] });
  });

  it("keeps each sentence once, and no more than 20", () => {
    const many = Array.from({ length: 25 }, (_, i) => `Plan ${String.fromCharCode(65 + i)} has the lowest possible rent.`).join(" ");
    const found = lowestPossibleSentences([many]);
    expect(found).toHaveLength(20);
    expect(readSmallPrint([many]).cut).toEqual([]);
    // One cut short is the same as the whole it starts, either way round: read once.
    const long = `Rent is the lowest possible for the home you select, ${"and the parking pass is extra ".repeat(70)}to the end.`;
    const cut = bounded(long).text;
    expect(readSmallPrint([long, long])).toEqual({ sentences: [cut], cut: [0] });
    expect(readSmallPrint([`${cut}.`, long])).toEqual({ sentences: [`${cut}.`], cut: [] });
    // One that goes on past where the other was cut, though not past 2,000 characters itself.
    expect(Array.from(`${cut} x.`).length).toBeLessThanOrEqual(SENTENCE_READ_CHARS);
    expect(readSmallPrint([long, `${cut} x.`])).toEqual({ sentences: [cut], cut: [0] });
    expect(readSmallPrint([`${cut} x.`, long])).toEqual({ sentences: [`${cut} x.`], cut: [] });
    // A cut is recorded by the sentence's place among those read, whatever stands before it in its text.
    expect(readSmallPrint(["Plan A has the lowest possible rent.", `Pets are welcome. Fees vary. ${long}`])).toEqual({
      sentences: ["Plan A has the lowest possible rent.", cut],
      cut: [1],
    });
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
    // Letters written another way: full width, or with an accent as a mark of its own.
    const fullWidth = "\uff22\uff41\uff53\uff45 \uff32\uff45\uff4e\uff54 shown is the lowest possible rental price for the selected apartment home.";
    expect(sameSentence(fullWidth, sinclair)).toBe(true);
    expect(sameSentence("Rent at the Cafe\u0301 is the lowest possible.", "Rent at the Caf\u00e9 is the lowest possible.")).toBe(true);
  });

  it("is the same whatever figures they hold: a date or an amount may change from day to day", () => {
    expect(sameSentence("Pricing as of 12/11/2026 is the lowest possible.", "Pricing as of 12/12/2026 is the lowest possible.")).toBe(true);
    expect(sameSentence("Rents from $1,500.00 are the lowest possible.", "Rents from $2,075 are the lowest possible.")).toBe(true);
  });

  it("matches a sentence a run cut short to one that starts with its words, if 60 characters of them are there", () => {
    const long = `${sinclair} ${"Monthly cost varies based on Move-In Date and Lease Term. ".repeat(40)}`.replace(/\. /g, ", ");
    const { text: cut, cut: wasCut } = bounded(long);
    expect(wasCut).toBe(true);
    expect(sameSentence(cut, long, true)).toBe(true);
    expect(sameSentence(cut, `${cut}…`, true)).toBe(true);
    expect(sameSentence(cut, long.replace("selected", "chosen"), true)).toBe(false);
    // Not said to be cut, it is a sentence in full: one that goes on is another.
    expect(sameSentence(cut, long)).toBe(false);
    expect(sameSentence(long, cut)).toBe(false);
    // 60 characters of it or more: "base rent shown is the lowest possible rental price for the selected" is 68, and 59
    // without "selected". Too little of it to go by.
    expect(sameSentence("Base Rent shown is the lowest possible rental price for the selected", sinclair, true)).toBe(true);
    expect(sameSentence("Base Rent shown is the lowest possible rental price for the", sinclair, true)).toBe(false);
  });

  it("takes a sentence's own \u201c\u2026\u201d as its closing stop, not as a cut", () => {
    // The sixth check's case: a site's sentence ending "..." matched any longer one that starts with its words.
    expect(sameSentence(`${sinclair.slice(0, -1)}\u2026`, sinclair)).toBe(true);
    expect(sameSentence(`${sinclair.slice(0, -1)}\u2026`, `${sinclair.slice(0, -1)}, except where it is not.`)).toBe(false);
    expect(sameSentence("Base Rent shown is the lowest possible rental price for the selected\u2026", sinclair)).toBe(false);
  });
});
