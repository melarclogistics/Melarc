import {
  pairOf,
  type StatusMap,
  type StatusPair,
} from '../../components/ui/status-badge/StatusBadge';
import {
  HANDOVER_STATE_MAP,
  MANIFEST_STATE_MAP,
  STOP_STATUS_MAP,
} from '../pages/manifests/manifest-presentation';
import { HELD_CATEGORY_MAP, MORNING_NOTICE_MAP } from '../pages/dispatch/dispatch-presentation';
import {
  APPROVAL_STATE_MAP,
  DISCREPANCY_STATE_MAP,
  LOAD_BADGE_MAP,
  RECALL_OUTCOME_MAP,
  RUN_STATE_MAP,
} from '../pages/dispatch/run/run-presentation';
import {
  CONDITION_MAP,
  INTAKE_STATE_MAP,
  VARIANCE_MAP,
} from '../pages/intakes/intake-presentation';
import { FEED_STATE_MAP, NOTIFICATION_STATE_MAP } from '../pages/messages/message-presentation';
import {
  CALL_STATE_MAP,
  CORRECTION_STATE_MAP,
  ORDER_STANDING_MAP,
  WORK_STATE_MAP,
} from '../pages/orders/orders-presentation';
import { PICKUP_STATE_MAP } from '../pages/pickup/pickup-presentation';
import {
  DECISION_MAP,
  DISPUTE_STATE_MAP,
  EVIDENCE_STATE_MAP,
  HANDSHAKE_STATE_MAP,
} from '../pages/pickup-work/pickup-work-presentation';
import { PARCEL_STATE_MAP, VENDOR_STATE_MAP } from '../pages/receiving/receiving-presentation';
import { RIDER_DEVICE_STATUS_MAP, RIDER_STATUS_MAP } from '../pages/riders/rider-presentation';
import { BUNDLE_CHANGE_STATE_MAP, STAFF_STATUS_MAP } from '../pages/staff/staff-presentation';
import {
  DEVICE_STATUS_MAP,
  VENDOR_APPLICATION_MAP,
  VENDOR_STATUS_MAP,
} from '../pages/vendors/vendor-presentation';

/**
 * **The one table of statuses** (COMPONENT_PATTERNS, *StatusBadge v2*): every state that a screen of the portal shows as a badge, by the domain it belongs to, with the
 * pair it is drawn in and the words it is called. It gathers the mappings that the screens already use (each is typed over the whole enumeration of its domain, so a state
 * the contract adds is a compile error where the mapping is written), and it is the one place that says what the portal calls a state: the search of records takes its
 * words from the same mappings (`app/shell/record-line.ts`), so a state is called the same thing in the palette and on its page. A test holds this table to the one in the
 * document (`test/status-table-docs.test.ts`).
 */
