import type { BudgetDto, CreatedDto } from '@wp/core/contracts/budget';
import sharp from 'sharp';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { ExportWorker } from '../../src/modules/print/export.worker.js';
import { STORAGE, type StorageProvider } from '../../src/providers/storage/storage.js';
import { createScene, type Scene } from './floor-fixtures.js';
import { errorCode, startTestApp, type Client, type Reply, type TestApp } from './harness.js';
import { fetchFile } from './print-fixtures.js';
import {
  join,
  lapse,
  person,
  studio,
  studioWedding,
  weddingTeam,
  type Person,
} from './studio-fixtures.js';

let t: TestApp;
let scene: Scene;
let couple: Person;
let base: string;

beforeAll(async () => {
  t = await startTestApp();
  scene = await createScene(t);
  await t.db.user.update({ where: { id: scene.userId }, data: { emailVerifiedAt: new Date() } });
  couple = { client: scene.client, userId: scene.userId, email: '' };
  base = `/weddings/${scene.weddingId}/budget`;
});
afterAll(() => t.close());

const budget = async (client: Client = scene.client) => {
  const reply = await client.get<BudgetDto>(base);
  expect(reply.status).toBe(200);
  return reply.body;
};
const create = async (path: string, body: object) => {
  const reply = await scene.client.post<CreatedDto>(`${base}/${path}`, body);
  expect(reply.status, JSON.stringify(reply.body)).toBe(201);
  return reply.body.id;
};
const refused = (reply: Reply) => [reply.status, errorCode(reply)];

/** Multipart upload with the session of the client. */
async function upload(vendorId: string, data: Buffer, name: string, client = scene.client) {
  const form = new FormData();
  form.append('file', new Blob([new Uint8Array(data)]), name);
  const response = await fetch(`${t.url}/api/v1${base}/vendors/${vendorId}/contract`, {
    method: 'PUT',
    headers: {
      origin: t.config.webOrigin,
      'x-csrf-token': client.csrf!,
      cookie: [...client.cookies].map(([k, v]) => `${k}=${v}`).join('; '),
    },
    body: form,
  });
  const body = (await response.json()) as never;
  return { status: response.status, body, headers: response.headers };
}
const contract = (vendorId: string, client = scene.client) =>
  fetchFile(t, client, `/api/v1${base}/vendors/${vendorId}/contract`);

const PDF = Buffer.from('%PDF-1.7\n1 0 obj<<>>endobj\ntrailer<<>>\n%%EOF\n');

