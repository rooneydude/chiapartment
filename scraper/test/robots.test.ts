import { describe, expect, it } from "vitest";
import { PROGRAM_TOKEN } from "../src/http";
import { robotsAllows } from "../src/robots";

/**
 * Rentable's robots.txt as it was when the reader of its listing pages was
 * written (December 2026), byte for byte as that reader's fixture has it
 * (572 of them): the file the reader asks for before it asks for a
 * building's page.
 */
const RENTABLE_ROBOTS = `Sitemap: https://www.rentable.co/sitemap.xml.gz

User-agent: *
Disallow: /properties/external_click_tracking/
Disallow: /properties/combined_reviews/
Disallow: /users/
Disallow: /favorites
Disallow: /areas/
Disallow: /search/get-suggested-properties
Disallow: /search/get_property_results
Disallow: /api/v1/track-landing-page-type
Disallow: /ahoy
Disallow: /ahoy/visits
Disallow: /properties/*/listing-details
Disallow: /properties/*/schools
Disallow: /properties/*/yelp-businesses
Disallow: /search/*/carousel-photos
Disallow: *us_census_name*
Disallow: *US_CENSUS_NAME*
`;

const US = PROGRAM_TOKEN;
/** A file of lines. */
const file = (...lines: string[]): string => `${lines.join("\n")}\n`;
/** Which of these paths the file lets a program read. */
const allowed = (robotsTxt: string, paths: string[], token = US): string[] => paths.filter((path) => robotsAllows(robotsTxt, token, path));

describe("Rentable's own robots.txt", () => {
  it("is here whole: 572 bytes, one group, for every program, of sixteen Disallow lines", () => {
    expect(RENTABLE_ROBOTS).toHaveLength(572);
    const lines = RENTABLE_ROBOTS.split("\n");
    expect(lines.filter((line) => line.startsWith("User-agent:"))).toEqual(["User-agent: *"]);
    expect(lines.filter((line) => line.startsWith("Disallow: "))).toHaveLength(16);
    expect(lines.filter((line) => line.startsWith("Allow:"))).toEqual([]);
  });

  it("allows a building's listing page", () => {
    expect(robotsAllows(RENTABLE_ROBOTS, US, "/chicago-il/1250-lasalle")).toBe(true);
    expect(robotsAllows(RENTABLE_ROBOTS, US, "/")).toBe(true);
    // Under whatever name a program asks: the file has rules for all alike.
    expect(robotsAllows(RENTABLE_ROBOTS, "googlebot", "/chicago-il/1250-lasalle")).toBe(true);
  });

  it("disallows the data the page loads apart, and every other address it names", () => {
    const disallowed = [
      // What the listing page itself points to for its listings' details: never to be requested.
      "/properties/101425658/listing-details",
      "/properties/101425658/schools",
      "/properties/101425658/yelp-businesses",
      "/properties/external_click_tracking/1",
      "/properties/combined_reviews/1",
      "/users/x",
      "/users/",
      "/favorites",
      "/favorites/mine",
      "/areas/old-town",
      "/search/get-suggested-properties",
      "/search/get_property_results?page=2",
      "/search/chicago-il/carousel-photos",
      "/api/v1/track-landing-page-type",
      "/ahoy",
      "/ahoy/visits",
      // The pattern has no slash before it: it is held to the start of the path all the same, and "*" takes what comes before.
      "/search?us_census_name=Chicago",
      "/chicago-il/us_census_name/x",
      "/x?US_CENSUS_NAME=y",
    ];
    expect(allowed(RENTABLE_ROBOTS, disallowed)).toEqual([]);
    // Next to them: what the same patterns do not reach.
    const open = [
      "/properties/101425658",
      "/properties/101425658/photos",
      "/properties/listing-details",
      "/users",
      "/search/chicago-il",
      "/chicago-il",
      // A capital is not its small letter: the file names the two spellings it means.
      "/x?Us_Census_Name=y",
      "/Users/x",
    ];
    expect(allowed(RENTABLE_ROBOTS, open)).toEqual(open);
  });
});

