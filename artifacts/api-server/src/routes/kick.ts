/**
 * Kick channel VOD listing for the Kick Streamer Clipper page.
 *
 * GET /video/kick/vods?channel={slug} — the channel's recent public VODs
 * (uuid, canonical URL, title, duration, mature/live flags) so the user
 * can pick one, or fall back to the bot-proven auto-pick rule inside the
 * clip job. Data source: lib/kick.ts listKickChannelVods (web.kick.com
 * v1 list via the numeric channel id — see its doc comment for why the
 * api/v2 listing's uuids must not be used as page URLs).
 */
import { Router, type IRouter } from "express";
import { KickBlockedError, KICK_BLOCKED_MESSAGE, listKickChannelVods, type KickVodEntry } from "../lib/kick";
import { kickApiJson } from "./videoTools";
import { requireUser } from "../middlewares/sessionAuth";

const router: IRouter = Router();

const CACHE_TTL_MS = 5 * 60 * 1000;
const cache = new Map<string, { at: number; vods: KickVodEntry[] }>();

router.get("/video/kick/vods", requireUser, async (req, res): Promise<void> => {
  const channel = String(req.query.channel ?? "").trim().toLowerCase();
  if (!/^[a-z0-9_][a-z0-9_-]{2,63}$/.test(channel)) {
    res.status(400).json({ error: "Enter a valid Kick channel name (the part after kick.com/)." });
    return;
  }
  const hit = cache.get(channel);
  if (hit && Date.now() - hit.at < CACHE_TTL_MS) {
    res.json({ channel, vods: hit.vods, cached: true });
    return;
  }
  try {
    const vods = await listKickChannelVods(channel, kickApiJson, 20);
    if (vods.length === 0) {
      res.status(404).json({
        error: `No public VODs were found for kick.com/${channel}. The channel may have no past broadcasts, or they may be private.`,
      });
      return;
    }
    cache.set(channel, { at: Date.now(), vods });
    // Bound the cache — Map preserves insertion order.
    while (cache.size > 200) {
      const oldest = cache.keys().next().value;
      if (oldest === undefined) break;
      cache.delete(oldest);
    }
    res.json({ channel, vods });
  } catch (err) {
    if (err instanceof KickBlockedError) {
      res.status(503).json({ error: KICK_BLOCKED_MESSAGE });
      return;
    }
    req.log.warn({ err, channel }, "kick vods list failed");
    res.status(502).json({ error: "Couldn't load this channel's VODs from Kick right now. Please try again in a minute." });
  }
});

export default router;
