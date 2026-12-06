import { describe, it, expect, afterEach } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  DEEPGRAM_URL,
  deepgramConfigured,
  detectedLanguage,
  isMostlyNonLatin,
  isSparseTranscript,
  mapDeepgramWords,
  transcribeAudioBuffer,
  transcribeClipWindow,
  transcriptText,
  transcriptWordCount,
} from "../lib/deepgramTranscribe";

const OLD_KEY = process.env.DEEPGRAM_API_KEY;
afterEach(() => {
  if (OLD_KEY === undefined) delete process.env.DEEPGRAM_API_KEY;
  else process.env.DEEPGRAM_API_KEY = OLD_KEY;
});

describe("transcribeAudioBuffer content type", () => {
  it("defaults to audio/wav and honours an override (for opus full-video audio)", async () => {
    const seen: string[] = [];
    const fetchImpl = (async (_url: unknown, init?: { headers?: Record<string, string> }) => {
      seen.push(init?.headers?.["Content-Type"] ?? "");
      return { ok: true, json: async () => ({}) };
    }) as unknown as typeof fetch;
    await transcribeAudioBuffer(Buffer.from("x"), { apiKey: "k", fetchImpl });
    await transcribeAudioBuffer(Buffer.from("x"), { apiKey: "k", fetchImpl, contentType: "audio/ogg" });
    expect(seen).toEqual(["audio/wav", "audio/ogg"]);
  });
});

type Word = { word: string; start: number; end: number; punctuated_word?: string; speaker?: number };
function dgResponse(words: Word[] | undefined, transcript = "", detected = "en") {
  return {
    results: {
      channels: [{ detected_language: detected, alternatives: [{ transcript, words }] }],
    },
  };
}

describe("mapDeepgramWords", () => {
  it("groups words into ≤3-word segments with real timings plus the offset", () => {
    const json = dgResponse([
      { word: "kya", start: 0.1, end: 0.3 },
      { word: "baat", start: 0.35, end: 0.6 },
      { word: "hai", start: 0.65, end: 0.9 },
      { word: "bhai", start: 1.0, end: 1.2 },
    ]);
    const segs = mapDeepgramWords(json, 10);
    expect(segs).toEqual([
      { start: 10.1, end: 10.9, text: "kya baat hai" },
      { start: 11.0, end: 11.2, text: "bhai" },
    ]);
  });

  it("splits a segment on speech gaps larger than 0.6s", () => {
    const json = dgResponse([
      { word: "hello", start: 0, end: 0.5 },
      { word: "world", start: 2.0, end: 2.5 },
    ]);
    const segs = mapDeepgramWords(json, 0);
    expect(segs).toHaveLength(2);
    expect(segs[0]).toEqual({ start: 0, end: 0.5, text: "hello" });
    expect(segs[1]).toEqual({ start: 2.0, end: 2.5, text: "world" });
  });
  it("splits diarized turns and labels the speaker for prompt matching", () => {
    const json = dgResponse([
      { word: "hello", start: 0, end: 0.3, speaker: 0 },
      { word: "there", start: 0.35, end: 0.7, speaker: 0 },
      { word: "hi", start: 0.75, end: 1.0, speaker: 1 },
    ]);
    expect(mapDeepgramWords(json, 5)).toEqual([
      { start: 5, end: 5.7, text: "hello there", speaker: "S1" },
      { start: 5.75, end: 6, text: "hi", speaker: "S2" },
    ]);
  });

  it("prefers punctuated_word over the raw word", () => {
    const json = dgResponse([
      { word: "hello", punctuated_word: "Hello,", start: 0, end: 0.4 },
      { word: "friend", punctuated_word: "friend!", start: 0.5, end: 0.9 },
    ]);
    expect(mapDeepgramWords(json, 0)[0].text).toBe("Hello, friend!");
  });

  it("skips malformed words and returns [] when nothing is usable", () => {
    const json = dgResponse([
      { word: "bad", start: 2, end: 1 },
      { word: "worse" } as unknown as Word,
    ]);
    expect(mapDeepgramWords(json, 0)).toEqual([]);
    expect(mapDeepgramWords(dgResponse(undefined), 0)).toEqual([]);
    expect(mapDeepgramWords({}, 0)).toEqual([]);
    expect(mapDeepgramWords(null, 0)).toEqual([]);
  });
});

describe("isMostlyNonLatin", () => {
  it("accepts English/Hinglish text", () => {
    expect(isMostlyNonLatin("kya baat hai bhai")).toBe(false);
    expect(isMostlyNonLatin("THIS IS A CAPTION!")).toBe(false);
  });
  it("flags Devanagari-majority text", () => {
    expect(isMostlyNonLatin("क्या बात है")).toBe(true);
  });
  it("keeps mostly-Latin mixed text", () => {
    expect(isMostlyNonLatin("hello क्या")).toBe(false);
  });
  it("treats digits/punctuation-only text as Latin-safe", () => {
    expect(isMostlyNonLatin("123 ... !!")).toBe(false);
  });
});

