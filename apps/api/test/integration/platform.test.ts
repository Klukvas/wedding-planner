import { Controller, Get, Post } from '@nestjs/common';
import { deriveLinkToken, hashToken } from '@wp/core/tokens';
import type { Response } from 'express';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import {
  CurrentGuest,
  Feature,
  GuestAccess,
  Public,
  WeddingAccess,
} from '../../src/access/decorators.js';
import { GuestSessions } from '../../src/access/guest-sessions.js';
import type { GuestContext } from '../../src/access/types.js';
import { CronRegistry } from '../../src/infra/cron-registry.js';
import { NotificationLease } from '../../src/infra/notification-lease.js';
import { Queues } from '../../src/infra/queues.js';
import { Mailer } from '../../src/mail/mailer.js';
import { PAYMENTS } from '../../src/providers/payments/payments.js';
import type { FakePayments } from '../../src/providers/payments/fake.js';
import { errorCode, startTestApp, weddingInput, type TestApp } from './harness.js';

/** Stands in for routes that later packages add, to exercise the guard. */
@Controller('probe')
class ProbeController {
  @GuestAccess()
  @Get('guest/:publicId')
  read(@CurrentGuest() guest: GuestContext) {
    return { household: guest.householdPublicId };
  }

  @GuestAccess()
  @Post('guest/:publicId')
  write() {
    return {};
  }

  @WeddingAccess('guests', 'write')
  @Post('weddings/:weddingId/guests')
  guests() {
    return {};
  }

  @Public()
  @Feature('annualBilling')
  @Get('flagged')
  flagged() {
    return {};
  }
}

let t: TestApp;
beforeAll(async () => {
  t = await startTestApp({ controllers: [ProbeController] });
});
afterAll(() => t.close());

describe('health', () => {
  it('reports database and Redis', async () => {
    const reply = await t.client().get('/health');
    expect([reply.status, reply.body]).toEqual([
      200,
      { status: 'ok', checks: { db: 'ok', redis: 'ok' } },
    ]);
  });
});

describe('guard', () => {
  it('hides a route behind a disabled feature flag', async () => {
    expect((await t.client().get('/probe/flagged')).status).toBe(404);
  });

  it('checks section and action of wedding routes', async () => {
    const owner = t.client();
    await owner.register('owner@example.test');
    const { body } = await owner.post<{ id: string }>('/weddings', weddingInput);
    const helper = t.client();
    const helperId = await helper.register('helper@example.test');
    const member = await t.db.weddingMember.create({
      data: { weddingId: body.id, userId: helperId, role: 'helper', sections: ['seating'] },
    });
    const url = `/probe/weddings/${body.id}/guests`;
    expect((await owner.post(url)).status).toBe(201);
    expect(errorCode(await helper.post(url))).toBe('forbidden');
    await t.db.weddingMember.update({ where: { id: member.id }, data: { sections: ['guests'] } });
    expect((await helper.post(url)).status).toBe(201);
  });

  it('follows the guest session and ends it when the link is revoked', async () => {
    const wedding = await t.db.wedding.create({
      data: {
        ...weddingInput,
        currency: 'UAH',
        locales: ['uk'],
        defaultLocale: 'uk',
        date: new Date(weddingInput.date),
        publicId: 'guestwedding',
        finderSlug: 'guestfinder',
      },
    });
    const household = await t.db.household.create({
      data: { weddingId: wedding.id, publicId: 'household1', name: 'Family' },
    });
    const token = deriveLinkToken(t.config.inviteKeyring, 'invite', 'token1', 1);
    const invite = await t.db.inviteToken.create({
      data: {
        id: 'token1',
        weddingId: wedding.id,
        householdId: household.id,
        tokenHash: hashToken(token),
        keyVersion: 1,
      },
    });

    const cookies: string[] = [];
    const response = {
      cookie: (name: string, value: string) => cookies.push(`${name}=${value}`),
    } as unknown as Response;
    await t.app
      .get(GuestSessions)
      .start(response, { id: invite.id, weddingId: wedding.id, weddingPublicId: 'guestwedding' });

    const guest = t.client();
    for (const pair of cookies) {
      const [name, value] = pair.split('=') as [string, string];
      guest.cookies.set(name, value);
    }
    const read = await guest.get('/probe/guest/guestwedding');
    expect([read.status, read.body]).toEqual([200, { household: 'household1' }]);
    expect((await guest.get('/probe/guest/otherwedding')).status).toBe(401);

    expect(errorCode(await guest.post('/probe/guest/guestwedding'))).toBe('csrf_failed');
    guest.csrf = guest.cookies.get('wp_gc_guestwedding');
    expect((await guest.post('/probe/guest/guestwedding')).status).toBe(201);

    await t.db.inviteToken.update({ where: { id: invite.id }, data: { revokedAt: new Date() } });
    const revoked = await guest.get('/probe/guest/guestwedding');
    expect([revoked.status, errorCode(revoked)]).toEqual([410, 'link_revoked']);
  });
});

