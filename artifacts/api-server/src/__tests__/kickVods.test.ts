/**
 * Unit tests for the Kick VOD listing (lib/kick.ts listKickChannelVods) —
 * the picker / auto-pick data source replicated from the Telegram bot's
 * production-proven discovery (engine.list_profile_vods): numeric channel
 * id via api/v2, then the web.kick.com v1 list whose item id is the real
 * page uuid. The api caller is injected — fully offline.
 */
import { describe, it, expect } from "vitest";
import { KickBlockedError, extractKickPlaylistUrl, listKickChannelVods, type KickApiJson } from "../lib/kick";

function mockApi(map: Record<string, unknown>): KickApiJson {
  // Longest key first so specific URLs win over prefix collisions.
  const entries = Object.entries(map).sort((a, b) => b[0].length - a[0].length);
  return async (url: string) => {
    for (const [needle, value] of entries) {
      if (url.includes(needle)) {
        if (value instanceof Error) throw value;
        return value;
      }
    }
    return null;
  };
}

describe("listKickChannelVods", () => {
  it("uses the web.kick.com v1 list via the numeric channel id, with page uuids", async () => {
    const api = mockApi({
      "api/v2/channels/n3on": { id: 1227772 },
      "web.kick.com/api/v1/channels/1227772/videos": [
        { id: "01a23e41-e2b8-7511-b75d-cea8c071764f", session_title: "N3on x 2chainz", duration: 7_200_000, is_mature: false, start_time: "2026-12-04 10:00:00" },
        { id: "01a234a0-d408-7d4d-a9dc-608d182541e5", title: "Climbing", duration: 3_600_000, is_mature: true },
      ],
    });
    const vods = await listKickChannelVods("n3on", api, 20);
    expect(vods).toHaveLength(2);
    expect(vods[0].uuid).toBe("01a23e41-e2b8-7511-b75d-cea8c071764f");
    expect(vods[0].url).toBe("https://kick.com/n3on/videos/01a23e41-e2b8-7511-b75d-cea8c071764f");
    expect(vods[0].title).toBe("N3on x 2chainz");
    expect(vods[0].durationSec).toBe(7200); // ms normalised to seconds
    expect(vods[1].is_mature).toBe(true);
  });

  it("falls back to the api/v2 listing when the v1 list is empty", async () => {
    const api = mockApi({
      "api/v2/channels/someone": { id: 42 },
      "web.kick.com/api/v1/channels/42/videos": [],
      "api/v2/channels/someone/videos": [
        { video: { uuid: "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee" }, session_title: "Fallback VOD", start_time: "2026-12-01 09:00:00" },
      ],
    });
    const vods = await listKickChannelVods("someone", api, 20);
    expect(vods).toHaveLength(1);
    expect(vods[0].uuid).toBe("aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee");
    expect(vods[0].title).toBe("Fallback VOD");
  });

  it("propagates KickBlockedError so callers can show the blocked message", async () => {
    const api = mockApi({
      "api/v2/channels/blocked": new KickBlockedError(403, "https://kick.com/api/v2/channels/blocked"),
    });
    await expect(listKickChannelVods("blocked", api, 5)).rejects.toBeInstanceOf(KickBlockedError);
  });

  it("treats a 404 channel lookup as not-found (empty list), not a block", async () => {
    const api = mockApi({
      "api/v2/channels/ghost": new KickBlockedError(404, "https://kick.com/api/v2/channels/ghost"),
    });
    await expect(listKickChannelVods("ghost", api, 5)).resolves.toEqual([]);
  });

  it("returns an empty list for a channel with no VODs", async () => {
    const api = mockApi({
      "api/v2/channels/quiet": { id: 7 },
      "web.kick.com/api/v1/channels/7/videos": [],
      "api/v2/channels/quiet/videos": [],
    });
    await expect(listKickChannelVods("quiet", api, 5)).resolves.toEqual([]);
  });
});

describe("extractKickPlaylistUrl", () => {
  it("finds the embedded HLS playlist in a VOD page", () => {
    const html = `<script>{"source":"https://stream.kick.com/abc/master.m3u8?token=xyz"}</script>`;
    expect(extractKickPlaylistUrl(html)).toContain("master.m3u8");
  });
  it("returns null when the page has no playlist (private/removed VOD)", () => {
    expect(extractKickPlaylistUrl("<html>not found</html>")).toBeNull();
  });
});