describe("transcriptText", () => {
  it("digs the transcript out of the response", () => {
    expect(transcriptText(dgResponse([], "hello world"))).toBe("hello world");
  });
  it("returns empty string for malformed payloads", () => {
    expect(transcriptText({})).toBe("");
    expect(transcriptText(null)).toBe("");
  });
});

describe("transcribeAudioBuffer", () => {
  const audio = Buffer.from("RIFF-fake-wav");

  it("POSTs to Deepgram with detect_language and Token auth by default", async () => {
    let capturedUrl = "";
    let capturedInit: RequestInit | undefined;
    const fetchImpl = (async (url: string, init: RequestInit) => {
      capturedUrl = url;
      capturedInit = init;
      return { ok: true, json: async () => dgResponse([], "hi") };
    }) as unknown as typeof fetch;
    const out = await transcribeAudioBuffer(audio, { apiKey: "dg-test-key-0000", fetchImpl });
    expect(capturedUrl.startsWith(DEEPGRAM_URL)).toBe(true);
    expect(capturedUrl).toContain("model=nova-3");
    expect(capturedUrl).toContain("detect_language=true");
    expect(capturedUrl).toContain("diarize=true");
    expect(capturedUrl).not.toContain("language=hi-Latn");
    expect((capturedInit?.headers as Record<string, string>).Authorization).toBe("Token dg-test-key-0000");
    expect(transcriptText(out)).toBe("hi");
  });

  it("uses an explicit language instead of detection when given", async () => {
    let capturedUrl = "";
    const fetchImpl = (async (url: string) => {
      capturedUrl = url;
      return { ok: true, json: async () => dgResponse([], "") };
    }) as unknown as typeof fetch;
    await transcribeAudioBuffer(audio, { apiKey: "dg-test-key-0000", language: "hi-Latn", fetchImpl });
    expect(capturedUrl).toContain("language=hi-Latn");
    expect(capturedUrl).not.toContain("detect_language");
  });

  it("throws on non-2xx responses with the status in the message", async () => {
    const fetchImpl = (async () => ({
      ok: false,
      status: 402,
      text: async () => "insufficient credits",
    })) as unknown as typeof fetch;
    await expect(
      transcribeAudioBuffer(audio, { apiKey: "dg-test-key-0000", fetchImpl }),
    ).rejects.toThrow(/402/);
  });

  it("aborts when the hard timeout elapses", async () => {
    const fetchImpl = ((_url: string, init: RequestInit) =>
      new Promise((_resolve, reject) => {
        init.signal?.addEventListener("abort", () =>
          reject(Object.assign(new Error("This operation was aborted"), { name: "AbortError" })),
        );
      })) as unknown as typeof fetch;
    await expect(
      transcribeAudioBuffer(audio, { apiKey: "dg-test-key-0000", timeoutMs: 20, fetchImpl }),
    ).rejects.toThrow(/abort/i);
  });
});

describe("transcribeClipWindow", () => {
  it("returns null (never throws) when no API key is configured", async () => {
    delete process.env.DEEPGRAM_API_KEY;
    const out = await transcribeClipWindow({
      mediaPath: "/nonexistent.mp4",
      seekSec: 0,
      durationSec: 30,
      offsetSec: 0,
      ffmpegPath: "/definitely/not/ffmpeg",
    });
    expect(out).toBeNull();
  });

  it("returns null instead of throwing when audio extraction fails", async () => {
    process.env.DEEPGRAM_API_KEY = "dg-test-key-0000";
    const out = await transcribeClipWindow({
      mediaPath: "/nonexistent.mp4",
      seekSec: 0,
      durationSec: 30,
      offsetSec: 0,
      ffmpegPath: "/definitely/not/ffmpeg",
    });
    expect(out).toBeNull();
  });
});

describe("deepgramConfigured", () => {
  it("reflects the presence of DEEPGRAM_API_KEY", () => {
    delete process.env.DEEPGRAM_API_KEY;
    expect(deepgramConfigured()).toBe(false);
    process.env.DEEPGRAM_API_KEY = "dg-test-key-0000";
    expect(deepgramConfigured()).toBe(true);
    process.env.DEEPGRAM_API_KEY = "   ";
    expect(deepgramConfigured()).toBe(false);
  });
});

