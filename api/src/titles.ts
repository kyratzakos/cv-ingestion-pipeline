// Mirrors ingest/ingest/titles.py; both are checked against
// fixtures/normalization-cases.json, so change them together.

export const SENIORITIES = ["junior", "mid", "senior", "lead", "principal"] as const;
export type Seniority = (typeof SENIORITIES)[number];

export interface NormalizedTitle {
  normalized_title: string;
  seniority: Seniority | null;
}

const NOISE = [
  /\((?:[a-z]\s*\/\s*)+[a-z]\)/g,
  /\((?:\d+%\s*)?(?:remote|hybrid|on-?site)\)/g,
  /\[[^\]]*\]/g,
  /!+/g,
  /(?:^|\s)[-–—|]\s*(?:remote|hybrid|on-?site|urgent)\b/g,
  /\burgent\b/g,
];

const SENIORITY_PATTERNS: [RegExp, Seniority][] = [
  [/\b(?:jr\b\.?|junior\b)/g, "junior"],
  [/\bmid(?:[-\s]?level)?\b/g, "mid"],
  [/\b(?:sr\b\.?|senior\b)/g, "senior"],
  [/\blead\b/g, "lead"],
  [/\bprincipal\b/g, "principal"],
];

const ABBREVIATIONS: [RegExp, string][] = [
  [/\beng\b\.?/g, "engineer"],
  [/\bdev\b\.?/g, "developer"],
];

const EDGE_PUNCTUATION = /^[\s\-–—|,:]+|[\s\-–—|,:]+$/g;
const WHITESPACE = /\s+/g;

export function normalizeTitle(raw: string): NormalizedTitle {
  let title = raw.toLowerCase();
  for (const pattern of NOISE) title = title.replace(pattern, " ");

  let seniority: Seniority | null = null;
  let firstAt = Infinity;
  for (const [pattern, level] of SENIORITY_PATTERNS) {
    const at = title.search(pattern);
    if (at >= 0 && at < firstAt) [seniority, firstAt] = [level, at];
  }
  for (const [pattern] of SENIORITY_PATTERNS) title = title.replace(pattern, " ");

  for (const [pattern, replacement] of ABBREVIATIONS) title = title.replace(pattern, replacement);

  title = title.replace(WHITESPACE, " ").replace(EDGE_PUNCTUATION, "");
  return { normalized_title: title, seniority };
}
