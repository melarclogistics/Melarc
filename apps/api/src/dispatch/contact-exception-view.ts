/**
 * What an officer and a Vendor read of a parcel's notices (SLICE-002, B3; X119, the Batch 6 review), from `melarc.order_contact_exception`. **An officer sees what became of each channel and what to do
 * next**; nothing is inferred that nobody measured (a portal entry is never "read"). **A Vendor sees the entry published to its portal**, in the approved words, of its own parcel; a draft never published
 * is no entry. Pure: the database judged what stands, this file only says it.
 */
import {
  contactParametersOf,
  contactValuesOf,
  type ContactFacts,
} from '../platform/notifications/contact-words.js';
import {
  isApproved,
  render,
  templateFor,
  TemplateError,
  type Template,
} from '../platform/notifications/templates.js';

export const CONTACT_DELIVERY_OUTCOMES = [
  'NOT_YET_QUEUED',
  'QUEUED',
  'ACCEPTED_BY_PROVIDER',
  'DELIVERED',
  'IN_PORTAL',
  'UNCERTAIN',
  'WORDING_HELD',
  'NO_USABLE_NUMBER',
  'OVERTAKEN',
  'HELD_BACK',
  'FAILED',
  'EXPIRED',
] as const;
export type ContactDeliveryOutcome = (typeof CONTACT_DELIVERY_OUTCOMES)[number];
export const PORTAL_ACCESS = ['AVAILABLE', 'SUSPENDED', 'NO_ACCOUNT', 'UNKNOWN'] as const;
export type PortalAccess = (typeof PORTAL_ACCESS)[number];
export const CONTACT_NEXT_ACTIONS = ['NONE', 'WAIT', 'CONTACT_SENDER'] as const;
export type ContactNextAction = (typeof CONTACT_NEXT_ACTIONS)[number];

/** One message written for a notice, as the database keeps it. */
export interface DeliveryRow {
  readonly channel: string;
  readonly state: string;
  readonly suppression_reason: string | null;
  readonly outcome_class: string | null;
  readonly template_version: number;
  readonly message_kind: string;
  readonly parameters: Readonly<Record<string, string>> | null;
}

/** What became of one message, as far as a channel's outcome reads it. */
export type DeliveryFacts = Pick<
  DeliveryRow,
  'channel' | 'state' | 'suppression_reason' | 'outcome_class'
>;

/** What the follow-up judgement reads of a notice: the queue carries this much of the current ones alone, the record all of each. */
export interface JudgedNotice {
  readonly kind: string;
  readonly channels: readonly string[];
  readonly current: boolean;
  readonly deliveries: readonly DeliveryFacts[];
}

export interface NoticeRow extends JudgedNotice {
  readonly id: string;
  readonly service_date: string | null;
  readonly decided_at: string;
  readonly facts: ContactFacts | null;
  readonly deliveries: readonly DeliveryRow[];
}

/** The kinds that ask the sender to do something: reached, they are waited on; told only, they are done with. */
const ASKS = new Set([
  'ASSISTANCE_REQUESTED',
  'SENDER_HELP_REQUIRED',
  'PARCEL_ISSUE_RAISED',
  'HOLD_REMINDER',
]);
const REACHED: ReadonlySet<ContactDeliveryOutcome> = new Set([
  'ACCEPTED_BY_PROVIDER',
  'DELIVERED',
  'IN_PORTAL',
]);
const PENDING: ReadonlySet<ContactDeliveryOutcome> = new Set([
  'NOT_YET_QUEUED',
  'QUEUED',
  'UNCERTAIN',
]);
/** The notice's channel of a message's channel: a feed entry is the portal's. */
const channelOf = (channel: string): 'PORTAL' | 'SMS' => (channel === 'FEED' ? 'PORTAL' : 'SMS');

export function outcomeOf(row: DeliveryFacts | undefined): ContactDeliveryOutcome {
  if (row === undefined) return 'NOT_YET_QUEUED';
  switch (row.state) {
    case 'SUPPRESSED':
      if (row.suppression_reason === 'WORDING_NOT_APPROVED') return 'WORDING_HELD';
      if (row.suppression_reason === 'NO_DESTINATION') return 'NO_USABLE_NUMBER';
      return row.suppression_reason === 'OVERTAKEN' ? 'OVERTAKEN' : 'HELD_BACK';
    case 'DELIVERED':
      return row.channel === 'FEED' ? 'IN_PORTAL' : 'DELIVERED';
    case 'SENT':
      return row.outcome_class === 'ACCEPTED' ? 'ACCEPTED_BY_PROVIDER' : 'UNCERTAIN';
    case 'FAILED':
      return 'FAILED';
    case 'EXPIRED':
      return 'EXPIRED';
    default:
      return row.outcome_class === 'UNKNOWN' ? 'UNCERTAIN' : 'QUEUED';
  }
}

