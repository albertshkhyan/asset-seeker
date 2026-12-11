/**
 * Alternative search terms per subject word. Catalog tags rarely use the brief's exact words,
 * so research tries these after the literal terms. Callers can add their own with extra_terms.
 */
const SYNONYMS: Record<string, string[]> = {
  coin: ["money", "currency", "gold", "cash", "token"],
  money: ["cash", "coin", "currency", "banknote"],
  stack: ["pile", "heap", "stacked"],
  pile: ["stack", "heap"],
  bank: ["vault", "safe", "money"],
  vault: ["safe", "bank"],
  chair: ["seat", "armchair", "stool"],
  sofa: ["couch", "seat"],
  table: ["desk"],
  lamp: ["light", "lantern"],
  car: ["vehicle", "automobile"],
  tree: ["plant", "trunk"],
  plant: ["potted", "foliage"],
  rock: ["stone", "boulder"],
  stone: ["rock", "boulder"],
  box: ["crate", "container", "case"],
  crate: ["box", "container"],
  bottle: ["jar", "flask"],
  phone: ["smartphone", "mobile"],
  card: ["credit", "bank card"],
  wallet: ["purse"],
  gift: ["present", "box"],
  trophy: ["cup", "award"],
  wood: ["wooden", "timber"],
  metal: ["metallic", "steel", "iron"]
};

export function synonymsFor(term: string): string[] {
  return SYNONYMS[term] ?? SYNONYMS[term.replace(/s$/, "")] ?? [];
}

function quote(term: string): string {
  return `"${term.replace(/"/g, "")}"`;
}

/**
 * One search attempt. Catalog sources run `fts` against the local full-text index.
 * Live search APIs run `phrase`, a plain-language query; null means the attempt has no
 * plain-language form (an OR of terms) and live sources skip it.
 */
export interface QueryPlan {
  label: string;
  fts: string;
  /** The phrase a live source runs for this attempt; research sets it from `phrases`, one at a time. */
  phrase: string | null;
  /** Plain-language queries for live sources, tried in order. Many live APIs match every word, so single words come too. */
  phrases: string[];
  terms: string[];
}

/** Builds queries from strictest to loosest: all subject terms, any subject term, then related terms. */
export function planQueries(subjectTerms: string[], extraTerms: string[]): QueryPlan[] {
  const plans: QueryPlan[] = [];
  const subjectPhrase = subjectTerms.join(" ");
  if (subjectTerms.length > 1) {
    plans.push({
      label: "all subject terms",
      fts: subjectTerms.map(quote).join(" AND "),
      phrase: subjectPhrase,
      phrases: [subjectPhrase],
      terms: subjectTerms
    });
  }
  if (subjectTerms.length > 0) {
    plans.push({
      label: "any subject term",
      fts: subjectTerms.map(quote).join(" OR "),
      phrase: subjectTerms[0],
      phrases: subjectTerms,
      terms: subjectTerms
    });
  }
  const related = [...new Set([...subjectTerms.flatMap(synonymsFor), ...extraTerms])].filter(
    term => !subjectTerms.includes(term)
  );
  if (related.length > 0) {
    // Live sources get one natural phrase: the caller's extra terms, or each subject word swapped for its first synonym
    const swapped = subjectTerms.map(term => synonymsFor(term)[0] ?? term).join(" ");
    const phrase = extraTerms.length > 0 ? extraTerms.slice(0, 4).join(" ") : swapped;
    plans.push({
      label: "related terms",
      fts: related.map(quote).join(" OR "),
      phrase: phrase && phrase !== subjectPhrase ? phrase : null,
      phrases: phrase && phrase !== subjectPhrase ? [phrase] : [],
      terms: related
    });
  }
  return plans;
}
