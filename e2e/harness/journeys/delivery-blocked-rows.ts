/**
 * The rows of SLICE-002's walk that E6 **cannot walk**, each declared by name with what is missing, the acceptance record's own words for it, the criteria it would prove and the database test that proves it at the API
 * today (`delivery-blocked-journey.ts`, E6.6, makes of each a skipped step and of the whole a skipped test, so that the harness counts it **blocked, never passed**). The plan says so for E6: "Where a step cannot be walked,
 * the journey says so by name and the acceptance record says why", and the owner's instruction for it: "For a step that cannot be performed, name the missing operation or approved prerequisite and the precise row."
 *
 * Nothing here imports Playwright, so that the unit test (`delivery-blocked-rows.test.ts`) holds the list to the documents it quotes: each row is a row of the acceptance record, each criterion one of its criteria, each
 * database test a file of the API's tests, and **each quotation still in the document it names**. A row that a later task makes walkable is taken out of this list in the same change that walks it.
 */

/** Where the words quoted are: the acceptance record (in the row named, when one is), or another document of the repository. */
export type QuotedDocument = 'acceptance' | 'settings' | 'domain-model' | 'plan' | 'worker-test';

/** The paths of the documents quoted, from the repository's root. */
export const QUOTED_DOCUMENTS: Readonly<Record<QuotedDocument, string>> = {
  acceptance: 'delivery/planning/SLICE-002-ACCEPTANCE.md',
  settings: 'contracts/settings.md',
  'domain-model': 'contracts/domain-model.md',
  plan: 'delivery/planning/SLICE-002-IMPLEMENTATION-PLAN.md',
  'worker-test': 'e2e/harness/worker-environment.test.ts',
};

/** Words of a document, quoted: **of one row of the acceptance record** when `row` is named (the quotation is then in that row's own line), else of the document. Emphasis marks are not part of a quotation. */
export interface Quotation {
  readonly in: QuotedDocument;
  readonly row?: string;
  readonly text: string;
}

export interface BlockedRow {
  /** The rows of the acceptance record the walk is of (`X80`, `N3c`), as the record names them. */
  readonly rows: readonly string[];
  /** What the walk would be, as a step: the title of the step the journey declares. */
  readonly walk: string;
  /** What is missing: the operation, the arrangement or the approved prerequisite, named. */
  readonly missing: string;
  /** The record's own words for why it is not walked. */
  readonly quotations: readonly Quotation[];
  /** The criteria the walk would prove (`AC-SLICE-002-48`). */
  readonly criteria: readonly string[];
  /** The database tests that prove it at the API today, as files of `apps/api/test/database/` (`alone/…` for the files that run alone). */
  readonly proof: readonly string[];
  /** Where the proof is owed instead, when no database test of this slice holds it. */
  readonly owedTo?: string;
}

const LANE =
  'The delivery worker’s day-end lane (`apps/api/src/platform/delivery/day-end/delivery-day-end.ts`: `runRecipientNotices` for the morning text and the heads-up, `runHoldClock` for the days of a hold) runs when the worker starts and then every `DELIVERY_DAY_END_INTERVAL_MINUTES` minutes: 15 in every environment, the owner’s value, which `e2e/harness/worker-environment.test.ts` pins. No operation and no arrangement of the closed list makes the lane tick, the harness may not import application code, and the cadence is not changed for a journey.';

const HOLD_DAYS =
  'A day that has failed is a day that has passed: the database tests make one by moving the parcel’s own history back (`age(order, 1)`, ten statements of SQL in `apps/api/test/database/support/holding-area.ts`) and then tick the lane; no arrangement does the first (the proposed `age-parcel-history` was not built) and the lane cannot be ticked.';

