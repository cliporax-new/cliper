/**
 * Unit tests for the per-user logo overlay helpers (lib/logoOverlay.ts)
 * and the stepped-headline renderer (lib/steppedHeadline.ts) — pure
 * filter-string/geometry logic, no ffmpeg or filesystem involved except
 * the font probe (asserted loosely: a path or null, never a throw).
 */
import { describe, it, expect } from "vitest";
import {
  clampLogoSettings,
  detectLogoMime,
  logoOverlayChain,
  logoOverlayXY,
  logoWidthPx,
} from "../lib/logoOverlay";
import {
  KICK_LOGO_Y,
  KICK_TEXT_BOX_Y,
  escapeDrawtext,
  genericHeadlineLines,
  headlineLayout,
  kickBandChain,
  sanitizeHeadlineText,
  splitHeadlineLines,
} from "../lib/steppedHeadline";

describe("logoOverlay", () => {
  it("clamps size/opacity and defaults the position", () => {
    expect(clampLogoSettings({ sizePct: 500, opacity: 1, position: "top" }))
      .toEqual({ sizePct: 60, position: "bottom-center", opacity: 10 });
    expect(clampLogoSettings({})).toEqual({ sizePct: 18, position: "bottom-center", opacity: 100 });
  });

  it("computes logo width from frame width and size %", () => {
    expect(logoWidthPx(1080, 18)).toBe(194);
    expect(logoWidthPx(720, 50)).toBe(360);
  });

  it("keeps every position in the lower area of the frame", () => {
    for (const pos of ["bottom-center", "bottom-left", "bottom-right"] as const) {
      const { x, y } = logoOverlayXY(pos);
      expect(y).toContain("main_h-overlay_h");
      expect(x.length).toBeGreaterThan(0);
    }
    expect(logoOverlayXY("bottom-center").x).toBe("(main_w-overlay_w)/2");
  });

  it("builds a labelled filter-complex chain with opacity", () => {
    const chain = logoOverlayChain({
      inLabel: "v", logoInputIdx: 1, outLabel: "vout",
      frameWidth: 1080, sizePct: 20, opacity: 80, position: "bottom-right",
    });
    expect(chain).toContain("[1:v]scale=216:-1");
    expect(chain).toContain("colorchannelmixer=aa=0.800");
    expect(chain).toContain("[v][__logo]overlay=");
    expect(chain).toContain("[vout]");
  });

  it("detects PNG/JPEG/WEBP by magic bytes and rejects other files", () => {
    expect(detectLogoMime(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))).toBe("image/png");
    expect(detectLogoMime(Buffer.from([0xff, 0xd8, 0xff, 0xe0]))).toBe("image/jpeg");
    const webp = Buffer.concat([Buffer.from("RIFF"), Buffer.alloc(4), Buffer.from("WEBP")]);
    expect(detectLogoMime(webp)).toBe("image/webp");
    expect(detectLogoMime(Buffer.from("not an image at all"))).toBeNull();
  });
});

describe("steppedHeadline", () => {
  it("uses the bot's layout constants", () => {
    expect(KICK_TEXT_BOX_Y).toBe(380);
    expect(KICK_LOGO_Y).toBe(1218);
  });

  it("splits a sentence into two balanced lines and drops hashtags", () => {
    const [l1, l2] = splitHeadlineLines("Fousey surprised N3on with a water splash #n3on #fousey");
    expect(l1.length).toBeGreaterThan(0);
    expect(l2.length).toBeGreaterThan(0);
    expect(l1 + l2).not.toContain("#");
  });

  it("keeps short lines on a single bar", () => {
    const [l1, l2] = splitHeadlineLines("What a moment");
    expect(l1).toBe("What a moment");
    expect(l2).toBe("");
  });

  it("strips emoji the headline font cannot render", () => {
    expect(sanitizeHeadlineText("Big moment 🔥✨ today")).toBe("Big moment today");
  });

  it("shrinks the font until lines fit, with a narrower second bar", () => {
    const L = headlineLayout("A very long headline line that needs shrinking to fit the box", "second line here");
    expect(L.fontSize).toBeLessThan(84);
    expect(L.fontSize).toBeGreaterThanOrEqual(40);
    expect(L.barW2).toBeLessThan(L.barW1);
    expect(L.y2).toBeGreaterThan(L.y1);
  });

  it("escapes drawtext specials", () => {
    expect(escapeDrawtext("it's 100%: a\\b")).toBe("\\'it\\'\\\\\\'\\'s 100\\\\%: a\\\\\\\\b\\'");
    expect(escapeDrawtext("you'll watch twice")).toBe("\\'you\\'\\\\\\'\\'ll watch twice\\'");
  });

  it("band chain zooms with d=1 (no frame multiplication)", () => {
    const chain = kickBandChain(900);
    expect(chain).toContain("zoompan=z='1+0.12*on/900':d=1");
    expect(chain).toContain("scale=1080:608");
  });

  it("generic fallback lines are the bot's positive placeholder", () => {
    expect(genericHeadlineLines("n3on")).toEqual(["n3on live moments that", "make the stream fun!"]);
    expect(genericHeadlineLines(null)[0]).toContain("the streamer");
  });
});