export const STATUS_TABLE = {
  PICKUP_REQUEST: PICKUP_STATE_MAP,
  PICKUP_MANIFEST: MANIFEST_STATE_MAP,
  PICKUP_STOP: STOP_STATUS_MAP,
  CUSTODY_HANDOVER: HANDOVER_STATE_MAP,
  NOTIFICATION_ATTEMPT: NOTIFICATION_STATE_MAP,
  NOTIFICATION_FEED: FEED_STATE_MAP,
  RIDER: RIDER_STATUS_MAP,
  RIDER_DEVICE: RIDER_DEVICE_STATUS_MAP,
  STAFF_IDENTITY: STAFF_STATUS_MAP,
  // A change of a staff member's role (SLICE-009, Milestone D): proposed, then decided once.
  BUNDLE_CHANGE: BUNDLE_CHANGE_STATE_MAP,
  VENDOR_ACCOUNT: VENDOR_STATUS_MAP,
  // The application of a vendor (SLICE-008): the organisation's own standing, told apart from its account's, which can be `ACTIVE` while the application waits.
  VENDOR_APPLICATION: VENDOR_APPLICATION_MAP,
  VENDOR_DEVICE: DEVICE_STATUS_MAP,
  // The work of the door and the failure (S1.30).
  PICKUP_FAILURE: DECISION_MAP,
  HANDSHAKE: HANDSHAKE_STATE_MAP,
  COLLECTION_DISPUTE: DISPUTE_STATE_MAP,
  STOP_EVIDENCE: EVIDENCE_STATE_MAP,
  // Receiving at a hub (S1.35): where an intake stands, how its count compares with the declaration, and what the receiver found.
  HUB_INTAKE: INTAKE_STATE_MAP,
  INTAKE_COUNT: VARIANCE_MAP,
  INTAKE_CONDITION: CONDITION_MAP,
  // Receiving by run (S1.35c; Run D): where a vendor stands and where a parcel stands, in the words of the floor (the same states as above, told as the floor tells them).
  RECEIVING_VENDOR: VENDOR_STATE_MAP,
  RECEIVING_PARCEL: PARCEL_STATE_MAP,
  // The order screens (S1.40): where a parcel's work stands, what an order's price is, and where a request to change who pays stands.
  ORDER_WORK: WORK_STATE_MAP,
  ORDER_PRICE: ORDER_STANDING_MAP,
  PAYER_CORRECTION: CORRECTION_STATE_MAP,
  // A parcel's call before dispatch (SLICE-002, B10), as the search of records shows it.
  RECIPIENT_CONFIRMATION: CALL_STATE_MAP,
  // The recipient-confirmation screens (SLICE-002, E2): where the delivery-morning text stands, and under which heading a held parcel is listed.
  MORNING_TEXT: MORNING_NOTICE_MAP,
  HELD_PARCEL: HELD_CATEGORY_MAP,
  // The day's delivery runs and their load (SLICE-002, E3 and E4): where a run stands, where its approval stands, a report against the load, and what a recall found of a parcel.
  DELIVERY_RUN: RUN_STATE_MAP,
  LOAD_APPROVAL: APPROVAL_STATE_MAP,
  // Where a load stands as an officer reads it (B9-04): an approval that stands, one whose day ended, a received load, a recalled one, a withdrawn approval and a replaced one: one rule for the run's page and the review.
  LOAD_STANDING: LOAD_BADGE_MAP,
  LOAD_DISCREPANCY: DISCREPANCY_STATE_MAP,
  LOAD_RECALL: RECALL_OUTCOME_MAP,
} as const satisfies Readonly<Record<string, StatusMap<string>>>;

export type StatusDomain = keyof typeof STATUS_TABLE;

/** The domains that the search of records returns a state of (`RecordLookupResultView.state`): the table above holds every state it can return. */
export const LOOKUP_DOMAINS = [
  'PICKUP_REQUEST',
  'PICKUP_MANIFEST',
  'VENDOR_ACCOUNT',
  'RIDER',
  'RECIPIENT_CONFIRMATION',
  'STAFF_IDENTITY',
] as const satisfies readonly StatusDomain[];

/** One row of the table: a state, the pair it is drawn in and its words. */
export interface StatusRow {
  readonly domain: StatusDomain;
  readonly state: string;
  readonly pair: StatusPair;
  readonly label: string;
}

/** Every row of the table, in the order of the domains and of each mapping. */
export const STATUS_ROWS: readonly StatusRow[] = (
  Object.entries(STATUS_TABLE) as [StatusDomain, StatusMap<string>][]
).flatMap(([domain, map]) =>
  Object.entries(map).map(([state, presentation]) => ({
    domain,
    state,
    pair: pairOf(presentation.tone),
    label: presentation.label,
  })),
);

/** The table as the document holds it: a Markdown table with one row for each state. */
export function statusTableMarkdown(): string {
  return [
    '| Domain | State | Pair | Words |',
    '|---|---|---|---|',
    ...STATUS_ROWS.map(
      (row) => `| \`${row.domain}\` | \`${row.state}\` | ${row.pair} | ${row.label} |`,
    ),
  ].join('\n');
}
