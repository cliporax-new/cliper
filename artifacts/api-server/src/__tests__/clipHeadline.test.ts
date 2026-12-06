/**
 * Unit tests for the content-based Kick headline generator
 * (lib/clipHeadline.ts): headlines must come from the clip itself —
 * its transcript first, the VOD title second — never the old template
 * rotation, and must obey Isabella's style rules (two lines, positive
 * framing only, no banned negative/violent words).
 */
import { describe, it, expect } from "vitest";
import {
  buildContentHeadline,
  cleanVodTitle,
  containsBannedWord,
  headlineFitsBox,
  titleHeadline,
  transcriptHeadline,
} from "../lib/clipHeadline";
import { genericHeadlineLines, splitHeadlineLines } from "../lib/steppedHeadline";

const GENERIC_ROTATION = [
  "Wait for it",
  "you'll watch twice",
  "seconds of pure chaos",
  "POV: you can't stop rewatching",
  "This part broke the internet",
];

const CHAT_TRANSCRIPT =
  "Okay so we are just walking into the store now. " +
  "Oh my god N3on just found the craziest jacket in the whole store! " +
  "That is actually incredible, look at the colour on that thing. " +
  "Anyway let me check my phone for a second.";

const VAN_TRANSCRIPT =
  "We are driving around the city right now looking for food. " +
  "2Chainz is telling the funniest story about his first ever concert! " +
  "Everyone in the van is laughing so hard right now.";

describe("transcriptHeadline", () => {
  it("writes the headline from the clip's own speech", () => {
    const h = transcriptHeadline(CHAT_TRANSCRIPT, 0);
    expect(h).not.toBeNull();
    expect(h!.sentence.toLowerCase()).toContain("jacket");
    for (const g of GENERIC_ROTATION) {
      expect(h!.sentence).not.toContain(g);
    }
  });

  it("produces different headlines for different clips", () => {
    const a = transcriptHeadline(CHAT_TRANSCRIPT, 0);
    const b = transcriptHeadline(VAN_TRANSCRIPT, 0);
    expect(a).not.toBeNull();
    expect(b).not.toBeNull();
    expect(a!.sentence).not.toBe(b!.sentence);
    expect(b!.sentence.toLowerCase()).toContain("2chainz");
  });

  it("splits into exactly two non-empty stepped-box lines", () => {
    const h = transcriptHeadline(CHAT_TRANSCRIPT, 0)!;
    expect(h.lines[0].length).toBeGreaterThan(0);
    expect(h.lines[1].length).toBeGreaterThan(0);
    expect(splitHeadlineLines(h.sentence)).toEqual(h.lines);
  });

  it("never repeats a sentence already used in the same job", () => {
    const used = new Set<string>();
    const first = transcriptHeadline(CHAT_TRANSCRIPT, 0, used)!;
    used.add(first.sentence.toLowerCase());
    const second = transcriptHeadline(CHAT_TRANSCRIPT, 1, used);
    if (second) expect(second.sentence).not.toBe(first.sentence);
  });

  it("rejects violent/negative sentences even when they are the loudest", () => {
    const nasty =
      "I am going to kill him and punch him in the face right now! " +
      "That fight was so stupid and full of hate and blood everywhere.";
    expect(transcriptHeadline(nasty, 0)).toBeNull();
  });

  it("skips stream-management chatter", () => {
    const chatter =
      "Please subscribe and donate through the link in the description everyone. " +
      "Thank you for watching and welcome back to the stream guys.";
    expect(transcriptHeadline(chatter, 0)).toBeNull();
  });

  it("rejects negative-imperative openings even with hype words", () => {
    expect(transcriptHeadline("Don't stop believing in this amazing team right now.", 0)).toBeNull();
    expect(transcriptHeadline("Can't believe how incredible this moment is you guys.", 0)).toBeNull();
  });

  it("does not headline a lone ASR-garbled question", () => {
    // This exact line came out of a real job's transcript once — a bare
    // question with no hype earns no headline; the title takes over.
    expect(transcriptHeadline("Have my check-in that new Philly follow?", 0)).toBeNull();
  });

  it("guarantees the rendered text fits inside the white bars", () => {
    // Wide-glyph speech (m/w heavy) overflows the bars under the
    // renderer's flat estimator — the generator must shorten or split
    // differently until the pessimistic fit check passes.
    const wide =
      "Wow my mom was swimming with mellow whales all morning long. " +
      "We were watching them swim warm waves together.";
    const h = transcriptHeadline(wide, 0);
    if (h) {
      expect(headlineFitsBox(h.lines)).toBe(true);
      expect(h.lines[1].length).toBeGreaterThan(0);
    }
    const a = transcriptHeadline(CHAT_TRANSCRIPT, 0)!;
    expect(headlineFitsBox(a.lines)).toBe(true);
    const b = transcriptHeadline(VAN_TRANSCRIPT, 0)!;
    expect(headlineFitsBox(b.lines)).toBe(true);
    const t = titleHeadline("N3on x 2Chainz", "n3on", 0)!;
    expect(headlineFitsBox(t.lines)).toBe(true);
  });

  it("returns null for empty or speech-free transcripts", () => {
    expect(transcriptHeadline("", 0)).toBeNull();
    expect(transcriptHeadline("   ", 0)).toBeNull();
    expect(transcriptHeadline(null, 0)).toBeNull();
    expect(transcriptHeadline(undefined, 0)).toBeNull();
  });
});

