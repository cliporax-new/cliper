/**
 * Content-based headline text for the Kick stepped white-box.
 *
 * Why this exists: the headline used to be the first lines of the
 * template caption generator (lib/captions.ts) — a fixed rotation of
 * generic hooks ("Wait for it…", "…seconds you'll watch twice") picked
 * by a hash of the source URL, so every clip from the same VOD wore the
 * same unrelated line. Isabella's rule is that the screen text must be
 * written FROM the video itself.
 *
 * Priority order (first hit wins, and the caller logs which was used):
 *   1. transcript — the clip window's own Deepgram transcript: the
 *      best-scoring real sentence spoken in the clip, lightly formatted.
 *      Deterministic (no LLM): the site's Gemini writer exists but has
 *      no API key configured on this deployment, so it cannot be used.
 *   2. title — a positive moment line anchored to the VOD's real title
 *      (e.g. "N3on x 2Chainz — a moment to remember!").
 *   3. null — the caller falls back to the disclosed generic lines in
 *      steppedHeadline.genericHeadlineLines.
 *
 * Style rules (hard): one catchy sentence that splits into exactly the
 * stepped box's two lines; positive framing only — any candidate
 * containing a banned negative/violent/profane word is rejected, never
 * sanitised into place; no invented dialogue (transcript lines are the
 * speakers' own words, title lines only frame the real title).
 */
import { headlineLayout, sanitizeHeadlineText, splitHeadlineLines } from "./steppedHeadline";

export type HeadlineSource = "transcript" | "title" | "generic";

export interface ContentHeadline {
  /** The one-sentence headline (before the two-line split). */
  sentence: string;
  /** The stepped box's two lines — both non-empty. */
  lines: [string, string];
  source: Exclude<HeadlineSource, "generic">;
}

/** Negativity / violence / profanity / crime vocabulary. A headline
 *  candidate containing any of these words is rejected outright. */
const BANNED_WORDS = new Set([
  "kill", "kills", "killed", "killing", "killer", "dead", "death", "die", "dies", "dying",
  "murder", "murdered", "suicide", "suicidal",
  "hate", "hates", "hated", "hating", "hatred",
  "fight", "fights", "fighting", "fought", "punch", "punches", "punched", "slap", "slaps", "slapped",
  "attack", "attacks", "attacked", "war", "wars", "gun", "guns", "shoot", "shoots", "shooting", "shot",
  "blood", "bloody", "stab", "stabbed", "bomb", "explosion",
  "stupid", "idiot", "idiots", "dumb", "moron", "loser", "losers", "ugly",
  "fuck", "fucking", "fucked", "shit", "shitty", "bitch", "bitches", "bastard", "asshole",
  "dick", "pussy", "whore", "slut", "retard", "retarded", "nigger", "nigga",
  "drugs", "drug", "cocaine", "heroin", "drunk", "arrest", "arrested", "jail", "prison",
  "steal", "steals", "stole", "stolen", "robbed", "robbery", "scam", "scams", "scammed", "scammer",
  "angry", "rage", "raging", "furious", "revenge", "destroy", "destroyed", "destroys",
  "sucks", "suck", "sucked", "crap", "damn", "dammit", "hell",
]);

/** Excitement / praise vocabulary — candidates containing these are
 *  preferred, because the headline must praise the moment. */
const HYPE_WORDS = new Set([
  "wow", "amazing", "incredible", "unbelievable", "insane", "crazy", "epic", "legendary",
  "beautiful", "perfect", "awesome", "fantastic", "brilliant", "hilarious", "funniest", "funny",
  "clutch", "genius", "magical", "greatest", "best", "love", "loves", "loved", "lovely",
  "win", "wins", "winning", "won", "champion", "champions", "dream", "finally", "happy",
  "proud", "wild", "fire", "lit", "goat", "king", "queen", "star", "hero",
  "dance", "dancing", "sing", "singing", "laugh", "laughing", "laughs", "smile",
  "party", "celebrate", "celebrating", "surprise", "surprised", "omg", "god",
  "incredible", "great", "gold", "golden", 
]);

/** Stream-management chatter — real speech, but never headline material. */
const CHATTER_PHRASES = [
  "subscribe", "follow me", "follow the stream", "donation", "donate", "shoutout",
  "shout out", "link in", "sponsored", "sponsor", "promo code", "check out my",
  "discord server", "thank you for watching", "welcome back", "in this video",
  "streamlabs", "nightbot", "bits", "sub goal",
];