describe("patterns", () => {
  it("are held to the start of the path, and need only match how it begins", () => {
    const robots = file("User-agent: *", "Disallow: /private");
    expect(allowed(robots, ["/private", "/private/", "/private/x", "/privateer", "/private?x=1"])).toEqual([]);
    expect(allowed(robots, ["/", "/x/private", "/Private", "/priv"])).toEqual(["/", "/x/private", "/Private", "/priv"]);
    expect(allowed(file("User-agent: *", "Disallow: /"), ["/", "/x", "/chicago-il/1250-lasalle"])).toEqual([]);
  });

  it("take a star for any run of characters, slashes among them, or none", () => {
    const robots = file("User-agent: *", "Disallow: /a/*/c");
    expect(allowed(robots, ["/a/b/c", "/a/b/x/c", "/a//c", "/a/b/c/d", "/a/b/cc"])).toEqual([]);
    expect(allowed(robots, ["/a/c", "/a/b", "/x/a/b/c"])).toEqual(["/a/c", "/a/b", "/x/a/b/c"]);
    // At the start, in the middle more than once, and at the end, where it changes nothing.
    expect(allowed(file("User-agent: *", "Disallow: *.pdf"), ["/a.pdf", "/files/a.pdf", "/a.pdf?x=1", "/a.pd"])).toEqual(["/a.pd"]);
    expect(allowed(file("User-agent: *", "Disallow: /*/x/*/y"), ["/1/x/2/y", "/1/x/x/y/y", "/1/y/2/x", "/x/y"])).toEqual(["/1/y/2/x", "/x/y"]);
    expect(allowed(file("User-agent: *", "Disallow: /a*"), ["/a", "/ab", "/b"])).toEqual(["/b"]);
    expect(allowed(file("User-agent: *", "Disallow: /a**b"), ["/ab", "/axxb", "/a"])).toEqual(["/a"]);
  });

  it("take a dollar at the end for the end of the path, and anywhere else for itself", () => {
    const robots = file("User-agent: *", "Disallow: /*.pdf$");
    expect(allowed(robots, ["/a.pdf", "/files/a.pdf"])).toEqual([]);
    expect(allowed(robots, ["/a.pdf?x=1", "/a.pdfx", "/a.pd"])).toEqual(["/a.pdf?x=1", "/a.pdfx", "/a.pd"]);
    expect(allowed(file("User-agent: *", "Disallow: /exact$"), ["/exact", "/exact/", "/exactly", "/exac"])).toEqual(["/exact/", "/exactly", "/exac"]);
    expect(allowed(file("User-agent: *", "Disallow: /a*c$"), ["/abc", "/ac", "/abcd", "/abcc"])).toEqual(["/abcd"]);
    expect(allowed(file("User-agent: *", "Disallow: /a$b"), ["/a$b", "/a$bc", "/a", "/ab"])).toEqual(["/a", "/ab"]);
    // A page and nothing under it.
    expect(allowed(file("User-agent: *", "Disallow: /$"), ["/", "/x"])).toEqual(["/x"]);
  });

  it("match on the path with its query string", () => {
    expect(allowed(file("User-agent: *", "Disallow: /search?q="), ["/search?q=rent", "/search", "/search?page=2"])).toEqual(["/search", "/search?page=2"]);
    expect(allowed(file("User-agent: *", "Disallow: /*?"), ["/chicago-il/1250-lasalle?utm=1", "/chicago-il/1250-lasalle"])).toEqual(["/chicago-il/1250-lasalle"]);
  });

  it("compare percent-escapes as the standard has it: one writing for the two sides", () => {
    // A letter outside ASCII is its escaped bytes, in either case of the digits.
    const cafe = file("User-agent: *", "Disallow: /caf%C3%A9");
    expect(allowed(cafe, ["/caf\u00e9", "/caf%c3%a9", "/caf%C3%A9/menu", "/cafe"])).toEqual(["/cafe"]);
    expect(allowed(file("User-agent: *", "Disallow: /caf\u00e9"), ["/caf%C3%A9", "/cafe"])).toEqual(["/cafe"]);
    // An escape of a letter, a digit, "-", ".", "_" or "~" is that character.
    expect(allowed(file("User-agent: *", "Disallow: /chicago%2Dil/"), ["/chicago-il/1250-lasalle", "/chicago%2dil/x"])).toEqual([]);
    expect(allowed(file("User-agent: *", "Disallow: /chicago-il/"), ["/chicago%2Dil/1250%2dlasalle"])).toEqual([]);
    // An escaped slash is not a slash.
    expect(allowed(file("User-agent: *", "Disallow: /a%2Fb"), ["/a/b", "/a%2fb"])).toEqual(["/a/b"]);
    // Half a letter (a surrogate alone) is no reason to fail.
    expect(robotsAllows(file("User-agent: *", "Disallow: /x"), US, "/\ud83d")).toBe(true);
  });

  it("do not hold a run however many stars a file writes", () => {
    const robots = file("User-agent: *", `Disallow: /${"*a".repeat(60)}b$`, `Disallow: /${"a*".repeat(60)}c`);
    expect(robotsAllows(robots, US, `/${"a".repeat(20_000)}`)).toBe(true);
    expect(robotsAllows(robots, US, `/${"a".repeat(20_000)}b`)).toBe(false);
    expect(robotsAllows(robots, US, `/${"a".repeat(20_000)}c`)).toBe(false);
  });
});

