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
      'Not built as a journey in this round (finding 02 of the review of Batch 10, Batch 12): the checker’s page carries the Vendor’s consent entry since Batch 12, and what remains is the walk itself: a corridor order promised for its batch day (E6.3a makes one), the maker’s request for a premium day on its days page, the recipient’s agreement recorded on a call (the premium of a recipient-pays order raises the recipient’s portion, which the checker cannot agree for) and a second officer’s decision; the sender’s consent is asked only where the sender’s own portion rises, which needs a sender-paying order (a payer correction decided by two officers) that owes the vendor and is not commercially cleared. E6.4 walks the same-price day, moved by the order’s days page.',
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
    rows: ['X96', 'X30'],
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
      'A race is two real connections racing each other, which the journeys, one browser and one handset in turn, do not make: the races are proved at the API by the race tests (E7, acceptance section 3, and the `alone/` project of the API’s database tests), and no browser walks them.',
    quotations: [
      {
        in: 'plan',
        text: 'the races, pair by pair, on two real connections in `alone/`',
      },
      { in: 'acceptance', text: 'The races, pair by pair' },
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

/* ------------------------------------------------------------------------------------------ the classification by walk ID */

/**
 * **What stops a walk ID** (Batch 12; the review of Batch 11 and the owner's instruction to reclassify E6.6 by walk ID: the declarations above name each walk ID once or more, and several IDs stand in more than one):
 * ten classes, and **exactly one for each ID**. When an ID has more than one thing missing, its class is the one that stays after everything else has been walked (the thing the harness cannot remove under the owner's
 * standing rules: the lane's pinned cadence, a catalogue the owner has not given, a later slice), and its other legs are told in its sentence and in the legs beside it.
 *
 * - `FEASIBLE_NOW`: an existing operation, arrangement and screen can make it; the legs say which, and which can be walked on a day the hub does not work.
 * - `NEEDS_CHECKER_PATH`: the vendor-consent and checker flow of the order's change of terms, which a second officer decides (the Ops Portal's own task of this batch: **built since Batch 12, so no walk is in this class now**).
 * - `NEEDS_FIXTURE`: a fixture or an actor is missing (a role, a sender, a session, an arrangement that moves an attempt's time); the sentence says whether a test-only one, labelled fixture authority, could serve.
 * - `NEEDS_DECISION`: a policy or a catalogue the owner has not approved.
 * - `NEEDS_SCHEDULER_OR_TIME`: the day-end lane's tick (15 minutes, the owner's pinned value), a day that must end, or days that must pass.
 * - `NEEDS_CALENDAR`: only a real working day (the halves from the release on, which are walks and not rows of this list).
 * - `NEEDS_FAILURE_MADE`: a provider or a lane failure must be made to happen, and the capture provider has no controlled entry for one.
 * - `NEEDS_LATER_SLICE`: another slice's work: it is named.
 * - `API_LEVEL_RACE` (round 2): **a race, proved at the API by the race tests of E7 (acceptance section 3), and never walked in a browser** (a race is two real acts at the same instant in a chosen lock order): it is not a later slice's.
 * - `NEEDS_OPERATION`: an operation of the API does not exist: it is named.
 */
export const WALK_CLASSES = [
  'FEASIBLE_NOW',
  'NEEDS_CHECKER_PATH',
  'NEEDS_FIXTURE',
  'NEEDS_DECISION',
  'NEEDS_SCHEDULER_OR_TIME',
  'NEEDS_CALENDAR',
  'NEEDS_FAILURE_MADE',
  'NEEDS_LATER_SLICE',
  'API_LEVEL_RACE',
  'NEEDS_OPERATION',
] as const;
export type WalkClass = (typeof WALK_CLASSES)[number];

/** One walk ID, its one class and what exactly is missing, with the legs that can be walked beside it (`none` where there is no leg). */
export interface WalkClassification {
  /** The row of the acceptance record (`X66`, `N3c`). */
  readonly walk: string;
  readonly class: WalkClass;
  /** **One plain sentence**: what exactly is missing. */
  readonly sentence: string;
  /** The leg that can be walked on a day the hub does not work (the planning halves run on any day), or `none`. */
  readonly nonWorkingDay: string;
  /** The leg that can be walked on a working day, beside what the walk is missing, or `none`. */
  readonly workingDay: string;
}

const THE_LANE_TICK =
  'the day-end lane, which ticks every 15 minutes (the owner’s pinned value) and which no operation or arrangement can make tick';
const THE_PAYMENT_SLICES = 'the payment slices (SLICE-004, SLICE-005, SLICE-007 and SLICE-013)';
const THE_ATTEMPT_CLOCK =
  'because no arrangement moves the time of an attempt (the database tests do) and a walk that waits is a delay the owner’s instruction excludes';
const THE_RACE_PROOF =
  'proved at the API by the race tests of E7 (acceptance §3), not walked in a browser';

/** Every walk ID the declarations above name, with its one class. */
export const WALK_CLASSIFICATION: readonly WalkClassification[] = [
  {
    walk: 'N3c',
    class: 'NEEDS_SCHEDULER_OR_TIME',
    sentence: `The morning text sent by the schedule is decided by ${THE_LANE_TICK}.`,
    nonWorkingDay: 'none: a text is for a parcel on a run of its own day',
    workingDay:
      'the early send by Ops on the parcel’s own page, read in the capture sink, and no text on the release (E6.2b)',
  },
  {
    walk: 'X80',
    class: 'NEEDS_SCHEDULER_OR_TIME',
    sentence: `The scheduled morning text is decided by ${THE_LANE_TICK}, and no real provider may be reached for it (OQ-048).`,
    nonWorkingDay:
      'none: the ordinary against the future batch parcel, each in the pool of its own day and saved on a draft of it with no rider, is walked by E6.3a',
    workingDay: 'the early send and the exact amount it says, once for a parcel (E6.2b)',
  },
  {
    walk: 'X81',
    class: 'NEEDS_SCHEDULER_OR_TIME',
    sentence: `What the scheduler does not send after an early text is seen only after a tick of ${THE_LANE_TICK}, and the split-fee and nothing-owed legs need a vendor share that clears no gate before SLICE-007.`,
    nonWorkingDay: 'none',
    workingDay:
      'the early send and its record (E6.2b), and an unresolved amount (a payer correction waiting, `requestPayerCorrection`) refused to the early send as `amount_unresolved` through the real operations, not yet a journey',
  },
  {
    walk: 'X82',
    class: 'NEEDS_SCHEDULER_OR_TIME',
    sentence: `The heads-up of a zone is decided by ${THE_LANE_TICK}, and the setting that enables a zone (\`heads_up_sms_zone\`) has no operation or arrangement and no read tells a heads-up, so an enabled zone cannot be told from a disabled one.`,
    nonWorkingDay:
      'none: the future corridor parcel’s own step, promised for its batch day, in the pool of that day only and saved on a draft of it with no rider, is walked by E6.3a',
    workingDay: 'the ordinary parcel’s morning text by the early send (E6.2b)',
  },
  {
    walk: 'X70',
    class: 'NEEDS_SCHEDULER_OR_TIME',
    sentence: `The status of a failed first day is decided by ${THE_LANE_TICK} once the eligible day ends unanswered, and no arrangement moves a parcel’s own history back.`,
    nonWorkingDay: 'none',
    workingDay:
      'eight parcels made from one arranged collection, eight unanswered calls and six answered again, and no text to the Vendor meanwhile',
  },
  {
    walk: 'X71',
    class: 'NEEDS_SCHEDULER_OR_TIME',
    sentence: `The request for assistance follows the second failed eligible day, which needs two days to pass and ${THE_LANE_TICK}.`,
    nonWorkingDay: 'none',
    workingDay: 'the first day’s missed calls only',
  },
  {
    walk: 'X73',
    class: 'NEEDS_SCHEDULER_OR_TIME',
    sentence: `An individual sender’s text after the second failed day is decided by ${THE_LANE_TICK} after days that must pass, and its first step needs an ad hoc sender’s collected delivery that no arrangement makes.`,
    nonWorkingDay: 'none',
    workingDay: 'none',
  },
  {
    walk: 'X72',
    class: 'NEEDS_SCHEDULER_OR_TIME',
    sentence: `The reminders of the days 2, 7 and 12 and the review of the day 14 are decided by ${THE_LANE_TICK} from the age of the hold, which needs days to pass.`,
    nonWorkingDay: 'none',
    workingDay:
      'the notice told at once to the sender of a disputed fee (E6.5b); a refusal and an order denied are told the same way and are not yet walked',
  },
  {
    walk: 'X31',
    class: 'NEEDS_SCHEDULER_OR_TIME',
    sentence: `The reminders and the day-14 review of an unanswered hold are decided by ${THE_LANE_TICK}, which needs fourteen days to pass.`,
    nonWorkingDay: 'none',
    workingDay: 'none',
  },
  {
    walk: 'X74',
    class: 'NEEDS_FAILURE_MADE',
    sentence:
      'The capture sender accepts every text and has no controlled failure entry (its one failure is a folder that cannot be written, which answers an uncertain send and not a refusal), so a provider failure cannot be made to happen.',
    nonWorkingDay: 'none',
    workingDay:
      'the notice of a dispute reaches the sender’s number in the capture sink (E6.5b); its failure cannot be made',
  },
  {
    walk: 'X111',
    class: 'NEEDS_FAILURE_MADE',
    sentence:
      'A text that fails and is tried again needs a provider failure the capture sender cannot give (it accepts every text, and a folder that cannot be written answers an uncertain send).',
    nonWorkingDay: 'none',
    workingDay:
      'the two channels of a notice are read apart on the order’s contact exceptions (E6.5b reads them); a failed send cannot be made',
  },
  {
    walk: 'X119',
    class: 'NEEDS_FIXTURE',
    sentence:
      'A notice to an individual sender with no usable number needs an ad hoc sender’s collected delivery that no arrangement makes, and the portal-only notice to a suspended Vendor is a status notice that only the day-end lane decides.',
    nonWorkingDay: 'none',
    workingDay:
      'a registered Vendor whose portal is suspended (`suspendVendor`) shown as such beside the SMS of a dispute notice on the order’s contact exceptions, through the real operations and not yet walked',
  },
  {
    walk: 'X77',
    class: 'NEEDS_FIXTURE',
    sentence:
      'An individual sender’s telephone correction needs a collected delivery of an ad hoc sender, which `add-collected-delivery` cannot make because it joins a vendor account.',
    nonWorkingDay: 'none',
    workingDay:
      'once the fixture exists, the instruction (`recordContactInstruction`) and its application (`correctOrderRecipient`) on the real screens need no time to pass',
  },
  {
    walk: 'X66',
    class: 'FEASIBLE_NOW',
    sentence:
      'The checker’s page carries the sender’s consent entry since Batch 12 and nothing but the walk is missing: a corridor order on its batch day (E6.3a’s), the maker’s request for a premium day, the recipient’s agreement recorded on a call and a second officer’s decision, since the premium of a recipient-pays order raises the recipient’s portion and the sender’s consent is asked only where the sender’s own portion rises.',
    nonWorkingDay:
      'the corridor order of E6.3a, the maker’s price-changing day request on its days page, the recipient’s agreement recorded on a call and a second officer’s decision on the change of terms, none of which needs a run, a rider or a working day; the sender’s consent entry is reached only on an order the sender pays, made by a payer correction that two officers decide',
    workingDay:
      'the same-price day moved on the order’s days page (E6.4); a price-changing day on a parcel of an approved load cannot be walked for a sender-paying order, which owes the vendor and is not commercially cleared',
  },
  {
    walk: 'X1',
    class: 'NEEDS_LATER_SLICE',
    sentence:
      'A fully vendor-paid order cleared for dispatch needs the vendor’s credit and payment work of SLICE-007, before which the platform clears only a recipient-pays order with a zero vendor portion.',
    nonWorkingDay: 'none',
    workingDay:
      'the refusal of the whole approval for a parcel not yet called, whoever pays, with a recipient-pays order (E6.2b)',
  },
  {
    walk: 'X20',
    class: 'NEEDS_LATER_SLICE',
    sentence: `A station drop or an informal carrier cleared for dispatch needs ${THE_PAYMENT_SLICES}, before which the platform clears none.`,
    nonWorkingDay: 'none',
    workingDay: 'none',
  },
  {
    walk: 'X112',
    class: 'NEEDS_LATER_SLICE',
    sentence: `A doorstep, a station-drop and an informal-carrier stop on one draft need orders of the other lanes cleared for dispatch, which wait for ${THE_PAYMENT_SLICES}.`,
    nonWorkingDay: 'none',
    workingDay: 'none',
  },
  {
    walk: 'X113',
    class: 'NEEDS_LATER_SLICE',
    sentence: `A paid outbound order approved on a mixed run is owed to ${THE_PAYMENT_SLICES}.`,
    nonWorkingDay: 'none',
    workingDay: 'none',
  },
  {
    walk: 'X2',
    class: 'NEEDS_DECISION',
    sentence:
      'Taking a stop off a run needs a predefined reason of the catalogue `DELIVERY_STOP_REMOVAL`, which holds no code until the owner gives one (D-02-42).',
    nonWorkingDay: 'none',
    workingDay:
      'every blocker told together and the whole approval refused for a parcel not called (E6.2b, E6.5a)',
  },
  {
    walk: 'X6',
    class: 'NEEDS_DECISION',
    sentence:
      'Cancelling a run needs a predefined reason of the catalogue `DELIVERY_RUN_CANCELLATION`, which holds no code until the owner gives one (D-02-42).',
    nonWorkingDay: 'none',
    workingDay: 'none',
  },
  {
    walk: 'X44',
    class: 'NEEDS_DECISION',
    sentence:
      'Cancelling a mixed load needs a reason of the cancellation catalogue, which holds no code until the owner gives one (D-02-42), before a parcel can be moved to another rider and the original run reopened.',
    nonWorkingDay: 'none',
    workingDay: 'the mixed load itself, a confirmed parcel and a carried one (E6.5)',
  },
  {
    walk: 'X96',
    class: 'NEEDS_DECISION',
    sentence:
      'Taking the disputed parcel off so that the rest of the run is approved needs a reason of the stop-removal catalogue, which holds no code until the owner gives one (D-02-42), and the act that records a dispute’s resolution is also unbuilt.',
    nonWorkingDay: 'none',
    workingDay:
      'the new dispute that withdraws the approval and holds the parcel, listed as held (E6.5b)',
  },
  {
    walk: 'X3',
    class: 'NEEDS_FIXTURE',
    sentence: `Two unsuccessful delivery-day attempts a quarter of an hour apart cannot be made ${THE_ATTEMPT_CLOCK}.`,
    nonWorkingDay: 'none',
    workingDay:
      'the path of an officer who reached the recipient and a rider who then failed needs no time (an officer’s confirmation, the rider’s miss, the carry chosen with the officer’s own reason) and is not yet walked; the neighbour’s path is walked by E6.5',
  },
  {
    walk: 'X25',
    class: 'NEEDS_FIXTURE',
    sentence: `Two qualifying failures a quarter of an hour apart cannot be made ${THE_ATTEMPT_CLOCK}, and taking the parcel off afterwards needs a removal reason that is not given (D-02-42).`,
    nonWorkingDay: 'none',
    workingDay: 'none',
  },
  {
    walk: 'X92',
    class: 'NEEDS_FIXTURE',
    sentence: `Two unanswered rider calls twenty minutes apart cannot be made ${THE_ATTEMPT_CLOCK}.`,
    nonWorkingDay: 'none',
    workingDay: 'none',
  },
  {
    walk: 'X97',
    class: 'NEEDS_FIXTURE',
    sentence: `Two unsuccessful rider calls twenty minutes apart cannot be made ${THE_ATTEMPT_CLOCK}.`,
    nonWorkingDay: 'none',
    workingDay:
      'the carry as an explicit choice with the officer’s own reason, nothing preselected, on the neighbour’s path (E6.5)',
  },
  {
    walk: 'X105',
    class: 'NEEDS_FIXTURE',
    sentence:
      'Holding a parcel as not recovered is an act of Senior Ops’s tier of the dispatch key, and no arrangement makes such a role (a test-only role of Senior Ops’s grants and that key, labelled fixture authority as `add-dispatch-approver-bundle` is, would serve).',
    nonWorkingDay: 'none',
    workingDay: 'the recall in which every parcel is verified back (E6.5b)',
  },
  {
    walk: 'X30',
    class: 'NEEDS_FIXTURE',
    sentence:
      'The Vendor’s word that it covers the fee is the Vendor’s own act and needs a signed-in Vendor session, which the delivery journeys’ world does not make (the vendor’s browser exists only after the vendor journeys of a whole-list run), and the payer change it waits for needs a second officer.',
    nonWorkingDay: 'none',
    workingDay: 'the held parcel and the other order left unaffected (E6.3b’s calls)',
  },
  {
    walk: 'X62',
    class: 'NEEDS_LATER_SLICE',
    sentence:
      'Additions to a run that has left, with a rider at the hub mid-run, are SLICE-003’s (the door and what follows the start).',
    nonWorkingDay: 'none',
    workingDay: 'none',
  },
  {
    walk: 'X63',
    class: 'NEEDS_LATER_SLICE',
    sentence:
      'The separate acknowledgement of a supplementary load and the receipt of pickups and returns at the hub are SLICE-003’s.',
    nonWorkingDay: 'none',
    workingDay: 'none',
  },
  {
    walk: 'X101',
    class: 'NEEDS_LATER_SLICE',
    sentence:
      'Three additions to a run that has left, approved, released and accepted by the rider, are SLICE-003’s.',
    nonWorkingDay: 'none',
    workingDay: 'none',
  },
  {
    walk: 'X102',
    class: 'NEEDS_LATER_SLICE',
    sentence:
      'A final return’s cash count, its declared cash and its pending MoMo are SLICE-003’s or SLICE-004’s.',
    nonWorkingDay: 'none',
    workingDay: 'none',
  },
  {
    walk: 'X37',
    class: 'NEEDS_LATER_SLICE',
    sentence:
      'The rider who skips NEXT-STOP and declares a return, with custody staying with the rider until the hub confirms, is SLICE-003’s.',
    nonWorkingDay: 'none',
    workingDay: 'none',
  },
  {
    walk: 'X79',
    class: 'NEEDS_LATER_SLICE',
    sentence:
      'A replacement number given after the run was received is handled at the door, which is SLICE-003’s.',
    nonWorkingDay: 'none',
    workingDay:
      'the refusal of `correctOrderRecipient` (`order_dispatched`) after the receipt, walked by E6.2b; the instruction kept and the door’s handling are not walked',
  },
  {
    walk: 'X27',
    class: 'API_LEVEL_RACE',
    sentence: `A callback, a cancellation and an approval close together are ${THE_RACE_PROOF}.`,
    nonWorkingDay: 'none',
    workingDay: 'none',
  },
  {
    walk: 'X39',
    class: 'API_LEVEL_RACE',
    sentence: `A new parcel arriving while the rider acknowledges an old list is ${THE_RACE_PROOF}.`,
    nonWorkingDay: 'none',
    workingDay: 'none',
  },
  {
    walk: 'X43',
    class: 'API_LEVEL_RACE',
    sentence: `A withdrawal racing the rider’s acknowledgement is ${THE_RACE_PROOF}.`,
    nonWorkingDay: 'none',
    workingDay: 'none',
  },
  {
    walk: 'X54',
    class: 'API_LEVEL_RACE',
    sentence: `Two officers approving at once, and a simultaneous retry under another key, are ${THE_RACE_PROOF}.`,
    nonWorkingDay: 'none',
    workingDay:
      'the receipt retried under the same key answering the same receipt (E6.1b, E6.2b), one at a time',
  },
  {
    walk: 'X58',
    class: 'API_LEVEL_RACE',
    sentence: `Two officers allocating the one spare motorcycle at once is ${THE_RACE_PROOF}.`,
    nonWorkingDay: 'none',
    workingDay: 'none',
  },
  {
    walk: 'X100',
    class: 'API_LEVEL_RACE',
    sentence: `The receipt repeated and an obsolete one arriving together are ${THE_RACE_PROOF}.`,
    nonWorkingDay: 'none',
    workingDay:
      'the repeated receipt answering the same receipt and the stale receipt refused, one at a time (E6.1b, E6.2b)',
  },
  {
    walk: 'X108',
    class: 'API_LEVEL_RACE',
    sentence: `The start racing a recall is ${THE_RACE_PROOF}.`,
    nonWorkingDay: 'none',
    workingDay: 'none',
  },
];

/** The walk IDs the declarations name, each once, in the order they first appear. */
export function declaredWalks(rows: readonly BlockedRow[]): string[] {
  return [...new Set(rows.flatMap((row) => row.rows))];
}

/**
 * Whether a text is one plain sentence: one full stop, at its end, once what a code span and a bracket hold is put aside (an identifier like `E6.2b` or a rule in brackets has stops of its own that are no sentence's).
 */
export function isOneSentence(text: string): boolean {
  const bare = text.replaceAll(/`[^`]*`/g, '').replaceAll(/\([^)]*\)/g, '');
  const stops = bare.match(/[.!?](?=\s|$)/g) ?? [];
  return stops.length === 1 && text.trim().endsWith('.');
}

/**
 * **What is wrong with a classification** (an empty list is a classification that holds): every walk ID the declarations name has **a class, and exactly one**; no ID is classified that no declaration names; each class is
 * one of the classes; each ID has **one plain sentence** that says what is missing; each has its two legs (`none` where there is no leg); and a `FEASIBLE_NOW` ID has a leg that can be walked.
 */
export function classificationProblems(
  entries: readonly WalkClassification[],
  declared: readonly string[],
): string[] {
  const problems: string[] = [];
  for (const walk of declared) {
    const mine = entries.filter((entry) => entry.walk === walk);
    if (mine.length === 0) problems.push(`${walk} has no class`);
    if (mine.length > 1) {
      problems.push(
        `${walk} has ${String(mine.length)} classes: ${mine.map((entry) => entry.class).join(', ')}`,
      );
    }
  }
  for (const entry of entries) {
    if (!declared.includes(entry.walk)) {
      problems.push(`${entry.walk} is classified and no walk declares it`);
    }
    if (!(WALK_CLASSES as readonly string[]).includes(entry.class)) {
      problems.push(`${entry.walk} has the class "${entry.class}", which is none of the classes`);
    }
    if (
      !isOneSentence(entry.sentence) ||
      entry.sentence.trim().length < 30 ||
      entry.sentence.length > 480
    ) {
      problems.push(
        `${entry.walk} has no sentence of its own that says what is missing in one plain sentence`,
      );
    }
    if (entry.nonWorkingDay.trim() === '' || entry.workingDay.trim() === '') {
      problems.push(`${entry.walk} does not say its legs (\`none\` where it has none)`);
    }
    if (
      entry.class === 'FEASIBLE_NOW' &&
      entry.nonWorkingDay.trim().startsWith('none') &&
      entry.workingDay.trim().startsWith('none')
    ) {
      problems.push(`${entry.walk} is feasible now and names no leg that can be walked`);
    }
  }
  return problems;
}

