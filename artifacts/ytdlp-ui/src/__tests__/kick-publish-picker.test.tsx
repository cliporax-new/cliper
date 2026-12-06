/**
 * Kick Clipper per-job account picker (pages/KickClipper.tsx):
 *   - connected PostForMe accounts render as toggle chips labelled with
 *     platform and handle (single provider — no provider tags);
 *   - the default selection is exactly the auto-post-ON accounts;
 *   - Generate sends the ticked ids as publishAccountIds (an explicit
 *     empty array when everything is unticked) plus the inline
 *     "will not be posted anywhere" warning in that state.
 * All network is stubbed: apiFetch serves canned social data, clipJob's
 * requestClips is a spy — nothing is submitted or posted for real.
 */
import { render, screen, waitFor, fireEvent } from '@testing-library/react';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

vi.stubEnv('VITE_API_URL', '');

const ACC_ON = {
  id: 'pfm-acc-1', platform: 'instagram', username: 'organicsmm',
  displayName: 'OrganicSMM', status: 'connected', autopostEnabled: true,
};
const ACC_OFF = {
  id: 'pfm-acc-2', platform: 'instagram', username: 'organicsmm.uk.us',
  displayName: 'OrganicSMM UK', status: 'connected', autopostEnabled: false,
};

const h = vi.hoisted(() => ({ requestClips: vi.fn() }));

vi.mock('wouter', () => ({
  Link: ({ href, children, ...rest }: { href?: string; children?: React.ReactNode }) => (
    <a href={href} {...rest}>{children}</a>
  ),
}));

vi.mock('../lib/auth', () => ({
  API: '',
  useAuth: () => ({
    user: { id: 'usr_picker', email: 'picker@clipai.dev', name: 'Picker', role: 'user' },
    loading: false,
    refresh: vi.fn(async () => {}),
    login: vi.fn(),
    signup: vi.fn(),
    logout: vi.fn(),
  }),
  apiFetch: vi.fn(async (path: string) => {
    if (path.startsWith('/social/status')) return { configured: true, autoPostEnabled: true };
    if (path.startsWith('/social/accounts')) return { accounts: [ACC_ON, ACC_OFF] };
    if (path.startsWith('/history')) return {};
    throw new Error(`unexpected apiFetch ${path}`);
  }),
}));

vi.mock('../lib/clipJob', () => {
  class ClipJobCancelledError extends Error {
    constructor() { super('Job cancelled'); this.name = 'ClipJobCancelledError'; }
  }
  return {
    requestClips: h.requestClips,
    pollClipJob: vi.fn(),
    cancelClipJob: vi.fn(async () => true),
    ClipJobCancelledError,
  };
});

vi.mock('../components/AppHeader', () => ({ AppHeader: () => null }));
vi.mock('../components/LogoSettingsCard', () => ({
  default: () => null,
}));
vi.mock('../pages/ClipperPage', () => ({
  useClipPostStatuses: () => ({ statuses: {} }),
}));

import KickClipper from '../pages/KickClipper';

const VOD_URL = 'https://kick.com/n3on/videos/01a22ebd-6d80-7acf-a395-88651c6abe7b';

async function chipFor(handle: string, exclude?: string) {
  let found: HTMLElement | undefined;
  await waitFor(() => {
    found = screen.getAllByRole('button').find((b) => {
      const t = b.textContent ?? '';
      return t.includes(handle) && (!exclude || !t.includes(exclude));
    });
    expect(found).toBeTruthy();
  });
  return found!;
}

async function renderPicker() {
  render(<KickClipper />);
  // '@organicsmm' is a prefix of '@organicsmm.uk.us' — exclude it for the first chip.
  const onChip = await chipFor('@organicsmm', 'uk.us');
  const offChip = await chipFor('@organicsmm.uk.us');
  return { onChip, offChip };
}

async function generate() {
  const input = screen.getByPlaceholderText(/kick\.com\/streamername/);
  fireEvent.change(input, { target: { value: VOD_URL } });
  const btn = screen.getByRole('button', { name: /Generate Kick clips/ });
  fireEvent.click(btn);
  await waitFor(() => expect(h.requestClips).toHaveBeenCalled());
  return h.requestClips.mock.calls.at(-1)?.[1] as Record<string, unknown>;
}

beforeEach(() => {
  h.requestClips.mockReset();
  h.requestClips.mockResolvedValue({ clips: [], totalDuration: '0:00' });
  vi.stubGlobal('fetch', vi.fn(async () => ({ ok: true, json: async () => ({}) })));
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('KickClipper publish picker', () => {
  it('renders connected accounts as chips without provider tags', async () => {
    const { onChip, offChip } = await renderPicker();
    expect(onChip.textContent).toMatch(/instagram/i);
    expect(onChip.textContent).toMatch(/@organicsmm/);
    expect(offChip.textContent).toMatch(/@organicsmm\.uk\.us/);
    expect(onChip.textContent).not.toMatch(/via (Postiz|Meta)/i);
    expect(offChip.textContent).not.toMatch(/via (Postiz|Meta)/i);
  });

  it('defaults the selection to the auto-post-ON accounts only', async () => {
    const { onChip, offChip } = await renderPicker();
    expect(onChip.getAttribute('aria-pressed')).toBe('true');
    expect(offChip.getAttribute('aria-pressed')).toBe('false');
    const body = await generate();
    expect(body.publishAccountIds).toEqual(['pfm-acc-1']);
  });

  it('ticking the second account adds it to the job selection', async () => {
    const { offChip } = await renderPicker();
    fireEvent.click(offChip);
    expect(offChip.getAttribute('aria-pressed')).toBe('true');
    const body = await generate();
    expect(body.publishAccountIds).toEqual(['pfm-acc-1', 'pfm-acc-2']);
  });

  it('unticking everything warns and sends an explicit empty selection', async () => {
    const { onChip } = await renderPicker();
    fireEvent.click(onChip);
    expect(onChip.getAttribute('aria-pressed')).toBe('false');
    // The warning sentence is split by a <b> — match the paragraph's full text.
    expect(await screen.findByText((_content, el) =>
      el?.tagName === 'P' && /will not be posted anywhere/.test(el.textContent ?? ''),
    )).toBeTruthy();
    const body = await generate();
    expect(body.publishAccountIds).toEqual([]);
  });
});