describe("which rule decides", () => {
  it("is the longest pattern that matches, wherever it stands in the file", () => {
    const rules = ["Disallow: /shop", "Allow: /shop/open", "Disallow: /shop/open/staff"];
    for (const order of [rules, [...rules].reverse()]) {
      const robots = file("User-agent: *", ...order);
      expect(allowed(robots, ["/shop", "/shop/x", "/shop/open", "/shop/open/hours", "/shop/open/staff", "/shop/open/staff/rota", "/else"])).toEqual([
        "/shop/open",
        "/shop/open/hours",
        "/else",
      ]);
    }
    // A longer Allow opens one page of a place that is closed, and a longer Disallow closes one of a place that is open.
    expect(robotsAllows(file("User-agent: *", "Disallow: /", "Allow: /chicago-il/"), US, "/chicago-il/1250-lasalle")).toBe(true);
    expect(robotsAllows(file("User-agent: *", "Allow: /", "Disallow: /chicago-il/"), US, "/chicago-il/1250-lasalle")).toBe(false);
  });

  it("is the Allow, of an Allow and a Disallow as long as each other", () => {
    for (const rules of [
      ["Allow: /page", "Disallow: /page"],
      ["Disallow: /page", "Allow: /page"],
      ["Disallow: /p*ge", "Allow: /page"],
      ["Allow: /p*ge", "Disallow: /page"],
    ]) {
      expect(robotsAllows(file("User-agent: *", ...rules), US, "/page"), rules.join(" | ")).toBe(true);
    }
    // One character longer, and the Disallow has it.
    expect(robotsAllows(file("User-agent: *", "Allow: /page", "Disallow: /page$"), US, "/page")).toBe(false);
  });

  it("is none where the pattern is empty: a Disallow with nothing after it allows everything", () => {
    expect(robotsAllows(file("User-agent: *", "Disallow:"), US, "/chicago-il/1250-lasalle")).toBe(true);
    expect(robotsAllows(file("User-agent: *", "Disallow:   # nothing is closed"), US, "/chicago-il/1250-lasalle")).toBe(true);
    // An empty Allow opens nothing either.
    expect(robotsAllows(file("User-agent: *", "Allow:", "Disallow: /"), US, "/chicago-il/1250-lasalle")).toBe(false);
  });

  it("is none for the file itself, which may always be read", () => {
    expect(robotsAllows(file("User-agent: *", "Disallow: /"), US, "/robots.txt")).toBe(true);
    expect(robotsAllows(file("User-agent: *", "Disallow: /"), US, "/robots.txt.bak")).toBe(false);
  });
});