/** Each decided channel's outcome, whether the portal can be read, and what is left to do about one notice. */
function judged(notice: JudgedNotice, access: PortalAccess | undefined) {
  const deliveries = notice.channels.map((channel) => {
    const row = notice.deliveries.filter((each) => channelOf(each.channel) === channel).at(-1);
    return {
      channel,
      outcome: outcomeOf(row),
      suppression_reason: row?.suppression_reason ?? null,
    };
  });
  const portal = notice.channels.includes('PORTAL') ? (access ?? 'UNKNOWN') : undefined;
  const readable = (delivery: (typeof deliveries)[number]): boolean =>
    delivery.outcome !== 'IN_PORTAL' || portal === 'AVAILABLE';
  // What asks the sender to act in a portal it cannot open (or that the officer cannot tell it can) leads nowhere, whatever became of a text that points there: Ops tells the sender itself.
  const stuck = ASKS.has(notice.kind) && portal !== undefined && portal !== 'AVAILABLE';
  let next: ContactNextAction = 'NONE';
  if (notice.current) {
    if (!stuck && deliveries.some((each) => REACHED.has(each.outcome) && readable(each))) {
      next = ASKS.has(notice.kind) ? 'WAIT' : 'NONE';
    } else {
      next =
        !stuck && deliveries.some((each) => PENDING.has(each.outcome)) ? 'WAIT' : 'CONTACT_SENDER';
    }
  }
  return { deliveries, portal, next };
}

/** The officer's view of a notice. */
export function staffNoticeOf(notice: NoticeRow, access: PortalAccess | undefined) {
  const { deliveries, portal, next } = judged(notice, access);
  return {
    ...base(notice),
    deliveries,
    ...(portal === undefined ? {} : { portal_access: portal }),
    next_action: next,
  };
}

/** Whether a parcel's current notices leave something Ops must tell its sender: where `staffNoticesOf` would say `CONTACT_SENDER` on one of them. */
export function senderMustBeTold(
  notices: readonly JudgedNotice[],
  access: PortalAccess | undefined,
): boolean {
  return notices.some((notice) => judged(notice, access).next === 'CONTACT_SENDER');
}

/**
 * The officer's view of a parcel's notices, with **one follow-up for the parcel**: what Ops has to tell the sender is said once, on the latest notice that asks for something (else the latest), however
 * many of them could not reach the sender. The notices come in the order they were decided.
 */
export function staffNoticesOf(notices: readonly NoticeRow[], access: PortalAccess | undefined) {
  const views = notices.map((notice) => staffNoticeOf(notice, access));
  const needing = views.filter((view) => view.next_action === 'CONTACT_SENDER');
  const asking = needing.filter((view) => ASKS.has(view.kind));
  const carrier = (asking.length > 0 ? asking : needing).at(-1);
  return views.map((view) =>
    view.next_action === 'CONTACT_SENDER' && view !== carrier
      ? { ...view, next_action: 'NONE' as const }
      : view,
  );
}

/** The words of a kind at a version, in the variant its parameters choose: the product's templates, unless a test gives approved fixtures. */
export type WordingLookup = typeof templateFor;

/** The Vendor's view of its notice: what it is and whether it stands, with the entry published to its portal, if one was. */
export function vendorNoticeOf(notice: NoticeRow, wording: WordingLookup = templateFor) {
  return { ...base(notice), entry: entryOf(notice, wording) };
}

const base = (notice: NoticeRow) => ({
  id: notice.id,
  kind: notice.kind,
  channels: notice.channels,
  service_date: notice.service_date,
  decided_at: new Date(notice.decided_at).toISOString(),
  current: notice.current,
});

function entryOf(
  notice: NoticeRow,
  wording: WordingLookup,
): { title: string; text: string } | null {
  const published = notice.deliveries.find(
    (each) => each.channel === 'FEED' && each.state === 'DELIVERED',
  );
  if (published === undefined) return null;
  // The version published, in the variant its facts fill now (a review day that has come since is not promised), and **only in words approved as they are**: a variant nobody approved, or a fixed phrase
  // edited since, shows the notice alone. Nothing is changed in the record and nothing is sent again.
  const template: Template | undefined = wording(
    published.message_kind,
    published.template_version,
    contactParametersOf(published.message_kind, notice.facts ?? {}),
  );
  if (template === undefined || template.title === null || !isApproved(template)) return null;
  try {
    return {
      title: template.title,
      text: render(template, contactValuesOf(template, notice.facts ?? {})),
    };
  } catch (error) {
    // An entry published under words these facts no longer fill shows as the notice alone.
    if (error instanceof TemplateError) return null;
    throw error;
  }
}
