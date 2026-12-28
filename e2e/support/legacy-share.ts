import { randomUUID } from 'node:crypto';
import { databaseUrl, slot } from '@wp/config/runtime';
import { hashToken } from '@wp/core/tokens';
import { createDb } from '@wp/db';
import type { Api } from './api.js';

function testDatabase() {
  const url = new URL(databaseUrl({}));
  if (process.env.WP_PG_PORT) url.port = process.env.WP_PG_PORT;
  url.pathname = `/wedding_${slot()}_e2e`;
  return createDb({ url: url.href });
}

/** The current API only creates role links. Seed a pre-upgrade row in the runner's isolated store. */
export async function legacyShare(api: Api, weddingId: string) {
  const db = testDatabase();
  try {
    const { id } = await db.timelineShare.create({
      data: { weddingId, label: 'Архівна копія', keyVersion: 1, tokenHash: randomUUID() },
    });
    // The writer's list derives the original URL; the fixture needs no signing key.
    const [share] = await api('GET', `/weddings/${weddingId}/timeline/shares`);
    const path = new URL(share.url).pathname;
    await db.timelineShare.update({
      where: { id },
      data: { tokenHash: hashToken(path.slice('/t/'.length)) },
    });
    return path;
  } finally {
    await db.$disconnect();
  }
}

export async function archiveWedding(weddingId: string) {
  const db = testDatabase();
  try {
    await db.wedding.update({ where: { id: weddingId }, data: { date: new Date('2020-01-01') } });
  } finally {
    await db.$disconnect();
  }
}

export async function privateDetails(weddingId: string, eventId: string, guestId: string) {
  const db = testDatabase();
  const budget = 77314582;
  const contract = 'PrivateAgreement739.pdf';
  const seating = 'PrivateSeating032-' + weddingId;
  const diet = 'PrivateDiet543';
  try {
    const file = await db.storedFile.create({
      data: {
        weddingId,
        purpose: 'vendor_contract',
        storageKey: 'contract-' + weddingId,
        originalName: contract,
        mimeType: 'application/pdf',
        sizeBytes: 98,
      },
    });
    await db.vendor.create({
      data: { weddingId, name: 'Vendor', contractFileId: file.id, totalMinor: budget },
    });
    const category = await db.budgetCategory.create({ data: { weddingId, name: 'Food' } });
    await db.budgetItem.create({
      data: { weddingId, categoryId: category.id, title: 'Food', plannedMinor: budget },
    });
    await db.seatingRule.create({
      data: { weddingId, eventId, id: seating, type: 'apart', members: { create: { guestId } } },
    });
    await db.dietaryNote.create({
      data: {
        weddingId,
        guestId,
        text: diet,
        consentAt: new Date(),
        consentVersion: '1',
        consentSource: 'guest',
      },
    });
    return [String(budget), contract, seating, diet];
  } finally {
    await db.$disconnect();
  }
}

// The production E2E server disables /billing/fake/events, including refunds.
export async function refundWedding(weddingId: string) {
  const db = testDatabase();
  try {
    const { count } = await db.payment.updateMany({
      where: { weddingId, status: 'paid' },
      data: { status: 'refunded' },
    });
    if (count !== 1) throw new Error('Expected one paid wedding purchase');
  } finally {
    await db.$disconnect();
  }
}
