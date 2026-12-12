import type { ReactNode } from "react";

/**
 * A run of more than 16 characters without a space: longer than any word a site has used so far (the longest,
 * "Limited-Time", has 12), so a code or a web address.
 */
const LONG_RUN = /(\S{17,})/;

/**
 * A site's own words, for a place whose width follows its content (a table cell): each long run without a space
 * goes in a box that may break anywhere, so that it wraps rather than widen the table. Words of ordinary length are
 * left as they are: a squeezed table could split them if they could break anywhere, and an ordinary layout is
 * unchanged.
 */
export function siteWords(text: string): ReactNode {
  const parts = text.split(LONG_RUN);
  if (parts.length === 1) return text;
  // split() with a capturing group puts each run at an odd index, between the text around it.
  return parts.map((part, i) =>
    i % 2 === 1 ? (
      <span key={i} className="long-run">
        {part}
      </span>
    ) : (
      part
    ),
  );
}
