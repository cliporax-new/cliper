/**
 * Route-level tests for the per-job publish selection on POST /video/clip
 * (Kick Clipper account picker):
 *   - malformed publishAccountIds → 400, credits never touched;
 *   - a foreign account id → 400 ("don't belong"), credits never touched;
 *   - owned ids / an empty selection / no field at all pass validation and
 *     reach the credit hold (billing is stubbed to refuse, so the expected
 *     response there is the 402 — proving validation ran BEFORE the hold
 *     and in the right order).
 * The pipeline never starts: every case resolves at validation or at the
 * credit hold. DB is a fake pool; yt-dlp/ffmpeg are stubbed defensively.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import express from "express";
import * as http from "http";
import os from "os";
import path from "path";

const OWNER = "usr_picker";
const CONNECTIONS: Record<string, { platform: string; username: string; provider: string }> = {
  "pfm-acc-1": { platform: "instagram", username: "organicsmm", provider: "postforme" },
  "pfm-acc-2": { platform: "instagram", username: "organicsmm.uk.us", provider: "postforme" },
};

const h = vi.hoisted(() => ({ reserveCalls: 0 }));

vi.mock("../lib/db", () => {
  const query = async (sql: string, params: unknown[]) => {
    if (sql.includes("social_connections")) {
      const userId = params[0] as string;
      const ids = params[1] as string[];
      const rows = userId === OWNER
        ? ids.filter((id) => id in CONNECTIONS).map((id) => ({
            pfm_account_id: id,
            platform: CONNECTIONS[id].platform,
            username: CONNECTIONS[id].username,
            display_name: null,
            profile_image: null,
            status: "connected",
            autopost_enabled: true,
            provider: CONNECTIONS[id].provider,
          }))
        : [];
      return { rows, rowCount: rows.length };
    }
    return { rows: [], rowCount: 0 };
  };
  const fakePool = { query };
  return { pool: fakePool, requireDb: () => fakePool, hasDb: () => true };
});

vi.mock("child_process", async () => {
  const { promisify } = await import("util");
  const execFile: ((...a: unknown[]) => never) & Record<symbol, unknown> = (() => {
    throw new Error("callback-style execFile not expected in tests");
  }) as never;
  execFile[promisify.custom] = async () => ({ stdout: "", stderr: "" });
  return { execFile, exec: () => { throw new Error("exec not expected in tests"); } };
});

vi.mock("../lib/fileStore", () => ({
  SERVE_DIR: path.join(os.tmpdir(), "publish-picker-test-serve"),
  STORAGE_SIZE_CAP_BYTES: 10 * 1024 ** 3,
  getStorageClient: () => ({
    list: async () => ({ ok: false, value: [] }),
    uploadFromText: async () => ({ ok: true }),
    downloadAsText: async () => ({ ok: false }),
    delete: async () => ({ ok: true }),
  }),
  storeFile: vi.fn(async () => `stored-${Math.random().toString(36).slice(2)}`),
  resolveFile: vi.fn(async () => null),
  checkStorageHealth: vi.fn(async () => ({ ok: true })),
  getStorageCircuitState: vi.fn(() => "CLOSED"),
  setBucketBytes: vi.fn(),
  initBucketCounter: vi.fn(async () => undefined),
  probeStorageIfOpen: vi.fn(async () => undefined),
}));

vi.mock("../lib/cookieStore", () => ({
  getCookieArgs: () => [],
  reportCookieBotBlock: () => {},
  reportCookieSuccess: () => {},
}));
vi.mock("../lib/ssrfGuard", () => ({ isSafePublicUrl: (u: string) => u.startsWith("http") }));
vi.mock("../middlewares/sessionAuth", () => ({
  requireUser: (req: { currentUser?: unknown }, _res: unknown, next: () => void) => {
    req.currentUser = { id: OWNER, role: "user", email: "picker@clipai.dev" };
    next();
  },
}));
vi.mock("../lib/billing", () => ({
  reserveCredits: async () => {
    h.reserveCalls++;
    return { ok: false as const, needed: 50, available: 0 };
  },
  refundCredits: async () => {},
  CREDITS_PER_CLIP: 50,
}));

import videoToolsRouter from "../routes/videoTools.js";

let server: http.Server;
let baseUrl: string;

async function postClip(body: Record<string, unknown>): Promise<{ status: number; body: Record<string, unknown> }> {
  const res = await fetch(`${baseUrl}/video/clip`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ url: "https://www.youtube.com/watch?v=picker-test", clipCount: 1, clipDuration: 10, async: true, ...body }),
  });
  return { status: res.status, body: (await res.json()) as Record<string, unknown> };
}

beforeEach(async () => {
  h.reserveCalls = 0;
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => {
    (req as unknown as { log: object }).log = { info() {}, warn() {}, error() {} };
    next();
  });
  app.use(videoToolsRouter);
  server = http.createServer(app);
  await new Promise<void>((resolve) => server.listen(0, resolve));
  const addr = server.address() as { port: number };
  baseUrl = `http://127.0.0.1:${addr.port}`;
});

afterEach(async () => {
  vi.restoreAllMocks();
  await new Promise<void>((resolve, reject) => server.close((e) => (e ? reject(e) : resolve())));
});

describe("POST /video/clip — publishAccountIds validation", () => {
  it("rejects a non-array selection with 400 before any credit hold", async () => {
    const r = await postClip({ publishAccountIds: "pfm-acc-1" });
    expect(r.status).toBe(400);
    expect(String(r.body.error)).toMatch(/publishAccountIds/);
    expect(h.reserveCalls).toBe(0);
  });

  it("rejects non-string entries with 400 before any credit hold", async () => {
    const r = await postClip({ publishAccountIds: [42] });
    expect(r.status).toBe(400);
    expect(h.reserveCalls).toBe(0);
  });

  it("rejects a foreign account id with 400 and no charge", async () => {
    const r = await postClip({ publishAccountIds: ["foreign-9"] });
    expect(r.status).toBe(400);
    expect(String(r.body.error)).toMatch(/don't belong/);
    expect(h.reserveCalls).toBe(0);
  });

  it("rejects when ANY selected id is foreign", async () => {
    const r = await postClip({ publishAccountIds: ["pfm-acc-1", "foreign-9"] });
    expect(r.status).toBe(400);
    expect(h.reserveCalls).toBe(0);
  });

  it("owned ids pass validation and reach the credit hold (402 from stubbed billing)", async () => {
    const r = await postClip({ publishAccountIds: ["pfm-acc-1", "pfm-acc-2"] });
    expect(r.status).toBe(402);
    expect(r.body.code).toBe("INSUFFICIENT_CREDITS");
    expect(h.reserveCalls).toBe(1);
  });

  it("an explicitly empty selection is valid and reaches the credit hold", async () => {
    const r = await postClip({ publishAccountIds: [] });
    expect(r.status).toBe(402);
    expect(h.reserveCalls).toBe(1);
  });

  it("no publishAccountIds at all keeps the legacy path (reaches the credit hold)", async () => {
    const r = await postClip({});
    expect(r.status).toBe(402);
    expect(h.reserveCalls).toBe(1);
  });
});