describe('the budget', () => {
  it('starts with the usual categories in the language of the wedding, once', async () => {
    const first = await budget();
    expect(first.categories.length).toBeGreaterThan(10);
    expect(first).toMatchObject({ currency: 'UAH', included: true, canWrite: true });
    const removed = first.categories[0]!.id;
    expect((await scene.client.request('DELETE', `${base}/categories/${removed}`)).status).toBe(
      204,
    );
    expect((await budget()).categories).toHaveLength(first.categories.length - 1);
  });

  it('adds up plan, actual and payments', async () => {
    const categoryId = await create('categories', { name: 'Музика' });
    const vendorId = await create('vendors', { name: 'Гурт «Весна»', totalMinor: 500_000 });
    const itemId = await create('items', {
      categoryId,
      vendorId,
      title: 'Живий звук',
      plannedMinor: 450_000,
    });
    await scene.client.patch(`${base}/items/${itemId}`, { actualMinor: 500_000 });
    const deposit = await create('payments', {
      vendorId,
      amountMinor: 100_000,
      dueDate: '2030-05-01',
    });
    await create('payments', { vendorId, amountMinor: 400_000, dueDate: '2030-06-15' });
    expect(
      (await scene.client.patch(`${base}/payments/${deposit}`, { status: 'paid' })).status,
    ).toBe(204);

    const result = await budget();
    expect(result.totals).toEqual({
      plannedMinor: 450_000,
      actualMinor: 500_000,
      paidMinor: 100_000,
      scheduledMinor: 400_000,
      remainingMinor: -50_000,
    });
    const vendor = result.vendors.find((v) => v.id === vendorId)!;
    expect(vendor.outstandingMinor).toBe(400_000);
    expect(vendor.payments[0]!.paidOn).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    await scene.client.patch(`${base}/payments/${deposit}`, { status: 'planned' });
    expect((await budget()).vendors.find((v) => v.id === vendorId)!.payments[0]!.paidOn).toBeNull();
  });

  it('never reaches into another wedding', async () => {
    const other = await createScene(t);
    const theirs = `/weddings/${other.weddingId}/budget`;
    const category = await other.client.post<CreatedDto>(`${theirs}/categories`, { name: 'x' });
    const vendor = await other.client.post<CreatedDto>(`${theirs}/vendors`, { name: 'x' });
    const own = await create('categories', { name: 'Своя' });
    for (const reply of [
      await scene.client.post(`${base}/items`, { categoryId: category.body.id, title: 'a' }),
      await scene.client.post(`${base}/items`, {
        categoryId: own,
        vendorId: vendor.body.id,
        title: 'a',
      }),
      await scene.client.post(`${base}/payments`, {
        vendorId: vendor.body.id,
        amountMinor: 1,
        dueDate: '2030-01-01',
      }),
      await scene.client.patch(`${base}/vendors/${vendor.body.id}`, { name: 'mine' }),
      await scene.client.request('DELETE', `${base}/categories/${category.body.id}`),
    ]) {
      expect(refused(reply)).toEqual([404, 'not_found']);
    }
    expect((await scene.client.get(theirs)).status).toBe(404);
  });

  it('is closed to helpers, organisers without the right and strangers', async () => {
    const helper = await person(t, 'budget-helper');
    await join(t, couple, weddingTeam(scene.weddingId), helper, {
      kind: 'helper',
      sections: ['guests', 'dietary', 'invitation', 'seating', 'timeline', 'print'],
    });
    expect(refused(await helper.client.get(base))).toEqual([403, 'forbidden']);
    expect(
      (await contract('00000000-0000-0000-0000-000000000000', helper.client)).response.status,
    ).toBe(403);
    const agency = await studio(t);
    expect((await agency.client.get(base)).status).toBe(404);
    expect((await t.client().get(base)).status).toBe(401);

    const partner = await person(t, 'budget-partner');
    await join(t, couple, weddingTeam(scene.weddingId), partner, { kind: 'couple' });
    expect((await budget(partner.client)).canWrite).toBe(true);
  });

  it('lets the organiser of the wedding work until the subscription ends', async () => {
    const agency = await studio(t);
    const path = `/weddings/${await studioWedding(agency)}/budget`;
    expect((await agency.client.get<BudgetDto>(path)).body.canWrite).toBe(true);
    await lapse(t, agency.studioId);
    expect((await agency.client.get<BudgetDto>(path)).body.canWrite).toBe(false);
    expect(refused(await agency.client.post(`${path}/categories`, { name: 'x' }))).toEqual([
      403,
      'read_only',
    ]);
  });

  it('stays readable without the plan and refuses changes', async () => {
    const free = await createScene(t, { full: false });
    const path = `/weddings/${free.weddingId}/budget`;
    const read = await free.client.get<BudgetDto>(path);
    expect(read.body).toMatchObject({ included: false, canWrite: false, categories: [] });
    expect(refused(await free.client.post(`${path}/categories`, { name: 'x' }))).toEqual([
      403,
      'feature_unavailable',
    ]);
  });

  it('has a ceiling', async () => {
    const { categories } = await budget();
    await t.db.budgetCategory.createMany({
      data: Array.from({ length: 50 - categories.length }, (_, i) => ({
        weddingId: scene.weddingId,
        name: `c${i}`,
      })),
    });
    expect(refused(await scene.client.post(`${base}/categories`, { name: 'one more' }))).toEqual([
      409,
      'limit_reached',
    ]);
  });
});

