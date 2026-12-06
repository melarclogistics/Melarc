import type { TextMessageSender } from '../platform/auth/ports/text-message-sender.port.js';
import { loadWorkerConfig, type WorkerConfig } from '../platform/delivery/worker/worker-config.js';
import { destinationHint } from '../platform/notifications/notification-lane.js';
import { isAddress } from '../platform/notifications/resend-settings.js';
import { withLocalWorkerDefaults, type LocalWorkerDefaults } from './delivery/worker-local-env.js';

/**
 * The logic of `pnpm --filter @melarc/api run email:smoke -- --to someone@example.com` (the Product Owner's order of 5 December 2026): the owner's one
 * real e-mail, through the sender the worker is composed with for the notification lane's e-mails, under the guards of the controlled window
 * (DEPLOYMENT_AND_ENVIRONMENTS.md §4.1). It exists so that the first contact with Resend is a command the owner runs and reads, with their own key in
 * the git-ignored `apps/api/.env.email` that nobody else sees, and not a message the application sends in the middle of a workflow. It is
 * `sms:smoke`'s twin (`sms-smoke-run.ts`), and answers to the same rules.
 *
 * It reads its settings **as the worker does** (`withLocalWorkerDefaults`, then `loadWorkerConfig`): a local run is given the worker's login and its capture folder as the worker is, the same keys, the same refusals, the same window. A window that is not complete, an
 * address that is not on its allow-list, a window that has ended and a cap that is spent are refused here exactly as the worker refuses them, before
 * anything leaves this machine. With the e-mail channel on capture it sends nothing and writes the message to the capture folder, which is a dry run of
 * everything but the provider.
 *
 * **What it prints.** What happened, in words: the mode, a masked form of the address, the provider's answer (its closed word, and the reference of a
 * message it took), and what the provider later said of it. **It never prints a key, a header, an address of the provider or the text of the provider's
 * answer**, and a refused setting is named by its key and never by its value. The words of the message are the owner's own and are printed as sent.
 *
 * Exit status: 0 when the provider took the message and did not say it failed; 1 when it did not (refused, no answer, held back by a guard, or failed in
 * delivery); 2 when the command line or the settings are wrong and nothing was sent.
 */

export interface EmailSmokeIo {
  readonly out: (line: string) => void;
  readonly sleep: (ms: number) => Promise<void>;
  readonly now: () => Date;
  readonly newId: () => string;
  /** The worker's sender for this configuration (`composeNotificationSender`), made by the file that composes it. */
  readonly composeSender: (config: WorkerConfig) => TextMessageSender;
  /** The facts a local run's defaults are made from (`withLocalWorkerDefaults`): the real ones when absent; a test gives its own. */
  readonly localDefaults?: LocalWorkerDefaults;
}

const DEFAULT_SUBJECT = 'Melarc test e-mail';
const DEFAULT_TEXT = 'This is a test e-mail from Melarc. No reply is needed.';
const POLL_EVERY_MS = 5_000;
const DEFAULT_WAIT_SECONDS = 60;
const MAX_WAIT_SECONDS = 600;

interface Options {
  readonly to: string;
  readonly subject: string;
  readonly text: string;
  readonly waitSeconds: number;
}

const USAGE =
  'usage: email:smoke -- --to someone@example.com [--subject "one line"] [--text "words, plain letters, no link"] [--wait seconds]';

/** What is wrong with the command line, in words that hold no value; or the options. */
export function parseEmailSmokeArguments(argv: readonly string[]): Options | string {
  let to: string | undefined;
  let subject = DEFAULT_SUBJECT;
  let text = DEFAULT_TEXT;
  let waitSeconds = DEFAULT_WAIT_SECONDS;
  for (let at = 0; at < argv.length; at += 1) {
    const flag = argv[at];
    const value = argv[at + 1];
    if (flag === '--') continue;
    if (flag === '--to' && value !== undefined) {
      to = value;
      at += 1;
    } else if (flag === '--subject' && value !== undefined) {
      subject = value;
      at += 1;
    } else if (flag === '--text' && value !== undefined) {
      text = value;
      at += 1;
    } else if (flag === '--wait' && value !== undefined) {
      waitSeconds = Number(value);
      at += 1;
    } else {
      return `Unknown or unfinished option. ${USAGE}`;
    }
  }
  if (to === undefined || !isAddress(to)) {
    return `--to is required, as an e-mail address (for example someone@example.com). ${USAGE}`;
  }
  if (!/^[\x20-\x7e]{1,100}$/.test(subject)) {
    return '--subject is 1 to 100 characters of plain letters, digits and punctuation, on one line.';
  }
  if (!/^[\t\n\r\x20-\x7e]{1,1000}$/.test(text)) {
    return '--text is 1 to 1000 characters of plain letters, digits and punctuation.';
  }
  if (/https?:|www\.|\/\//i.test(text) || /https?:|www\.|\/\//i.test(subject)) {
    return '--text and --subject carry no link: a test message never does.';
  }
  if (!Number.isInteger(waitSeconds) || waitSeconds < 0 || waitSeconds > MAX_WAIT_SECONDS) {
    return `--wait is a whole number of seconds from 0 to ${String(MAX_WAIT_SECONDS)}.`;
  }
  return { to, subject, text, waitSeconds };
}

