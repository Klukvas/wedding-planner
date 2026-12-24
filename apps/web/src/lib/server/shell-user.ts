import 'server-only';
import type { MeResponse } from '@wp/core/contracts/auth';
import type { ShellUser } from '@/components/shell/account-menu';

/** Only what the frame shows; the rest of the account stays on the server. */
export const shellUser = (me: MeResponse): ShellUser => ({
  name: me.user.name,
  email: me.user.email,
  emailVerified: me.user.emailVerified,
  hasStudio: me.studios.length > 0,
});
