/**
 * Per-user brand logos (Kick Streamer Clipper add-on).
 *
 * Each signed-in user can upload their own logo (PNG/JPG/WEBP, ≤700 KB,
 * magic-byte verified), keep several, mark one as the default applied to
 * their renders, and tune size / position / opacity. Logos are strictly
 * per-user: every query is scoped by the session user, and a logo id from
 * another account simply does not exist as far as these routes (and the
 * render pipeline) are concerned.
 *
 * Files live in the shared file store (lib/fileStore.ts storeFile), the
 * same infrastructure as clip files; user_logos.file_path holds the
 * store id.
 */
import { Router, type IRouter } from "express";
import crypto from "crypto";
import fs from "fs";
import os from "os";
import path from "path";
import { pool } from "../lib/db";
import { requireUser } from "../middlewares/sessionAuth";
import { deleteStoredFile, resolveFile, storeFile } from "../lib/fileStore";
import {
  MAX_LOGO_BYTES,
  clampLogoSettings,
  detectLogoMime,
} from "../lib/logoOverlay";

const router: IRouter = Router();

interface LogoRow {
  id: string;
  user_id: string;
  file_path: string;
  mime: string;
  size_pct: number;
  position: string;
  opacity: number;
  is_default: boolean;
  created_at: string;
}

function publicLogo(r: LogoRow) {
  return {
    id: r.id,
    mime: r.mime,
    sizePct: r.size_pct,
    position: r.position,
    opacity: r.opacity,
    isDefault: r.is_default,
    createdAt: r.created_at,
    fileUrl: `/api/logos/${r.id}/file`,
  };
}

function noDb(res: { status: (n: number) => { json: (b: unknown) => void } }): void {
  res.status(503).json({ error: "Logo storage is not available — database is not configured." });
}

/** Look up one of the user's own logos. Returns null for foreign/missing
 *  ids alike — other users' logos are indistinguishable from nonexistent. */
export async function getUserLogo(userId: string, logoId: string): Promise<LogoRow | null> {
  if (!pool) return null;
  const { rows } = await pool.query<LogoRow>(
    `SELECT * FROM user_logos WHERE id = $1 AND user_id = $2`,
    [logoId, userId],
  );
  return rows[0] ?? null;
}

/** The user's default logo (the one renders use when no logoId is given). */
export async function getDefaultLogo(userId: string): Promise<LogoRow | null> {
  if (!pool) return null;
  const { rows } = await pool.query<LogoRow>(
    `SELECT * FROM user_logos WHERE user_id = $1 AND is_default = TRUE ORDER BY created_at DESC LIMIT 1`,
    [userId],
  );
  return rows[0] ?? null;
}

// ── POST /logos — upload a new logo (JSON body: { dataUrl, makeDefault? }) ──
router.post("/logos", requireUser, async (req, res): Promise<void> => {
  if (!pool) { noDb(res); return; }
  const { dataUrl, makeDefault } = (req.body ?? {}) as { dataUrl?: unknown; makeDefault?: unknown };
  const m = typeof dataUrl === "string"
    ? dataUrl.match(/^data:(image\/(?:png|jpeg|webp));base64,([A-Za-z0-9+/=\s]+)$/)
    : null;
  if (!m) {
    res.status(400).json({ error: "Send the logo as a PNG, JPG or WEBP image." });
    return;
  }
  const buf = Buffer.from(m[2], "base64");
  if (buf.length === 0 || buf.length > MAX_LOGO_BYTES) {
    res.status(400).json({ error: `Logo must be between 1 byte and ${Math.round(MAX_LOGO_BYTES / 1024)} KB.` });
    return;
  }
  const mime = detectLogoMime(buf);
  if (!mime) {
    res.status(400).json({ error: "That file isn't a PNG, JPG or WEBP image." });
    return;
  }
  const userId = req.currentUser!.id;
  const ext = mime === "image/png" ? "png" : mime === "image/jpeg" ? "jpg" : "webp";
  const tmp = path.join(os.tmpdir(), `logo-${crypto.randomBytes(8).toString("hex")}.${ext}`);
  let fileId: string;
  try {
    await fs.promises.writeFile(tmp, buf);
    fileId = await storeFile(tmp, `logo.${ext}`, mime, userId);
  } catch (err) {
    req.log.error({ err }, "logo store failed");
    res.status(502).json({ error: "Couldn't store the logo right now. Please try again." });
    return;
  } finally {
    fs.promises.unlink(tmp).catch(() => undefined);
  }
  try {
    const { rows: existing } = await pool.query<{ n: string }>(
      `SELECT COUNT(*)::text AS n FROM user_logos WHERE user_id = $1`,
      [userId],
    );
    const isFirst = Number(existing[0]?.n ?? 0) === 0;
    const wantDefault = isFirst || makeDefault === true;
    if (wantDefault) {
      await pool.query(`UPDATE user_logos SET is_default = FALSE WHERE user_id = $1`, [userId]);
    }
    const id = `logo_${crypto.randomBytes(9).toString("hex")}`;
    const { rows } = await pool.query<LogoRow>(
      `INSERT INTO user_logos (id, user_id, file_path, mime, is_default)
       VALUES ($1, $2, $3, $4, $5) RETURNING *`,
      [id, userId, fileId, mime, wantDefault],
    );
    res.status(201).json({ logo: publicLogo(rows[0]) });
  } catch (err) {
    // Roll back the stored file so a failed insert never orphans storage.
    void deleteStoredFile(fileId).catch(() => undefined);
    req.log.error({ err }, "logo insert failed");
    res.status(500).json({ error: "Couldn't save the logo. Please try again." });
  }
});

