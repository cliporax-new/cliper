/**
 * Per-user brand logo manager (Kick Streamer Clipper add-on).
 *
 * Upload a PNG/JPG/WEBP logo, preview it, tune size / position / opacity,
 * and mark one logo as the account default (applied automatically to
 * renders — the Telegram bot's pattern). When `onSelectLogo` is provided
 * (Kick Clipper page), the card also acts as the job's logo picker:
 * Default / No logo / a specific logo.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { ImagePlus, Loader2, Star, Trash2 } from 'lucide-react';
import { API, apiFetch } from '../lib/auth';

export interface LogoItem {
  id: string;
  mime: string;
  sizePct: number;
  position: string;
  opacity: number;
  isDefault: boolean;
  createdAt: string;
  fileUrl: string;
}

/** Job-level logo choice: account default, none, or one specific logo id. */
export type LogoChoice = 'default' | 'none' | string;

const POSITIONS = [
  { id: 'bottom-center', label: 'Bottom centre' },
  { id: 'bottom-left', label: 'Bottom left' },
  { id: 'bottom-right', label: 'Bottom right' },
] as const;

export default function LogoSettingsCard({
  choice,
  onSelectLogo,
}: {
  choice?: LogoChoice;
  onSelectLogo?: (c: LogoChoice) => void;
}) {
  const [logos, setLogos] = useState<LogoItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState('');
  const fileRef = useRef<HTMLInputElement>(null);

  const load = useCallback(async () => {
    try {
      const d = await apiFetch<{ logos: LogoItem[] }>('/logos');
      setLogos(d.logos ?? []);
    } catch {
      // Logo storage unavailable (e.g. no DB) — the section just stays empty.
      setLogos([]);
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => { void load(); }, [load]);

  const upload = async (file: File) => {
    setError('');
    if (!/^image\/(png|jpeg|webp)$/.test(file.type)) {
      setError('Please choose a PNG, JPG or WEBP image.');
      return;
    }
    if (file.size > 700_000) {
      setError('Logo is too large — keep it under 700 KB.');
      return;
    }
    setBusy('upload');
    try {
      const dataUrl = await new Promise<string>((resolve, reject) => {
        const r = new FileReader();
        r.onload = () => resolve(String(r.result));
        r.onerror = () => reject(new Error('read failed'));
        r.readAsDataURL(file);
      });
      const d = await apiFetch<{ logo: LogoItem }>('/logos', {
        method: 'POST',
        body: JSON.stringify({ dataUrl, makeDefault: logos.length === 0 }),
      });
      setLogos((prev) => [d.logo, ...prev.map((l) => (d.logo.isDefault ? { ...l, isDefault: false } : l))]);
      if (logos.length === 0) onSelectLogo?.('default');
    } catch (e) {
      setError((e as Error).message || 'Upload failed.');
    } finally {
      setBusy(null);
    }
  };

  const patch = async (logo: LogoItem, body: Record<string, unknown>) => {
    setBusy(logo.id);
    setError('');
    try {
      const d = await apiFetch<{ logo: LogoItem }>(`/logos/${logo.id}`, {
        method: 'PATCH',
        body: JSON.stringify(body),
      });
      setLogos((prev) =>
        prev.map((l) =>
          l.id === logo.id ? d.logo : body.isDefault === true ? { ...l, isDefault: false } : l,
        ),
      );
    } catch (e) {
      setError((e as Error).message || 'Could not save logo settings.');
    } finally {
      setBusy(null);
    }
  };

  const remove = async (logo: LogoItem) => {
    setBusy(logo.id);
    try {
      await apiFetch(`/logos/${logo.id}`, { method: 'DELETE' });
      setLogos((prev) => prev.filter((l) => l.id !== logo.id));
      if (choice === logo.id) onSelectLogo?.('default');
    } catch (e) {
      setError((e as Error).message || 'Could not delete the logo.');
    } finally {
      setBusy(null);
    }
  };

  const radioCls = (active: boolean) =>
    `px-3 py-1.5 rounded-full text-xs font-bold border transition-all ${
      active
        ? 'bg-[#D1FE17] text-black border-[#D1FE17]'
        : 'bg-white/[0.04] text-white/60 border-white/10 hover:text-white'
    }`;

  return (
    <section className="bg-[#1a1a1a] border border-white/10 rounded-3xl p-6">
      <div className="flex items-center justify-between gap-3 flex-wrap">
        <div>
          <p className="text-white/40 text-xs font-bold uppercase tracking-widest">Your brand logo</p>
          <p className="text-white/50 text-sm mt-1">
            Your logo is placed at the bottom of your clips. Only your account can use it.
          </p>
        </div>
        <button
          onClick={() => fileRef.current?.click()}
          disabled={busy === 'upload'}
          className="flex items-center gap-1.5 bg-white text-black text-sm font-black px-4 py-2.5 rounded-xl hover:bg-white/90 active:scale-95 transition-all disabled:opacity-50"
        >
          {busy === 'upload' ? <Loader2 className="w-4 h-4 animate-spin" /> : <ImagePlus className="w-4 h-4" />}
          Upload logo
        </button>
        <input
          ref={fileRef}
          type="file"
          accept="image/png,image/jpeg,image/webp"
          className="hidden"
          onChange={(e) => {
            const f = e.target.files?.[0];
            e.target.value = '';
            if (f) void upload(f);
          }}
        />
      </div>

      {error && <p className="text-sm text-red-300 mt-3">{error}</p>}

      {onSelectLogo && (
        <div className="flex items-center gap-2 mt-5 flex-wrap">
          <span className="text-white/40 text-xs font-bold uppercase tracking-widest mr-1">For this job</span>
          <button className={radioCls(choice === 'default')} onClick={() => onSelectLogo('default')}>My default logo</button>
          <button className={radioCls(choice === 'none')} onClick={() => onSelectLogo('none')}>No logo</button>
          {logos.map((l) => (
            <button key={l.id} className={radioCls(choice === l.id)} onClick={() => onSelectLogo(l.id)}>
              Logo {new Date(l.createdAt).toLocaleDateString()}
              {l.isDefault ? ' ★' : ''}
            </button>
          ))}
        </div>
      )}

      {loading ? (
        <div className="flex justify-center py-6">
          <Loader2 className="w-5 h-5 text-white/30 animate-spin" />
        </div>
      ) : logos.length === 0 ? (
        <p className="text-white/35 text-sm mt-5">
          No logo uploaded yet — clips render without one until you add it.
        </p>
      ) : (
        <div className="space-y-4 mt-5">
          {logos.map((logo) => (
            <div key={logo.id} className="flex gap-4 bg-white/[0.03] border border-white/[0.06] rounded-2xl p-4">
              <div className="w-24 h-24 shrink-0 rounded-xl bg-black/50 border border-white/10 flex items-center justify-center overflow-hidden">
                <img src={`${API}/logos/${logo.id}/file`} alt="Your logo" className="max-w-full max-h-full object-contain" />
              </div>
              <div className="flex-1 min-w-0 space-y-3">
                <div className="flex items-center gap-2 flex-wrap">
                  {logo.isDefault ? (
                    <span className="bg-[#D1FE17]/10 border border-[#D1FE17]/25 text-[#D1FE17] text-[11px] font-black uppercase tracking-wide px-2.5 py-1 rounded-full">
                      Default
                    </span>
                  ) : (
                    <button
                      onClick={() => void patch(logo, { isDefault: true })}
                      disabled={busy === logo.id}
                      className="flex items-center gap-1 text-[11px] font-bold text-white/50 hover:text-white border border-white/10 px-2.5 py-1 rounded-full transition-all disabled:opacity-50"
                    >
                      <Star className="w-3 h-3" /> Make default
                    </button>
                  )}
                  <button
                    onClick={() => void remove(logo)}
                    disabled={busy === logo.id}
                    className="flex items-center gap-1 text-[11px] font-bold text-red-300/80 hover:text-red-300 border border-white/10 px-2.5 py-1 rounded-full transition-all disabled:opacity-50"
                  >
                    <Trash2 className="w-3 h-3" /> Delete
                  </button>
                  {busy === logo.id && <Loader2 className="w-3.5 h-3.5 text-white/40 animate-spin" />}
                </div>
                <label className="block">
                  <span className="text-white/40 text-[11px] font-bold uppercase tracking-widest">
                    Size — {logo.sizePct}% of frame width
                  </span>
                  <input
                    type="range" min={5} max={60} step={1} value={logo.sizePct}
                    onChange={(e) => setLogos((prev) => prev.map((l) => (l.id === logo.id ? { ...l, sizePct: Number(e.target.value) } : l)))}
                    onMouseUp={(e) => void patch(logo, { sizePct: Number((e.target as HTMLInputElement).value) })}
                    onTouchEnd={(e) => void patch(logo, { sizePct: Number((e.target as HTMLInputElement).value) })}
                    className="w-full accent-[#D1FE17]"
                  />
                </label>
                <label className="block">
                  <span className="text-white/40 text-[11px] font-bold uppercase tracking-widest">
                    Opacity — {logo.opacity}%
                  </span>
                  <input
                    type="range" min={10} max={100} step={5} value={logo.opacity}
                    onChange={(e) => setLogos((prev) => prev.map((l) => (l.id === logo.id ? { ...l, opacity: Number(e.target.value) } : l)))}
                    onMouseUp={(e) => void patch(logo, { opacity: Number((e.target as HTMLInputElement).value) })}
                    onTouchEnd={(e) => void patch(logo, { opacity: Number((e.target as HTMLInputElement).value) })}
                    className="w-full accent-[#D1FE17]"
                  />
                </label>
                <div className="flex items-center gap-2 flex-wrap">
                  <span className="text-white/40 text-[11px] font-bold uppercase tracking-widest">Position</span>
                  {POSITIONS.map((p) => (
                    <button
                      key={p.id}
                      onClick={() => void patch(logo, { position: p.id })}
                      disabled={busy === logo.id}
                      className={radioCls(logo.position === p.id)}
                    >
                      {p.label}
                    </button>
                  ))}
                </div>
              </div>
            </div>
          ))}
        </div>
      )}
    </section>
  );
}