describe("transcript helpers (word count / language / sparsity)", () => {
  const words = (n: number): Word[] =>
    Array.from({ length: n }, (_, i) => ({ word: `w${i}`, start: i * 0.4, end: i * 0.4 + 0.3 }));

  it("counts words and reads the detected language", () => {
    const json = dgResponse(words(7), "one two three", "id");
    expect(transcriptWordCount(json)).toBe(7);
    expect(detectedLanguage(json)).toBe("id");
    expect(transcriptWordCount({})).toBe(0);
    expect(detectedLanguage({})).toBeUndefined();
  });

  it("flags empty and music-density results as sparse, dense speech as not", () => {
    expect(isSparseTranscript(dgResponse([], ""), 30)).toBe(true);
    expect(isSparseTranscript(dgResponse(words(4), "Mereka pernah pernah selesai", "id"), 30)).toBe(true);
    expect(isSparseTranscript(dgResponse(words(10), "talk", "en"), 30)).toBe(false);
    expect(isSparseTranscript(dgResponse(words(62), "talk", "en"), 30)).toBe(false);
    expect(isSparseTranscript(dgResponse(words(3), "Oh. That's one.", "en"), 15)).toBe(true);
  });
});

const FFMPEG_OK = fs.existsSync("/usr/bin/ffmpeg");

/** A real (silent) 30s WAV the extractor can slice — fetch is stubbed, so
 *  the content never reaches a real Deepgram call. */
function silentWavFile(seconds = 30): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "dgtest-"));
  const rate = 16000;
  const n = rate * seconds;
  const buf = Buffer.alloc(44 + n * 2);
  buf.write("RIFF", 0);
  buf.writeUInt32LE(36 + n * 2, 4);
  buf.write("WAVE", 8);
  buf.write("fmt ", 12);
  buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20);
  buf.writeUInt16LE(1, 22);
  buf.writeUInt32LE(rate, 24);
  buf.writeUInt32LE(rate * 2, 28);
  buf.writeUInt16LE(2, 32);
  buf.writeUInt16LE(16, 34);
  buf.write("data", 36);
  buf.writeUInt32LE(n * 2, 40);
  const p = path.join(dir, "media.wav");
  fs.writeFileSync(p, buf);
  return p;
}

function timedWords(text: string): Word[] {
  return text.split(" ").map((w, i) => ({ word: w, start: i * 0.45, end: i * 0.45 + 0.35 }));
}

describe.skipIf(!FFMPEG_OK)("transcribeClipWindow English rescue", () => {
  it("adopts the forced-English retry when detection latched onto sparse song lyrics", async () => {
    process.env.DEEPGRAM_API_KEY = ["dg", "test", "key", "0000"].join("-");
    const calls: string[] = [];
    const fetchImpl = (async (url: string) => {
      calls.push(url);
      if (url.includes("language=en")) {
        const t = "Don't wake up with that. What? Just that. Let's go, guys.";
        return { ok: true, json: async () => dgResponse(timedWords(t), t, "en") };
      }
      const t = "Mereka pernah pernah selesai";
      return { ok: true, json: async () => dgResponse(timedWords(t), t, "id") };
    }) as unknown as typeof fetch;
    const out = await transcribeClipWindow({
      mediaPath: silentWavFile(30),
      seekSec: 0,
      durationSec: 30,
      offsetSec: 100,
      ffmpegPath: "/usr/bin/ffmpeg",
      fetchImpl,
    });
    expect(calls.length).toBe(2);
    expect(calls[1]).toContain("language=en");
    expect(out).not.toBeNull();
    const joined = (out ?? []).map((seg) => seg.text).join(" ");
    expect(joined).toContain("wake");
    expect(joined).not.toContain("Mereka");
  });

  it("does not retry when the first pass already heard dense speech", async () => {
    process.env.DEEPGRAM_API_KEY = ["dg", "test", "key", "0000"].join("-");
    let calls = 0;
    const fetchImpl = (async () => {
      calls += 1;
      const t = "In the casino. Okay. Hey. Yeah. To a bloody poke in GTA five online. Got a whole lobby literally rolling right now.";
      return { ok: true, json: async () => dgResponse(timedWords(t), t, "en") };
    }) as unknown as typeof fetch;
    const out = await transcribeClipWindow({
      mediaPath: silentWavFile(30),
      seekSec: 0,
      durationSec: 30,
      offsetSec: 0,
      ffmpegPath: "/usr/bin/ffmpeg",
      fetchImpl,
    });
    expect(calls).toBe(1);
    expect(out).not.toBeNull();
    expect((out ?? []).length).toBeGreaterThan(3);
  });

  it("keeps the first pass when the English retry hears even less", async () => {
    process.env.DEEPGRAM_API_KEY = ["dg", "test", "key", "0000"].join("-");
    const fetchImpl = (async (url: string) => {
      if (url.includes("language=en")) {
        return { ok: true, json: async () => dgResponse([], "", "en") };
      }
      const t = "Mereka pernah pernah selesai";
      return { ok: true, json: async () => dgResponse(timedWords(t), t, "id") };
    }) as unknown as typeof fetch;
    const out = await transcribeClipWindow({
      mediaPath: silentWavFile(30),
      seekSec: 0,
      durationSec: 30,
      offsetSec: 0,
      ffmpegPath: "/usr/bin/ffmpeg",
      fetchImpl,
    });
    expect(out).not.toBeNull();
    expect((out ?? []).map((seg) => seg.text).join(" ")).toContain("Mereka");
  });
});
