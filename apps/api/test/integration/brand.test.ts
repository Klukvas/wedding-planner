import { AA_TEXT_CONTRAST, checkAccent } from '@wp/core/brand/color';
import type { BrandDto, StudioBrandDto } from '@wp/core/contracts/studio';
import { publicWeddingSchema } from '@wp/core/contracts/rsvp';
import sharp from 'sharp';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { nextIp, ok, openLink } from './fixtures.js';
import { errorCode, startTestApp, type Reply, type TestApp } from './harness.js';
import {
  join,
  lapse,
  person,
  studio,
  studioWedding,
  subscribe,
  weddingTeam,
  type Studio,
} from './studio-fixtures.js';

let t: TestApp;
beforeAll(async () => {
  t = await startTestApp();
});
afterAll(() => t.close());

const ACCENT = '#2f4f4f';

const image = (width: number, height: number, format: 'png' | 'jpeg' | 'webp' | 'gif' = 'png') =>
  sharp({ create: { width, height, channels: 3, background: '#336699' } })
    [format]()
    .toBuffer();

async function putLogo(s: Studio, bytes: Uint8Array, name = 'logo.png'): Promise<Reply> {
  const form = new FormData();
  form.set('file', new Blob([bytes as Uint8Array<ArrayBuffer>]), name);
  const response = await fetch(`${t.url}/api/v1${s.base}/brand/logo`, {
    method: 'PUT',
    headers: {
      origin: t.config.webOrigin,
      'x-csrf-token': s.client.csrf ?? '',
      cookie: [...s.client.cookies].map(([k, v]) => `${k}=${v}`).join('; '),
    },
    body: form,
  });
  return { status: response.status, body: await response.json(), headers: response.headers };
}

const patchBrand = (s: Studio, body: object) =>
  s.client.patch<StudioBrandDto>(`${s.base}/brand`, body);

const publicBrand = (subdomain: string) =>
  ok(t.client({ ip: nextIp() }).get<BrandDto>(`/public/brand/${subdomain}`));

const fetchLogo = (url: string) => fetch(`${t.url}${url}`);

describe('the logo', () => {
  it('is re-encoded to a bounded PNG and replaces the old one', async () => {
    const s = await studio(t);
    const first = await putLogo(s, await image(2000, 500, 'jpeg'));
    expect(first.status, JSON.stringify(first.body)).toBe(200);
    const { logoUrl } = first.body as StudioBrandDto;
    const served = await fetchLogo(logoUrl!);
    expect(served.headers.get('content-type')).toBe('image/png');
    expect(served.headers.get('cache-control')).toContain('immutable');
    const meta = await sharp(Buffer.from(await served.arrayBuffer())).metadata();
    expect([meta.format, meta.width, meta.height]).toEqual(['png', 640, 160]);

    const second = await putLogo(s, await image(100, 100, 'webp'));
    expect(second.status).toBe(200);
    expect((await fetchLogo(logoUrl!)).status).toBe(404);
    expect(await t.db.storedFile.count({ where: { studioId: s.studioId } })).toBe(1);

    const removed = await ok(s.client.request<StudioBrandDto>('DELETE', `${s.base}/brand/logo`));
    expect(removed.logoUrl).toBeNull();
    expect(await t.db.storedFile.count({ where: { studioId: s.studioId } })).toBe(0);
  });

  it('refuses vector, foreign, broken and oversized files', async () => {
    const s = await studio(t);
    const svg = Buffer.from(
      '<svg xmlns="http://www.w3.org/2000/svg" width="10" height="10"><script>1</script></svg>',
    );
    // A tiny file that would take 100 megapixels to decode.
    const bomb = await image(10_000, 10_000);
    const wide = await image(9000, 20);
    expect(bomb.length).toBeLessThan(2 * 1024 * 1024);
    const png = await image(100, 100);
    const cases: [Uint8Array, string][] = [
      [svg, 'unsupported_file'],
      [await image(100, 100, 'gif'), 'unsupported_file'],
      [Buffer.from('plain text'), 'unsupported_file'],
      [png.subarray(0, 40), 'unsupported_file'],
      [Buffer.concat([png.subarray(0, 8), svg]), 'unsupported_file'],
      [bomb, 'payload_too_large'],
      [wide, 'payload_too_large'],
      [Buffer.alloc(3 * 1024 * 1024, 0xff), 'payload_too_large'],
      [await image(4, 4), 'validation_failed'],
    ];
    for (const [bytes, code] of cases) {
      const reply = await putLogo(s, bytes);
      expect([code, errorCode(reply)]).toEqual([code, code]);
    }
    expect(await t.db.storedFile.count({ where: { studioId: s.studioId } })).toBe(0);
  });
});

