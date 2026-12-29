import { randomBytes } from 'node:crypto';
import { mkdir, readdir, readFile } from 'node:fs/promises';
import { fromRoot } from '@wp/config/paths';
import { release, server } from './script-fixtures.js';

export const settingsFile = '.env.production';
export const productNames = [
  'CREEM_PRODUCT_COUPLE_FULL_USD_ONCE',
  'CREEM_PRODUCT_STUDIO_START_USD_MONTH',
  'CREEM_PRODUCT_STUDIO_PRO_USD_MONTH',
  'CREEM_PRODUCT_STUDIO_BRAND_USD_MONTH',
];

// Compose as the setup script uses it. The product check reads only the file passed as --env-file,
// as the real container gets its settings only through env_file.
const DOCKER = String.raw`#!/bin/bash
set -e
root=$(dirname "$(dirname "$0")")
source "$root/controls"
echo "docker $*" >>"$root/calls"
cat /proc/$$/cmdline /proc/$PPID/cmdline >>"$root/argv"
ps -ww -o args= -p "$$,$PPID" >>"$root/argv"
file=
previous=
for arg; do
  if [ "$previous" = --env-file ]; then file=$arg; fi
  previous=$arg
done
case "$*" in
  'compose version'|'image inspect '*) ;;
  'ps -aq '*)
    # AT=again: a second signal while the exit trap still cleans up, before the restore.
    if [ "$AT" = again ] && [ -s "$root/script" ]; then kill -"$SIGNAL" "$(cat "$root/script")"; fi
    # After a hang-up a run container is left that cannot be removed, so remove_runs warns on
    # stderr: that write must reach the restore log, not the terminal that is gone.
    if [ "$SIGNAL" = hangup ]; then echo left-run; fi ;;
  'rm -f left-run') exit 1 ;;
  'inspect left-run') ;;
  compose*' config --quiet') ;;
  compose*' run '*' --names')
    printf '%s\n' ${productNames.join(' ')} ;;
  compose*' run '*)
    echo "checked $(basename "$file")" >>"$root/calls"
    grep -E '^(PAYMENTS_DRIVER|CREEM_API_BASE|CREEM_PRODUCT_[A-Z_]+)=' "$file" >"$root/checked"
    grep -q '^PAYMENTS_DRIVER=creem$' "$file" || { echo 'FAIL PAYMENTS_DRIVER is not creem'; exit 1; }
    if [ "$WRONG" ]; then echo 'FAIL CREEM_PRODUCT_COUPLE_FULL_USD_ONCE: price'; exit 1; fi
    sed -n 's/^\(CREEM_PRODUCT_[A-Z_]*\)=prod_.*/ok \1/p' "$file" ;;
  compose*' up '*)
    echo "up sees $(grep '^PAYMENTS_DRIVER=' "$file" || echo nothing)" >>"$root/calls"
    if [ "$STOP" = up ] && [ "$(grep -c '^docker .* up ' "$root/calls")" = 1 ]; then
      # The command itself succeeds: only the signal may undo the switch.
      echo "$PPID" >"$root/script"
      if [ "$SIGNAL" = hangup ]; then
        # The SSH session drops: the owner of the terminal dies, the kernel hangs it up and sends
        # HUP to the script, and nobody reads its stdin, stdout or stderr any more.
        kill -KILL $(ps -o ppid= -p "$PPID")
        sleep 1
        exit 0
      fi
      kill -"$SIGNAL" "$PPID"
      exit 0
    fi
    if [ "$FAIL_UP" ]; then exit 1; fi ;;
  *) exit 42 ;;
esac
`;

// Fails the first FAIL_SMOKE runs; records which payments driver the settings held at the time.
const SMOKE = String.raw`#!/bin/bash
root=$(cd "$(dirname "$0")/../.." && pwd)
source "$root/controls"
echo "smoke sees $(grep '^PAYMENTS_DRIVER=' "$root/.env.production" || echo nothing)" >>"$root/calls"
[ "$(grep -c '^smoke ' "$root/calls")" -gt "$((FAIL_SMOKE + 0))" ]
`;

const marker = () => randomBytes(22).toString('hex');

const stand = (address: string) =>
  [
    'COMPOSE_EXTRA_FILE=docker-compose.test.yml',
    'COMPOSE_PROJECT_NAME=wedding-test',
    'SITE_ADDRESS=' + address,
    'WEB_ORIGIN=https://' + address,
    'POSTGRES_PASSWORD=' + marker(),
    'ALLOW_FAKE_PROVIDERS=true',
    'FAKE_PAYMENTS_SECRET=' + marker(),
    '# kept as it is',
    `MAIL_FROM="Wedding Planner <no-reply@${address}>"`,
    'CREEM_PRODUCT_COUPLE_FULL_UAH_ONCE=prod_oldUah',
    'GATE_USER=test',
    '',
  ].join('\n');

/** A server with a deployed release, ready for creem-setup.sh on a test stand or on production. */
export async function creemServer(dirs: string[], target: 'test' | 'production') {
  const box = await server(dirs);
  if (target === 'production') {
    const setup = await box.run(box.answers);
    if (!setup.ok) throw new Error(setup.output);
  } else {
    await box.write(settingsFile, stand('stand.example.com'));
  }
  await box.write('bin/docker', DOCKER, 0o755);
  await mkdir(box.path('scripts/smoke'), { recursive: true });
  await box.write('scripts/smoke/smoke.sh', SMOKE, 0o755);
  const script = 'scripts/deploy/creem-setup.sh';
  await box.write(script, await readFile(fromRoot(script), 'utf8'), 0o755);
  await mkdir(box.path('var/releases'), { recursive: true });
  await box.write('var/releases/current', release + '\n', 0o644);
  // The fake tools of production-setup leave their traces; start from clean ones.
  for (const name of ['calls', 'argv']) await box.write(name, '');

  const key = (target === 'production' ? 'creem_' : 'creem_test_') + marker();
  const secret = 'whsec_' + marker();
  const ids = ['prod_couple' + marker(), 'prod_start' + marker(), '', 'prod_brand' + marker()];
  const setup = (input: string[] = [key, secret, ...ids], env: Record<string, string> = {}) =>
    box.run(input, env, ['creem-setup.sh']);
  const check = (env: Record<string, string> = {}) =>
    box.run([], env, ['creem-setup.sh', '--check']);
  const files = async () => (await readdir(box.root)).filter((name) => name.startsWith('.env'));
  const settings = () => readFile(box.path(settingsFile));
  return {
    ...box,
    key,
    secret,
    ids,
    setup,
    check,
    files,
    settings,
    original: await settings(),
    secrets: [key, secret, ...box.markers],
  };
}