/** Every row E6 declares blocked, in the order of the plan's E6 and of the owner's instruction. */
export const BLOCKED_ROWS: readonly BlockedRow[] = [
  {
    rows: ['N3c', 'X80'],
    walk: 'the delivery-morning text sent by the schedule, before the rider’s calls',
    missing: `${LANE} E6.2 walks the early send of Ops on the real screen and reads its text in the capture sink; the scheduled send is not observed.`,
    quotations: [
      { in: 'worker-test', text: 'the 15 minutes of every environment' },
      {
        in: 'acceptance',
        row: 'X80',
        text: 'Database (17 December 2026): `pre-delivery-sms.db.test.ts` (fixture approval of the drafts).',
      },
      {
        in: 'acceptance',
        row: 'N3c',
        text: 'Partly (database, 17 December 2026): the schedule, the early send, the amount and no send on release (`pre-delivery-sms.db.test.ts`, test-only approval of the draft words, capture sender).',
      },
    ],
    criteria: ['AC-SLICE-002-48', 'AC-SLICE-002-72'],
    proof: ['pre-delivery-sms.db.test.ts'],
  },
  {
    rows: ['X81'],
    walk: 'Ops sends the morning text early and then the scheduler runs: one text for the parcel and the day',
    missing: `${LANE} The early send is walked; what the scheduler then does not send cannot be observed without a tick (and a parcel that a later tick decides, to know that one happened).`,
    quotations: [
      {
        in: 'acceptance',
        row: 'X81',
        text: 'Database (17 December 2026): early send then the schedule, a split fee, nothing owed, an unsettled amount, a failed and an uncertain text that block nothing (`pre-delivery-sms.db.test.ts`).',
      },
    ],
    criteria: ['AC-SLICE-002-72', 'AC-SLICE-002-48'],
    proof: ['pre-delivery-sms.db.test.ts'],
  },
  {
    rows: ['X82'],
    walk: 'one zone with the heads-up enabled and one with it disabled: the heads-up is sent once to the first, with the commitment’s date, and to the second not at all',
    missing: `The heads-up of a zone is the setting \`heads_up_sms_zone\`, which no operation sets and the seed does not hold (its administration is \`SLICE-014\`'s, proposed), and each leg of the row is the lane's. ${LANE}`,
    quotations: [
      { in: 'settings', text: 'A zone with no value sends nothing' },
      { in: 'settings', text: "Its administration is `SLICE-014`'s (proposed)" },
      {
        in: 'acceptance',
        row: 'X82',
        text: 'Partly (database, 17 December 2026): enabled, disabled, unset, global-off, a premium day, a revised date and no second send (`pre-delivery-sms.db.test.ts`); the Monday-to-Friday clock of the row is not set.',
      },
    ],
    criteria: ['AC-SLICE-002-73', 'AC-SLICE-002-72'],
    proof: ['pre-delivery-sms.db.test.ts'],
  },
  {
    rows: ['X81'],
    walk: 'a split fee: the text is sent to the recipient for the recipient’s own share only',
    missing:
      'A share of a vendor clears no commercial gate before `SLICE-007`: the one order the platform clears for dispatch is a recipient-pays order with a zero vendor portion (`NO_VENDOR_CHARGE`), so no operation makes an order with a split fee that can be planned and called. The database test arranges it, and the row says so (fixture verified).',
    quotations: [
      {
        in: 'acceptance',
        text: 'a recipient-pays order with a zero vendor portion is the only order the platform clears for dispatch today',
      },
    ],
    criteria: ['AC-SLICE-002-72'],
    proof: ['pre-delivery-sms.db.test.ts'],
  },
  {
    rows: ['X80', 'X82'],
    walk: 'an ordinary parcel and a future batch parcel: the heads-up and the morning text of each, told apart',
    missing: `The legs that rest on the heads-up or on the scheduler are blocked by the two rows above. **The legs that need neither are not blocked and are not built in this task**: a corridor parcel promised for its batch day is in the pool of that day and can be saved on a draft for it with no rider (the arrangement \`set-corridor-batch-day\` exists); they are the journey E6.3a's, which the lead holds back for its word.`,
    quotations: [
      {
        in: 'acceptance',
        row: 'X82',
        text: 'Partly (database, 17 December 2026): enabled, disabled, unset, global-off, a premium day, a revised date and no second send (`pre-delivery-sms.db.test.ts`); the Monday-to-Friday clock of the row is not set.',
      },
    ],
    criteria: ['AC-SLICE-002-48', 'AC-SLICE-002-72', 'AC-SLICE-002-73'],
    proof: ['pre-delivery-sms.db.test.ts'],
  },
  {
    rows: ['X70'],
    walk: 'a failed first day: of eight parcels the two still not reached when the day ends are told to the Vendor, once, and the six that confirmed are not',
    missing: `${HOLD_DAYS} ${LANE}`,
    quotations: [
      {
        in: 'acceptance',
        row: 'X70',
        text: 'Partly (database, 16 December 2026): the status is decided only when the eligible day ends unanswered, once for the parcel and day; a callback before then leaves nothing (the rule is proved for one parcel, not for the eight of the row).',
      },
    ],
    criteria: ['AC-SLICE-002-69'],
    proof: ['holding-area.db.test.ts'],
  },
  {
    rows: ['X71', 'X73'],
    walk: 'the request for assistance after the second failed eligible day: asked once of the Vendor (portal and text) or of an individual sender (text), and the call moves to Ops',
    missing: `${HOLD_DAYS} ${LANE}`,
    quotations: [
      {
        in: 'acceptance',
        row: 'X71',
        text: "Yes, by fixture (database, 16 December 2026): after the second failed eligible day help is asked once (portal and SMS for a registered Vendor, SMS for an individual sender) and the call moves to Ops; a Melarc-caused miss counts for nothing (`holding-area.db.test.ts`). Days are made by moving the parcel's own history back.",
      },
    ],
    criteria: ['AC-SLICE-002-70', 'AC-SLICE-002-42'],
    proof: ['holding-area.db.test.ts', 'holding-notices.db.test.ts'],
  },
  {
    rows: ['X72', 'X31'],
    walk: 'the days of a hold after a dispute: the reminders on the days 2, 7 and 12 and the review of the day 14',
    missing:
      'Days that must pass: the reminders and the review are decided by the lane from the age of the hold, and the age is made by moving the parcel’s own history back, which no arrangement does. E6.5 walks the dispute and the notice told at once; the days after it are not walked.',
    quotations: [
      {
        in: 'acceptance',
        row: 'X31',
        text: 'Notify at once; remind on days 2, 7 and 12; on day 14 one Senior Ops review, return recommended; no automatic fee or Return',
      },
    ],
    criteria: ['AC-SLICE-002-43', 'AC-SLICE-002-44'],
    proof: ['holding-clock.db.test.ts', 'holding-area.db.test.ts'],
  },
  {
    rows: ['X74', 'X111', 'X119'],
    walk: 'a text to the Vendor or the sender that fails, and the lane that runs again: only the text is tried again, nothing is sent twice after a success, and Ops sees what became of each channel',
    missing:
      'The capture adapter, the only provider a journey may reach, accepts every text and cannot be made to fail, and no operation or arrangement makes it: the database tests give the lane a sender of their own that fails or is uncertain. No real provider may be contacted (OQ-048).',
    quotations: [
      {
        in: 'acceptance',
        row: 'X111',
        text: "Partly (lane, 17 December 2026): each channel is judged and retried apart; a failed or uncertain send is read by Ops; a provider's acceptance is told as acceptance, not receipt.",
      },
    ],
    criteria: ['AC-SLICE-002-22', 'AC-SLICE-002-70'],
    proof: ['holding-notices.db.test.ts'],
  },
  {
    rows: ['X73', 'X77'],
    walk: 'an individual sender with no portal account: no text on the first day, a text after the second failed day, and a corrected number given by telephone',
    missing: `\`add-collected-run\` and \`add-collected-delivery\` join a vendor account. A request of an individual sender needs a row of \`ad_hoc_sender\` (the database kit's \`insertAdHocSender\`, \`apps/api/test/database/support/pickups.ts\`), which no arrangement makes (the proposed arrangement for it was not built), and its texts are the lane's after a day that must pass. ${LANE}`,
    quotations: [
      { in: 'acceptance', row: 'X73', text: 'Not yet.' },
      { in: 'acceptance', row: 'X77', text: 'Not yet.' },
    ],
    criteria: ['AC-SLICE-002-70', 'AC-SLICE-002-71'],
    proof: ['holding-notices.db.test.ts', 'holding-repairs.db.test.ts'],
  },
  {
    rows: ['X66'],
    walk: 'a day that changes the price, walked end to end with a corridor order: asked as a change of the order’s terms, decided by a second officer, the load’s approval ended and the parcel taken off the draft',
    missing:
      'Not built as a journey (finding 02 of the review of Batch 10: proved by the database tests and, against a stand-in, in Chromium). The order its database test starts from is a corridor parcel promised for the draft’s own day on a premium day, with an approved load (`parcel({ zone: CORRIDOR, premium: true })`); no arrangement of the closed list dates a commitment, and the real intake promises a corridor parcel the first day its corridor is served after its custody. E6.4 walks the same-price day, moved by the order’s days page.',
    quotations: [
      {
        in: 'acceptance',
        row: 'X66',
        text: "Yes, by fixture (database, 16 December 2026): never applied by rule; the order-terms change carries the new day, the recipient's agreement and the Vendor's consent before its own obligation grows, both price versions kept (`day-repricing.db.test.ts`).",
      },
    ],
    criteria: ['AC-SLICE-002-46', 'AC-SLICE-002-49', 'AC-SLICE-002-59'],
    proof: [
      'day-repricing.db.test.ts',
      'delivery-reschedule-release.db.test.ts',
      'delivery-commitment-revision.db.test.ts',
    ],
  },
  {
    rows: ['X1', 'X20', 'X112', 'X113'],
    walk: 'a vendor-paid or an outbound order cleared for dispatch, on a draft with an ordinary one, approved as one',
    missing:
      'No operation clears a vendor-paid order, a station drop or an informal carrier for dispatch before the payment slices (`SLICE-007`, `SLICE-005`, `SLICE-004`, `SLICE-013`): the one order the platform clears is the recipient-pays order with a zero vendor portion. The database tests arrange the state, and the rows say fixture verified.',
    quotations: [
      {
        in: 'acceptance',
        row: 'X1',
        text: 'Partly (D1): an uncalled parcel refuses the approval whoever pays; a vendor-paid order is fixture-arranged (`SLICE-007`).',
      },
      {
        in: 'acceptance',
        row: 'X20',
        text: 'Partly (D1): an outbound parcel fails closed; the paid half is owed.',
      },
      { in: 'acceptance', row: 'X113', text: 'Owed' },
    ],
    criteria: ['AC-SLICE-002-01', 'AC-SLICE-002-07', 'AC-SLICE-002-17'],
    proof: ['delivery-run-approval.db.test.ts'],
  },
  {
    rows: ['X2', 'X6', 'X44', 'X96'],
    walk: 'a parcel taken off a run for a predefined reason, and a run cancelled for one, so that the rest is approved',
    missing:
      'The two catalogues of reasons (`DELIVERY_STOP_REMOVAL` and `DELIVERY_RUN_CANCELLATION`) hold no code: none is given by the owner or seeded (D-02-42), and the acts refuse every code until one is. **E6.5 reads the catalogue as an officer’s page does and finds it empty**, so the parcel it would take off is called again instead.',
    quotations: [
      {
        in: 'domain-model',
        text: 'none of whose codes is given or seeded (D-02-42), so both acts refuse every code until they are',
      },
      {
        in: 'acceptance',
        row: 'X2',
        text: 'taken off with a predefined reason, the rest approved',
      },
    ],
    criteria: ['AC-SLICE-002-27', 'AC-SLICE-002-28', 'AC-SLICE-002-29', 'AC-SLICE-002-60'],
    proof: [
      'delivery-run-approval.db.test.ts',
      'delivery-run-edits.db.test.ts',
      'delivery-run-recovery.db.test.ts',
    ],
  },
  {
    rows: ['X3', 'X25', 'X92', 'X97'],
    walk: 'the carry of a parcel on the path of two unsuccessful delivery-day attempts fifteen minutes apart, one of them the rider’s',
    missing:
      'Two attempts a quarter of an hour apart: no arrangement moves the time of an attempt (the database tests do, with `movedTo` and `pastToday`), and a walk that waits for fifteen real minutes is a delay the owner’s instruction excludes. The neighbour’s path (E6.5) needs no time and is walked; the path of an officer who reached the recipient and a rider who then failed needs none either and is not walked in this task.',
    quotations: [
      {
        in: 'acceptance',
        row: 'X3',
        text: "two unsuccessful delivery-day attempts 15 minutes apart, one the rider's",
      },
    ],
    criteria: ['AC-SLICE-002-32', 'AC-SLICE-002-36'],
    proof: [
      'delivery-day-call.db.test.ts',
      'delivery-day-evidence.db.test.ts',
      'delivery-run-approval.db.test.ts',
    ],
  },
  {
    rows: ['X105'],
    walk: 'a recall in which a parcel cannot be found and a Senior Ops holds it as not recovered, with its incident',
    missing:
      'Holding a parcel as not recovered is a Senior Ops’s act of the dispatch key (a lower tier is refused `INSUFFICIENT_AUTHORITY`), and the fixture role of E6 is Ops Staff’s grants and that key at Ops Staff’s tier. No arrangement makes a role of Senior Ops’s tier that holds the key: the database tests make one (`seniorBundleThatApproves`). E6.5 walks the recall in which every parcel is verified back.',
    quotations: [
      {
        in: 'acceptance',
        row: 'X105',
        text: 'the recall completes only when every parcel is verified or a Senior Ops places the missing one under a parcel hold with its incident',
      },
    ],
    criteria: ['AC-SLICE-002-62', 'AC-SLICE-002-66'],
    proof: ['delivery-run-recall.db.test.ts', 'delivery-run-start.db.test.ts'],
  },
  {
    rows: ['X96', 'X29', 'X30'],
    walk: 'the resolution of a disputed fee, and the removal of the disputed parcel so that the rest of the run is approved',
    missing:
      'The act that records a resolution of a dispute is not built, and the removal of the parcel needs a reason of the catalogue that is empty (the row above). E6.5 walks the dispute, the withdrawal of the approval it causes, the held list and the notice to the sender, and leaves the run unapprovable by the disputed parcel.',
    quotations: [
      {
        in: 'acceptance',
        row: 'X96',
        text: "The act that records a resolution is B9's, unbuilt and unsigned",
      },
    ],
    criteria: ['AC-SLICE-002-40', 'AC-SLICE-002-43', 'AC-SLICE-002-59'],
    proof: ['delivery-day-evidence.db.test.ts', 'delivery-walkthrough.db.test.ts'],
  },
  {
    rows: ['X62', 'X63', 'X101', 'X102', 'X37', 'X79'],
    walk: 'the rider’s door and everything after the start: the arrival, the next stop, the additions to a run that has left, the replacement number after the receipt, the returns and the cash',
    missing:
      'Everything after the rider’s start is `SLICE-003`’s (and, for the cash of a return, `SLICE-004`’s): no operation of the slice exists to walk it, and the smoke check stops where the plan stops it, at the rider’s read of the stops, still pending.',
    quotations: [
      { in: 'acceptance', row: 'X62', text: 'Owed to `SLICE-003`' },
      { in: 'acceptance', row: 'X102', text: 'Owed to `SLICE-003` or `SLICE-004`' },
    ],
    criteria: ['AC-SLICE-002-68'],
    proof: [],
    owedTo: 'SLICE-003 and SLICE-004',
  },
  {
    rows: ['X80', 'X82'],
    walk: 'a real provider: every text of the slice (the morning text, the heads-up, the notices) delivered by a provider to a real recipient and a real sender',
    missing:
      'No real provider may be contacted by a journey, and none is the owner’s choice yet: the words of every text are drafts the owner has not approved, and a real provider holds them back. The legal basis of the heads-up is open (OQ-028), and the provider is OQ-048, release gate G3. The rows named are the two whose texts the owner’s open questions govern; the rule is the slice’s, for every text.',
    quotations: [
      {
        in: 'acceptance',
        text: 'Nothing is delivered by a real provider.',
      },
      { in: 'acceptance', text: 'the provider is `OQ-048` (release gate G3)' },
    ],
    criteria: ['AC-SLICE-002-48', 'AC-SLICE-002-70'],
    proof: [],
    owedTo: 'the owner (OQ-048, release gate G3; OQ-028)',
  },
  {
    rows: ['X27', 'X39', 'X43', 'X54', 'X58', 'X100', 'X108'],
    walk: 'the races: two acts at the same moment on one load, each with one winner',
    missing:
      'A race is two real connections racing each other, which the journeys, one browser and one handset in turn, do not make: the plan gives the races to E7 and to the `alone/` project of the API’s database tests.',
    quotations: [
      {
        in: 'plan',
        text: 'the races, pair by pair, on two real connections in `alone/`',
      },
    ],
    criteria: ['AC-SLICE-002-59', 'AC-SLICE-002-61', 'AC-SLICE-002-66'],
    proof: [
      'alone/delivery-run-repair-races.db.test.ts',
      'alone/delivery-run-start-race.db.test.ts',
      'alone/delivery-commitment-races.db.test.ts',
      'delivery-run-receipt.db.test.ts',
    ],
  },
];

/** A step's own words: the rows, the missing prerequisite, the criteria and the proof, as the report of the skipped step carries them. */
export function describeBlockedRow(row: BlockedRow): string {
  const proof =
    row.proof.length > 0
      ? `proved at the API by ${row.proof.join(', ')}`
      : `owed to ${row.owedTo ?? 'a later slice'}`;
  return `${row.rows.join(', ')}: ${row.missing} Criteria: ${row.criteria.join(', ')}; ${proof}.`;
}

/** The one line that ends the journey: how many rows are declared blocked, which, and that none is counted as passed. */
export function blockedSummary(rows: readonly BlockedRow[]): string {
  const ids = [...new Set(rows.flatMap((row) => row.rows))];
  return `${String(rows.length)} walks of ${String(ids.length)} rows of the acceptance record are blocked, by name, and none is passed: ${ids.join(', ')}. Each step says what is missing and which database test proves it at the API.`;
}
