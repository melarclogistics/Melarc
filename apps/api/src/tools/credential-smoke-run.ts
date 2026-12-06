import type { DeliveryProvider } from '../platform/auth/ports/delivery-provider.port.js';
import type { DeliveryChannel } from '../platform/auth/ports/delivery-queue.port.js';
import { loadWorkerConfig, type WorkerConfig } from '../platform/delivery/worker/worker-config.js';
import { destinationHint } from '../platform/notifications/notification-lane.js';
import { isAddress } from '../platform/notifications/resend-settings.js';
import { withLocalWorkerDefaults, type LocalWorkerDefaults } from './delivery/worker-local-env.js';

/**
 * The logic of `pnpm --filter @melarc/api run credential:smoke -- --channel EMAIL --to someone@example.com` (the Product Owner's order of 5 December
 * 2026): one credential message, as the worker sends it, to the owner's own address or number. It composes the credential channels **as the worker
 * does** (`composeProviders` with the platform's own factory: the real provider of the channel, the words the owner approved, the allow-list and the
 * guards of the controlled window) and puts one message to the channel, with a link that opens nothing and holds no credential
 * (`https://example.com/melarc-smoke#token=NOT-A-CREDENTIAL`). It is what the owner runs and reads to see a setup, recovery or re-enrolment message
 * arrive in their own mailbox or on their own handset, in the very words they approved.
 *
 * It reads its settings as the worker does (`withLocalWorkerDefaults`, then `loadWorkerConfig`: a local run is given the worker's login and its capture folder as the worker is), so a window that is not complete, a credential channel without its credentials or
 * its ceiling, an address not on the allow-list and a window that has ended or whose cap is spent are refused exactly as the worker refuses them, and
 * **words the owner has not approved are refused as the worker refuses them: it does not start**. With the channel on capture it sends nothing and
 * writes the message to the capture folder. **The one thing it does not do is count the day's messages: the ceiling reads the job table, and this command
 * touches no database**; it says so.
 *
 * It never prints a key, a credential or a word of the provider's answer. Exit status: 0 when the provider took the message; 1 when it did not
 * (refused, no answer, held back by a guard); 2 when the command line, the settings or the words are wrong and nothing was sent.
 */

export interface CredentialSmokeIo {
  readonly out: (line: string) => void;
  readonly now: () => Date;
  readonly newId: () => string;
  /** The worker's providers for this configuration (`composeProviders`), made by the file that composes them. */
  readonly composeProviders: (config: WorkerConfig) => Record<DeliveryChannel, DeliveryProvider>;
  /** The facts a local run's defaults are made from (`withLocalWorkerDefaults`): the real ones when absent; a test gives its own. */
  readonly localDefaults?: LocalWorkerDefaults;
}

const KINDS = ['SETUP_GRANT', 'RECOVERY_LINK', 'MFA_REENROLMENT'] as const;
type Kind = (typeof KINDS)[number];
const E164 = /^\+[1-9][0-9]{7,14}$/;
const ACCOUNT = /^[2-9A-HJKMNP-Z]{8}$/;
/** A link that opens nothing of Melarc's and holds nothing that is a credential. */
const SMOKE_LINK = 'https://example.com/melarc-smoke#token=NOT-A-CREDENTIAL';
/** Whom the message is for, for the ceiling the worker counts by: this command counts nothing, and says so. */
const SMOKE_PRINCIPAL = { type: 'STAFF', id: '00000000-0000-7000-8000-000000000000' } as const;

interface Options {
  readonly channel: DeliveryChannel;
  readonly to: string;
  readonly kind: Kind;
  readonly account: string | undefined;
}

const USAGE =
  'usage: credential:smoke -- --channel EMAIL|SMS --to <address or +233XXXXXXXXX> [--kind SETUP_GRANT|RECOVERY_LINK|MFA_REENROLMENT] [--account ABCD2345]';

/** What is wrong with the command line, in words that hold no value; or the options. */
export function parseCredentialSmokeArguments(argv: readonly string[]): Options | string {
  let channel: string | undefined;
  let to: string | undefined;
  let kind = 'SETUP_GRANT';
  let account: string | undefined;
  for (let at = 0; at < argv.length; at += 1) {
    const flag = argv[at];
    const value = argv[at + 1];
    if (flag === '--') continue;
    if (value === undefined) return `Unknown or unfinished option. ${USAGE}`;
    if (flag === '--channel') channel = value;
    else if (flag === '--to') to = value;
    else if (flag === '--kind') kind = value;
    else if (flag === '--account') account = value;
    else return `Unknown or unfinished option. ${USAGE}`;
    at += 1;
  }
  if (channel !== 'EMAIL' && channel !== 'SMS') return `--channel is EMAIL or SMS. ${USAGE}`;
  if (to === undefined || !(channel === 'EMAIL' ? isAddress(to) : E164.test(to))) {
    return channel === 'EMAIL'
      ? `--to is required, as an e-mail address. ${USAGE}`
      : `--to is required, as a number in international form with its plus (for example +233244000111). ${USAGE}`;
  }
  if (!(KINDS as readonly string[]).includes(kind)) return `--kind is one of ${KINDS.join(', ')}.`;
  if (account !== undefined && !ACCOUNT.test(account)) {
    return '--account is a vendor account identifier: eight letters and digits, as the platform draws them.';
  }
  return { channel, to, kind: kind as Kind, account };
}