/** Sentence-initial negative imperatives — rejected, not reworded. */
const NEGATIVE_STARTS = new Set([
  "don't", "dont", "can't", "cant", "won't", "wont", "didn't", "doesn't",
  "isn't", "aren't", "couldn't", "shouldn't", "wouldn't", "stop", "never",
  "no", "not", "nevermind",
]);

/** Pure-noise fillers that are safe to strip from a sentence's head. */
const NOISE_FILLERS = new Set(["um", "uh", "umm", "uhh", "er", "erm", "hmm", "mm", "mhm"]);

export function containsBannedWord(text: string): boolean {
  const tokens = text.toLowerCase().split(/[^a-z0-9']+/).filter(Boolean);
  return tokens.some((t) => BANNED_WORDS.has(t.replace(/^'+|'+$/g, "")));
}

function wordTokens(text: string): string[] {
  return text.split(/\s+/).filter(Boolean);
}

/** Split running transcript text into candidate sentences. Deepgram
 *  output is punctuated, but long run-ons are clause-chunked so a
 *  40-word ramble never becomes a headline. */
export function splitSentences(text: string): string[] {
  const norm = text.replace(/\s+/g, " ").trim();
  if (!norm) return [];
  const parts = norm.split(/(?<=[.!?…])\s+/).map((s) => s.trim()).filter(Boolean);
  const out: string[] = [];
  for (const p of parts) {
    const words = wordTokens(p);
    if (words.length <= 16) {
      out.push(p);
      continue;
    }
    // Run-on: accumulate comma clauses into ≤13-word chunks.
    let buf: string[] = [];
    for (const clause of p.split(/,\s*/)) {
      const cw = wordTokens(clause);
      if (buf.length > 0 && buf.length + cw.length > 13) {
        out.push(buf.join(" "));
        buf = [];
      }
      buf.push(...cw);
      if (buf.length >= 9) {
        out.push(buf.join(" "));
        buf = [];
      }
    }
    if (buf.length >= 4) out.push(buf.join(" "));
  }
  return out;
}

interface Candidate {
  text: string;
  score: number;
}

function scoreCandidate(raw: string): Candidate | null {
  let text = sanitizeHeadlineText(raw.replace(/^["“”']+|["“”']+$/g, "").trim());
  if (!text) return null;
  const lower = text.toLowerCase();
  if (CHATTER_PHRASES.some((p) => lower.includes(p))) return null;
  if (containsBannedWord(text)) return null;

  let words = wordTokens(text);
  // Negative imperatives ("Don't…", "Can't…", "Stop…") are the opposite
  // of the positive framing the headline must carry — reject outright.
  const firstToken = words[0]?.toLowerCase().replace(/[^a-z']/g, "") ?? "";
  if (NEGATIVE_STARTS.has(firstToken)) return null;
  // Strip leading noise fillers, then one leading conjunction.
  while (words.length > 5 && NOISE_FILLERS.has(words[0].toLowerCase().replace(/[^a-z]/g, ""))) {
    words = words.slice(1);
  }
  if (words.length > 5 && ["so", "and", "but", "like", "well"].includes(words[0].toLowerCase().replace(/[^a-z]/g, ""))) {
    words = words.slice(1);
  }
  text = words.join(" ");
  if (words.length < 4 || words.length > 16) return null;
  if (text.length < 14) return null;

  let score = 0;
  if (words.length >= 6 && words.length <= 12) score += 3;
  else if (words.length >= 5) score += 1;
  for (const w of words) {
    const t = w.toLowerCase().replace(/[^a-z']/g, "");
    if (HYPE_WORDS.has(t)) score += 2;
  }
  if (/!$/.test(text)) score += 2;
  if (/\?$/.test(text)) score -= 3;
  // A capitalised name mid-sentence or a number makes the line specific
  // to this clip rather than interchangeable hype.
  if (words.slice(1).some((w) => /^[A-Z][a-z]/.test(w))) score += 2;
  if (words.some((w) => /\d/.test(w))) score += 1;
  return { text, score };
}

/** Capitalise, drop a trailing full stop, and cap the length so the
 *  stepped box keeps a readable font size (the renderer shrinks to fit,
 *  but a short line renders big — the bot's style). */
export function formatHeadlineSentence(text: string): string {
  let s = text.replace(/\s+/g, " ").trim();
  if (!s) return s;
  s = s.charAt(0).toUpperCase() + s.slice(1);
  s = s.replace(/\.+$/, "");
  if (s.length > 78) {
    const cut = s.slice(0, 78);
    const idx = cut.lastIndexOf(" ");
    s = (idx > 40 ? cut.slice(0, idx) : cut).replace(/[,;:\s]+$/, "");
  }
  return s;
}

/** Positive tails used ONLY to reach the two-line style when the chosen
 *  sentence is too short to split — framing, never invented content. */
const PRAISE_TAILS = [
  " — what a moment!",
  " — pure gold!",
  " — we love to see it!",
  " — too good!",
];

/** Per-character advance widths (em) for DejaVu Sans Bold, deliberately
 *  pessimistic. The renderer's own estimator (0.60 em flat) UNDERSTATES
 *  this font for wide-glyph strings (m/w/em-dash) — measured on the box:
 *  a line estimated at 900px rendered 949px wide, spilling black text
 *  past the white bar onto the black background where it vanishes.
 *  Headlines generated here must fit INSIDE the bar, so they are
 *  validated with this model against the layout's own bar widths. */
function charEm(ch: string): number {
  if (ch === " ") return 0.31;
  if ("ilftfj.,'!?:;()[]|".includes(ch)) return 0.4;
  if (ch === "m" || ch === "w") return 0.97;
  if (ch === "M" || ch === "W") return 1.02;
  if (ch === "\u2014") return 1.0;
  if (ch === "-") return 0.42;
  if (ch >= "0" && ch <= "9") return 0.64;
  if (ch === "I") return 0.3;
  if (ch === "J") return 0.52;
  if (ch >= "A" && ch <= "Z") return 0.74;
  return 0.65;
}

export function pessimisticTextWidth(text: string, fontSize: number): number {
  let em = 0;
  for (const ch of text) em += charEm(ch);
  return em * fontSize;
}

/** True when both lines render INSIDE their white bars (the layout's
 *  28px side padding preserved) at a readable size. */
export function headlineFitsBox(lines: [string, string]): boolean {
  if (!lines[0]) return false;
  const L = headlineLayout(lines[0], lines[1]);
  if (L.fontSize < 48) return false;
  if (pessimisticTextWidth(lines[0], L.fontSize) > L.barW1 - 56) return false;
  if (lines[1] && pessimisticTextWidth(lines[1], L.fontSize) > L.barW2 - 56) return false;
  return true;
}

/** Split a sentence into the two box lines, shortening it word by word
 *  (from the end) until the rendered text fits inside the bars. */
function splitOptions(words: string[]): Array<[string, string]> {
  const out: Array<[string, string]> = [];
  for (let i = 2; i <= words.length - 1; i++) {
    out.push([words.slice(0, i).join(" "), words.slice(i).join(" ")]);
  }
  // Most balanced split first — that is the stepped style's look.
  return out.sort(
    (a, b) => Math.abs(a[0].length - a[1].length) - Math.abs(b[0].length - b[1].length),
  );
}

function fitToBox(
  sentence: string,
  clipIndex: number,
): { sentence: string; lines: [string, string] } | null {
  let base = sentence;
  for (let attempt = 0; attempt < 8; attempt++) {
    // Display variants: the sentence itself, plus praise-tailed forms
    // when it is too short to split into two lines on its own.
    const displays = [base];
    if (!splitHeadlineLines(base)[1]) {
      for (let k = 0; k < PRAISE_TAILS.length; k++) {
        displays.push(base.replace(/[.!?]+$/, "") + PRAISE_TAILS[(clipIndex + k) % PRAISE_TAILS.length]);
      }
    }
    for (const disp of displays) {
      const words = disp.replace(/[.!?]+$/, "").split(" ").filter(Boolean);
      if (words.length < 3) continue;
      const balanced = splitHeadlineLines(disp);
      const options = splitOptions(words);
      const ordered: Array<[string, string]> = balanced[1]
        ? [balanced, ...options.filter((o) => o[0] !== balanced[0] || o[1] !== balanced[1])]
        : options;
      for (const lines of ordered) {
        if (headlineFitsBox(lines)) return { sentence: disp, lines };
      }
    }
    const words = base.replace(/[.!?]+$/, "").split(" ").filter(Boolean);
    if (words.length <= 5) return null;
    base = formatHeadlineSentence(words.slice(0, -1).join(" "));
    if (!base) return null;
  }
  return null;
}

/** A transcript line must clear this score — bare length points alone
 *  (a mundane or ASR-garbled sentence) fall through to the title. */
const MIN_TRANSCRIPT_SCORE = 4;

/** Best headline sentence from the clip window's own transcript. */
export function transcriptHeadline(
  transcriptText: string | null | undefined,
  clipIndex = 0,
  usedSentences?: Set<string>,
): { sentence: string; lines: [string, string] } | null {
  if (!transcriptText || !transcriptText.trim()) return null;
  const candidates = splitSentences(transcriptText)
    .map(scoreCandidate)
    .filter((c): c is Candidate => c !== null)
    .sort((a, b) => b.score - a.score);
  for (const c of candidates) {
    if (c.score < MIN_TRANSCRIPT_SCORE) continue;
    const sentence = formatHeadlineSentence(c.text);
    if (!sentence) continue;
    if (usedSentences?.has(sentence.toLowerCase())) continue;
    const fitted = fitToBox(sentence, clipIndex);
    if (!fitted) continue;
    // fitToBox may shorten the sentence \u2014 dedupe on what will actually
    // be rendered, not only on the untruncated candidate.
    if (usedSentences?.has(fitted.sentence.toLowerCase())) continue;
    return fitted;
  }
  return null;
}

/** Clean a Kick VOD title for use in a headline: drop platform
 *  suffixes and dates, cap the length at a word boundary. */
export function cleanVodTitle(raw: string | null | undefined): string {
  if (!raw) return "";
  let t = sanitizeHeadlineText(raw);
  t = t.replace(/\s*[|·•]\s*(kick|kick\.com)\s*$/i, "");
  t = t.replace(/\s+[-–—]\s*(kick|kick\.com)\s*$/i, "");
  t = t.replace(/\b(19|20)\d{2}[-/]\d{1,2}[-/]\d{1,2}\b/g, " ");
  t = t.replace(/\s+/g, " ").trim();
  if (t.length > 44) {
    const cut = t.slice(0, 44);
    const idx = cut.lastIndexOf(" ");
    t = (idx > 20 ? cut.slice(0, idx) : cut).trim();
  }
  return t;
}

const TITLE_SUFFIXES = [
  " \u2014 pure fun!",
  " \u2014 what a moment!",
  " live moments!",
  " live!",
];

const TITLE_TEMPLATES: Array<(t: string) => string> = [
  (t) => `${t} — a moment to remember!`,
  (t) => `${t} bringing the best vibes!`,
  (t) => `Best of ${t} — pure fun!`,
  (t) => `${t} — the stream we love!`,
];

/** Positive moment line anchored to the VOD's real title. */
export function titleHeadline(
  vodTitle: string | null | undefined,
  channelName?: string | null,
  clipIndex = 0,
  usedSentences?: Set<string>,
): { sentence: string; lines: [string, string] } | null {
  const t = cleanVodTitle(vodTitle);
  if (t.length < 3) return null;
  if (containsBannedWord(t)) return null;
  // A "title" that is just the channel name carries no moment info.
  if (channelName && t.toLowerCase() === channelName.trim().toLowerCase()) return null;
  const sentences: string[] = [];
  for (let k = 0; k < TITLE_TEMPLATES.length; k++) {
    sentences.push(TITLE_TEMPLATES[(clipIndex + k) % TITLE_TEMPLATES.length](t));
  }
  // Compact forms, for titles whose full template cannot fit the box.
  for (let k = 0; k < TITLE_SUFFIXES.length; k++) {
    sentences.push(`${t}${TITLE_SUFFIXES[(clipIndex + k) % TITLE_SUFFIXES.length]}`);
  }
  for (const raw of sentences) {
    const sentence = formatHeadlineSentence(raw);
    if (!sentence) continue;
    if (usedSentences?.has(sentence.toLowerCase())) continue;
    const fitted = fitToBox(sentence, clipIndex);
    if (!fitted) continue;
    // fitToBox may shorten the sentence \u2014 dedupe on what will actually
    // be rendered, not only on the untruncated candidate.
    if (usedSentences?.has(fitted.sentence.toLowerCase())) continue;
    return fitted;
  }
  return null;
}

/**
 * The headline for one clip, from the clip's own content. Returns null
 * when neither the transcript nor the title yields a usable line — the
 * caller then uses (and discloses) the generic fallback.
 */
export function buildContentHeadline(opts: {
  transcriptText?: string | null;
  vodTitle?: string | null;
  channelName?: string | null;
  clipIndex?: number;
  usedSentences?: Set<string>;
}): ContentHeadline | null {
  const clipIndex = opts.clipIndex ?? 0;
  const fromTranscript = transcriptHeadline(opts.transcriptText, clipIndex, opts.usedSentences);
  if (fromTranscript) return { ...fromTranscript, source: "transcript" };
  const fromTitle = titleHeadline(opts.vodTitle, opts.channelName, clipIndex, opts.usedSentences);
  if (fromTitle) return { ...fromTitle, source: "title" };
  return null;
}