describe('notification lease', () => {
  const ref = (key: string) => ({ key, kind: 'test' });

  it('sends once even when two workers race', async () => {
    const lease = t.app.get(NotificationLease);
    let sent = 0;
    const send = async () => {
      sent += 1;
      await new Promise((resolve) => setTimeout(resolve, 50));
      return 'id-1';
    };
    const results = await Promise.all([1, 2, 3].map(() => lease.runOnce(ref('race'), send)));
    expect(results.filter(Boolean)).toHaveLength(1);
    expect(await lease.runOnce(ref('race'), send)).toBe(false);
    expect(sent).toBe(1);
  });

  it('can be retried after a failed send', async () => {
    const lease = t.app.get(NotificationLease);
    await expect(
      lease.runOnce(ref('flaky'), () => Promise.reject(new Error('boom'))),
    ).rejects.toThrow('boom');
    let key = '';
    expect(await lease.runOnce(ref('flaky'), async (k) => void (key = k))).toBe(true);
    expect(key).toBe('flaky');
    const row = await t.db.notificationLog.findUniqueOrThrow({ where: { key: 'flaky' } });
    expect(row).toMatchObject({ status: 'sent', attempts: 2 });
  });
});

describe('jobs', () => {
  it('keeps mail links out of the queue payload and delivers them', async () => {
    const add = vi.spyOn(t.app.get(Queues), 'add');
    await t.app.get(Mailer).sendTemplate('resetPassword', 'sealed@example.test', 'en', {
      name: 'A',
      url: 'https://example.test/reset?token=very-secret-token',
    });
    expect(add).toHaveBeenCalledOnce();
    expect(JSON.stringify(add.mock.calls[0])).not.toContain('very-secret-token');
    expect(JSON.stringify(add.mock.calls[0])).not.toContain('sealed@example.test');
    add.mockRestore();
    const [mail] = await t.mailTo('sealed@example.test');
    expect(mail!.text).toContain('very-secret-token');
  });

  it('runs registered scans and survives a failing one', async () => {
    const cron = t.app.get(CronRegistry);
    const seen: string[] = [];
    cron.register('broken', () => Promise.reject(new Error('broken')));
    cron.register('working', async () => void seen.push('working'));
    const result = await cron.runAll();
    expect(result.failed).toEqual(['broken']);
    expect(result.ran).toContain('working');
    expect(seen).toEqual(['working']);
  });
});

describe('payment webhooks', () => {
  it('completes a fake checkout once, only for its buyer', async () => {
    const buyer = t.client();
    const userId = await buyer.register('buyer@example.test');
    const fake = t.app.get<FakePayments>(PAYMENTS);
    const { checkoutId } = await fake.createCheckout({
      requestId: 'req-1',
      planKey: 'couple_full',
      productId: 'prod',
      amountMinor: 3900,
      currency: 'USD',
      interval: 'once',
      successUrl: `${t.config.webOrigin}/app`,
      metadata: { userId },
    });
    const stranger = t.client();
    await stranger.register('stranger@example.test');
    const url = `/billing/fake/checkouts/${checkoutId}/complete`;
    expect((await stranger.post(url)).status).toBe(404);
    const first = await buyer.post<{ status: string }>(url);
    const second = await buyer.post<{ status: string }>(url);
    expect([first.body.status, second.body.status]).toEqual(['processed', 'duplicate']);
    expect(await t.db.webhookEvent.count()).toBe(1);
  });

  it('accepts only correctly signed webhooks, without cookies or Origin', async () => {
    const fake = t.app.get<FakePayments>(PAYMENTS);
    const signed = fake.sign('subscription.active', { id: 'sub_1' });
    const machine = t.client({ origin: null });
    const send = (signature: string) =>
      machine.request('POST', '/billing/webhooks/fake', signed.rawBody.toString(), {
        'creem-signature': signature,
      });
    expect(errorCode(await send('0'.repeat(64)))).toBe('unauthenticated');
    const ok = await send(signed.headers['creem-signature']!);
    expect([ok.status, ok.body]).toEqual([200, { status: 'processed' }]);
    expect((await machine.post('/billing/webhooks/creem', {})).status).toBe(404);
  });
});