describe('the accent colour', () => {
  it('must be readable, and the refusal suggests one that is', async () => {
    const s = await studio(t);
    const refused = await patchBrand(s, { accentColor: '#ffd1dc' });
    expect(errorCode(refused)).toBe('validation_failed');
    const [detail] = (refused.body as unknown as { error: { details: { suggestion: string }[] } })
      .error.details;
    expect(
      Math.min(...Object.values(checkAccent(detail!.suggestion).ratios)),
    ).toBeGreaterThanOrEqual(AA_TEXT_CONTRAST);
    const saved = await ok(patchBrand(s, { accentColor: detail!.suggestion }));
    expect(saved.accentColor).toBe(detail!.suggestion);
  });
});

describe('the subdomain', () => {
  it('is checked and belongs to one studio', async () => {
    const s = await studio(t);
    const other = await studio(t);
    for (const subdomain of ['www', 'admin', 'a b', '-x', 'x--y']) {
      expect([subdomain, errorCode(await patchBrand(s, { subdomain }))]).toEqual([
        subdomain,
        'validation_failed',
      ]);
    }
    await ok(patchBrand(s, { subdomain: 'kvity', accentColor: ACCENT }));
    expect(errorCode(await patchBrand(other, { subdomain: 'kvity' }))).toBe('subdomain_taken');
    expect(await publicBrand('kvity')).toMatchObject({
      source: 'studio',
      accentColor: ACCENT,
      poweredBy: false,
    });
    expect(await publicBrand('nobody')).toMatchObject({ source: 'neutral', poweredBy: true });
  });

  it('can be asked about before saving, a lapsed holder included', async () => {
    const holder = await studio(t);
    const s = await studio(t);
    await ok(patchBrand(holder, { subdomain: 'taken-one' }));
    const ask = (who: Studio, name: string) =>
      ok(who.client.get(`${who.base}/brand/availability?subdomain=${name}`));
    expect(await ask(s, 'free-one')).toEqual({ available: true, reason: null });
    expect(await ask(holder, 'taken-one')).toEqual({ available: true, reason: null });
    expect(await ask(s, 'admin')).toEqual({ available: false, reason: 'subdomain_reserved' });
    expect(await ask(s, 'x--y')).toEqual({ available: false, reason: 'subdomain_format' });
    // Its brand is hidden, but the address is still its own.
    await lapse(t, holder.studioId);
    expect(await ask(s, 'Taken-One')).toEqual({ available: false, reason: 'subdomain_taken' });
    const stranger = await s.client.get(`${holder.base}/brand/availability?subdomain=free-one`);
    expect(errorCode(stranger)).toBe('not_found');
  });

  it('is part of the Brand plan', async () => {
    const s = await studio(t, 'studio_pro');
    expect(errorCode(await patchBrand(s, { subdomain: 'proplan' }))).toBe('feature_unavailable');
    expect(errorCode(await patchBrand(s, { accentColor: ACCENT }))).toBe('feature_unavailable');
    expect(errorCode(await putLogo(s, await image(100, 100)))).toBe('feature_unavailable');
  });
});

