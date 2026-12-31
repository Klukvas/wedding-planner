// Mounted alongside dist in the release image, so all providers come from that release.
import 'reflect-metadata';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, stat } from 'node:fs/promises';
import { json } from 'node:stream/consumers';
import { setTimeout as delay } from 'node:timers/promises';
import * as s3 from '@aws-sdk/client-s3';
import { NestFactory } from '@nestjs/core';
import sharp from 'sharp';
import { createLogger, NestPinoLogger } from './dist/common/logger.js';
import { loadConfig } from './dist/config/env.js';
import { pendingUpload, sweepStoredFiles } from './dist/infra/stored-files.js';
import { DB } from './dist/infra/tokens.js';
import { Local } from './dist/modules/backup/copies.js';
import { reusable } from './dist/modules/backup/copy.js';
import { retention } from './dist/modules/backup/retention.js';
import { Codec, digest, unfinished } from './dist/modules/backup/format.js';
import { DeletionService } from './dist/modules/privacy/deletion.service.js';
import { DeletionJournal, JOURNAL_KEY } from './dist/modules/privacy/journal.js';
import { PrivacyService } from './dist/modules/privacy/privacy.service.js';
import { SiteMedia } from './dist/modules/site/media.service.js';
import { StudiosService } from './dist/modules/studios/studios.service.js';
import { STORAGE } from './dist/providers/storage/storage.js';
import { WorkerModule } from './dist/worker.module.js';

const [command, project] = process.argv.slice(2);
const env = process.env;
assert.match(project, /^wp-drill-[a-f0-9]{16}-(fs|s3)$/);
assert.equal(env.COMPOSE_PROJECT_NAME, project);
assert.equal(env.DEPLOY_TARGET, 'test');
assert.equal(env.WP_SKIP_DOTENV, '1');
assert.equal(new URL(env.DATABASE_URL).host, 'postgres:5432');
assert.equal(env.STORAGE_DIR, '/data/storage');
assert.ok(project.endsWith('-' + env.STORAGE_DRIVER));
const Bucket = project + '-copies';
if (env.STORAGE_DRIVER === 's3') {
  assert.equal(env.S3_ENDPOINT, 'http://minio:9000');
  assert.equal(env.S3_BUCKET, project + '-live');
}

async function bucket() {
  assert.equal(env.STORAGE_DRIVER, 's3');
  const client = new s3.S3Client({
    endpoint: env.S3_ENDPOINT,
    region: 'us-east-1',
    forcePathStyle: true,
    credentials: { accessKeyId: env.S3_ACCESS_KEY_ID, secretAccessKey: env.S3_SECRET_ACCESS_KEY },
  });
  const send = (Command, args = {}) => client.send(new Command({ Bucket, ...args }));
  if (command === 'init') {
    for (let i = 0; ; i++) {
      try {
        await client.send(new s3.ListBucketsCommand({}));
        break;
      } catch (error) {
        if (i === 20) throw error;
        await delay(500);
      }
    }
    await send(s3.CreateBucketCommand, { Bucket: env.S3_BUCKET });
    await send(s3.CreateBucketCommand, { ObjectLockEnabledForBucket: true });
    await send(s3.PutObjectLockConfigurationCommand, {
      ObjectLockConfiguration: {
        ObjectLockEnabled: 'Enabled',
        Rule: { DefaultRetention: { Mode: 'COMPLIANCE', Days: 27 } },
      },
    });
    await send(s3.PutBucketLifecycleConfigurationCommand, {
      LifecycleConfiguration: {
        Rules: [
          {
            ID: 'copies',
            Status: 'Enabled',
            Filter: { Prefix: '' },
            Expiration: { Days: 27 },
            NoncurrentVersionExpiration: { NoncurrentDays: 1 },
          },
        ],
      },
    });
    assert.equal((await send(s3.GetBucketVersioningCommand)).Status, 'Enabled');
    return true;
  }
  if (command === 'versions') {
    const result = await send(s3.ListObjectVersionsCommand);
    assert.ok(!result.IsTruncated);
    return result.Versions.map((v) => [v.Key, v.VersionId, v.Size]).sort();
  }
  const { copy: Key, versionId: VersionId } = await json(process.stdin);
  const version = { Key, VersionId };
  const get = async () => (await send(s3.GetObjectCommand, version)).Body.transformToByteArray();
  const original = await get();
  const locked = await send(s3.GetObjectRetentionCommand, version);
  assert.equal(locked.Retention.Mode, 'COMPLIANCE');
  // This MinIO release reports a retention refusal as InvalidRequest, not AccessDenied.
  await assert.rejects(
    send(s3.DeleteObjectCommand, version),
    (e) =>
      e.$metadata?.httpStatusCode === 400 &&
      e.Code === 'InvalidRequest' &&
      e.message === 'Object is WORM protected and cannot be overwritten',
  );
  const Body = Buffer.from('replacement');
  const ContentMD5 = createHash('md5').update(Body).digest('base64');
  const replacement = await send(s3.PutObjectCommand, { Key, Body, ContentMD5 });
  assert.notEqual(replacement.VersionId, VersionId);
  const marker = await send(s3.DeleteObjectCommand, { Key });
  assert.equal(marker.DeleteMarker, true);
  const versions = await send(s3.ListObjectVersionsCommand, { Prefix: Key });
  assert.ok(versions.DeleteMarkers.some((m) => m.IsLatest && m.Key === Key));
  assert.ok(versions.Versions.some((v) => v.VersionId === replacement.VersionId));
  assert.ok(versions.Versions.some((v) => v.VersionId === VersionId));
  assert.deepEqual(await get(), original);
  return true;
}

