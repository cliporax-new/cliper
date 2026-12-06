/**
 * Stepped white-box headline for the "Kick style" letterbox layout —
 * a port of the Telegram bot's proven renderer (engine.make_screen_text_png
 * in ~/workspace/telegram-bot-project/engine.py, Isabella's approved
 * style4): a wide white bar for line 1 and a narrower centred white bar
 * for line 2, large heavy black text, box sitting at y=380 immediately
 * above the video band (y=610); the user's logo strip sits at y=1218
 * directly under the band.
 *
 * Rendering difference vs the bot (honest): the bot draws with PIL +
 * Noto Sans Condensed Black + Noto Color Emoji. This server has neither
 * PIL nor the Noto fonts and system packages are off-limits, so the box
 * is drawn with ffmpeg drawbox + drawtext using DejaVu Sans Bold (the
 * heavy font installed on the box). Geometry, sizing rules and content
 * rules are the bot's; emoji are stripped because DejaVu has no colour
 * emoji glyphs (they would render as boxes).
 */
import fs from "fs";

export const KICK_CANVAS_W = 1080;
export const KICK_CANVAS_H = 1920;
export const KICK_VIDEO_Y = 610;
export const KICK_VIDEO_W = 1080;
export const KICK_VIDEO_H = 608;
export const KICK_LOGO_Y = KICK_VIDEO_Y + KICK_VIDEO_H; // 1218
export const KICK_TEXT_BOX_Y = 380;

/** Candidate heavy fonts, in preference order (first existing file wins). */
const FONT_CANDIDATES = [
  "/usr/share/fonts/truetype/dejavu/DejaVuSans-Bold.ttf",
  "/usr/share/fonts/dejavu-sans-fonts/DejaVuSans-Bold.ttf",
  "/usr/share/fonts/truetype/noto/NotoSans-CondensedBlack.ttf",
];

let cachedFont: string | null | undefined;
export function headlineFontFile(): string | null {
  if (cachedFont !== undefined) return cachedFont;
  cachedFont = FONT_CANDIDATES.find((p) => {
    try { return fs.existsSync(p); } catch { return false; }
  }) ?? null;
  return cachedFont;
}

/** The bot's generic positive fallback lines (engine.default_screen_text) —
 *  used, and disclosed as generic, only when no clip-derived headline text
 *  is available. Positive framing only; no invented dialogue. */
export function genericHeadlineLines(streamerSlug: string | null | undefined): [string, string] {
  const name = (streamerSlug ?? "").trim() || "the streamer";
  return [`${name} live moments that`, "make the stream fun!"];
}

/** Remove characters the headline font cannot render (emoji/pictographs
 *  and control chars) and collapse whitespace. */