describe('contracts', () => {
  let vendorId: string;
  beforeAll(async () => {
    vendorId = await create('vendors', { name: 'Ресторан' });
  });

  it('takes a PDF and gives it back only as a download', async () => {
    const reply = await upload(vendorId, PDF, '..\\..\\Договір "фінал".exe');
    expect(reply.status).toBe(200);
    expect(reply.body).toMatchObject({ mimeType: 'application/pdf', name: 'Договір фінал.pdf' });
    const { response, data } = await contract(vendorId);
    expect(response.status).toBe(200);
    expect(data.equals(PDF)).toBe(true);
    expect(response.headers.get('content-disposition')).toMatch(/^attachment; filename=/);
    expect(response.headers.get('content-disposition')).toContain("filename*=UTF-8''%D0%94");
    expect(response.headers.get('x-content-type-options')).toBe('nosniff');
  });

  it('judges by the content, not the name', async () => {
    for (const data of [
      Buffer.from('MZ\x90\x00 program'),
      Buffer.from('<html><script>alert(1)</script></html>'),
      Buffer.from('\x89PNG\r\n\x1a\n not really a picture', 'latin1'),
      Buffer.from('PK\x03\x04 any archive'),
    ]) {
      expect(refused(await upload(vendorId, data, 'contract.pdf'))).toEqual([
        415,
        'unsupported_file',
      ]);
    }
  });

  it('accepts ten megabytes and not one byte more', async () => {
    const limit = 10 * 1024 * 1024;
    const exact = Buffer.concat([PDF, Buffer.alloc(limit - PDF.length)]);
    expect((await upload(vendorId, exact, 'a.pdf')).status).toBe(200);
    const over = Buffer.concat([exact, Buffer.alloc(1)]);
    expect(refused(await upload(vendorId, over, 'a.pdf'))).toEqual([413, 'payload_too_large']);
  }, 30_000);

  it('re-encodes a picture and drops the file it replaces', async () => {
    const before = await t.db.vendor.findUniqueOrThrow({
      where: { id: vendorId },
      include: { contractFile: true },
    });
    const picture = await sharp({
      create: { width: 20, height: 10, channels: 3, background: '#fff' },
    })
      .jpeg()
      .withExif({ IFD0: { Copyright: 'secret-place' } })
      .toBuffer();
    const reply = await upload(vendorId, picture, 'scan.jpeg');
    expect(reply.body).toMatchObject({ mimeType: 'image/jpeg', name: 'scan.jpg' });
    expect((await contract(vendorId)).data.includes('secret-place')).toBe(false);
    const old = await t.db.storedFile.findUniqueOrThrow({ where: { id: before.contractFile!.id } });
    expect(old.deletedAt).not.toBeNull();
  });

  it('goes with its vendor', async () => {
    const { contractFileId } = await t.db.vendor.findUniqueOrThrow({ where: { id: vendorId } });
    expect((await scene.client.request('DELETE', `${base}/vendors/${vendorId}`)).status).toBe(204);
    const file = await t.db.storedFile.findUniqueOrThrow({ where: { id: contractFileId! } });
    expect(file.deletedAt).not.toBeNull();
    expect((await contract(vendorId)).response.status).toBe(404);
  });
});

describe('a vendor whose contract the storage will not delete', () => {
  it('is deleted all the same, and the file goes on the next cleanup', async () => {
    const vendorId = await create('vendors', { name: 'Флорист' });
    expect((await upload(vendorId, PDF, 'a.pdf')).status).toBe(200);
    const { contractFile } = await t.db.vendor.findUniqueOrThrow({
      where: { id: vendorId },
      include: { contractFile: true },
    });
    const storage = t.app.get<StorageProvider>(STORAGE);
    const spy = vi.spyOn(storage, 'delete').mockRejectedValue(new Error('refused'));
    const reply = await scene.client.request('DELETE', `${base}/vendors/${vendorId}`);
    expect(reply.status).toBe(204);
    spy.mockRestore();
    const file = () => t.db.storedFile.findUniqueOrThrow({ where: { id: contractFile!.id } });
    expect((await file()).deletedAt).toBeNull();
    await t.app.get(ExportWorker).cleanup(new Date(Date.now() + 1000));
    expect((await file()).deletedAt).not.toBeNull();
    await expect(storage.get(contractFile!.storageKey)).rejects.toThrow();
  });
});

describe('the currency', () => {
  it('can change until amounts are entered, and not after', async () => {
    const fresh = await createScene(t);
    const settings = `/weddings/${fresh.weddingId}/settings`;
    const money = `/weddings/${fresh.weddingId}/budget`;
    const change = (currency: string) => fresh.client.patch(settings, { currency });
    const categories = (await fresh.client.get<BudgetDto>(money)).body.categories;
    const item = await fresh.client.post<CreatedDto>(`${money}/items`, {
      categoryId: categories[0]!.id,
      title: 'Сукня',
    });
    expect(item.status).toBe(201);
    expect((await change('PLN')).status).toBe(200);

    await fresh.client.patch(`${money}/items/${item.body.id}`, { plannedMinor: 50_000 });
    expect(refused(await change('EUR'))).toEqual([409, 'currency_locked']);
    // Saving the form with the currency it already has is no change.
    expect((await change('PLN')).status).toBe(200);
    await fresh.client.request('DELETE', `${money}/items/${item.body.id}`);
    expect((await change('EUR')).status).toBe(200);

    const vendor = await fresh.client.post<CreatedDto>(`${money}/vendors`, {
      name: 'Гурт',
      totalMinor: 1000,
    });
    expect(vendor.status).toBe(201);
    expect(refused(await change('UAH'))).toEqual([409, 'currency_locked']);
  });
});
