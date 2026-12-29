import { reportingEnabled } from './lib/reporting/enabled';

// Runs before hydration, so the mark is read before global-error can replace the document.
// Without it no reporting code is downloaded.
if (reportingEnabled()) {
  void import('./lib/reporting/browser').then(({ listen }) => listen());
}
