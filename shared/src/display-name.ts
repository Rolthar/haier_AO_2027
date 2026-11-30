/**
 * Leaderboard display names: a first name or nickname, 1 to 12 characters (Unicode code points),
 * made of letters, digits, spaces, hyphens and apostrophes, and passed by the profanity filter.
 */
import {
  DataSet,
  englishDataset,
  englishRecommendedTransformers,
  pattern,
  RegExpMatcher,
} from "obscenity";
import {
  DISPLAY_NAME_HAS_LETTER_OR_DIGIT,
  DISPLAY_NAME_MAX_LENGTH,
  DISPLAY_NAME_PATTERN,
} from "./common.ts";

export { DISPLAY_NAME_MAX_LENGTH };

export type DisplayNameRejection = "empty" | "too_long" | "invalid_characters" | "profanity";

export type DisplayNameCheck =
  | { ok: true; name: string }
  | { ok: false; reason: DisplayNameRejection; message: string };

const MESSAGES: Record<DisplayNameRejection, string> = {
  empty: "Enter a first name or nickname.",
  too_long: `Use ${DISPLAY_NAME_MAX_LENGTH} characters or fewer.`,
  invalid_characters: "Use letters, numbers, spaces, hyphens and apostrophes only.",
  profanity: "Please choose a different name.",
};

/** Australian slang and slurs that the English dataset does not cover. `|x|` = whole word. */
const AU_EXTRA_PATTERNS = [
  pattern`tosser`,
  pattern`bellend`,
  pattern`knobhead`,
  pattern`fuckwit`,
  pattern`poofter`,
  pattern`|poof|`,
  pattern`boong`,
  pattern`|wog|`,
  pattern`|coon|`,
  pattern`|slag|`,
  pattern`skank`,
  pattern`|perv|`,
  pattern`|perve|`,
  pattern`|root|`,
  pattern`rooting`,
  pattern`|rooter|`,
  pattern`|jap|`,
  pattern`|japs|`,
  pattern`gook`,
  pattern`|paki|`,
  pattern`|pakis|`,
  pattern`|spic|`,
  pattern`|spics|`,
  pattern`kunt`,
  pattern`fcuk`,
  pattern`phuck`,
  pattern`hitler`,
  pattern`nazi`,
  pattern`|hoe|`,
  pattern`|hoes|`,
  pattern`|mong|`,
  pattern`|nonce|`,
];

/** Substrings of real names that the English dataset would otherwise flag. */
const NAME_WHITELIST = ["dickson", "dickens", "analise", "annalise", "cumming", "cummings"];

/**
 * Whole words that are real names. A match that lies entirely inside one of these words is
 * ignored, so "Dick" passes but "Dickhead" does not.
 */
const ALLOWED_NAME_WORDS = new Set([
  "dick",
  "shitij",
  "shitika",
  "bích",
  "bich",
  "semen",
  "semenya",
  "rapee",
  "fuk",
  "fukuda",
]);

const matcher = new RegExpMatcher({
  ...new DataSet<{ originalWord: string }>()
    .addAll(englishDataset)
    .addPhrase((p) => {
      for (const extra of AU_EXTRA_PATTERNS) p.addPattern(extra);
      for (const name of NAME_WHITELIST) p.addWhitelistedTerm(name);
      return p.setMetadata({ originalWord: "au-extra" });
    })
    .build(),
  ...englishRecommendedTransformers,
});

/**
 * Tidies a typed name: Unicode NFC, the long s (ſ) made plain, curly apostrophes and dashes made
 * plain, whitespace collapsed and trimmed.
 */
export function normaliseDisplayName(input: string): string {
  return input
    .normalize("NFC")
    .replace(/\u017F/g, "s")
    .replace(/[\u2018\u2019\u02BC`\u00B4]/g, "'")
    .replace(/[\u2010-\u2015\u2212]/g, "-")
    .replace(/\s+/gu, " ")
    .trim();
}

const SEPARATOR = /[ '-]/u;

/** True if a blocked word is found, ignoring matches inside an allowed real name. */
function hasBlockedMatch(text: string): boolean {
  const words: { start: number; end: number; allowed: boolean }[] = [];
  let start = 0;
  for (const word of text.split(SEPARATOR)) {
    const end = start + word.length - 1;
    words.push({ start, end, allowed: ALLOWED_NAME_WORDS.has(word.toLowerCase()) });
    start = end + 2;
  }
  return matcher
    .getAllMatches(text)
    .some((m) => !words.some((w) => w.allowed && m.startIndex >= w.start && m.endIndex <= w.end));
}

/**
 * True if the text contains a blocked word. When every space, hyphen or apostrophe separated
 * part is a single character ("F u c k"), the joined-up text is checked too; otherwise it is not,
 * so names like "Kas Hit" pass.
 */
export function containsProfanity(text: string): boolean {
  const normalised = text.normalize("NFC").replace(/\u017F/g, "s");
  if (hasBlockedMatch(normalised)) return true;
  const parts = normalised.split(SEPARATOR).filter((p) => p.length > 0);
  const spelledOut = parts.length > 1 && parts.every((p) => [...p].length === 1);
  return spelledOut && hasBlockedMatch(parts.join(""));
}

/** Normalises and checks a display name. On success, `name` is the value to store. */
export function checkDisplayName(input: string): DisplayNameCheck {
  const name = normaliseDisplayName(input);
  const reject = (reason: DisplayNameRejection): DisplayNameCheck => ({
    ok: false,
    reason,
    message: MESSAGES[reason],
  });

  if (name.length === 0) return reject("empty");
  if ([...name].length > DISPLAY_NAME_MAX_LENGTH) return reject("too_long");
  if (!DISPLAY_NAME_PATTERN.test(name) || !DISPLAY_NAME_HAS_LETTER_OR_DIGIT.test(name)) {
    return reject("invalid_characters");
  }
  if (containsProfanity(name)) return reject("profanity");
  return { ok: true, name };
}
