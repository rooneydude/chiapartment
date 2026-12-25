import type { BuildingConfig } from "./types";

/**
 * Where a building's rents are read from, and what a sentence calls it:
 * "the site" for a building read from its own leasing site, the listing
 * site's name ("Rentable") for one read from its listing there
 * (BuildingConfig.readFrom). For the dashboard, the alert and the brief to
 * word a figure by, so that one read from a listing site is called the
 * listing site's and not the building's.
 */
export interface Source {
  /** The rents are read from a listing site's page, not from the building's own leasing site. */
  listing: boolean;
  /** Its name inside a sentence: "the site", or the listing site's name. */
  site: string;
  /** Its name at the start of a sentence: "The site", or the listing site's name. */
  Site: string;
  /** The page the rents are read from. */
  url: string;
}

export function sourceOf(b: Pick<BuildingConfig, "url" | "readFrom">): Source {
  return b.readFrom
    ? { listing: true, site: b.readFrom.name, Site: b.readFrom.name, url: b.readFrom.url }
    : { listing: false, site: "the site", Site: "The site", url: b.url };
}

/**
 * The "+" every rent of a building read from a listing site is written with
 * ("$2,139+"): what such a site lists are starting prices. It goes by the
 * building, not by the number: a rent the listing site happened to print
 * without its plus (UnitListing.priceFrom records which it printed with one)
 * is written with one all the same, so that no rent of such a building can
 * be shown bare. Nothing after a rent read from a building's own site.
 */
export function rentPlus(s: Source): "+" | "" {
  return s.listing ? "+" : "";
}

/** What a starting price means, in the source's name: the note that goes with each one shown. */
export function startingPriceNote(s: Source): string {
  return `${s.Site} lists this as a starting price: the rent for a given move-in date and lease length can be higher.`;
}
