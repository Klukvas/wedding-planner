'use client';

// Replaces the root layout, so it brings its own document, styles and words.
import en from '../../../../messages/en/common.json';
import pl from '../../../../messages/pl/common.json';
import uk from '../../../../messages/uk/common.json';
import { reportingEnabled } from '@/lib/reporting/enabled';
import '@/styles/fonts/cabinet.css';
import './globals.css';

const WORDS = { uk, pl, en };

export default function GlobalError({ error, retry }: { error: unknown; retry: () => void }) {
  // Loaded only when the server reports errors; the reporter drops repeats.
  if (reportingEnabled()) {
    void import('@/lib/reporting/browser').then(({ reportError }) => reportError(error));
  }
  const chosen = typeof document === 'undefined' ? 'uk' : document.documentElement.lang;
  const locale = chosen === 'pl' || chosen === 'en' ? chosen : 'uk';
  const words = WORDS[locale];
  return (
    <html lang={locale}>
      <body>
        <title>{words.errorTitle}</title>
        <main className="flex min-h-dvh flex-col items-center justify-center px-4 text-center">
          <h1 className="font-display text-display-l">{words.errorTitle}</h1>
          <p className="mt-3 max-w-sm text-body-touch text-text-secondary">{words.errorBody}</p>
          <button
            type="button"
            onClick={() => retry()}
            className="mt-8 h-11 rounded-m bg-text px-4 font-medium text-text-on-ink"
          >
            {words.retry}
          </button>
        </main>
      </body>
    </html>
  );
}
