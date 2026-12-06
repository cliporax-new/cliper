/**
 * Per-user brand logo overlay for rendered clips (Kick Streamer Clipper
 * add-on). The product pattern — one saved logo per user, applied
 * automatically, explicit "No Logo" opt-out — is replicated from the
 * Telegram bot (bot.py handle_logo_upload / db.set_logo); size, position
 * and opacity controls are new here (the bot has none).
 *
 * This module only builds ffmpeg filter fragments; storage lives in
 * routes/logos.ts (user_logos table) and the render integration in
 * routes/videoTools.ts.
 */

export const LOGO_POSITIONS = ["bottom-center", "bottom-left", "bottom-right"] as const;
export type LogoPosition = (typeof LOGO_POSITIONS)[number];

export function isLogoPosition(v: unknown): v is LogoPosition {
  return typeof v === "string" && (LOGO_POSITIONS as readonly string[]).includes(v);
}

/** Clamp user logo settings into the supported ranges. */
export function clampLogoSettings(input: {
  sizePct?: unknown;
  position?: unknown;
  opacity?: unknown;
}): { sizePct: number; position: LogoPosition; opacity: number } {
  const sizePct = typeof input.sizePct === "number" && Number.isFinite(input.sizePct)
    ? Math.min(60, Math.max(5, Math.round(input.sizePct)))
    : 18;
  const position = isLogoPosition(input.position) ? input.position : "bottom-center";
  const opacity = typeof input.opacity === "number" && Number.isFinite(input.opacity)
    ? Math.min(100, Math.max(10, Math.round(input.opacity)))
    : 100;
  return { sizePct, position, opacity };
}

/** Pixel width of the logo on a frame of the given width. */
export function logoWidthPx(frameWidth: number, sizePct: number): number {
  return Math.max(24, Math.round((frameWidth * sizePct) / 100));
}

/**
 * ffmpeg overlay x/y expressions for a logo position in the lower area of
 * the frame. Expressions (main_w/main_h/overlay_w/overlay_h) keep the
 * placement correct at any output resolution. The bottom margin keeps the
 * logo clear of the subtitle zone burned by lib/subtitleBurn.ts (captions
 * sit in the lower fifth with MarginV ≈ 19% of frame height — the logo
 * hugs the very bottom edge area below the caption line's safe zone on
 * full-frame renders and never overlaps the video action).
 */
export function logoOverlayXY(position: LogoPosition): { x: string; y: string } {
  const y = "main_h-overlay_h-(main_h*0.035)";
  switch (position) {
    case "bottom-left":
      return { x: "main_w*0.03", y };
    case "bottom-right":
      return { x: "main_w-overlay_w-(main_w*0.03)", y };
    case "bottom-center":
    default:
      return { x: "(main_w-overlay_w)/2", y };
  }
}

/**
 * Filter-complex fragment that scales + fades the logo input and overlays
 * it onto the labelled base video.
 *   inLabel: label of the base video stream (e.g. "v")
 *   logoInputIdx: ffmpeg input index of the logo image
 *   outLabel: label for the composed stream
 */
export function logoOverlayChain(opts: {
  inLabel: string;
  logoInputIdx: number;
  outLabel: string;
  frameWidth: number;
  sizePct: number;
  opacity: number;
  position: LogoPosition;
}): string {
  const w = logoWidthPx(opts.frameWidth, opts.sizePct);
  const aa = (opts.opacity / 100).toFixed(3);
  const { x, y } = logoOverlayXY(opts.position);
  return (
    `[${opts.logoInputIdx}:v]scale=${w}:-1,format=rgba,colorchannelmixer=aa=${aa}[__logo];` +
    `[${opts.inLabel}][__logo]overlay=${x}:${y}[${opts.outLabel}]`
  );
}

/** Magic-byte check for the supported logo image formats. */
export function detectLogoMime(buf: Buffer): "image/png" | "image/jpeg" | "image/webp" | null {
  if (buf.length >= 8 && buf[0] === 0x89 && buf[1] === 0x50 && buf[2] === 0x4e && buf[3] === 0x47) {
    return "image/png";
  }
  if (buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) {
    return "image/jpeg";
  }
  if (
    buf.length >= 12 &&
    buf.toString("ascii", 0, 4) === "RIFF" &&
    buf.toString("ascii", 8, 12) === "WEBP"
  ) {
    return "image/webp";
  }
  return null;
}

/** Cap chosen so the base64 data-URL upload stays under the app's 1 MB
 *  JSON body limit (app.ts) without touching global config. */
export const MAX_LOGO_BYTES = 700_000;