export function sanitizeHeadlineText(text: string): string {
  return text
    .replace(/[\u{1F000}-\u{1FAFF}\u{2600}-\u{27BF}\u{2B00}-\u{2BFF}\u{FE0F}\u{200D}]/gu, "")
    .replace(/[\u0000-\u001F\u007F]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * Split a headline sentence into the stepped box's two lines: hashtags
 * dropped, words balanced across the two lines near the middle. A short
 * sentence stays on line 1 with an empty line 2 (single-bar box).
 */
export function splitHeadlineLines(raw: string): [string, string] {
  const clean = sanitizeHeadlineText(raw.replace(/#[\p{L}\p{N}_]+/gu, " "));
  if (!clean) return ["", ""];
  const words = clean.split(" ");
  if (words.length <= 3 || clean.length <= 34) return [clean, ""];
  let best = 1;
  let bestDiff = Infinity;
  for (let i = 1; i < words.length; i++) {
    const diff = Math.abs(words.slice(0, i).join(" ").length - words.slice(i).join(" ").length);
    if (diff < bestDiff) { bestDiff = diff; best = i; }
  }
  return [words.slice(0, best).join(" "), words.slice(best).join(" ")];
}

/** Escape a string for use as a drawtext `text=` value inside a
 *  filter_complex passed as a single argv element (no shell involved).
 *
 *  The value is parsed TWICE before drawtext sees it — once by the
 *  filtergraph parser (which splits the graph on , and ;) and once by
 *  drawtext's option parser (which splits options on :) — and both
 *  parsers unescape backslash sequences and treat '...' as quoting in
 *  which a quote cannot be escaped. The text is therefore encoded in
 *  two passes:
 *   1. option-parser level: wrap in single quotes; a literal apostrophe
 *      is written as '\'' (close quote, escaped quote, reopen quote) —
 *      a plain \' inside quotes ENDS the quote and desyncs every
 *      following option (the drawtext "Option not found" failure that
 *      made apostrophe captions fall back to a plain band render);
 *      % becomes \% for drawtext's own text expansion and backslashes
 *      are doubled.
 *   2. filtergraph level: escape that result once more (backslash,
 *      quote, and the graph separators , ; [ ]) so the first parser
 *      hands the second parser the intact level-1 string.
 *  The returned string is the COMPLETE value, quotes included —
 *  callers must not add their own quotes around it. Verified to render
 *  byte-identically to drawtext textfile (no escaping) for text with
 *  apostrophes, colons, commas and percents. */
export function escapeDrawtext(text: string): string {
  const inner =
    "'" +
    text
      .replace(/\\/g, "\\\\")
      .replace(/%/g, "\\%")
      .replace(/'/g, "'\\''") +
    "'";
  return inner
    .replace(/\\/g, "\\\\")
    .replace(/'/g, "\\'")
    .replace(/,/g, "\\,")
    .replace(/;/g, "\\;")
    .replace(/\[/g, "\\[")
    .replace(/\]/g, "\\]");
}

/** Estimated rendered width of a line at a font size. DejaVu Sans Bold's
 *  average advance is ≈0.60 em for mixed-case text — deliberately a touch
 *  conservative so bars are never too narrow. Mirrors the bot's fit loop. */
export function estTextWidth(text: string, fontSize: number): number {
  return text.length * fontSize * 0.6;
}

export interface HeadlineLayout {
  fontSize: number;
  barW1: number;
  barW2: number;
  barH: number;
  x1: number;
  x2: number;
  y1: number;
  y2: number;
}

/** The bot's geometry rules: start at 84pt, shrink until both lines fit
 *  (line 1 ≤ 980px, line 2 ≤ 900px), floor 40pt; bar 1 near-full-width,
 *  bar 2 narrower and centred; padding 28px x, 16px y; 6px step gap. */
export function headlineLayout(line1: string, line2: string): HeadlineLayout {
  let size = 84;
  while (
    size > 40 &&
    (estTextWidth(line1, size) > 980 || (line2 !== "" && estTextWidth(line2, size) > 900))
  ) {
    size -= 4;
  }
  const padX = 28;
  const padY = 16;
  const gap = 6;
  const barW1 = Math.min(KICK_CANVAS_W - 24, Math.max(Math.ceil(estTextWidth(line1, size)) + padX * 2, 700));
  const barW2 = line2
    ? Math.min(barW1 - 60, Math.max(Math.ceil(estTextWidth(line2, size)) + padX * 2, 420))
    : 0;
  const barH = size + padY * 2;
  return {
    fontSize: size,
    barW1,
    barW2,
    barH,
    x1: Math.round((KICK_CANVAS_W - barW1) / 2),
    x2: Math.round((KICK_CANVAS_W - barW2) / 2),
    y1: KICK_TEXT_BOX_Y,
    y2: KICK_TEXT_BOX_Y + barH + gap,
  };
}

/**
 * Filter-complex fragment drawing the stepped box + text onto a labelled
 * stream. Returns null when there is no usable headline text or no font —
 * the caller then renders without a headline (and says so).
 */
export function headlineFilters(opts: {
  inLabel: string;
  outLabel: string;
  line1: string;
  line2: string;
}): string | null {
  const font = headlineFontFile();
  if (!font || !opts.line1) return null;
  const L = headlineLayout(opts.line1, opts.line2);
  const parts: string[] = [];
  let cur = opts.inLabel;
  const step = (filter: string, next: string) => {
    parts.push(`[${cur}]${filter}[${next}]`);
    cur = next;
  };
  step(`drawbox=x=${L.x1}:y=${L.y1}:w=${L.barW1}:h=${L.barH}:color=white:t=fill`, "hl1");
  step(
    `drawtext=fontfile='${font}':text=${escapeDrawtext(opts.line1)}:fontsize=${L.fontSize}:fontcolor=black:x=(w-text_w)/2:y=${L.y1 + 16}`,
    "hl2",
  );
  if (opts.line2) {
    step(`drawbox=x=${L.x2}:y=${L.y2}:w=${L.barW2}:h=${L.barH}:color=white:t=fill`, "hl3");
    step(
      `drawtext=fontfile='${font}':text=${escapeDrawtext(opts.line2)}:fontsize=${L.fontSize}:fontcolor=black:x=(w-text_w)/2:y=${L.y2 + 16}`,
      "hl4",
    );
  }
  // Rename the final label to the requested outLabel.
  const last = parts.pop()!;
  parts.push(last.replace(/\[[^\]]+\]$/, `[${opts.outLabel}]`));
  return parts.join(";");
}

/**
 * The Kick-style video-band chain (no labels): scale/crop the source to
 * the 1080x608 band and apply the bot's slow zoom — zoompan with d=1 and
 * the output-frame counter driving z from 1.00 to 1.12 (d>1 would
 * multiply the frame count; the trap is documented in the bot's code).
 */
export function kickBandChain(clipFrames: number): string {
  const frames = Math.max(1, Math.round(clipFrames));
  return (
    `scale=${KICK_VIDEO_W}:${KICK_VIDEO_H}:force_original_aspect_ratio=increase,` +
    `crop=${KICK_VIDEO_W}:${KICK_VIDEO_H},fps=30,` +
    `zoompan=z='1+0.12*on/${frames}':d=1:s=${KICK_VIDEO_W}x${KICK_VIDEO_H}:fps=30`
  );
}
