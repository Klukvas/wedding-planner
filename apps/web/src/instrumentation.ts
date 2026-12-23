/** Runs once when the server starts, not during the build. */
export async function register(): Promise<void> {
  // A positive check, so the Edge build drops the Node-only code.
  if (process.env.NEXT_RUNTIME === 'nodejs') {
    const { enforceStartup } = await import('./lib/security/startup');
    enforceStartup();
  }
}
