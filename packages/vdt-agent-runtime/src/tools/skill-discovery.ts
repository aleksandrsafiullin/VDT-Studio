import { UNIVERSAL_SKILL_ID, type VdtSkill, type VdtSkillLibrary } from "@vdt-studio/vdt-agent";

// A spelling approximation for cognates in different scripts. Only used to
// offer cards for inspection. No translations, domain IDs or selection scores.
const transliteration: Record<string, string> = {
  а: "a", б: "b", в: "v", г: "g", д: "d", е: "e", ё: "e", ж: "zh", з: "z",
  и: "i", й: "i", к: "k", л: "l", м: "m", н: "n", о: "o", п: "p", р: "r",
  с: "s", т: "t", у: "u", ф: "f", х: "kh", ц: "ts", ч: "ch", ш: "sh",
  щ: "shch", ъ: "", ы: "y", ь: "", э: "e", ю: "yu", я: "ya"
};

function terms(text: string) {
  return text.normalize("NFKC").toLowerCase().match(/[\p{Script=Cyrillic}]+|[\p{Script=Latin}]+/gu) ?? [];
}

function spelling(term: string) {
  const cyrillic = /\p{Script=Cyrillic}/u.test(term);
  const key = cyrillic
    ? Array.from(term, c => transliteration[c] ?? c).join("")
    : term.replaceAll("ph", "f").replaceAll("x", "ks").replace(/[cq]/g, "k");
  return { cyrillic, key };
}

/** Supplement an empty literal search with long, close cross-script stems.
 * Keep equally plausible methods for comparison, never activate one here. */
export function recallCrossScriptCards(scope: string, library: VdtSkillLibrary): VdtSkill[] {
  const input = [...new Set(terms(scope.slice(0, 4_000)))].map(spelling).filter(({ key }) => key.length >= 7);
  if (!input.length) return [];
  const ranked = library.skills.flatMap(skill => {
    if (skill.id === UNIVERSAL_SKILL_ID) return [];
    const fields = [skill.title, ...skill.frontmatter.kpiPatterns, ...skill.frontmatter.patterns];
    let strongest = 0;
    for (const [index, value] of fields.entries()) {
      const tokens = terms(value);
      for (const token of tokens) {
        const { key, cyrillic } = spelling(token);
        if (key.length < 7) continue;
        for (const query of input) {
          if (query.cyrillic === cyrillic || !query.key.startsWith(key.slice(0, 7))) continue;
          let common = 7;
          while (common < key.length && key[common] === query.key[common]) common++;
          if (Math.max(key.length, query.key.length) - common > 4) continue;
          // A title or a standalone applicability term is stronger than a
          // passing mention of related equipment in a multi-word expression.
          strongest = Math.max(strongest, common + (index === 0 || tokens.length === 1 ? 2 : 0));
        }
      }
    }
    return strongest ? [{ skill, strongest }] : [];
  }).sort((a, b) => b.strongest - a.strongest || a.skill.id.localeCompare(b.skill.id));
  return ranked.filter(item => item.strongest === ranked[0]?.strongest).slice(0, 2).map(item => item.skill);
}
