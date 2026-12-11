/**
 * The small-print reader (scraper/src/adapters/smallPrint.ts): how it turns
 * a leasing site's small print into sentences of plain words, and which
 * sentences it reads as calling the rent the lowest possible for the
 * apartment. Most sentences here come from the independent checks' corpus of
 * small print set and worded every way they could think of.
 */
import { describe, expect, it } from "vitest";
import { plainWords, readRentIsLowest, sentencesOf } from "../src/adapters/smallPrint";

describe("plainWords", () => {
  it("takes out tags, and a Markdown link down to its text", () => {
    expect(plainWords("<p>Base <b>Rent</b></p><br/>shown")).toBe("Base Rent shown");
    expect(plainWords("the [lowest possible](https://example.com/terms) rent")).toBe("the lowest possible rent");
  });

  it("decodes every HTML entity, named or numeric, and makes one it cannot a space", () => {
    expect(plainWords("a&nbsp;b&#160;c&#xA0;d&#x00a0;e&NBSP;f")).toBe("a b c d e f");
    expect(plainWords("isn&#39;t isn&rsquo;t isn&#8217;t isn&apos;t")).toBe("isn't isn't isn't isn't");
    expect(plainWords("&ldquo;low&rdquo; &amp; a&ndash;b&mdash;c &hellip;")).toBe('"low" & a-b-c ...');
    expect(plainWords("$1&comma;500&period; &dollar;2")).toBe("$1,500. $2");
    // Unknown names and code points that are no character: a space, so a stray ";" never ends a sentence.
    expect(plainWords("a&bogus;b a&#0;b a&#xD800;b a&#1114112;b")).toBe("a b a b a b a b");
    // Not an entity: left as it is.
    expect(plainWords("Rent & fees; a&b")).toBe("Rent & fees; a&b");
  });

  it("drops soft hyphens and zero-width joiners, and makes a zero-width space a space", () => {
    expect(plainWords("low\u00adest low\u200cest low\u200dest low\u2060est \ufefflowest")).toBe("lowest lowest lowest lowest lowest");
    expect(plainWords("lowest\u200bpossible")).toBe("lowest possible");
  });

  it("makes every dash a hyphen and every apostrophe or quotation mark a plain one", () => {
    expect(plainWords("a\u2010b\u2011c\u2012d\u2013e\u2014f\u2015g\u2212h\ufe58i\ufe63j\uff0dk")).toBe("a-b-c-d-e-f-g-h-i-j-k");
    expect(plainWords("n\u2018t n\u2019t n\u201at n\u201bt n\u02bct n\u2032t n\u00b4t n`t")).toBe("n't n't n't n't n't n't n't n't");
    expect(plainWords("\u201ca\u201d \u201eb\u201f \u00abc\u00bb d\u2033")).toBe('"a" "b" "c" d"');
  });

  it("takes out Markdown's marks and makes every run of space one space", () => {
    expect(plainWords("#### **bold** _it_ ~~gone~~ > quote `code`")).toBe("bold it gone quote code");
    expect(plainWords(" a\r\n\r\n\tb\u00a0\u202f\u2007c ")).toBe("a b c");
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

  it("keeps a closing quotation mark or bracket with its sentence", () => {
    expect(sentencesOf('He said "Rent is the lowest possible." Fees vary.')).toEqual(['He said "Rent is the lowest possible."', "Fees vary."]);
    expect(sentencesOf("(Rent varies.) Fees apply.")).toEqual(["(Rent varies.)", "Fees apply."]);
  });

  it("does not end one at an abbreviation's full stop, nor before a word in lower case or a figure", () => {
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
    expect(sentencesOf("Rents shown are for e.g. A 12 mo. Lease. Fees vary.")).toEqual(["Rents shown are for e.g. A 12 mo. Lease.", "Fees vary."]);
    expect(sentencesOf("Rent (incl. Parking) is shown. Fees vary.")).toEqual(["Rent (incl. Parking) is shown.", "Fees vary."]);
  });
});

describe("readRentIsLowest", () => {
  const reads = (text: string) => readRentIsLowest([text]).says;
  const expectAll = (texts: readonly string[], says: boolean) => {
    for (const text of texts) expect(reads(text), JSON.stringify(text)).toBe(says);
  };

  it("reads The Sinclair's small print as saying it, and keeps the sentence that does", () => {
    const sinclair =
      "*Base Rent shown is the lowest possible rental price for the selected apartment home. Monthly cost varies based on Move-In Date and Lease Term. Pricing and availability are subject to change.";
    expect(readRentIsLowest([sinclair])).toEqual({
      says: true,
      sentence: "Base Rent shown is the lowest possible rental price for the selected apartment home.",
    });
  });

  it("reads the claim however the small print is set: entities, spaces, line breaks, markup, Markdown, quotes, dashes, case", () => {
    expectAll(
      [
        "Base Rent shown is the lowest&nbsp;possible rental price.",
        "Base Rent shown is the lowest&#160;possible rental price.",
        "Base Rent shown is the lowest&#xA0;possible rental price.",
        "Base Rent shown is the lowest&#x00A0;possible rental price.",
        "Base Rent shown is the lowest&NBSP;possible rental price.",
        "Base Rent shown is the lowest\u00a0possible rental price.",
        "Base Rent shown is the lowest\u202fpossible rental price.",
        "Base Rent shown is the lowest\u2007possible rental price.",
        "Base Rent shown is the lowest\u200bpossible rental price.",
        "Base Rent shown is the lowest\u00adpossible rental price.",
        "Prices &amp; fees: Base Rent shown is the lowest possible rental price.",
        "Base Rent shown is the lowest possible rental price &amp; fees vary.",
        "Base &lt;Rent&gt; shown is the lowest possible.",
        "Base Rent &amp; fees shown: the lowest possible.",
        "Rent &amp; utilities shown are the lowest possible.",
        "Base Rent shown is the lowest\r\npossible rental price.",
        "Base Rent shown is the\r\nlowest possible rental price.",
        "Base Rent\r\n\r\nshown is the lowest possible rental price.",
        "Base Rent shown is the lowest possible\r\nrental price.",
        "Base Rent shown is the lowest possible<br>rental price.",
        "Base Rent shown is the lowest<br/>possible rental price.",
        "<p>Base Rent shown is the lowest possible rental price.</p>",
        "<p>Base Rent shown</p><p>is the lowest possible rental price.</p>",
        "Base Rent shown is the **lowest possible** rental price.",
        "Base Rent shown is the lowest **possible** rental price.",
        "Base Rent shown is the _lowest_ possible rental price.",
        "Base Rent shown is the [lowest possible](https://example.com) rental price.",
        "#### Base Rent shown is the lowest possible rental price.",
        "The \u201clowest possible\u201d rent is shown.",
        'Base Rent shown is the "lowest possible" rental price.',
        "Base Rent shown is the 'lowest possible' rental price.",
        "Base Rent shown is the lowest-possible rental price.",
        "Base Rent shown is the lowest\u2013possible rental price.",
        "Base Rent shown is the lowest\u2011possible rental price.",
        "Base Rent shown is the LOWEST POSSIBLE rental price.",
        "Base Rent shown is the lowest possible*.",
      ],
      true,
    );
  });

  it("reads a sentence whole across abbreviations and figures", () => {
    expectAll(
      [
        "Approx. Base Rent shown is the lowest possible rental price.",
        "Base Rent (approx.) shown is the lowest possible rental price.",
        "Base Rent for Apt. No. 5 is the lowest possible rental price.",
        "Rent shown for Apt. No. 1205 is the lowest possible.",
        "Rent shown, approx. $1.5k, is the lowest possible.",
        "Rent from $1,500.00 is the lowest possible rent.",
        "Base rent is approx. the lowest possible price.",
        "Rents shown are the lowest possible, e.g. for a 12 mo. lease.",
        "Rent is approx. $1.5k per mo. and is the lowest possible.",
        "Rent (incl. fees) is the lowest possible.",
      ],
      true,
    );
  });

  it("reads its words: lowest, least or minimum possible, or lowest rent possible", () => {
    expectAll(
      [
        "Base Rent shown is the minimum possible rental price.",
        "Base Rent shown is the least possible rental price.",
        "Base Rent shown is the lowest rent possible.",
        "The lowest rent possible is shown.",
        "Prices shown are the lowest-possible rates.",
      ],
      true,
    );
  });

  it("reads it said of a rent, price or rate before it, a rent, cost or payment after it, or the rent of the sentence before", () => {
    expectAll(
      [
        "The price shown is the lowest possible.",
        "Rates shown are the lowest possible.",
        "Pricing: the lowest possible.",
        "The amount shown is the lowest possible monthly cost.",
        "Pricing shown reflects the lowest possible monthly payment.",
        "The lowest possible rent is shown.",
        "Lowest possible rent guaranteed!",
        "Pricing may vary. Base Rent shown is the lowest possible rental price.",
        "Base Rent shown is the lowest possible. Rent varies.",
        "Rent shown is the lowest possible. It may vary by move-in date.",
        "Rent is the lowest possible only for a 12-month lease.",
        "Unlike other sites, our rent shown is the lowest possible.",
        // Said of the rent of the sentence, or clause, before.
        "Base Rent shown varies by date. It is the lowest possible.",
        "Rent shown isn't fixed. It is the lowest possible.",
        "Rent varies by date: it is the lowest possible.",
        "Rent shown isn't fixed: it is the lowest possible.",
      ],
      true,
    );
    // Said of something else in the clause or sentence before.
    expectAll(["Rent varies by date, but parking is the lowest possible.", "Rent varies by date. Parking is the lowest possible.", "Fees: the lowest possible."], false);
    // A pronoun's rent is looked for in its own field of small print, not in another.
    expect(readRentIsLowest(["Rent varies by date.", "It is the lowest possible."]).says).toBe(false);
  });

  it("does not read it where it qualifies something other than a rent: a level, a fee, a deposit, an impact, a utility", () => {
    expectAll(
      [
        "lowest possible",
        "Base Rent shown is the lowest &amp; possible rental price.",
        "We keep fees at the lowest possible level; prices vary.",
        "We keep fees at the lowest possible level, and prices vary.",
        "Application fees are kept at the lowest possible level. Rent varies.",
        "Fees are kept at the lowest possible level, while rent varies by date.",
        "Security deposit is the lowest possible for this rental.",
        "Deposits are kept as low as possible; rental rates vary.",
        "Our goal is the lowest possible impact on rental homes.",
        "Lowest possible fees on every rental!",
        "Utilities at the lowest possible rates.",
        "Utilities are billed at the lowest rates possible.",
        "Pricing includes the lowest possible deposit.",
        "Our application process has the lowest possible fees; rental pricing varies.",
        "Our application process has the lowest possible fees and rental pricing varies.",
        "Rent varies by date, and fees are kept at the lowest possible.",
      ],
      false,
    );
  });

  it("does not read it where it is denied, however the denial is spelt", () => {
    expectAll(
      [
        "Base Rent shown is not the lowest possible rental price.",
        "Base Rent shown is NOT the lowest possible rental price.",
        "Base Rent shown may not be the lowest possible rental price.",
        "Base Rent shown is not necessarily the lowest possible rental price.",
        "Base Rent shown is not always the lowest possible rental price.",
        "Base Rent shown does not reflect the lowest possible rental price.",
        "Base Rent shown is never the lowest possible rental price.",
        "Base Rent shown is no longer the lowest possible rental price.",
        "Rent shown is neither the lowest possible nor the highest.",
        "Neither rent nor fees shown are the lowest possible.",
        "Rent shown may or may not be the lowest possible.",
        "Rent shown is not final or the lowest possible.",
        "Rent shown is not, in every case, the lowest possible.",
        "Rent shown is not in all cases the lowest possible.",
        "Rent shown is not, and never was, the lowest possible.",
        "Rent shown is fixed, never the lowest possible.",
        "Rent may vary; it is not the lowest possible.",
        "Rent may vary. It isn't the lowest possible.",
        "Rent shown is not approx. the lowest possible.",
        "The rent is not, e.g., the lowest possible.",
        "Base Rent shown is not the lowest, possible rental price.",
        "This is not the lowest possible rent.",
        "Not the lowest possible rent.",
        // n't, with every apostrophe.
        "Rent shown isn't the lowest possible.",
        "Rent shown isn\u2019t the lowest possible.",
        "Rent shown isn\u2018t the lowest possible.",
        "Rent shown isn\u02bct the lowest possible.",
        "Rent shown isn\u2032t the lowest possible.",
        "Rent shown isn`t the lowest possible.",
        "Rent shown isn&#39;t the lowest possible.",
        "Rent shown isn&#8217;t the lowest possible.",
        "Rent shown isn&rsquo;t the lowest possible.",
        "Rent shown isn&apos;t the lowest possible.",
      ],
      false,
    );
  });

  it("does not read it where a guarantee of it is denied, across the list of what is not guaranteed", () => {
    expectAll(
      [
        "Base Rent shown cannot be guaranteed to be the lowest possible rental price.",
        "We do not guarantee that the Base Rent shown is the lowest possible rental price.",
        "We cannot guarantee that the rent shown is the lowest possible.",
        "There is no guarantee that the rent shown is the lowest possible.",
        "Prices shown are not guaranteed to be lowest possible.",
        "Prices shown are not guaranteed as the lowest possible.",
        "Rent is never guaranteed to be the lowest possible.",
        "Rents are subject to change and are not guaranteed to be the lowest possible.",
        "We can't promise the rent shown is the lowest possible.",
        "No representation or warranty is made that prices shown are the lowest possible.",
        "There is no express or implied warranty that the rent shown is the lowest possible.",
        "We cannot guarantee availability or that the rent shown is the lowest possible.",
        "We cannot guarantee availability, or that the rent shown is the lowest possible.",
        "We make no guarantee as to availability, accuracy or that prices shown are the lowest possible.",
        "We don't charge fees or guarantee that rent shown is the lowest possible.",
        "Neither availability nor pricing is guaranteed to be the lowest possible.",
      ],
      false,
    );
    // A guarantee denied in a clause of its own, or a guarantee given.
    expectAll(
      [
        "We cannot guarantee availability, and the rent shown is the lowest possible.",
        "We cannot guarantee availability, but the rent shown is the lowest possible.",
        "Pricing is not guaranteed and is subject to change; rent shown is the lowest possible.",
        "Rent shown is the lowest possible and is not guaranteed.",
        "Rent shown is the lowest possible. Rent shown is not guaranteed.",
        "We do not charge fees and guarantee the rent shown is the lowest possible.",
        "Parking is not available and we guarantee the rent shown is the lowest possible.",
      ],
      true,
    );
  });

  it("does not read it where the words after a claim that leads its clause deny it", () => {
    expectAll(
      [
        "The lowest possible rent is not guaranteed.",
        "Lowest possible rent not guaranteed.",
        "The lowest possible rent may not be available for every home.",
        "The lowest possible rental price is not shown.",
        "The lowest possible rent isn't always what is shown.",
        "The lowest rent possible is never guaranteed.",
      ],
      false,
    );
    expectAll(
      [
        "The lowest possible rent is shown, not the average.",
        "The lowest possible rent is shown, not including fees.",
        "The lowest possible rent, not including fees, is shown.",
        "The lowest possible rent is shown, and fees are not included.",
        "Rent shown is the lowest possible rent, not the average.",
        "Rent shown is the lowest possible, not the average.",
        "Rent shown is the lowest possible rental price, not including fees.",
        // Where a rent leads the clause, the claim is what is said of it, and what follows is about something else.
        "Base Rent shown is the lowest possible rental price for apartments not yet leased.",
      ],
      true,
    );
    // Up to five words after the claim, not six.
    expect(reads("The lowest possible rent shown here for you is not guaranteed.")).toBe(false);
    expect(reads("The lowest possible rent is shown for homes that are not leased.")).toBe(true);
  });

  it("lets a plain denial reach five words to the claim, not six, and not across a new clause or a rent", () => {
    expect(reads("Base Rent shown isn't always going to be the lowest possible rental price.")).toBe(false);
    expect(reads("Rent shown, if not paid by the 5th, is the lowest possible.")).toBe(true);
    expectAll(
      [
        "Not all fees are included. Base Rent shown is the lowest possible rental price.",
        "Not all fees included; Base Rent shown is the lowest possible rental price.",
        "Not all fees included, and Base Rent shown is the lowest possible rental price.",
        "Not included: fees. Rent is the lowest possible.",
        "Fees not included in rent, which is the lowest possible.",
        "Fees not listed, rent shown is the lowest possible.",
        "Parking not available, rent shown is the lowest possible.",
        "Rent excludes fees not shown, the lowest possible rent.",
        "Rent excludes fees not listed, lowest possible.",
        "Rent shown, not including fees, is the lowest possible.",
        "Prices do not include fees; the lowest possible rent is shown.",
        "Prices do not include utilities, so the lowest possible rent is shown.",
        "Rents don't include fees and are the lowest possible.",
        "Rents don't include fees: lowest possible.",
        "Rent shown does not include parking and is the lowest possible.",
        "Parking is not available and it is the lowest possible rent.",
        "We don't charge fees, and the rent shown is the lowest possible.",
        "We don't charge fees so the rent shown is the lowest possible.",
        "Rent shown isn't the lowest possible, but rent shown is the lowest possible for 12 months.",
        "Rents are not always the lowest possible; the rent shown is the lowest possible for a 12-month lease.",
      ],
      true,
    );
  });

  it("does not take other words for the claim: the dashboard repeats only “lowest possible”, said of a rent", () => {
    expectAll(
      [
        "Base Rent shown is the lowest available rental price.",
        "Base Rent shown is the starting price; it may increase.",
        "Base Rent shown is the best possible rental price.",
        "The figure shown is the lowest possible for this home.",
      ],
      false,
    );
  });

  it("keeps the first sentence that says it, or else the first with its words, clipped to 240 characters", () => {
    expect(readRentIsLowest(["Fees vary.", "Rent shown is not the lowest possible. Rent shown is the lowest possible for 12 months."])).toEqual({
      says: true,
      sentence: "Rent shown is the lowest possible for 12 months.",
    });
    expect(readRentIsLowest(["Fees are kept at the lowest possible level.", "Rent shown is not the lowest possible."])).toEqual({
      says: false,
      sentence: "Fees are kept at the lowest possible level.",
    });
    expect(readRentIsLowest(["Rent varies by move-in date.", ""])).toEqual({ says: false });
    expect(readRentIsLowest([])).toEqual({ says: false });
    // Kept as plain words.
    expect(readRentIsLowest(["<b>Rent</b> shown is the lowest&nbsp;possible."]).sentence).toBe("Rent shown is the lowest possible.");
    const long = `Rent shown is the lowest possible for ${"the apartment and ".repeat(20)}its parking.`;
    const { sentence } = readRentIsLowest([long]);
    expect(sentence).toHaveLength(240);
    expect(sentence!.endsWith("…")).toBe(true);
    expect(long.startsWith(sentence!.slice(0, -1))).toBe(true);
  });
});
