import { randomUUID } from 'node:crypto';
import { setTimeout as sleep } from 'node:timers/promises';

import { composeProviders } from '../delivery-worker-runtime.js';
import { composeNotificationSender } from '../notification-sender.js';
import { SystemClock } from '../platform/auth/clock/system.clock.adapter.js';
import { runCredentialSmoke } from './credential-smoke-run.js';
import { runEmailSmoke } from './email-smoke-run.js';

/**
 * The owner's real e-mail and real credential message (the Product Owner's order of 5 December 2026):
 *
 * - `pnpm --filter @melarc/api run email:smoke -- --to someone@example.com` sends one e-mail through the sender the worker composes for the
 *   notification lane's e-mails (`email-smoke-run.ts`);
 * - `pnpm --filter @melarc/api run credential:smoke -- --channel EMAIL --to someone@example.com` sends one credential message through the providers the
 *   worker composes for the credential channels (`credential-smoke-run.ts`).
 *
 * This file is where the clock and the worker's own composition are bound to them, so it is on the architecture test's list of composition-root files; the
 * first argument the package script gives it (`email` or `credential`) picks the command. The environment is `apps/api/.env`, the git-ignored
 * `apps/api/.env.sms` (Hubtel) and the git-ignored `apps/api/.env.email` (Resend), loaded by the package script. No agent runs either command: the owner does.
 */
const clock = new SystemClock();
const [which, ...args] = process.argv.slice(2);
const out = (line: string): void => {
  process.stdout.write(`${line}\n`);
};

if (which === 'email') {
  process.exitCode = await runEmailSmoke(args, process.env, {
    out,
    sleep: (ms) => sleep(ms),
    now: () => clock.now(),
    newId: () => randomUUID(),
    composeSender: (config) => composeNotificationSender(config, clock),
  });
} else if (which === 'credential') {
  process.exitCode = await runCredentialSmoke(args, process.env, {
    out,
    now: () => clock.now(),
    newId: () => randomUUID(),
    composeProviders: (config) => composeProviders(config, clock),
  });
} else {
  out(
    'usage: provider-smoke email|credential ... (use the package scripts email:smoke and credential:smoke)',
  );
  process.exitCode = 2;
}