describe("which group is for this program", () => {
  it("is the one that names it, over the one for everybody", () => {
    const openToUs = file("User-agent: *", "Disallow: /", "", `User-agent: ${US}`, "Disallow: /private");
    expect(allowed(openToUs, ["/chicago-il/1250-lasalle", "/private/x"])).toEqual(["/chicago-il/1250-lasalle"]);
    expect(allowed(openToUs, ["/chicago-il/1250-lasalle", "/private/x"], "otherbot")).toEqual([]);
    const closedToUs = file(`User-agent: ${US}`, "Disallow: /chicago-il/", "", "User-agent: *", "Disallow:");
    expect(robotsAllows(closedToUs, US, "/chicago-il/1250-lasalle")).toBe(false);
    expect(robotsAllows(closedToUs, "otherbot", "/chicago-il/1250-lasalle")).toBe(true);
    // The group that names it is the whole of what is asked of it, though it has no rule: what everybody is told is for the others.
    expect(robotsAllows(file("User-agent: *", "Disallow: /", "", `User-agent: ${US}`), US, "/chicago-il/1250-lasalle")).toBe(true);
    expect(robotsAllows(file("User-agent: *", "Disallow: /", "", `User-agent: ${US}`, "Disallow:"), US, "/chicago-il/1250-lasalle")).toBe(true);
  });

  it("names it in any case, with or without what follows the name", () => {
    for (const name of ["apartment-price-tracker", "Apartment-Price-Tracker", "APARTMENT-PRICE-TRACKER", "apartment-price-tracker/1.0", "apartment-price-tracker (a personal program)"]) {
      expect(robotsAllows(file(`User-agent: ${name}`, "Disallow: /"), US, "/chicago-il/1250-lasalle"), name).toBe(false);
    }
    // A name that only begins like it, or that it only begins like, is another program's.
    for (const name of ["apartment-price", "apartment-price-tracker-two", "price-tracker", "apartment"]) {
      expect(robotsAllows(file(`User-agent: ${name}`, "Disallow: /"), US, "/chicago-il/1250-lasalle"), name).toBe(true);
    }
    // The name it is asked under may come in any case too, or with its version.
    expect(robotsAllows(file("User-agent: apartment-price-tracker", "Disallow: /"), "Apartment-Price-Tracker/1.0", "/x")).toBe(false);
  });

  it("can be named in a robots.txt at all: the tracker's name is letters and hyphens", () => {
    expect(PROGRAM_TOKEN).toBe("apartment-price-tracker");
    expect(PROGRAM_TOKEN).toMatch(/^[A-Za-z_-]+$/);
  });

  it("may name several programs, one User-agent line each", () => {
    const robots = file("User-agent: googlebot", `User-agent: ${US}`, "User-agent: bingbot", "Disallow: /chicago-il/");
    expect(robotsAllows(robots, US, "/chicago-il/1250-lasalle")).toBe(false);
    expect(robotsAllows(robots, "bingbot", "/chicago-il/1250-lasalle")).toBe(false);
    expect(robotsAllows(robots, "otherbot", "/chicago-il/1250-lasalle")).toBe(true);
    // An empty line, a comment or a line of another kind between them does not part them.
    const parted = file("User-agent: googlebot", "", "# and one more", "Crawl-delay: 5", `User-agent: ${US}`, "Disallow: /chicago-il/");
    expect(robotsAllows(parted, US, "/chicago-il/1250-lasalle")).toBe(false);
    expect(robotsAllows(parted, "googlebot", "/chicago-il/1250-lasalle")).toBe(false);
    // Named next to everybody, it is named: the group is its own.
    const both = file("User-agent: *", `User-agent: ${US}`, "Disallow: /a", "", "User-agent: *", "Disallow: /b");
    expect(allowed(both, ["/a", "/b"])).toEqual(["/b"]);
    expect(allowed(both, ["/a", "/b"], "otherbot")).toEqual([]);
  });

  it("ends where the next User-agent line after a rule begins another", () => {
    const robots = file(`User-agent: ${US}`, "Disallow: /a", "User-agent: otherbot", "Disallow: /b");
    expect(allowed(robots, ["/a", "/b"])).toEqual(["/b"]);
    expect(allowed(robots, ["/a", "/b"], "otherbot")).toEqual(["/a"]);
  });

  it("is every group that names it, taken together", () => {
    const robots = file(`User-agent: ${US}`, "Disallow: /a", "", "User-agent: otherbot", "Disallow: /", "", `User-agent: ${US}`, "Disallow: /b");
    expect(allowed(robots, ["/a", "/b", "/c"])).toEqual(["/c"]);
    const everybody = file("User-agent: *", "Disallow: /a", "", "User-agent: *", "Disallow: /b");
    expect(allowed(everybody, ["/a", "/b", "/c"])).toEqual(["/c"]);
  });

  it("is none, and everything is allowed, where the file has no group for it and none for everybody", () => {
    expect(robotsAllows(file("User-agent: googlebot", "Disallow: /"), US, "/chicago-il/1250-lasalle")).toBe(true);
    // No groups at all: an empty file, one of other lines only, rules that no User-agent line comes before.
    for (const robots of [
      "",
      "\n\n",
      file("Sitemap: https://www.rentable.co/sitemap.xml.gz"),
      file("Disallow: /", "Allow: /nowhere"),
      file("# User-agent: *", "# Disallow: /"),
    ]) {
      expect(robotsAllows(robots, US, "/chicago-il/1250-lasalle"), JSON.stringify(robots)).toBe(true);
    }
  });

  it("reads the text it is given and no more: a page sent in place of the file has no rules, which is not leave to read", () => {
    // A check for humans, or an error page, answered where robots.txt was asked for: no line of it is a rule, so
    // by its rules everything is allowed. Whether what came back is a robots.txt at all is for the reader to
    // settle before it asks here.
    const page = file(
      "<!DOCTYPE html>",
      "<html>",
      "<head><title>Just a moment...</title></head>",
      "<body><p>Checking your browser before you reach www.rentable.co. User-agent: unknown. Disallow: /</p></body>",
      "</html>",
    );
    expect(robotsAllows(page, US, "/chicago-il/1250-lasalle")).toBe(true);
  });
});