describe("titleHeadline", () => {
  it("anchors the headline to the VOD title", () => {
    const h = titleHeadline("N3on x 2Chainz", "n3on", 0);
    expect(h).not.toBeNull();
    expect(h!.sentence).toContain("2Chainz");
    expect(h!.lines[1].length).toBeGreaterThan(0);
    for (const g of GENERIC_ROTATION) expect(h!.sentence).not.toContain(g);
  });

  it("rotates templates per clip so same-VOD clips differ", () => {
    const a = titleHeadline("N3on x Rubi Rose", "n3on", 0)!;
    const b = titleHeadline("N3on x Rubi Rose", "n3on", 1)!;
    expect(a.sentence).not.toBe(b.sentence);
  });

  it("treats a bare channel name as no title", () => {
    expect(titleHeadline("n3on", "n3on", 0)).toBeNull();
    expect(titleHeadline("", "n3on", 0)).toBeNull();
    expect(titleHeadline(null, "n3on", 0)).toBeNull();
  });

  it("rejects titles containing banned words", () => {
    expect(titleHeadline("Big fight night chaos", "n3on", 0)).toBeNull();
  });

  it("cleans platform suffixes and dates out of titles", () => {
    expect(cleanVodTitle("N3on x 2Chainz | Kick")).toBe("N3on x 2Chainz");
    expect(cleanVodTitle("Stream day 2026-12-04 fun")).not.toContain("2026");
  });
});

describe("buildContentHeadline", () => {
  it("prefers the transcript over the title", () => {
    const h = buildContentHeadline({
      transcriptText: CHAT_TRANSCRIPT,
      vodTitle: "N3on x 2Chainz",
      channelName: "n3on",
      clipIndex: 0,
    });
    expect(h).not.toBeNull();
    expect(h!.source).toBe("transcript");
  });

  it("falls back to the title when there is no speech", () => {
    const h = buildContentHeadline({
      transcriptText: null,
      vodTitle: "N3on x Rubi Rose",
      channelName: "n3on",
      clipIndex: 0,
    });
    expect(h).not.toBeNull();
    expect(h!.source).toBe("title");
    expect(h!.sentence).toContain("Rubi Rose");
  });

  it("returns null when nothing clip-specific exists (caller uses generic)", () => {
    expect(
      buildContentHeadline({ transcriptText: null, vodTitle: null, channelName: "n3on", clipIndex: 0 }),
    ).toBeNull();
  });

  it("output never contains banned words or the old generic rotation", () => {
    const inputs = [
      { transcriptText: CHAT_TRANSCRIPT, vodTitle: "N3on x 2Chainz" },
      { transcriptText: VAN_TRANSCRIPT, vodTitle: "N3on x 2Chainz" },
      { transcriptText: null, vodTitle: "N3on x Rubi Rose" },
    ];
    for (const [idx, input] of inputs.entries()) {
      const h = buildContentHeadline({ ...input, channelName: "n3on", clipIndex: idx });
      expect(h).not.toBeNull();
      expect(containsBannedWord(h!.sentence)).toBe(false);
      for (const g of GENERIC_ROTATION) expect(h!.sentence).not.toContain(g);
      // And it is never the disclosed generic fallback text.
      const generic = genericHeadlineLines("n3on").join(" ");
      expect(h!.sentence).not.toBe(generic);
    }
  });
});