export async function runCredentialSmoke(
  argv: readonly string[],
  env: Readonly<Record<string, string | undefined>>,
  io: CredentialSmokeIo,
): Promise<number> {
  const options = parseCredentialSmokeArguments(argv);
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
  const adapter = options.channel === 'EMAIL' ? config.delivery.email : config.delivery.sms;
  const window = config.delivery.providerWindow;
  if (adapter.kind === 'capture') {
    io.out(
      `Mode: DRY RUN. The ${options.channel} credential channel is on capture: the message is written to the capture folder and nothing leaves this machine.`,
    );
  } else {
    const provider = options.channel === 'EMAIL' ? 'Resend' : 'Hubtel';
    io.out(
      window === undefined
        ? `Mode: REAL. ${provider}, with no controlled window: the message goes to any destination you name.`
        : `Mode: REAL. ${provider}, under the controlled window of ${window.approvalRef}: ${String(window.allowList.length)} destination(s) on the allow-list, at most ${String(window.messageCap ?? 0)} message(s) in all, ends ${window.endsAt?.toISOString() ?? '(no end)'}.`,
    );
    if (config.delivery.credentialCeiling !== undefined) {
      io.out(
        'A ceiling on the credential messages is set, and is not counted by this command (it reads the job table and this command touches no database); the worker counts it.',
      );
    }
  }
  io.out(`To: ${destinationHint(options.to)}`);
  io.out(
    `Message: ${options.kind}${options.account === undefined ? '' : ` (a vendor's, with the account ${options.account})`}, with a link that opens nothing`,
  );

  let providers: Record<DeliveryChannel, DeliveryProvider>;
  try {
    providers = io.composeProviders(config);
  } catch (error) {
    if (error instanceof Error && error.name === 'CredentialWordingNotApprovedError') {
      const kinds = Reflect.get(error, 'kinds') as unknown;
      io.out(
        `The words of ${Array.isArray(kinds) ? kinds.join(', ') : 'the credential messages'} are not approved yet, so the worker would not start and nothing was sent. The Product Owner approves them (credential-message-words.ts) first.`,
      );
      return 2;
    }
    io.out(
      `The providers could not be built (${error instanceof Error ? error.constructor.name : 'unknown'}), and nothing was sent.`,
    );
    return 2;
  }

  const outcome = await providers[options.channel].send({
    dedupeId: io.newId(),
    kind: options.kind,
    channel: options.channel,
    destination: options.to,
    link: SMOKE_LINK,
    ...(options.account === undefined ? {} : { accountIdentifier: options.account }),
    principal: SMOKE_PRINCIPAL,
  });
  if (outcome.outcome === 'REJECTED') {
    io.out(`Not sent. Refused: ${outcome.outcomeClass}.`);
    io.out(guidance(outcome.outcomeClass, options.channel));
    return 1;
  }
  if (outcome.outcome === 'UNKNOWN') {
    io.out(
      'No answer that can be trusted (a time-out, a provider fault, or a limit of the account). The message may or may not have been taken: do not send it again blindly.',
    );
    return 1;
  }
  io.out(
    outcome.providerMessageRef === null
      ? 'The provider took the message (it named none).'
      : `The provider took the message. Its reference: ${outcome.providerMessageRef}`,
  );
  io.out(
    options.channel === 'EMAIL'
      ? 'Check the inbox (and the spam folder). The link in it opens nothing.'
      : 'Check the handset. The link in it opens nothing.',
  );
  return 0;
}

/** What to do about a refusal, in words. */
function guidance(outcomeClass: string, channel: DeliveryChannel): string {
  const provider = channel === 'EMAIL' ? 'Resend' : 'Hubtel';
  switch (outcomeClass) {
    case 'DESTINATION_NOT_ALLOWED':
      return 'The destination is not on DELIVERY_PROVIDER_ALLOWLIST. Add it (an address, or a number in the form +233XXXXXXXXX) and run again.';
    case 'WINDOW_ENDED':
      return 'The window has ended (DELIVERY_PROVIDER_WINDOW_ENDS_AT). Open a new one with a new DELIVERY_PROVIDER_APPROVAL_REF.';
    case 'WINDOW_CAP':
      return 'The window has sent as many messages as DELIVERY_PROVIDER_MESSAGE_CAP allows, every real channel together. Open a new one with a new DELIVERY_PROVIDER_APPROVAL_REF.';
    case 'WORDING_NOT_APPROVED':
      return 'The words of this message are not approved: the Product Owner approves them first (credential-message-words.ts).';
    case 'PROVIDER_AUTHENTICATION':
      return channel === 'EMAIL'
        ? 'Resend does not accept the key (RESEND_API_KEY in apps/api/.env.email).'
        : 'Hubtel does not accept the credentials (HUBTEL_SMS_CLIENT_ID and HUBTEL_SMS_CLIENT_SECRET in apps/api/.env.sms).';
    case 'REQUEST_INVALID':
      return `${provider} cannot take this destination or message. Check the destination and the sender (${channel === 'EMAIL' ? 'RESEND_FROM_ADDRESS' : 'HUBTEL_SMS_SENDER_ID'}).`;
    case 'PROVIDER_REFUSED':
      return channel === 'EMAIL'
        ? 'Resend refused the message: the domain of RESEND_FROM_ADDRESS may not be verified in Resend, the key may not be allowed to send from it, or the account may write only to its own address until a domain is verified.'
        : 'Hubtel refused the message.';
    default:
      return 'The message was refused.';
  }
}