// ── GET /logos — list the signed-in user's logos ────────────────────────────
router.get("/logos", requireUser, async (req, res): Promise<void> => {
  if (!pool) { noDb(res); return; }
  const { rows } = await pool.query<LogoRow>(
    `SELECT * FROM user_logos WHERE user_id = $1 ORDER BY is_default DESC, created_at DESC`,
    [req.currentUser!.id],
  );
  res.json({ logos: rows.map(publicLogo) });
});

// ── GET /logos/:id/file — preview/download the logo image ───────────────────
router.get("/logos/:id/file", requireUser, async (req, res): Promise<void> => {
  const row = await getUserLogo(req.currentUser!.id, String(req.params.id));
  if (!row) { res.status(404).json({ error: "Logo not found." }); return; }
  const resolved = await resolveFile(row.file_path);
  if (!resolved) { res.status(404).json({ error: "Logo file is unavailable." }); return; }
  res.type(row.mime);
  res.sendFile(resolved.filePath);
});

// ── PATCH /logos/:id — size / position / opacity / default ──────────────────
router.patch("/logos/:id", requireUser, async (req, res): Promise<void> => {
  if (!pool) { noDb(res); return; }
  const userId = req.currentUser!.id;
  const id = String(req.params.id);
  const row = await getUserLogo(userId, id);
  if (!row) { res.status(404).json({ error: "Logo not found." }); return; }
  const body = (req.body ?? {}) as { sizePct?: unknown; position?: unknown; opacity?: unknown; isDefault?: unknown };
  const settings = clampLogoSettings({
    sizePct: body.sizePct ?? row.size_pct,
    position: body.position ?? row.position,
    opacity: body.opacity ?? row.opacity,
  });
  if (body.isDefault === true) {
    await pool.query(`UPDATE user_logos SET is_default = FALSE WHERE user_id = $1`, [userId]);
  }
  const { rows } = await pool.query<LogoRow>(
    `UPDATE user_logos
        SET size_pct = $1, position = $2, opacity = $3,
            is_default = CASE WHEN $4 THEN TRUE ELSE is_default END
      WHERE id = $5 AND user_id = $6
      RETURNING *`,
    [settings.sizePct, settings.position, settings.opacity, body.isDefault === true, id, userId],
  );
  res.json({ logo: publicLogo(rows[0]) });
});

// ── DELETE /logos/:id ───────────────────────────────────────────────────────
router.delete("/logos/:id", requireUser, async (req, res): Promise<void> => {
  if (!pool) { noDb(res); return; }
  const userId = req.currentUser!.id;
  const row = await getUserLogo(userId, String(req.params.id));
  if (!row) { res.status(404).json({ error: "Logo not found." }); return; }
  await pool.query(`DELETE FROM user_logos WHERE id = $1 AND user_id = $2`, [row.id, userId]);
  void deleteStoredFile(row.file_path).catch(() => undefined);
  res.json({ ok: true });
});

export default router;