export async function runEmailSmoke(
  argv: readonly string[],
  env: Readonly<Record<string, string | undefined>>,
  io: EmailSmokeIo,
): Promise<number> {
  const options = parseEmailSmokeArguments(argv);
  if (typeof options === 'string') {
    io.out(options);
    return 2;
  }

  const loaded = loadWorkerConfig(withLocalWorkerDefaults(env, io.localDefaults), {
    now: io.now(),
  });
  if (!loaded.ok) {
    io.out(
      'The settings are refused, and nothing was sent. Fix these (the keys are in apps/api/.env, apps/api/.env.sms and apps/api/.env.email):',
    );
    for (const problem of loaded.problems) io.out(`  ${problem.key}: ${problem.problem}`);
    return 2;
  }
  const config = loaded.config;
  const window = config.delivery.providerWindow;
  if (config.delivery.email.kind === 'capture') {
    io.out(
      'Mode: DRY RUN. The e-mail channel is on capture (DELIVERY_EMAIL_ADAPTER is not "provider"): the message is written to the capture folder and nothing leaves this machine.',
    );
  } else {
    io.out(
      window === undefined
        ? 'Mode: REAL. Resend, with no controlled window: the message goes to any address you name.'
        : `Mode: REAL. Resend, under the controlled window of ${window.approvalRef}: ${String(window.allowList.length)} destination(s) on the allow-list, at most ${String(window.messageCap ?? 0)} message(s) in all, ends ${window.endsAt?.toISOString() ?? '(no end)'}.`,
    );
  }
  io.out(`To: ${destinationHint(options.to)}`);
  io.out(`Subject: ${options.subject}`);
  io.out(`Text: ${options.text}`);

  let sender: TextMessageSender;
  try {
    sender = io.composeSender(config);
  } catch (error) {
    io.out(
      `The sender could not be built (${error instanceof Error ? error.constructor.name : 'unknown'}), and nothing was sent.`,
    );
    return 2;
  }

  const outcome = await sender.send({
    dedupeId: io.newId(),
    destination: options.to,
    text: options.text,
    channel: 'EMAIL',
    subject: options.subject,
  });
  if (outcome.outcome === 'REJECTED') {
    io.out(`Not sent. Refused: ${outcome.outcomeClass}.`);
    io.out(guidance(outcome.outcomeClass));
    return 1;
  }
  if (outcome.outcome === 'UNKNOWN') {
    io.out(
      'No answer that can be trusted (a time-out, a provider fault, or a limit of the account). The message may or may not have been taken: do not send it again blindly.',
    );
    return 1;
  }
  const reference = outcome.providerMessageRef;
  io.out(
    reference === null
      ? 'The provider took the message (it named none).'
      : `The provider took the message. Its reference: ${reference}`,
  );
  if (reference === null) return 0;

  const deadline = io.now().getTime() + options.waitSeconds * 1_000;
  let last = '';
  for (;;) {
    const status = await sender.status(reference);
    const word =
      status.state === 'FAILED'
        ? `FAILED (${status.outcomeClass ?? 'no reason given'})`
        : status.state;
    if (word !== last) {
      io.out(`Provider: ${word}`);
      last = word;
    }
    if (status.state === 'DELIVERED') return 0;
    if (status.state === 'FAILED') return 1;
    if (io.now().getTime() + POLL_EVERY_MS > deadline) break;
    await io.sleep(POLL_EVERY_MS);
  }
  io.out(
    'The provider has not said yet. It took the message; check the inbox (and the spam folder) and the Resend dashboard.',
  );
  return 0;
}

/** What to do about a refusal, in words. */
function guidance(outcomeClass: string): string {
  switch (outcomeClass) {
    case 'DESTINATION_NOT_ALLOWED':
      return 'The address is not on DELIVERY_PROVIDER_ALLOWLIST. Add it to the file that holds the window (apps/api/.env.email or apps/api/.env.sms) and run again.';
    case 'WINDOW_ENDED':
      return 'The window has ended (DELIVERY_PROVIDER_WINDOW_ENDS_AT). Open a new one with a new DELIVERY_PROVIDER_APPROVAL_REF.';
    case 'WINDOW_CAP':
      return 'The window has sent as many messages as DELIVERY_PROVIDER_MESSAGE_CAP allows, every real channel together. Open a new one with a new DELIVERY_PROVIDER_APPROVAL_REF.';
    case 'PROVIDER_AUTHENTICATION':
      return 'Resend does not accept the key (RESEND_API_KEY in apps/api/.env.email).';
    case 'REQUEST_INVALID':
      return 'Resend cannot take this address, subject or text, or the sender is malformed. Check them and RESEND_FROM_ADDRESS.';
    case 'PROVIDER_REFUSED':
      return 'Resend refused the message. The usual causes: the domain of RESEND_FROM_ADDRESS is not verified in Resend, the key may only send from another domain or may not send at all, or the account may write only to its own address until a domain is verified.';
    default:
      return 'The message was refused.';
  }
}
