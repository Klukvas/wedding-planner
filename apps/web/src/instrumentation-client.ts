import { report, reportingEnabled } from './lib/reporting/enabled';

// Runs before hydration, so a marked page remembers "on" before global-error can replace the
// document. A 404 or a failed server render has no mark yet, so the listeners are added always
// and ask again when an error happens; without the mark nothing is downloaded or sent.
reportingEnabled();

window.addEventListener('error', (event) => {
  // Errors without an object are cross-origin scripts or resources: nothing to trace.
  if (event.error) report(event.error);
});
window.addEventListener('unhandledrejection', (event) => report(event.reason));
