import { siteEditorSchema, type SiteEditorDto } from '@wp/core/contracts/site';
import { publicWeddingSchema } from '@wp/core/contracts/rsvp';
import { SITE_FILE_LIMIT } from '@wp/core/site/media';
import sharp from 'sharp';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { CronRegistry } from '../../src/infra/cron-registry.js';
import { STORAGE, type StorageProvider } from '../../src/providers/storage/storage.js';
import {
  addHousehold,
  couple,
  linkOf,
  ok,
  openLink,
  upload,
  type Fixture,
  type Guest,
} from './fixtures.js';
import { errorCode, startTestApp, type TestApp } from './harness.js';

let t: TestApp;
let f: Fixture;
let guest: Guest;

beforeAll(async () => {
  t = await startTestApp();
  f = await couple(t, 'site@example.test');
  const household = await addHousehold(f, {
    name: 'Коваленки',
    guests: [{ firstName: 'Ірина' }],
    events: [f.events.ceremony, f.events.banquet],
  });
  guest = await openLink(t, await linkOf(f, household.id));
});
afterAll(() => t.close());

const editor = async () =>
  siteEditorSchema.parse(await ok(f.client.get<SiteEditorDto>(`${f.base}/site`)));

const patch = async (body: object) => {
  const { version } = await editor();
  return f.client.patch<SiteEditorDto>(`${f.base}/site`, { version, ...body });
};

const publish = (published: boolean) =>
  f.client.request('PUT', `${f.base}/site/publication`, { published });

/** A portrait photo stored sideways by the camera, with a location in its metadata. */
const sidewaysPhoto = () =>
  sharp({ create: { width: 1200, height: 800, channels: 3, background: '#557755' } })
    .withExif({ IFD0: { Copyright: 'camera-owner' }, IFD3: { GPSLatitudeRef: 'N' } })
    .withMetadata({ orientation: 6 })
    .jpeg()
    .toBuffer();

const fetchAs = (client: Guest['client'], path: string) =>
  fetch(`${t.url}${path}`, {
    headers: { cookie: [...client.cookies].map(([k, v]) => `${k}=${v}`).join('; ') },
  });

describe('an untouched wedding', () => {
  it('is presentable with defaults and nothing published', async () => {
    const site = await editor();
    expect(site).toMatchObject({
      version: 0,
      templateKey: 'olive',
      publishedAt: null,
      watermark: true,
      gift: null,
      media: { slots: {}, gallery: [] },
    });
    expect(site.sections.every((s) => s.enabled)).toBe(true);
    expect(site.sampleGuests).toEqual(['Ірина']);
    const view = await guest.view();
    expect(view.site).toMatchObject({ templateKey: 'olive', published: false, watermark: true });
  });
});

