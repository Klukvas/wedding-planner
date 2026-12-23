// The flag is fixed at build time, so without a DSN no reporting code reaches the browser.
if (process.env.WEB_ERROR_REPORTING) {
  void import('./lib/reporting/browser').then(({ listen }) => listen());
}