describe('the brand of a wedding', () => {
  it('reaches the couple and the guests, and turns neutral on lapse', async () => {
    const s = await studio(t);
    await ok(patchBrand(s, { subdomain: 'lilia', accentColor: ACCENT }));
    await putLogo(s, await image(100, 100));
    const weddingId = await studioWedding(s, {
      events: [{ kind: 'banquet', startTime: '16:00' }],
    });
    const base = `/weddings/${weddingId}`;
    const owner = await person(t, 'bride');
    await join(t, s, weddingTeam(weddingId), owner, { kind: 'couple' });
    const household = await ok(
      s.client.post<{ id: string; version: number; guests: { id: string }[] }>(
        `${base}/households`,
        {
          name: 'Гості',
          guests: [{ firstName: 'Марко' }],
        },
      ),
      201,
    );
    const event = await t.db.event.findFirstOrThrow({ where: { weddingId } });
    await ok(
      s.client.request('PATCH', `${base}/households/${household.id}`, {
        version: household.version,
        eventIds: [event.id],
      }),
    );
    const link = await ok(
      s.client.post<{ url: string }>(`${base}/households/${household.id}/invite-link`),
    );
    const guest = await openLink(t, link.url);
    const { publicId } = await t.db.wedding.findUniqueOrThrow({ where: { id: weddingId } });

    const seen = async () => ({
      couple: (await ok(owner.client.get<{ brand: BrandDto }>(base))).brand,
      guest: (await guest.view()).brand,
      preview: publicWeddingSchema.parse(await ok(t.client().get(`/public/weddings/${publicId}`)))
        .brand,
    });
    const branded = { source: 'studio', name: 'Весільна Студія', accentColor: ACCENT };
    for (const brand of Object.values(await seen())) {
      expect(brand).toMatchObject({ ...branded, poweredBy: false });
      expect(brand.logoUrl).toContain('/public/brand-logos/');
    }

    // Everything a guest page needs to wear the brand, without anybody signed in.
    const served = await fetchLogo((await guest.view()).brand.logoUrl!);
    expect([served.status, served.headers.get('content-type')]).toEqual([200, 'image/png']);
    expect((await guest.view()).site?.watermark).toBe(false);
    const shared = publicWeddingSchema.parse(
      await ok(t.client().get(`/public/weddings/${publicId}`)),
    );
    expect(shared.site?.watermark).toBe(false);

    await subscribe(t, s.studioId, 'studio_pro');
    for (const brand of Object.values(await seen())) expect(brand.source).toBe('neutral');
    await subscribe(t, s.studioId, 'studio_brand');
    await lapse(t, s.studioId);
    for (const brand of Object.values(await seen())) {
      expect(brand).toMatchObject({ source: 'neutral', logoUrl: null, poweredBy: true });
    }
    expect((await publicBrand('lilia')).source).toBe('neutral');

    // Guests keep answering while the studio is read-only, and the couple keeps the full plan.
    const view = await guest.view();
    await ok(
      guest.client.request('PUT', `/guest/${guest.publicId}/rsvp`, {
        householdPublicId: view.householdPublicId,
        householdVersion: view.householdVersion,
        idempotencyKey: 'lapsed-answer-1',
        locale: 'uk',
        guests: [
          {
            guestId: household.guests[0]!.id,
            responses: [{ eventId: event.id, status: 'attending' }],
          },
        ],
      }),
    );
    const wedding = await ok(owner.client.get<{ plan: object }>(base));
    expect(wedding.plan).toEqual({ key: 'couple_full', source: 'studio_grace' });
  });

  it('is hidden altogether when the release flag is off', async () => {
    const off = await startTestApp({ env: { FEATURE_STUDIO_BRANDING: 'false' } });
    try {
      expect((await off.client().get('/public/brand/lilia')).status).toBe(404);
    } finally {
      await off.close();
    }
  });
});