const weddingId = 'kept';
const contract = 'weddings/kept/contracts/original.pdf';
const pending = 'weddings/kept/contracts/pending.pdf';
const exported = 'weddings/kept/exports/print.csv';
const owner = { id: 'owner', name: 'Test', email: 'test@example.test', passwordHash: 'unused' };
async function run(app) {
  const db = app.get(DB);
  const files = app.get(STORAGE);
  const media = app.get(SiteMedia);
  const picture = async (id, name, color, purpose = 'site_photo') => {
    const data = await sharp({
      create: { width: 1600, height: 640, channels: 3, background: color },
    })
      .png()
      .toBuffer();
    return media.store(id, purpose, data, { name });
  };
  async function put(storageKey, purpose, mimeType, data, fields = {}) {
    await files.put(storageKey, data, mimeType);
    return db.storedFile.create({
      data: { storageKey, purpose, mimeType, sizeBytes: data.length, ...fields },
    });
  }
  if (command === 'seed') {
    assert.equal(await db.wedding.count(), 0);
    assert.equal((await files.list()).length, 0);
    await db.user.create({ data: owner });
    for (const id of [weddingId, 'gone']) {
      await db.wedding.create({
        data: {
          id,
          publicId: id,
          partner1Name: 'One',
          partner2Name: 'Two',
          city: 'Test',
          date: new Date(Date.now() + 90 * 86400000),
          timezone: 'UTC',
          finderSlug: id,
          currency: 'EUR',
          locales: ['en'],
          defaultLocale: 'en',
          members: { create: { userId: owner.id, role: 'couple' } },
        },
      });
      await put(
        `weddings/${id}/contracts/original.pdf`,
        'vendor_contract',
        'application/pdf',
        Buffer.from(`%PDF-1.7\n${id}\n%%EOF\n`),
        { weddingId: id },
      );
    }
    const home = await db.household.create({
      data: { weddingId, name: 'Table', publicId: 'table' },
    });
    for (const id of ['erase', 'stay']) {
      await db.guest.create({ data: { id, firstName: id, weddingId, householdId: home.id } });
    }
    const studioId = 'studio';
    await db.studio.create({
      data: {
        id: studioId,
        name: 'Studio',
        members: { create: { userId: owner.id, role: 'owner' } },
      },
    });
    const png = await sharp({
      create: { width: 50, height: 50, channels: 3, background: '#887744' },
    })
      .png()
      .toBuffer();
    const logo = await put('studios/studio/logo/mark.png', 'studio_logo', 'image/png', png, {
      studioId,
    });
    await db.studio.update({ where: { id: studioId }, data: { logoFileId: logo.id } });
    await picture('gone', 'gone', '#446655');
    const deleted = await picture(weddingId, 'delete', '#996655');
    await picture(weddingId, 'keep', '#667788', 'ai_image');
    const retired = await picture(weddingId, 'retired', '#112233');
    await media.retire(retired);
    await put(pending, 'vendor_contract', 'application/pdf', Buffer.from('pending'), {
      weddingId,
      ...pendingUpload(),
    });
    const expiresAt = new Date(Date.now() + 86400000);
    const file = await put(exported, 'export', 'text/csv', Buffer.from('sample'), {
      weddingId,
      expiresAt,
    });
    await db.exportJob.create({
      data: { weddingId, kind: 'kitchen_csv', fileId: file.id, status: 'done', expiresAt },
    });
    return { retired: retired.id, deleted: deleted.id };
  }
  if (command === 'gap') {
    const row = await db.storedFile.findFirstOrThrow({ where: { originalName: 'keep' } });
    const key = row.storageKey.replace(/webp$/, 'avif');
    const original = await files.get(key);
    await files.delete(key);
    return { key, original: original.toString('base64') };
  }
  if (command === 'fill') {
    const { key, original } = await json(process.stdin);
    await files.put(key, Buffer.from(original, 'base64'), 'image/avif');
    return true;
  }
  // A new picture whose largest AVIF never reached storage: no earlier set holds a copy.
  if (command === 'fresh') {
    const row = await picture(weddingId, 'fresh', '#335577');
    const key = row.storageKey.replace(/webp$/, 'avif');
    await files.delete(key);
    return { key };
  }
  if (command === 'remove-fresh') {
    await media.remove(await db.storedFile.findFirstOrThrow({ where: { originalName: 'fresh' } }));
    return true;
  }
  if (command === 'lose-export') {
    await files.delete(exported);
    return true;
  }
  if (command === 'expired') {
    const job = await db.exportJob.findFirstOrThrow({ include: { file: true } });
    assert.ok(job.expiresAt && job.expiresAt <= new Date());
    assert.ok(job.file.expiresAt && job.file.expiresAt <= new Date());
    assert.equal(job.errorCode, null);
    return true;
  }
  if (command === 'change') {
    const user = await db.user.findUniqueOrThrow({ where: { id: owner.id } });
    const wedding = await db.wedding.findUniqueOrThrow({ where: { id: weddingId } });
    await app.get(PrivacyService).eraseGuest({ wedding }, 'erase', user);
    await app.get(StudiosService).delete('studio', user.id);
    // Only skip the grace period. The ordinary executor and its storage sweep do the erasure.
    await db.deletionRequest.create({
      data: { kind: 'wedding', weddingId: 'gone', executeAt: new Date() },
    });
    await app.get(DeletionService).executeDue(new Date());
    await app.get(DeletionJournal).sync();
    const byName = (originalName) => db.storedFile.findFirstOrThrow({ where: { originalName } });
    await media.remove(await byName('delete'));
    await media.remove(await byName('retired'));
    // Settle pending and orphan rows before comparing full dumps across worker restarts.
    await sweepStoredFiles(db, files, createLogger('silent'), new Date(Date.now() + 3600000));
    await files.put(contract, Buffer.from('changed after backup'), 'application/pdf');
    await picture(weddingId, 'later', '#ff7755');
  }
  if (command === 'empty') {
    for (const key of await files.list()) await files.delete(key);
    assert.equal((await files.list()).length, 0);
    return true;
  }
  if (command === 'change' || command === 'restored') {
    assert.deepEqual(
      (await db.wedding.findMany()).map((w) => w.id),
      [weddingId],
    );
    assert.deepEqual(
      (await db.guest.findMany()).map((g) => g.id),
      ['stay'],
    );
    assert.equal(await db.studio.count(), 0);
    assert.equal(await db.exportJob.count(), 0);
    assert.equal(await db.deletionRequest.count({ where: { executedAt: { not: null } } }), 3);
    const rows = await db.storedFile.findMany({ where: { deletedAt: null, expiresAt: null } });
    assert.equal(rows.length, 3);
    assert.ok(rows.every((row) => row.weddingId === weddingId));
    assert.ok(rows.some((row) => row.storageKey === contract));
    assert.ok(rows.some((row) => row.originalName === 'keep'));
    assert.ok(rows.some((row) => row.originalName === (command === 'change' ? 'later' : 'delete')));
    if (command === 'restored' && env.DATABASE_URL.endsWith('/drill')) return true;
    assert.equal((await app.get(DeletionJournal).read()).length, 3);
  }
  const hashes = {};
  for (const key of (await files.list()).sort()) {
    if (env.STORAGE_DRIVER === 'fs')
      assert.equal((await stat(env.STORAGE_DIR + '/' + key)).uid, 1000);
    hashes[key] = digest(await files.get(key));
  }
  if (command === 'restored') assert.ok(hashes[JOURNAL_KEY]);
  return hashes;
}

