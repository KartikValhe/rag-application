// The location line of a source (step 6b-8): "Page 3", "Pages 3 to 5", "Slide 2", "Slides 2 to 4", or the heading path of a section.
// Pure: the texts come from the label table through the `t` function it is given (so the same code serves English and Marathi).
// The numbers are written as plain digits (Western), never through a locale formatter.
import type { LabelKey } from "../i18n/labelKeys.ts";
import type { SlotParams } from "../i18n/format.ts";
import type { SourceLocation } from "./sourceModel.ts";

export type Translate = (key: LabelKey, params?: SlotParams) => string;

/**
 * The text of a location, or "" when there is nothing to say (a kind this client does not know, or no usable field).
 * Nothing is guessed: an unknown kind shows no line at all.
 */
export function formatLocation(loc: SourceLocation, t: Translate): string {
  switch (loc.kind) {
    case "page":
    case "slide": {
      const single = loc.kind === "page" ? "sources.page" : "sources.slide";
      const many = loc.kind === "page" ? "sources.pages" : "sources.slides";
      if (loc.end === null) return t(single, { n: loc.start });
      return t(many, { n: `${loc.start} ${t("sources.rangeTo")} ${loc.end}` });
    }
    case "section":
      // A section with a heading path shows the path; one without shows only the word "Section".
      return loc.path.length > 0 ? loc.path : t("sources.section");
    default:
      return "";
  }
}
