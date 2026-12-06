/**
 * Kick Streamer Clipper — dedicated page for the Kick add-on.
 *
 * Paste a Kick streamer profile (pick a VOD, or let the server auto-pick
 * the latest accessible one with the Telegram bot's rule) or a direct VOD
 * link; choose quantity / duration / layout; the existing AutoCliper
 * engine (transcript highlights, subtitles, durable queue) renders the
 * clips, the user's own logo is burned in at the bottom, and connected
 * social accounts can auto-post via PostForMe.
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import { Link } from 'wouter';
import {
  AlertTriangle, Check, Download, Loader2, Play, RotateCcw, Scissors, X,
} from 'lucide-react';
import { AppHeader } from '../components/AppHeader';
import LogoSettingsCard, { type LogoChoice } from '../components/LogoSettingsCard';
import { API, apiFetch, useAuth } from '../lib/auth';
import {
  cancelClipJob, pollClipJob, requestClips,
  ClipJobCancelledError, type ClipJobResult, type ClipJobStatusUpdate,
} from '../lib/clipJob';
import { useClipPostStatuses } from './ClipperPage';

interface KickVod {
  uuid: string;
  url: string;
  title: string;
  durationSec: number | null;
  is_mature: boolean;
  is_live: boolean;
  start_time: string | null;
}

type UrlKind = { kind: 'vod'; slug: string | null; uuid: string } | { kind: 'profile'; slug: string } | { kind: 'invalid' };

const RESERVED = new Set(['videos', 'video', 'browse', 'search', 'clips', 'following', 'subscriptions']);

/** Mirror of the bot's engine.parse_kick_url acceptance set. */
export function parseKickInput(raw: string): UrlKind {
  const url = raw.trim();
  const vod = url.match(/^https?:\/\/(?:www\.)?kick\.com\/([A-Za-z0-9_-]+)\/videos\/([0-9a-fA-F-]{20,})\/?(?:[?#].*)?$/);
  if (vod) return { kind: 'vod', slug: vod[1], uuid: vod[2].toLowerCase() };
  const short = url.match(/^https?:\/\/(?:www\.)?kick\.com\/video\/([0-9a-fA-F-]{20,})\/?(?:[?#].*)?$/);
  if (short) return { kind: 'vod', slug: null, uuid: short[1].toLowerCase() };
  const prof = url.match(/^https?:\/\/(?:www\.)?kick\.com\/([A-Za-z0-9_-]+)\/?(?:[?#].*)?$/);
  if (prof && !RESERVED.has(prof[1].toLowerCase())) return { kind: 'profile', slug: prof[1] };
  return { kind: 'invalid' };
}

function fmtDur(sec: number | null): string {
  if (!sec || sec <= 0) return '';
  const h = Math.floor(sec / 3600);
  const m = Math.floor((sec % 3600) / 60);
  const s = Math.round(sec % 60);
  return h > 0 ? `${h}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}` : `${m}:${String(s).padStart(2, '0')}`;
}

const QUANTITIES = [1, 3, 5, 10, 15, 20];
const DURATIONS = [15, 30, 45, 60];

const chipCls = (active: boolean) =>
  `px-3.5 py-2 rounded-xl text-sm font-bold border transition-all ${
    active
      ? 'bg-[#D1FE17] text-black border-[#D1FE17]'
      : 'bg-white/[0.04] text-white/60 border-white/10 hover:text-white'
  }`;

interface SocialAccount {
  id: string;
  platform: string;
  username: string | null;
  displayName?: string | null;
  status?: string;
  autopostEnabled?: boolean;
}

export default function KickClipper() {
  const { user } = useAuth();
  const [url, setUrl] = useState('');
  const parsed = useMemo(() => (url.trim() ? parseKickInput(url) : null), [url]);

  const [vods, setVods] = useState<KickVod[] | null>(null);
  const [vodsLoading, setVodsLoading] = useState(false);
  const [vodsError, setVodsError] = useState('');
  /** '' = auto-pick (bot rule); otherwise a chosen VOD uuid. */
  const [pickedVod, setPickedVod] = useState('');

  const [quantity, setQuantity] = useState(5);
  const [customQty, setCustomQty] = useState('');
  const [duration, setDuration] = useState(30);
  const [customDur, setCustomDur] = useState('');
  const [layout, setLayout] = useState<'fullframe' | 'kick'>('kick');
  const [headline, setHeadline] = useState(true);
  const [subtitles, setSubtitles] = useState(true);
  const [logoChoice, setLogoChoice] = useState<LogoChoice>('default');

  const [socialStatus, setSocialStatus] = useState<{ configured: boolean; autoPostEnabled: boolean } | null>(null);
  const [accounts, setAccounts] = useState<SocialAccount[]>([]);
  /** Per-job publish selection: which connected accounts this job's clips
   *  post to. Initialised once, when accounts load, to the accounts with
   *  auto-post ON; the user can then tick/untick freely for this job. */
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const selectionInitRef = useRef(false);

  const [phase, setPhase] = useState<'idle' | 'working' | 'done' | 'error'>('idle');
  const [status, setStatus] = useState<ClipJobStatusUpdate | null>(null);
  const [result, setResult] = useState<ClipJobResult | null>(null);
  const [errorMsg, setErrorMsg] = useState('');
  const [retryNote, setRetryNote] = useState('');
  const jobIdRef = useRef<string | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  const retryCountRef = useRef(0);

  const effQty = customQty ? Math.min(20, Math.max(1, parseInt(customQty, 10) || 0)) : quantity;
  const effDur = customDur ? Math.min(60, Math.max(5, parseInt(customDur, 10) || 0)) : duration;

  useEffect(() => {
    if (!user) return;
    apiFetch<{ configured: boolean; autoPostEnabled: boolean }>('/social/status')
      .then(setSocialStatus)
      .catch(() => setSocialStatus(null));
    apiFetch<{ accounts: SocialAccount[] }>('/social/accounts')
      .then((d) => setAccounts(d.accounts ?? []))
      .catch(() => setAccounts([]));
  }, [user]);

  const connectedAccounts = useMemo(
    () => accounts.filter((a) => a.status === 'connected'),
    [accounts],
  );

  // Default the picker to the auto-post accounts the first time the list
  // arrives; after that the user's own ticking for this job wins.
  useEffect(() => {
    if (selectionInitRef.current || accounts.length === 0) return;
    selectionInitRef.current = true;
    setSelectedIds(
      accounts.filter((a) => a.status === 'connected' && a.autopostEnabled).map((a) => a.id),
    );
  }, [accounts]);

  const toggleAccount = (id: string) =>
    setSelectedIds((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));

  const accountLabel = (id: string): string => {
    const a = accounts.find((x) => x.id === id);
    if (!a) return id;
    return `${a.platform} · @${a.username ?? '—'}`;
  };

  // Reset the VOD picker whenever the URL changes.
  useEffect(() => {
    setVods(null);
    setVodsError('');
    setPickedVod('');
  }, [url]);

  const loadVods = async () => {
    if (parsed?.kind !== 'profile') return;
    setVodsLoading(true);
    setVodsError('');
    try {
      const d = await apiFetch<{ vods: KickVod[] }>(`/video/kick/vods?channel=${encodeURIComponent(parsed.slug)}`);
      setVods(d.vods ?? []);
    } catch (e) {
      setVodsError((e as Error).message || 'Could not load VODs.');
      setVods([]);
    } finally {
      setVodsLoading(false);
    }
  };

  const saveHistory = (data: ClipJobResult, submittedUrl: string) => {
    fetch(`${API}/history`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      credentials: 'include',
      body: JSON.stringify({
        sourceUrl: submittedUrl,
        platform: 'shorts',
        clipDuration: effDur,
        clipCount: data.clips.length,
        totalDuration: data.totalDuration,
        clips: data.clips.map((c: any) => ({
          id: c.id, name: c.name, label: c.label,
          startTime: c.startTime, endTime: c.endTime,
          duration: c.duration, size: c.size, caption: c.caption,
        })),
        sourceType: parsed?.kind === 'profile' ? 'profile' : 'vod',
        kickChannel: parsed?.kind !== 'invalid' ? parsed?.slug ?? null : null,
        kickVodUuid: (data as any).kickVodUuid ?? (parsed?.kind === 'vod' ? parsed.uuid : pickedVod || null),
        logoId: logoChoice !== 'default' && logoChoice !== 'none' ? logoChoice : null,
        layout,
        retryCount: retryCountRef.current,
        publishAccountIds: connectedAccounts.length > 0 ? selectedIds : undefined,
      }),
    }).catch(() => { /* history is best-effort; clips are already delivered */ });
  };

  const finishOk = (data: ClipJobResult, submittedUrl: string) => {
    setResult(data);
    setPhase('done');
    saveHistory(data, submittedUrl);
  };

  const generate = async () => {
    if (!parsed || parsed.kind === 'invalid' || !user) return;
    setPhase('working');
    setStatus(null);
    setResult(null);
    setErrorMsg('');
    setRetryNote('');
    retryCountRef.current = 0;
    const ctl = new AbortController();
    abortRef.current = ctl;
    const body: Record<string, unknown> = {
      url: url.trim(),
      platform: 'shorts',
      clipCount: effQty,
      clipDuration: effDur,
      subtitles: subtitles ? { style: 'basic' } : null,
      layout,
      headline: layout === 'kick' ? headline : undefined,
      logoId: logoChoice === 'default' ? undefined : logoChoice,
      sourceType: parsed.kind === 'profile' ? 'profile' : 'vod',
      // Per-job publish selection — sent only when the picker is on screen
      // (the user has connected accounts); absent keeps the server's legacy
      // "all auto-post accounts" behaviour.
      ...(connectedAccounts.length > 0 ? { publishAccountIds: selectedIds } : {}),
      ...(parsed.kind === 'profile' && pickedVod ? { kickVodUuid: pickedVod } : {}),
    };
    try {
      const data = await requestClips(API, body, {
        signal: ctl.signal,
        onStatus: setStatus,
        onJobId: (id) => { jobIdRef.current = id; },
      });
      finishOk(data, url.trim());
    } catch (e) {
      if (e instanceof ClipJobCancelledError || (e as Error).name === 'AbortError') {
        setPhase('idle');
        return;
      }
      setErrorMsg((e as Error).message || 'Clip generation failed.');
      setPhase('error');
    }
  };

  const retry = async () => {
    const failedId = jobIdRef.current;
    if (!failedId) return;
    setPhase('working');
    setStatus(null);
    setErrorMsg('');
    const ctl = new AbortController();
    abortRef.current = ctl;
    try {
      const r = await apiFetch<{ jobId: string; retryCount: number; note?: string }>(
        `/video/job/${failedId}/retry`, { method: 'POST', body: JSON.stringify({}) },
      );
      jobIdRef.current = r.jobId;
      retryCountRef.current = r.retryCount;
      if (r.note) setRetryNote(r.note);
      const data = await pollClipJob(API, r.jobId, { signal: ctl.signal, onStatus: setStatus });
      finishOk(data, url.trim());
    } catch (e) {
      if (e instanceof ClipJobCancelledError || (e as Error).name === 'AbortError') {
        setPhase('idle');
        return;
      }
      setErrorMsg((e as Error).message || 'Retry failed.');
      setPhase('error');
    }
  };

  const cancel = async () => {
    abortRef.current?.abort();
    if (jobIdRef.current) await cancelClipJob(API, jobIdRef.current);
    setPhase('idle');
  };

  const clipIds = (result?.clips ?? []).map((c: any) => c.id);
  const { statuses: postStatuses } = useClipPostStatuses(clipIds, phase === 'done' && clipIds.length > 0);

  if (!user) {
    return (
      <div className="min-h-screen bg-[#0d0d0d] text-white font-sans">
        <AppHeader />
        <main className="max-w-3xl mx-auto px-4 sm:px-6 py-16 text-center">
          <h1 className="text-3xl font-black tracking-tight">Kick Streamer Clipper</h1>
          <p className="text-white/50 mt-3">Please log in to clip Kick streams with your own logo and settings.</p>
          <Link href="/login" className="inline-block mt-6 bg-[#D1FE17] text-black font-black px-5 py-3 rounded-xl">Log in</Link>
        </main>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-[#0d0d0d] text-white font-sans">
      <AppHeader />
      <main className="max-w-3xl mx-auto px-4 sm:px-6 py-10 space-y-5">
        <div>
          <h1 className="text-3xl font-black tracking-tight flex items-center gap-2.5">
            <Scissors className="w-7 h-7 text-[#D1FE17]" /> Kick Streamer Clipper
          </h1>
          <p className="text-white/40 text-sm mt-1">
            Paste a Kick profile or VOD link — the AI finds the best moments and cuts vertical clips with your logo.
          </p>
        </div>

        {/* ── Source ── */}
        <section className="bg-[#1a1a1a] border border-white/10 rounded-3xl p-6 space-y-4">
          <p className="text-white/40 text-xs font-bold uppercase tracking-widest">Kick source</p>
          <input
            value={url}
            onChange={(e) => setUrl(e.target.value)}
            placeholder="https://kick.com/streamername  or  https://kick.com/streamername/videos/…"
            className="w-full bg-black/40 border border-white/10 rounded-xl px-4 py-3 text-sm placeholder:text-white/25 focus:outline-none focus:border-[#D1FE17]/50"
          />
          {parsed?.kind === 'invalid' && (
            <p className="text-sm text-red-300 flex items-center gap-1.5">
              <AlertTriangle className="w-4 h-4" /> That doesn't look like a Kick profile or VOD link.
            </p>
          )}
          {parsed?.kind === 'vod' && (
            <p className="text-sm text-white/60 flex items-center gap-1.5">
              <Check className="w-4 h-4 text-[#D1FE17]" /> VOD link — this exact video will be clipped.
            </p>
          )}
          {parsed?.kind === 'profile' && (
            <div className="space-y-3">
              <div className="flex items-center gap-3 flex-wrap">
                <p className="text-sm text-white/60">Profile link — choose a VOD, or let the bot rule auto-pick the latest accessible one.</p>
                <button
                  onClick={() => void loadVods()}
                  disabled={vodsLoading}
                  className="flex items-center gap-1.5 bg-white/[0.06] border border-white/10 text-sm font-bold px-3.5 py-2 rounded-xl hover:bg-white/[0.1] transition-all disabled:opacity-50"
                >
                  {vodsLoading && <Loader2 className="w-4 h-4 animate-spin" />} Load VODs
                </button>
              </div>
              {vodsError && <p className="text-sm text-red-300">{vodsError}</p>}
              {vods && (
                <div className="space-y-2">
                  <button onClick={() => setPickedVod('')} className={chipCls(pickedVod === '')}>
                    Auto-pick latest accessible VOD
                  </button>
                  {vods.map((v) => (
                    <button
                      key={v.uuid}
                      onClick={() => setPickedVod(v.uuid)}
                      className={`w-full text-left px-4 py-3 rounded-xl border transition-all ${
                        pickedVod === v.uuid
                          ? 'bg-[#D1FE17]/10 border-[#D1FE17]/40'
                          : 'bg-white/[0.03] border-white/[0.07] hover:border-white/20'
                      }`}
                    >
                      <span className="flex items-center gap-2 text-sm font-bold">
                        <Play className="w-3.5 h-3.5 text-[#D1FE17]" />
                        <span className="truncate">{v.title || 'Untitled VOD'}</span>
                        {v.is_live && <span className="text-[10px] font-black uppercase bg-red-500/20 text-red-300 px-2 py-0.5 rounded-full">Live</span>}
                        {v.is_mature && <span className="text-[10px] font-black uppercase bg-amber-500/20 text-amber-300 px-2 py-0.5 rounded-full">18+</span>}
                      </span>
                      <span className="block text-xs text-white/40 mt-1">
                        {v.start_time ? new Date(v.start_time.replace(' ', 'T') + (v.start_time.includes('T') ? '' : 'Z')).toLocaleString() : ''}
                        {v.durationSec ? ` · ${fmtDur(v.durationSec)}` : ''}
                        {v.is_mature ? ' · age-restricted — auto-pick skips these' : ''}
                      </span>
                    </button>
                  ))}
                </div>
              )}
            </div>
          )}
        </section>

        {/* ── Settings ── */}
        <section className="bg-[#1a1a1a] border border-white/10 rounded-3xl p-6 space-y-5">
          <div>
            <p className="text-white/40 text-xs font-bold uppercase tracking-widest mb-2.5">Number of clips</p>
            <div className="flex items-center gap-2 flex-wrap">
              {QUANTITIES.map((q) => (
                <button key={q} onClick={() => { setQuantity(q); setCustomQty(''); }} className={chipCls(!customQty && quantity === q)}>{q}</button>
              ))}
              <input
                value={customQty}
                onChange={(e) => setCustomQty(e.target.value.replace(/[^0-9]/g, '').slice(0, 2))}
                placeholder="Custom (1–20)"
                className="w-32 bg-black/40 border border-white/10 rounded-xl px-3 py-2 text-sm placeholder:text-white/25 focus:outline-none focus:border-[#D1FE17]/50"
              />
            </div>
          </div>
          <div>
            <p className="text-white/40 text-xs font-bold uppercase tracking-widest mb-2.5">Clip length (seconds)</p>
            <div className="flex items-center gap-2 flex-wrap">
              {DURATIONS.map((d) => (
                <button key={d} onClick={() => { setDuration(d); setCustomDur(''); }} className={chipCls(!customDur && duration === d)}>{d}s</button>
              ))}
              <input
                value={customDur}
                onChange={(e) => setCustomDur(e.target.value.replace(/[^0-9]/g, '').slice(0, 2))}
                placeholder="Custom (5–60)"
                className="w-32 bg-black/40 border border-white/10 rounded-xl px-3 py-2 text-sm placeholder:text-white/25 focus:outline-none focus:border-[#D1FE17]/50"
              />
            </div>
          </div>
          <div>
            <p className="text-white/40 text-xs font-bold uppercase tracking-widest mb-2.5">Layout</p>
            <div className="flex items-center gap-2 flex-wrap">
              <button onClick={() => setLayout('fullframe')} className={chipCls(layout === 'fullframe')}>Full-frame 9:16</button>
              <button onClick={() => setLayout('kick')} className={chipCls(layout === 'kick')}>Kick style (letterbox)</button>
            </div>
            <p className="text-white/35 text-xs mt-2">
              {layout === 'kick'
                ? 'The Telegram bot layout: uncropped video band with a slow zoom, stepped headline above, logo strip below.'
                : 'The website layout: full-frame vertical crop with optional face-follow, logo overlaid at the bottom.'}
            </p>
          </div>
          <div className="flex items-center gap-5 flex-wrap">
            <label className="flex items-center gap-2 text-sm font-semibold text-white/70 cursor-pointer">
              <input type="checkbox" checked={subtitles} onChange={(e) => setSubtitles(e.target.checked)} className="accent-[#D1FE17] w-4 h-4" />
              Subtitles
            </label>
            {layout === 'kick' && (
              <label className="flex items-center gap-2 text-sm font-semibold text-white/70 cursor-pointer">
                <input type="checkbox" checked={headline} onChange={(e) => setHeadline(e.target.checked)} className="accent-[#D1FE17] w-4 h-4" />
                Stepped headline box
              </label>
            )}
          </div>
        </section>

        <LogoSettingsCard choice={logoChoice} onSelectLogo={setLogoChoice} />

        {/* ── Publishing ── */}
        <section className="bg-[#1a1a1a] border border-white/10 rounded-3xl p-6">
          <p className="text-white/40 text-xs font-bold uppercase tracking-widest mb-2">Auto-publish</p>
          {socialStatus && !socialStatus.configured ? (
            <p className="text-amber-200 text-sm">
              Social posting isn't configured on this server yet — clips will be download-only until it's activated.
            </p>
          ) : connectedAccounts.length === 0 ? (
            <p className="text-white/50 text-sm">
              No social accounts connected yet. <Link href="/social" className="text-[#D1FE17] font-bold">Connect accounts</Link> to auto-post your clips.
            </p>
          ) : (
            <div className="space-y-3">
              <p className="text-white/60 text-sm">
                Auto-publish is <b className="text-white">{socialStatus?.autoPostEnabled ? 'ON' : 'OFF'}</b>
                {socialStatus?.autoPostEnabled
                  ? ' — pick which accounts this job’s clips post to. Only the ticked accounts receive them.'
                  : ' — turn it on from the Social page if you want these clips posted. The picker below applies once it’s on.'}
                {' '}Manage accounts on the <Link href="/social" className="text-[#D1FE17] font-bold">Social page</Link>.
              </p>
              <div className="flex gap-2 flex-wrap">
                {connectedAccounts.map((a) => {
                  const selected = selectedIds.includes(a.id);
                  return (
                    <button
                      key={a.id}
                      type="button"
                      onClick={() => toggleAccount(a.id)}
                      disabled={!socialStatus?.autoPostEnabled}
                      aria-pressed={selected}
                      className={`${chipCls(selected)} flex items-center gap-1.5 disabled:opacity-40`}
                    >
                      {selected && <Check className="w-3.5 h-3.5" />}
                      {a.platform} · @{a.username ?? '—'}
                    </button>
                  );
                })}
              </div>
              {socialStatus?.autoPostEnabled && selectedIds.length === 0 && (
                <p className="text-sm text-amber-200 flex items-center gap-1.5">
                  <AlertTriangle className="w-4 h-4" />
                  No accounts selected — clips from this job will <b>not</b> be posted anywhere (download-only).
                </p>
              )}
              {socialStatus?.autoPostEnabled && selectedIds.length > 0 && (
                <p className="text-xs text-white/40">
                  Posting to: {selectedIds.map((id) => accountLabel(id)).join(', ')}
                </p>
              )}
            </div>
          )}
        </section>

        {/* ── Action / progress / results ── */}
        {phase === 'idle' && (
          <button
            onClick={() => void generate()}
            disabled={!parsed || parsed.kind === 'invalid' || effQty < 1 || effDur < 5}
            className="w-full flex items-center justify-center gap-2 bg-[#D1FE17] text-black font-black text-base px-5 py-4 rounded-2xl hover:bg-[#c5f010] active:scale-[0.99] transition-all disabled:opacity-40"
          >
            <Scissors className="w-5 h-5" /> Generate Kick clips
          </button>
        )}

        {phase === 'working' && (
          <section className="bg-[#1a1a1a] border border-white/10 rounded-3xl p-6">
            <div className="flex items-center justify-between gap-3">
              <p className="flex items-center gap-2 font-bold">
                <Loader2 className="w-5 h-5 animate-spin text-[#D1FE17]" />
                {status?.status === 'queued'
                  ? `Waiting in queue${status.queuePosition ? ` — ${status.queuePosition} job${status.queuePosition === 1 ? '' : 's'} ahead` : ''}`
                  : status?.stage || 'Starting…'}
              </p>
              <button onClick={() => void cancel()} className="flex items-center gap-1 text-sm font-bold text-red-300 border border-white/10 px-3 py-1.5 rounded-full hover:bg-white/[0.05] transition-all">
                <X className="w-3.5 h-3.5" /> Cancel
              </button>
            </div>
            <div className="h-2 bg-white/[0.06] rounded-full mt-4 overflow-hidden">
              <div
                className="h-full bg-[#D1FE17] rounded-full transition-all duration-500"
                style={{ width: `${Math.max(3, status?.progress ?? 3)}%` }}
              />
            </div>
            {retryNote && <p className="text-xs text-amber-200 mt-3">{retryNote}</p>}
          </section>
        )}

        {phase === 'error' && (
          <section className="bg-[#1a1a1a] border border-red-400/20 rounded-3xl p-6">
            <p className="flex items-center gap-2 font-bold text-red-300">
              <AlertTriangle className="w-5 h-5" /> This job failed
            </p>
            <p className="text-white/60 text-sm mt-2">{errorMsg}</p>
            <div className="flex gap-2 mt-4 flex-wrap">
              {jobIdRef.current && (
                <button onClick={() => void retry()} className="flex items-center gap-1.5 bg-white text-black text-sm font-black px-4 py-2.5 rounded-xl hover:bg-white/90 active:scale-95 transition-all">
                  <RotateCcw className="w-4 h-4" /> Retry this job
                </button>
              )}
              <button onClick={() => setPhase('idle')} className="text-sm font-bold text-white/60 border border-white/10 px-4 py-2.5 rounded-xl hover:text-white transition-all">
                Change settings
              </button>
            </div>
          </section>
        )}

        {phase === 'done' && result && (
          <section className="space-y-4">
            <div className="bg-[#1a1a1a] border border-white/10 rounded-3xl p-6">
              <p className="font-black text-lg flex items-center gap-2">
                <Check className="w-5 h-5 text-[#D1FE17]" />
                {result.clips.length} of {effQty} clip{effQty === 1 ? '' : 's'} ready
              </p>
              {result.countNote && <p className="text-white/50 text-sm mt-2">{result.countNote}</p>}
              {Array.isArray(result.publishAccountIds) && (
                <p className="text-white/50 text-sm mt-2">
                  {(result.publishAccountIds as string[]).length === 0
                    ? 'Not posted anywhere — this job was download-only.'
                    : <>Set to post to: {(result.publishAccountIds as string[]).map((id) => accountLabel(id)).join(', ')}</>}
                </p>
              )}
              <button onClick={() => { setPhase('idle'); setResult(null); }} className="text-sm font-bold text-white/60 border border-white/10 px-4 py-2 rounded-xl hover:text-white transition-all mt-4">
                Make more clips
              </button>
            </div>
            <div className="grid sm:grid-cols-2 gap-4">
              {result.clips.map((c: any) => (
                <div key={c.id} className="bg-[#1a1a1a] border border-white/10 rounded-3xl overflow-hidden">
                  <video src={`${API}/video/file/${c.id}`} controls preload="metadata" className="w-full aspect-[9/16] bg-black" />
                  <div className="p-4 space-y-2">
                    <p className="font-bold text-sm">{c.label} · {c.duration}</p>
                    {c.caption && <p className="text-white/45 text-xs leading-relaxed">{c.caption}</p>}
                    {(postStatuses[c.id] ?? []).length > 0 && (
                      <div className="flex gap-1.5 flex-wrap">
                        {(postStatuses[c.id] ?? []).map((s: any, ix: number) => (
                          <span key={ix} className="text-[10px] font-black uppercase bg-white/[0.06] border border-white/10 px-2 py-0.5 rounded-full">
                            {s.platform}: {s.status}
                          </span>
                        ))}
                      </div>
                    )}
                    <a
                      href={`${API}/video/file/${c.id}?download=1`}
                      className="inline-flex items-center gap-1.5 text-sm font-bold text-[#D1FE17] hover:underline"
                    >
                      <Download className="w-4 h-4" /> Download
                    </a>
                  </div>
                </div>
              ))}
            </div>
          </section>
        )}
      </main>
    </div>
  );
}