describe('editing', () => {
  it('refuses a stale version', async () => {
    await ok(patch({ templateKey: 'letter' }));
    const reply = await f.client.patch(`${f.base}/site`, { version: 0, templateKey: 'ticket' });
    expect(errorCode(reply)).toBe('stale_version');
    expect((await editor()).templateKey).toBe('letter');
  });

  it('accepts only a Monobank jar, a valid IBAN and https links', async () => {
    for (const gift of [
      { monoJarUrl: 'https://send.monobank.ua.evil.test/jar/abcd1234' },
      { monoJarUrl: 'https://user@send.monobank.ua/jar/abcd1234' },
      { monoJarUrl: 'http://send.monobank.ua/jar/abcd1234' },
      { bank: { recipient: 'Ірина', iban: 'UA000000000000000000000000000' } },
    ]) {
      expect(errorCode(await patch({ gift }))).toBe('validation_failed');
    }
    expect(errorCode(await patch({ photoAlbumUrl: 'javascript:alert(1)' }))).toBe(
      'validation_failed',
    );
    const saved = await ok(
      patch({
        gift: {
          monoJarUrl: 'https://send.monobank.ua/jar/2JbpBYkdtp?utm=1',
          blikPhone: '512 345 678',
          bank: { recipient: 'Ірина Коваленко', iban: 'pl61 1090 1014 0000 0712 1981 2874' },
        },
        photoAlbumUrl: 'https://photos.example.test/album',
      }),
    );
    expect(saved.gift).toEqual({
      monoJarUrl: 'https://send.monobank.ua/jar/2JbpBYkdtp',
      blikPhone: '+48512345678',
      bank: { recipient: 'Ірина Коваленко', iban: 'PL61 1090 1014 0000 0712 1981 2874' },
    });
  });

  it('shows the gift, story and album to guests only after publishing', async () => {
    await ok(
      patch({
        content: { uk: { story: 'Познайомилися в черзі по каву', lead: 'Чекаємо' } },
        dressColors: ['#556b2f'],
      }),
    );
    let { site } = await guest.view();
    expect(site?.gift).toBeNull();
    expect(site?.photoAlbumUrl).toBeNull();
    expect(site?.content.uk).toEqual({ lead: 'Чекаємо' });

    await ok(publish(true));
    ({ site } = await guest.view());
    expect(site?.published).toBe(true);
    expect(site?.gift?.blikPhone).toBe('+48512345678');
    expect(site?.content.uk?.story).toContain('каву');
    expect(site?.dressColors).toEqual(['#556b2f']);
  });

  it('gives an anonymous visitor the look and the card line only', async () => {
    await ok(patch({ content: { uk: { intro: 'Ласкаво просимо', story: 'Таємне' } } }));
    const reply = await ok(t.client().get(`/public/weddings/${f.publicId}`));
    const { site } = publicWeddingSchema.parse(reply);
    expect(site).toMatchObject({ templateKey: 'letter', gift: null, photoAlbumUrl: null });
    expect(site?.content).toEqual({ uk: { intro: 'Ласкаво просимо' } });
  });

  it('is closed to another couple', async () => {
    const other = await couple(t, 'other-site@example.test');
    expect((await other.client.get(`${f.base}/site`)).status).toBe(404);
    expect((await other.client.patch(`${f.base}/site`, { version: 1 })).status).toBe(404);
  });
});