async function age() {
  const now = new Date('2030-02-01T00:00:00Z');
  const codec = new Codec(Buffer.alloc(0));
  const data = Buffer.from('sample');
  const store = new Local(await mkdtemp('/tmp/retention-'));
  const copy = async (name) => {
    const { entry, body } = codec.pack('weddings/kept/contracts/' + name + '.pdf', data, now);
    await store.put(entry, body);
    return entry;
  };
  const shared = await copy('shared');
  const old = await copy('old');
  const locked = { ...shared, versionId: 'version' };
  const week = +now + 7 * 86400000;
  assert.ok(reusable(locked, new Date(week - 1)));
  assert.ok(!reusable(locked, new Date(week)));
  const inventory = 'set 20300101T000000Z\nset 20300102T000000Z\npair 20300103T000000Z\n';
  assert.equal(retention(inventory, now), '011');
  const kept = {
    ...unfinished('20300102T000000Z', 'local', [shared]),
    kind: 'manifest',
    dump: digest(data),
    journal: digest(data),
    gone: 0,
  };
  assert.equal(await store.prune([kept]), 1);
  assert.deepEqual(await store.get(shared), data);
  assert.ok(!(await store.inventory()).has(old.copy));
  return true;
}

async function main() {
  if (command === 'age') return age();
  if (['init', 'versions', 'hide'].includes(command)) return bucket();
  if (command === 'manifest') {
    const { key, list, stamp } = await json(process.stdin);
    const codec = new Codec(Buffer.from(key));
    const data = codec.decode(Buffer.from(list, 'base64'));
    return stamp ? codec.encode({ ...data, stamp }).toString('base64') : data;
  }
  const logger = createLogger('silent');
  const app = await NestFactory.createApplicationContext(
    WorkerModule.forRoot(loadConfig(), logger),
    {
      logger: new NestPinoLogger(logger),
      abortOnError: false,
    },
  );
  try {
    return await run(app);
  } finally {
    await app.close();
  }
}
console.log(JSON.stringify(await main()));
