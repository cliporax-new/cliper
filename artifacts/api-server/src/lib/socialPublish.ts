/**
 * lib/socialPublish.ts — Clip publishing via PostForMe (sole provider).
 *
 * Single dispatch point used by the generation worker's auto-post hook
 * and the per-job publish selection (Kick Clipper account picker):
 *   - parsePublishAccountIds normalises the optional per-job selection
 *     from a request body (absent → legacy behaviour; an array — even an
 *     EMPTY one — is an explicit selection).
 *   - verifyRoutedAccountOwnership is the ownership view over the user's
 *     own social_connections rows (delegates to lib/postforme).
 *   - autoPostClipsRouted hands the clips to PostForMe's claim-before-post
 *     flow (lib/postforme.autoPostClips), which claims per-account
 *     markers in clip_account_posts BEFORE the provider call, so a clip
 *     can never be double-posted to the same account.
 */
import {
  autoPostClips, getPublicAppBase, verifyAccountOwnership,
} from "./postforme";
import type { ClipToPost, ClipPostOutcome, Connection } from "./postforme";

type Log = { warn: (...a: unknown[]) => void; info: (...a: unknown[]) => void } | Console;

/**
 * Ownership view: every requested id must be one of the user's connected
 * PostForMe accounts. Returns the owned Connection objects and the
 * foreign ids.
 */
export async function verifyRoutedAccountOwnership(
  userId: string,
  accountIds: string[],
): Promise<{ owned: Connection[]; foreign: string[] }> {
  return verifyAccountOwnership(userId, accountIds);
}

export interface AutoPostRoutedOpts {
  force?: boolean;
  scheduledAt?: Date;
}

export const MAX_PUBLISH_ACCOUNT_IDS = 50;

export type PublishAccountIdsParse =
  | { ok: true; value: string[] | null }
  | { ok: false; error: string };

/**
 * Normalise the optional per-job publish selection from a request body.
 * Absent/null → null (no selection stored; the completion hook keeps its
 * legacy "all autopost-enabled accounts" behaviour). An array — including
 * an explicitly EMPTY one — is a real selection: post ONLY to those
 * accounts (or nowhere). Ids are trimmed and deduped; anything malformed
 * is a hard error so the route can 400 BEFORE credits are reserved.
 * Ownership is NOT checked here (needs the DB) — the route composes this
 * with verifyRoutedAccountOwnership.
 */
export function parsePublishAccountIds(raw: unknown): PublishAccountIdsParse {
  if (raw === undefined || raw === null) return { ok: true, value: null };
  if (!Array.isArray(raw)) {
    return { ok: false, error: "publishAccountIds must be an array of account ids." };
  }
  if (raw.length > MAX_PUBLISH_ACCOUNT_IDS) {
    return { ok: false, error: `publishAccountIds is too long — pick at most ${MAX_PUBLISH_ACCOUNT_IDS} accounts.` };
  }
  const out: string[] = [];
  const seen = new Set<string>();
  for (const v of raw) {
    if (typeof v !== "string" || v.trim().length === 0 || v.length > 128) {
      return { ok: false, error: "publishAccountIds must contain only account id strings." };
    }
    const id = v.trim();
    if (!seen.has(id)) { seen.add(id); out.push(id); }
  }
  return { ok: true, value: out };
}

/**
 * Post clips via PostForMe. With explicit target ids, only the user's
 * OWN accounts among them are used (foreign ids are filtered out first);
 * without targets, PostForMe applies its own auto-post selection
 * (connected + autopost-enabled). An explicitly EMPTY target list is a
 * real instruction — "post these clips nowhere" (per-job picker with
 * nothing ticked) — and never falls through to the default selection.
 * A wholesale provider failure degrades to an error outcome per clip.
 */
export async function autoPostClipsRouted(
  clips: ClipToPost[],
  userId: string,
  log: Log = console,
  targetAccountIds?: string[],
  opts?: AutoPostRoutedOpts,
): Promise<ClipPostOutcome[]> {
  if (targetAccountIds && targetAccountIds.length === 0) {
    return clips.map((c) => ({ clipId: c.fileId, postedAccounts: [], alreadyPosted: [], noAccounts: true }));
  }
  let targets = targetAccountIds;
  if (targetAccountIds && targetAccountIds.length > 0) {
    const { owned } = await verifyRoutedAccountOwnership(userId, targetAccountIds);
    targets = owned.map((c) => c.pfmAccountId);
    if (targets.length === 0) {
      return clips.map((c) => ({ clipId: c.fileId, postedAccounts: [], alreadyPosted: [], noAccounts: true }));
    }
  }
  try {
    return await autoPostClips(clips, userId, getPublicAppBase(), log, targets, { force: opts?.force });
  } catch (err) {
    log.warn(`[social] postforme auto-post failed: ${(err as Error).message}`);
    return clips.map((c) => ({ clipId: c.fileId, postedAccounts: [], alreadyPosted: [], error: "Posting via PostForMe failed." }));
  }
}