describe('pictures', () => {
  it('re-encodes a photo: turned upright, metadata gone, two formats', async () => {
    const reply = await ok(
      upload<SiteEditorDto>(t, f.client, `${f.base}/site/media`, await sidewaysPhoto(), {
        target: 'gallery',
      }),
    );
    const [picture] = reply.media.gallery;
    expect(picture).toMatchObject({ width: 800, height: 1200, widths: [480, 750, 800] });
    for (const name of ['480.avif', '800.webp']) {
      const response = await fetchAs(f.client, `${picture!.src}/${name}`);
      expect(response.status).toBe(200);
      expect(response.headers.get('cache-control')).toContain('private');
      const meta = await sharp(Buffer.from(await response.arrayBuffer())).metadata();
      expect(meta.exif).toBeUndefined();
      expect(meta.orientation).toBeUndefined();
      expect(meta.height).toBeGreaterThan(meta.width!);
    }
    expect((await fetchAs(f.client, `${picture!.src}/1600.webp`)).status).toBe(404);
  });

  it('serves the next larger file for a size an older picture was not stored in', async () => {
    const [picture] = (await editor()).media.gallery;
    const storage = t.app.get<StorageProvider>(STORAGE);
    const [stored] = (await storage.list()).filter((key) =>
      key.endsWith(`/${picture!.id}/750.webp`),
    );
    await storage.delete(stored!);
    const response = await fetchAs(f.client, `${picture!.src}/750.webp`);
    expect(response.status).toBe(200);
    expect((await sharp(Buffer.from(await response.arrayBuffer())).metadata()).width).toBe(800);
  });

  it('keeps the chosen point of a photo and hands it to guests', async () => {
    const site = await editor();
    const picture = site.media.gallery[0]!;
    // Upright, so until somebody chooses, the upper third is kept.
    expect(picture.focus).toEqual({ x: 0.5, y: 1 / 3 });

    const chosen = await ok(patch({ focus: { [picture.id]: { x: 0.25, y: 0.1 } } }));
    expect(chosen.media.gallery[0]!.focus).toEqual({ x: 0.25, y: 0.1 });
    // An edit like any other: a partner holding the version before it is asked to read again.
    expect(chosen.version).toBe(site.version + 1);
    expect((await guest.view()).site?.media.gallery[0]!.focus).toEqual({ x: 0.25, y: 0.1 });

    for (const bad of [{ x: 1.2, y: 0 }, { x: 0.5 }, { x: 0.5, y: 0.5, z: 1 }]) {
      expect(errorCode(await patch({ focus: { [picture.id]: bad } }))).toBe('validation_failed');
    }
    // Nobody else's photograph, and none that is not shown, can be aimed at.
    const other = await couple(t, 'focus-other@example.test');
    const { version } = await ok(other.client.get<SiteEditorDto>(`${other.base}/site`));
    const theirs = await other.client.request('PATCH', `${other.base}/site`, {
      version,
      focus: { [picture.id]: { x: 0, y: 0 } },
    });
    expect(errorCode(theirs)).toBe('not_found');
    expect(errorCode(await patch({ focus: { unknown: { x: 0, y: 0 } } }))).toBe('not_found');
    expect((await editor()).media.gallery[0]!.focus).toEqual({ x: 0.25, y: 0.1 });
  });

  it('takes a picture back as the editor read it, without undoing the chosen point', async () => {
    const site = await editor();
    const [picture] = site.media.gallery;
    await ok(patch({ focus: { [picture!.id]: { x: 0.7, y: 0.2 } } }));
    const save = async (gallery: object[]) => patch({ gallery });

    // This screen read the picture before the point was chosen, and only changes the text.
    const items = site.media.gallery.map(({ id, focus }) => ({ id, alt: 'Ми в горах', focus }));
    const saved = await ok(save(items));
    expect(saved.media.gallery[0]).toMatchObject({ alt: 'Ми в горах', focus: { x: 0.7, y: 0.2 } });
    expect((await guest.view()).site?.media.gallery[0]!.focus).toEqual({ x: 0.7, y: 0.2 });

    const bad = await save([{ id: picture!.id, alt: '', focus: { x: 2, y: 0 } }]);
    expect(errorCode(bad)).toBe('validation_failed');
  });

  it('refuses what is not a raster picture', async () => {
    const svg = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" width="9" height="9"/>');
    for (const bytes of [svg, Buffer.from('not a picture')]) {
      const reply = await upload(t, f.client, `${f.base}/site/media`, bytes, { target: 'hero' });
      expect(errorCode(reply)).toBe('unsupported_file');
    }
  });

  it('shows guests only what the page shows, and deletes what was removed a day later', async () => {
    const site = await editor();
    const picture = site.media.gallery[0]!;
    const path = `/api/v1/guest/${f.publicId}/media/${picture.id}/480.webp`;
    expect((await fetchAs(guest.client, path)).status).toBe(200);
    expect((await fetch(`${t.url}${path}`)).status).toBe(401);

    await ok(publish(false));
    expect((await fetchAs(guest.client, path)).status).toBe(404);
    await ok(publish(true));

    await ok(patch({ gallery: [] }));
    expect((await fetchAs(guest.client, path)).status).toBe(404);
    // A partner's tab may still be showing it, so the file outlives the reference for a while.
    expect((await fetchAs(f.client, `${picture.src}/480.webp`)).status).toBe(200);
    expect(errorCode(await patch({ gallery: [{ id: picture.id, alt: '' }] }))).toBe('not_found');

    const cron = t.app.get(CronRegistry);
    await cron.runAll();
    expect((await fetchAs(f.client, `${picture.src}/480.webp`)).status).toBe(200);
    await cron.runAll(new Date(Date.now() + 25 * 3_600_000));
    expect((await fetchAs(f.client, `${picture.src}/480.webp`)).status).toBe(404);
    expect(await t.db.storedFile.count({ where: { id: picture.id } })).toBe(0);
  });

  it('keeps what belongs to a switched-off section from guests', async () => {
    const reply = await ok(
      upload<SiteEditorDto>(t, f.client, `${f.base}/site/media`, await sidewaysPhoto(), {
        target: 'gallery',
      }),
    );
    const story = await ok(
      upload<SiteEditorDto>(t, f.client, `${f.base}/site/media`, await sidewaysPhoto(), {
        target: 'story',
      }),
    );
    await ok(
      patch({
        content: {
          uk: {
            lead: 'Чекаємо',
            storyTitle: 'Ми',
            story: 'Таємна історія',
            dressNote: 'Пастель',
            transfer: 'Автобус',
            lodging: 'Готель',
            faq: [{ question: 'Коли?', answer: 'Влітку' }],
            giftNote: 'Конверт',
          },
        },
        dressColors: ['#556b2f'],
        gift: { blikPhone: '512345678' },
        photoAlbumUrl: 'https://photos.example.test/album',
        sections: story.sections.map((section) => ({ ...section, enabled: false })),
      }),
    );
    await ok(publish(true));
    const { site } = await guest.view();
    expect(site).toMatchObject({ dressColors: [], gift: null, photoAlbumUrl: null });
    expect(site?.content.uk).toEqual({ lead: 'Чекаємо' });
    expect(site?.media).toEqual({ slots: {}, gallery: [] });
    for (const id of [reply.media.gallery.at(-1)!.id, story.media.slots.story!.id]) {
      const path = `/api/v1/guest/${f.publicId}/media/${id}/480.webp`;
      expect((await fetchAs(guest.client, path)).status).toBe(404);
    }
    await ok(patch({ sections: story.sections }));
  });

  it('refuses an album link that carries a password or points inside', async () => {
    for (const photoAlbumUrl of [
      'https://user:secret@photos.example.com/a',
      'https://localhost/a',
      'https://127.0.0.1/a',
      'https://[::1]/a',
      'https://nas.local/a',
      'https://intranet/a',
    ]) {
      expect(errorCode(await patch({ photoAlbumUrl })), photoAlbumUrl).toBe('validation_failed');
    }
  });

  it('does not let a slot point at a file of another wedding', async () => {
    const other = await couple(t, 'third-site@example.test');
    const theirs = await ok(
      upload<SiteEditorDto>(t, other.client, `${other.base}/site/media`, await sidewaysPhoto(), {
        target: 'hero',
      }),
    );
    const reply = await patch({ slots: { hero: theirs.media.slots.hero!.id } });
    expect(reply.status).toBe(404);
  });
});