describe("the file as files are written", () => {
  it("is read whatever its line ends, the case of its keys and the space round its colons, comments left out", () => {
    const lines = ["# Rules for everybody", "USER-AGENT : *   # all of them", "\tdisallow:/private # keep out", "Disallow :  /closed", "ALLOW: /private/open"];
    for (const robots of [lines.join("\n"), lines.join("\r\n"), lines.join("\r"), `\ufeff${lines.join("\n")}`]) {
      expect(allowed(robots, ["/private/x", "/closed", "/private/open/x", "/else"]), JSON.stringify(robots)).toEqual(["/private/open/x", "/else"]);
    }
    // A byte-order mark before the first line is not part of its key.
    expect(robotsAllows("\ufeffUser-agent: *\nDisallow: /x\n", US, "/x")).toBe(false);
  });

  it("is asked about a path as it is requested: one without its slash is given it, and none at all is the front page", () => {
    const robots = file("User-agent: *", "Disallow: /users/", "Allow: /$", "Disallow: /");
    expect(robotsAllows(robots, US, "users/x")).toBe(false);
    expect(robotsAllows(robots, US, "")).toBe(true);
    expect(robotsAllows(robots, US, "/")).toBe(true);
    expect(robotsAllows(robots, US, "/x")).toBe(false);
  });
});
