/** Takes error reports from the browser and passes on only what `sentryEvent` keeps. */
import { webOrigin } from '@wp/config/runtime';
import { logBrowserDrop } from '@/lib/reporting/gate';
import { reportSlot } from '@/lib/reporting/slot';
import { sendReport } from '@/lib/reporting/send';

export const dynamic = 'force-dynamic';

const MAX_BYTES = 16_000;
const PER_MINUTE = 60;
// Per process is enough: it only keeps a broken page or a stranger from flooding the service.
let recent = { start: 0, count: 0 };

const text = (value: unknown) => (typeof value === 'string' ? value : undefined);
const reply = (status: number) => new Response(null, { status });

export async function POST(request: Request): Promise<Response> {
  if (!process.env.SENTRY_DSN) return reply(404);
  if (request.headers.get('origin') !== webOrigin()) return reply(403);
  const now = Date.now();
  if (now - recent.start > 60_000) recent = { start: now, count: 0 };
  if (++recent.count > PER_MINUTE) return reply(429);
  if (Number(request.headers.get('content-length') ?? 0) > MAX_BYTES) return reply(413);
  const raw = await request.text();
  if (raw.length > MAX_BYTES) return reply(413);
  let body: Record<string, unknown>;
  try {
    body = JSON.parse(raw) as Record<string, unknown>;
  } catch {
    return reply(400);
  }
  const name = text(body?.name);
  if (name === undefined) return reply(400);
  // Asked last, so junk never uses up the daily cap. Without a slot the report is dropped and
  // the browser learns nothing about why; the log learns the reason, at most once a minute.
  // Browser reports have their own cap, so they never touch the web server's budget.
  const slot = await reportSlot();
  if (slot !== 'granted') {
    logBrowserDrop(slot);
    return reply(204);
  }
  await sendReport(
    {
      name,
      code: text(body.code),
      stack: text(body.stack),
      path: text(body.path),
    },
    'browser',
  );
  return reply(204);
}