describe('how many pictures a wedding holds', () => {
  const rows = (weddingId: string, count: number, deletedAt: (i: number) => Date | null) =>
    t.db.storedFile.createMany({
      data: Array.from({ length: count }, (_, i) => ({
        weddingId,
        purpose: 'site_photo' as const,
        storageKey: `quota/${weddingId}/${deletedAt(i) ? 'removed' : 'live'}-${i}`,
        originalName: `quota-${i}`,
        mimeType: 'image/webp',
        sizeBytes: 1,
        deletedAt: deletedAt(i),
      })),
    });

  it('counts removed ones too, and lets the longest removed go to make room', async () => {
    const owner = await couple(t, 'quota-site@example.test');
    const weddingId = owner.base.split('/').at(-1)!;
    const add = async () =>
      upload(t, owner.client, `${owner.base}/site/media`, await sidewaysPhoto(), {
        target: 'hero',
      });
    const hour = 3_600_000;
    await rows(weddingId, SITE_FILE_LIMIT, (i) => new Date(Date.now() - 20 * hour + i * 60_000));

    await ok(add());
    await ok(add());
    const files = await t.db.storedFile.findMany({ where: { weddingId } });
    expect(files).toHaveLength(SITE_FILE_LIMIT);
    const names = files.map((file) => file.originalName);
    expect(names).not.toContain('quota-0');
    expect(names).not.toContain('quota-1');
    expect(names).toContain('quota-2');

    await t.db.storedFile.deleteMany({ where: { weddingId } });
    await rows(weddingId, SITE_FILE_LIMIT, () => null);
    expect(errorCode(await add())).toBe('limit_reached');
    expect(await t.db.storedFile.count({ where: { weddingId } })).toBe(SITE_FILE_LIMIT);
  });
});
