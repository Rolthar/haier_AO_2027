/**
 * Leaderboard display names: a first name or nickname, 1 to 12 characters, made of letters,
 * digits, spaces, hyphens and apostrophes, and passed by the profanity filter.
 */
import {
  DataSet,
  englishDataset,
  englishRecommendedTransformers,
  pattern,
  RegExpMatcher,
} from "obscenity";

export const DISPLAY_NAME_MAX_LENGTH = 12;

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
];

/** Real names that the English dataset would otherwise flag. */
const NAME_WHITELIST = ["dickson", "dickens", "analise", "annalise", "cumming", "cummings"];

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

const ALLOWED = /^[\p{L}\p{M}0-9 '-]+$/u;
const HAS_LETTER_OR_DIGIT = /[\p{L}0-9]/u;

/**
 * Tidies a typed name: Unicode NFC, curly apostrophes and dashes made plain, whitespace
 * collapsed and trimmed.
 */
export function normaliseDisplayName(input: string): string {
  return input
    .normalize("NFC")
    .replace(/[\u2018\u2019\u02BC`\u00B4]/g, "'")
    .replace(/[\u2010-\u2015\u2212]/g, "-")
    .replace(/\s+/gu, " ")
    .trim();
}

/** True if the text contains a blocked word, including with spaces or punctuation removed. */
export function containsProfanity(text: string): boolean {
  const compact = text.replace(/[^\p{L}0-9]/gu, "");
  return matcher.hasMatch(text) || (compact !== text && matcher.hasMatch(compact));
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
  if (name.length > DISPLAY_NAME_MAX_LENGTH) return reject("too_long");
  if (!ALLOWED.test(name) || !HAS_LETTER_OR_DIGIT.test(name)) return reject("invalid_characters");
  if (containsProfanity(name)) return reject("profanity");
  return { ok: true, name };
}
