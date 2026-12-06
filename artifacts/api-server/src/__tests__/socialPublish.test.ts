/**
 * lib/socialPublish.ts — PostForMe-only routing semantics:
 *   - parsePublishAccountIds: absent → null (legacy), [] stays [] (an
 *     explicit "post nowhere"), malformed → hard error;
 *   - verifyRoutedAccountOwnership delegates to PostForMe connections;
 *   - autoPostClipsRouted: no targets → PostForMe default selection;
 *     explicit targets → filtered to the user's OWN accounts first;
 *     empty targets / all-foreign → noAccounts, provider never called;
 *     a wholesale provider failure degrades to per-clip error outcomes.
 * lib/postforme is fully stubbed — nothing touches the DB or network.
 */
import { describe, it, expect, beforeEach, vi } from "vitest";

const CONNECTIONS: Record<string, { platform: string; username: string }> = {
  "pfm-acc-1": { platform: "instagram", username: "organicsmm" },
  "pfm-acc-2": { platform: "instagram", username: "organicsmm.uk.us" },
};

const h = vi.hoisted(() => ({
  calls: [] as Array<{ userId: string; targets: string[] | undefined; force?: boolean }>,
  result: [] as Array<Record<string, unknown>>,
  error: null as Error | null,
}));

vi.mock("../lib/postforme", () => ({
  getPublicAppBase: () => "https://app.test",
  verifyAccountOwnership: async (_userId: string, ids: string[]) => {
    const owned = ids.filter((id) => id in CONNECTIONS).map((id) => ({
      pfmAccountId: id,
      platform: CONNECTIONS[id].platform,
      username: CONNECTIONS[id].username,
      displayName: null,
      profileImage: null,
      status: "connected",
      autopostEnabled: true,
      provider: "postforme",
    }));
    return { owned, foreign: ids.filter((id) => !(id in CONNECTIONS)) };
  },
  autoPostClips: async (_clips: unknown, userId: string, _base: string, _log: unknown, targets?: string[], opts?: { force?: boolean }) => {
    h.calls.push({ userId, targets, force: opts?.force });
    if (h.error) throw h.error;
    return h.result;
  },
}));

import {
  parsePublishAccountIds, verifyRoutedAccountOwnership, autoPostClipsRouted,
} from "../lib/socialPublish";

const CLIPS = [
  { fileId: "clip-1", label: "Clip 1", filePath: "/tmp/clip-1.mp4", caption: "one" },
  { fileId: "clip-2", label: "Clip 2", filePath: "/tmp/clip-2.mp4", caption: "two" },
];
const log = { warn: () => {}, info: () => {} };

beforeEach(() => {
  h.calls = [];
  h.result = CLIPS.map((c) => ({ clipId: c.fileId, postedAccounts: ["@organicsmm (instagram)"], alreadyPosted: [] }));
  h.error = null;
});

describe("parsePublishAccountIds", () => {
  it("absent field → null (no selection; legacy behaviour)", () => {
    expect(parsePublishAccountIds(undefined)).toEqual({ ok: true, value: null });
    expect(parsePublishAccountIds(null)).toEqual({ ok: true, value: null });
  });

  it("an explicitly empty array stays empty (post nowhere)", () => {
    expect(parsePublishAccountIds([])).toEqual({ ok: true, value: [] });
  });

  it("trims and dedupes ids, preserving order", () => {
    expect(parsePublishAccountIds([" pfm-acc-1 ", "pfm-acc-2", "pfm-acc-1"]))
      .toEqual({ ok: true, value: ["pfm-acc-1", "pfm-acc-2"] });
  });

  it("rejects a non-array", () => {
    const r = parsePublishAccountIds("pfm-acc-1");
    expect(r.ok).toBe(false);
  });

  it("rejects non-string / blank / oversized entries", () => {
    expect(parsePublishAccountIds([42]).ok).toBe(false);
    expect(parsePublishAccountIds(["  "]).ok).toBe(false);
    expect(parsePublishAccountIds(["x".repeat(129)]).ok).toBe(false);
  });

  it("rejects more than the max number of ids", () => {
    const many = Array.from({ length: 51 }, (_, i) => `acc-${i}`);
    expect(parsePublishAccountIds(many).ok).toBe(false);
  });
});

describe("verifyRoutedAccountOwnership", () => {
  it("splits owned vs foreign ids", async () => {
    const { owned, foreign } = await verifyRoutedAccountOwnership("usr_1", ["pfm-acc-1", "nope-9"]);
    expect(owned.map((c) => c.pfmAccountId)).toEqual(["pfm-acc-1"]);
    expect(foreign).toEqual(["nope-9"]);
  });
});

describe("autoPostClipsRouted", () => {
  it("no targets → PostForMe default selection (targets undefined)", async () => {
    const out = await autoPostClipsRouted(CLIPS, "usr_1", log);
    expect(h.calls).toHaveLength(1);
    expect(h.calls[0].targets).toBeUndefined();
    expect(out).toEqual(h.result);
  });

  it("explicit empty targets → post nowhere, provider never called", async () => {
    const out = await autoPostClipsRouted(CLIPS, "usr_1", log, []);
    expect(h.calls).toHaveLength(0);
    expect(out).toHaveLength(2);
    expect(out.every((o) => o.noAccounts === true)).toBe(true);
  });

  it("explicit owned ids are passed through to PostForMe", async () => {
    await autoPostClipsRouted(CLIPS, "usr_1", log, ["pfm-acc-2"]);
    expect(h.calls).toHaveLength(1);
    expect(h.calls[0].targets).toEqual(["pfm-acc-2"]);
  });

  it("foreign ids are filtered out before posting", async () => {
    await autoPostClipsRouted(CLIPS, "usr_1", log, ["pfm-acc-1", "foreign-9"]);
    expect(h.calls).toHaveLength(1);
    expect(h.calls[0].targets).toEqual(["pfm-acc-1"]);
  });

  it("all-foreign targets → noAccounts, provider never called", async () => {
    const out = await autoPostClipsRouted(CLIPS, "usr_1", log, ["foreign-9"]);
    expect(h.calls).toHaveLength(0);
    expect(out.every((o) => o.noAccounts === true)).toBe(true);
  });

  it("passes the force option through", async () => {
    await autoPostClipsRouted(CLIPS, "usr_1", log, undefined, { force: true });
    expect(h.calls[0].force).toBe(true);
  });

  it("a wholesale provider failure degrades to per-clip error outcomes", async () => {
    h.error = new Error("provider down");
    const out = await autoPostClipsRouted(CLIPS, "usr_1", log);
    expect(out).toHaveLength(2);
    expect(out.every((o) => typeof o.error === "string")).toBe(true);
  });
});