/** The class of a walk ID. */
export function classOf(walk: string): WalkClass | undefined {
  return WALK_CLASSIFICATION.find((entry) => entry.walk === walk)?.class;
}

/** How many walk IDs each class holds, as the lines of a report (every class, the empty ones with 0). */
export function classificationLines(entries: readonly WalkClassification[]): string[] {
  return WALK_CLASSES.map(
    (name) => `${name}: ${String(entries.filter((entry) => entry.class === name).length)}`,
  );
}

/** The title of the skipped step of a walk ID: the ID and its class (the sentence is the reason the step is skipped with). */
export function walkStepTitle(entry: WalkClassification): string {
  return `${entry.walk} (${entry.class})`;
}

/**
 * What kind of annotation a skipped step carries: **`not-yet-walked`** for a walk that can be walked and is not yet written (it is not blocked), **`proved-at-the-api`** for a race (no browser walks it), and **`blocked`**
 * for every other: so that the report tells a walk that is waiting for someone from a walk that is waiting for a day, a decision, a fixture or a slice.
 */
export function annotationTypeOf(
  entry: WalkClassification,
): 'not-yet-walked' | 'proved-at-the-api' | 'blocked' {
  if (entry.class === 'FEASIBLE_NOW') return 'not-yet-walked';
  if (entry.class === 'API_LEVEL_RACE') return 'proved-at-the-api';
  return 'blocked';
}

/**
 * **The report of the skipped step of a walk ID**: its class, its one sentence, its two legs and, from the declarations that name it, the criteria the walk would prove (each once) and the database tests that prove it
 * at the API today, or to whom it is owed.
 */
export function describeClassifiedWalk(
  entry: WalkClassification,
  rows: readonly BlockedRow[],
): string {
  const named = rows.filter((row) => row.rows.includes(entry.walk));
  const criteria = [...new Set(named.flatMap((row) => row.criteria))];
  const proof = [...new Set(named.flatMap((row) => row.proof))];
  const owed = [...new Set(named.flatMap((row) => (row.owedTo === undefined ? [] : [row.owedTo])))];
  const proofText =
    proof.length > 0
      ? `proved at the API by ${proof.join(', ')}`
      : owed.length > 0
        ? `owed to ${owed.join('; ')}`
        : 'no proof is named';
  return `${entry.walk} (${entry.class}): ${entry.sentence} On a day the hub does not work: ${entry.nonWorkingDay}. On a working day: ${entry.workingDay}. Criteria: ${criteria.join(', ')}; ${proofText}.`;
}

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
