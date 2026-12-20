import { useState } from 'react';

import { Alert } from '../../../../components/ui/alert/Alert';
import { Button } from '../../../../components/ui/button/Button';
import { Checkbox } from '../../../../components/ui/checkbox/Checkbox';
import { DescriptionList } from '../../../../components/ui/description-list/DescriptionList';
import { Field } from '../../../../components/ui/field/Field';
import { Link } from '../../../../components/ui/link/Link';
import { MoneyAmount } from '../../../../components/ui/money/MoneyAmount';
import { Panel } from '../../../../components/ui/panel/Panel';
import { StatusBadge } from '../../../../components/ui/status-badge/StatusBadge';
import { Textarea } from '../../../../components/ui/textarea/Textarea';
import { useApiClient } from '../../../../platform/api/api-client';
import {
  approveDeliveryRunLoad,
  LoadRefusal,
  withdrawDeliveryRunApproval,
} from '../../../../platform/dispatch/run-commands';
import type {
  BlockerView,
  RefusedCheckView,
  RunRecord,
  RunView,
} from '../../../../platform/dispatch/run-shape';
import { problemOf } from '../../../../platform/problem/problem-copy';
import { formatInstant } from '../../../../platform/time/format-time';
import { LoadActDialog } from './LoadActDialog';
import { ReleaseControl, type ReleaseAct } from './ReleaseControl';
import { callPathOf } from './RunStops';
import {
  APPROVAL_STATE_MAP,
  CARRY_PATH_WORDS,
  CHECKS_UNREAD_WORDS,
  checksUnread,
  END_CAUSE_WORDS,
  LOAD_BADGE_MAP,
  loadBadgeOf,
  loadFactsOf,
  loadStandingOf,
  NEXT_ACTION_WORDS,
  referenceOf,
  ruleText,
  visitOf,
} from './run-presentation';

/**
 * The review of a run's load (SLICE-002, E4 R13; Round 6 §6.3; D1; D-02-22; D-02-33): **every current blocker together**, each with the reference of its parcel, its rule and the next permitted act; the
 * carry the server offers for a parcel nobody reached, **chosen by the officer with a reason of their own and never preselected**; the approval, on the version of the run and the `review_token` the officer
 * was shown; and, when an attempt is refused, **the whole of the answer** beside the facts as they now are, so that what failed then and what stands now are told apart.
 *
 * The page decides nothing. Which parcels may be carried, which rule stands and what comes next are the server's (`blockers`, `carry_paths`, `next_action`); a hard hold or a dispute is offered no carry at
 * all, and the only way past it is the act the blocker names. The read of the run is the only history the page keeps: **the server records a refused attempt but no read gives it back**, so the answer to the
 * last attempt is held in this page's memory until the page is left, and nothing of it is written to a storage.
 */

/** The parcel a blocker is of, by the code a person says aloud, or the run itself when it is of the run. */
export function blockerReference(
  run: RunView,
  blocker: Pick<BlockerView, 'stop_id' | 'order_id'>,
): string {
  if (blocker.stop_id === null && blocker.order_id === null) return 'The run';
  return referenceOf(run, blocker);
}

/** The parcels the server offers a carry for: a blocker of a parcel with a path its facts meet. **Nothing is offered while the checks are unread**: an offer is the server's, and none was read. */
export const carryOffers = (run: RunView): readonly BlockerView[] =>
  (run.blockers ?? []).filter(
    (blocker) =>
      blocker.code === 'DISPATCH_NOT_CLEARED' &&
      blocker.stop_id !== null &&
      blocker.carry_paths.length > 0,
  );

/** What the page may do about a blocker, by the permissions of the session: the acts of planning open their own dialogs; the rest are links or words. */
export interface BlockerActs {
  readonly canEdit: boolean;
  readonly canAssign: boolean;
  readonly onTakeOff?: (stopIds: readonly string[]) => void;
  /**
   * **The release for calls, as the page decided it** (Batch 12, finding F): the same offer, the same words and the same act as the control at the head of the page, so that the two cannot disagree. A
   * session that may not release is given none.
   */
  readonly release?: ReleaseAct;
  readonly onAssign?: () => void;
  readonly onAdd?: () => void;
}

function BlockerAction({
  run,
  blocker,
  acts,
}: {
  readonly run: RunView;
  readonly blocker: BlockerView;
  readonly acts: BlockerActs | undefined;
}) {
  const stop = run.stops.find((each) => each.id === blocker.stop_id);
  const reference = blockerReference(run, blocker);
  switch (blocker.next_action) {
    case 'CALL_RECIPIENT':
    case 'RESOLVE_CALL_OUTCOME':
      return blocker.order_id === null ? null : (
        <Link to={callPathOf(run, blocker.order_id)}>
          {`${NEXT_ACTION_WORDS[blocker.next_action]}: ${reference}`}
        </Link>
      );
    case 'REMOVE_STOP':
    case 'CHOOSE_CARRY_OR_REMOVE':
      return acts?.canEdit === true && acts.onTakeOff !== undefined && stop !== undefined ? (
        <Button
          type="button"
          variant="secondary"
          onClick={() => {
            acts.onTakeOff?.(visitOf(run, stop).map((mate) => mate.id));
          }}
        >
          {`Take ${reference} off the run`}
        </Button>
      ) : null;
    case 'RELEASE_FOR_CALLS':
      // Whether the run may be released now is the page's one answer (`releaseOfferOf`), drawn here as it is at the head of the page: never worked out from the blocker alone.
      return acts?.release === undefined ? null : (
        <ReleaseControl act={acts.release} variant="secondary" showWords />
      );
    case 'ASSIGN_RIDER':
    case 'CHANGE_MOTORCYCLE_OR_RIDER':
      return acts?.canAssign === true && acts.onAssign !== undefined ? (
        <Button type="button" variant="secondary" onClick={acts.onAssign}>
          {run.assigned_rider_id === null ? 'Assign a rider' : 'Give the run to another rider'}
        </Button>
      ) : null;
    case 'ADD_STOPS':
      return acts?.canEdit === true && acts.onAdd !== undefined ? (
        <Button type="button" variant="secondary" onClick={acts.onAdd}>
          Add parcels
        </Button>
      ) : null;
    case 'CHECK_IN_RIDER':
      return <a href="#readiness">Open the rider’s check-in</a>;
    case 'RESOLVE_REPORT':
      return <a href="#reports">Open the reports against the load</a>;
    default:
      // The rest are done where they are decided (the intake, the payment, a change of terms, the day's end): the words say which, and the run's page offers no act that is not its own.
      return null;
  }
}

/** How the page reads the checks again: whether a read is on its way, and the retry. */
export interface ChecksRead {
  readonly reading: boolean;
  readonly onRead: () => unknown;
}

/**
 * **What the page says when it does not know what blocks the approval** (B9-03): the answer of an act that edited the run does not carry the checks, and the page reads them at once. Until a read has told,
 * the sentence is never "nothing is in the way": it says the checks have not been read since the change, and, when the read could not be had, that the change was saved and the checks can be read again.
 * Every act that depends on the checks (the approval, the receipt) is off until they are read.
 */
export function ChecksNotRead({ read }: { readonly read: ChecksRead }) {
  return (
    <Panel title={CHECKS_UNREAD_WORDS.title}>
      {read.reading ? (
        <p role="status">{CHECKS_UNREAD_WORDS.reading}</p>
      ) : (
        <>
          <Alert variant="danger" announce>
            <p>{CHECKS_UNREAD_WORDS.saved}</p>
          </Alert>
          <Button
            type="button"
            variant="secondary"
            onClick={() => {
              void read.onRead();
            }}
          >
            {CHECKS_UNREAD_WORDS.retry}
          </Button>
        </>
      )}
    </Panel>
  );
}

/**
 * **Every current blocker above the parcel list**, each with its reference, its rule in words and the next permitted act. A blocker that offers a carry says that the carry is chosen below, with a reason;
 * one that offers none says there is no override. The list is the server's read of the run now and is refreshed with the run. **A draft whose checks were not read says so** (`ChecksNotRead`), and is never
 * drawn as one with nothing in the way: the absence of this panel means that the read found nothing, and that is all it means.
 */
export function RunBlockers({
  run,
  acts,
  openRunLink,
  read,
}: {
  readonly run: RunView;
  readonly acts?: BlockerActs;
  /** A review of several runs sends the officer to the run's own page for the act a blocker names. */
  readonly openRunLink?: string;
  /** How the checks are read again, when the page holds an answer that did not carry them. */
  readonly read: ChecksRead;
}) {
  if (checksUnread(run)) return <ChecksNotRead read={read} />;
  if (run.state !== 'DRAFT' || run.blockers === null || run.blockers.length === 0) return null;
  const count = run.blockers.length;
  return (
    <Panel
      title={`Not ready to approve: ${String(count)} ${count === 1 ? 'thing needs' : 'things need'} attention`}
    >
      <ul className="dispatch-run-blockers" aria-label="What keeps the load from being approved">
        {run.blockers.map((blocker, index) => (
          <li
            key={`${blocker.rule}:${blocker.stop_id ?? blocker.order_id ?? 'run'}:${String(index)}`}
          >
            <p>
              <strong>{blockerReference(run, blocker)}</strong>
              {`: ${ruleText(blocker.rule)}`}
            </p>
            <p>
              {blocker.carry_paths.length > 0 && blocker.code === 'DISPATCH_NOT_CLEARED'
                ? `You may carry it with a reason of your own (${blocker.carry_paths.map((path) => CARRY_PATH_WORDS[path] ?? path).join('; ')}), or take it off.`
                : blocker.code === 'DISPATCH_NOT_CLEARED' &&
                    blocker.next_action === 'RESOLVE_CALL_OUTCOME'
                  ? 'No carry is offered for this parcel. Resolve what the call left open.'
                  : `${NEXT_ACTION_WORDS[blocker.next_action]}.`}
            </p>
            <BlockerAction run={run} blocker={blocker} acts={acts} />
          </li>
        ))}
      </ul>
      {openRunLink === undefined ? null : (
        <p>
          <Link to={openRunLink}>Open the run to act on these</Link>
        </p>
      )}
    </Panel>
  );
}

/** What the last refused attempt was told, kept in the page's memory: never in a storage, and gone when the page is. */
export interface LastRefusal {
  readonly at: string;
  readonly code: string | undefined;
  readonly message: string;
  readonly reference: string | undefined;
  readonly checks: readonly RefusedCheckView[];
}

/** Whether a check of an earlier attempt is still a blocker of the run as it reads now: the same rule at the same parcel. `undefined` when the checks have not been read, which is neither. */
const stillStands = (run: RunView, check: RefusedCheckView): boolean | undefined =>
  run.blockers?.some(
    (blocker) =>
      blocker.rule === check.rule &&
      (blocker.stop_id === check.stop_id ||
        (blocker.stop_id === null && blocker.order_id === check.order_id)),
  );

/**
 * **The whole of a refused attempt**: every check that failed, each with its parcel and its rule, and whether it still stands in the run as it reads now. The earlier attempt and the present blockers are
 * two different things and are told as two: a check that no longer stands says so.
 */
export function RefusalPanel({
  run,
  refusal,
  onDismiss,
}: {
  readonly run: RunView;
  readonly refusal: LastRefusal;
  readonly onDismiss: () => void;
}) {
  return (
    <Panel title="The last attempt to approve was refused" region>
      <Alert variant="danger">
        <p>{refusal.message}</p>
        {refusal.reference === undefined ? null : <p>{`Reference: ${refusal.reference}`}</p>}
      </Alert>
      {refusal.checks.length === 0 ? null : (
        <ul className="dispatch-run-blockers" aria-label="Checks that failed in the last attempt">
          {refusal.checks.map((check, index) => (
            <li key={`${check.rule}:${check.stop_id ?? check.order_id ?? 'run'}:${String(index)}`}>
              <p>
                <strong>{blockerReference(run, check)}</strong>
                {`: ${ruleText(check.rule)}`}
              </p>
              <p>
                {stillStands(run, check) === undefined
                  ? 'The checks have not been read since, so whether this still stands is not known.'
                  : stillStands(run, check) === true
                    ? 'This still stands: it is in the list above.'
                    : 'This no longer stands in the run as it reads now.'}
                {check.carry_paths.length === 0
                  ? ''
                  : ` A carry was on offer: ${check.carry_paths.map((path) => CARRY_PATH_WORDS[path] ?? path).join('; ')}.`}
              </p>
            </li>
          ))}
        </ul>
      )}
      <p>{`Told at ${formatInstant(refusal.at) ?? refusal.at}. Nothing was approved.`}</p>
      <Button type="button" variant="secondary" onClick={onDismiss}>
        Clear this
      </Button>
    </Panel>
  );
}

/** What the officer chose to carry, parcel by parcel with their own reason, and the token of the run it was chosen on. */
interface Choices {
  readonly token: string | null;
  readonly kept: Readonly<Record<string, string | undefined>>;
}

const NO_CHOICES: Choices['kept'] = {};

/** What the approval is sent as: the run, the version and the review token the question was opened on, and the carry the officer chose for each parcel the server offered one for. */
interface ApproveCommand {
  readonly runId: string;
  readonly version: string;
  readonly token: string;
  readonly kept: readonly { readonly stop_id: string; readonly reason: string }[];
}

/** What the withdrawal is sent as. */
interface WithdrawCommand {
  readonly runId: string;
  readonly version: string;
  readonly reason: string;
}

/** The question the panel is asking, **with the record it was opened on**: what it sends is that record's, and it is not answerable once the page reads another load (`LoadActDialog`). */
type Asked =
  | {
      readonly kind: 'approve';
      readonly opened: RunRecord;
      readonly token: string;
      readonly kept: ApproveCommand['kept'];
    }
  | { readonly kind: 'withdraw'; readonly opened: RunRecord };

/** The withdrawal's question: its reason is the officer's words about this load, and is asked afresh each time the question is opened. */
function WithdrawDialog({
  opened,
  now,
  onDone,
  onCancel,
  onReload,
}: {
  readonly opened: RunRecord;
  readonly now: RunRecord;
  readonly onDone: (record: RunRecord) => void;
  readonly onCancel: () => void;
  readonly onReload: () => unknown;
}) {
  const client = useApiClient();
  const [reason, setReason] = useState('');
  const [reasonError, setReasonError] = useState<string | undefined>(undefined);
  return (
    <LoadActDialog<WithdrawCommand, RunRecord>
      title="Withdraw the approval?"
      consequence={
        <p>The load is no longer approved. Nothing moves: the parcels stay where they are.</p>
      }
      confirmLabel="Withdraw the approval"
      confirmVariant="danger"
      operation="withdrawDeliveryRunApproval"
      retryable
      openedOn={loadFactsOf(opened)}
      now={loadFactsOf(now)}
      build={() => {
        if (reason.trim() === '') {
          setReasonError('Say why the approval is withdrawn.');
          return undefined;
        }
        return { runId: opened.run.id, version: opened.etag, reason: reason.trim() };
      }}
      send={(command, key) =>
        withdrawDeliveryRunApproval(client, command.runId, command.version, command.reason, key)
      }
      onDone={onDone}
      onCancel={onCancel}
      onReload={onReload}
    >
      <Field
        label="Why it is withdrawn"
        required
        {...(reasonError === undefined ? {} : { error: reasonError })}
      >
        <Textarea
          name="reason"
          rows={3}
          maxLength={500}
          value={reason}
          onChange={(event) => {
            setReason(event.target.value);
            setReasonError(undefined);
          }}
        />
      </Field>
    </LoadActDialog>
  );
}

/** What the live approval judged, parcel by parcel: how each was cleared, and what it may collect. */
function ApprovedParcels({ run }: { readonly run: RunView }) {
  const approval = run.approval;
  if (approval === null || approval.parcels.length === 0) return null;
  return (
    <ul className="dispatch-run-approved" aria-label="Parcels the approval judged">
      {approval.parcels.map((parcel) => (
        <li key={parcel.stop_id}>
          <strong>{referenceOf(run, { stop_id: parcel.stop_id })}</strong>
          {parcel.clearance === 'RIDER_CONFIRMED'
            ? ': confirmed by the rider on the day.'
            : `: carried by the office. ${parcel.kept_reason ?? ''}`.trimEnd()}
          {parcel.clearance === 'CARRIED' && parcel.kept_paths.length > 0
            ? ` (${parcel.kept_paths.map((path) => CARRY_PATH_WORDS[path] ?? path).join('; ')})`
            : ''}
          {parcel.evidence_attempt_ids.length === 0
            ? ''
            : ` ${String(parcel.evidence_attempt_ids.length)} ${parcel.evidence_attempt_ids.length === 1 ? 'call is' : 'calls are'} kept as its evidence.`}
        </li>
      ))}
    </ul>
  );
}

export interface RunApprovalProps {
  readonly record: RunRecord;
  /** The session holds the key of the approval and of everything else of the load: a reader keeps every read and is offered no act. */
  readonly canDispatch: boolean;
  readonly onAnswered: (record: RunRecord) => void;
  /** The run is not as it was read: the page reads it again. */
  readonly onReload: () => unknown;
  /** An attempt was refused: its whole answer, for the page to keep beside the run as it now reads. */
  readonly onRefused: (refusal: LastRefusal) => void;
  /** A success of the approval or the withdrawal: the page's words for it. */
  readonly onNotice?: (text: string) => void;
}

/**
 * The approval of a draft's load on the run's page, and the same panel for each run of a review of several. **Nothing is preselected**: a carry is a choice of the officer, parcel by parcel, with a reason of
 * their own, offered only where the server offered a path; **the approval is asked only when nothing stands in the way that the choices do not cover** (the page decides nothing: it is the server's own list
 * of blockers, read now). A choice is **cleared when the facts it was made on change** (the `review_token` moves), so that an obsolete choice is never sent. A live approval is withdrawn with a reason; it ends
 * of itself with any change of what it judged, and a pure reorder leaves it standing.
 */
export function RunApprovalPanel({
  record,
  canDispatch,
  onAnswered,
  onReload,
  onRefused,
  onNotice,
}: RunApprovalProps) {
  const { run } = record;
  const client = useApiClient();
  const offers = carryOffers(run);
  // What the officer chose is of the facts they were shown: it is kept with the token of the run it was made on, and **a choice made on another token is not a choice** (a call, a hold, a rider or the stops
  // changed). It is worked out from the two and never carried over, so that an obsolete choice cannot be sent and the officer is told that it was let go.
  const [choices, setChoices] = useState<Choices>({ token: run.review_token, kept: NO_CHOICES });
  const standing = choices.token === run.review_token;
  const kept = standing ? choices.kept : NO_CHOICES;
  // What was not read is not nothing: the approval waits for a read that told, and says so. A token that is missing because the checks were not read is no change of the facts, so nothing is told cleared.
  const unread = run.blockers === null;
  const obsolete =
    !unread && !standing && Object.values(choices.kept).some((text) => text !== undefined);
  const choose = (next: Choices['kept']) => {
    setChoices({ token: run.review_token, kept: next });
  };
  const [missing, setMissing] = useState<ReadonlySet<string>>(new Set());
  const [asked, setAsked] = useState<Asked | undefined>(undefined);

  // Where the load stands is decided once (`loadStandingOf`): an approval stands, or it does not, and one whose day has ended is offered no withdrawal and no second approval over it.
  const loadStanding = loadStandingOf(run);
  const badge = loadBadgeOf(run);
  const live = loadStanding === 'live' ? run.approval : null;
  const covered = (blocker: BlockerView): boolean =>
    blocker.stop_id !== null &&
    blocker.code === 'DISPATCH_NOT_CLEARED' &&
    blocker.carry_paths.length > 0 &&
    kept[blocker.stop_id] !== undefined;
  const uncovered = (run.blockers ?? []).filter((blocker) => !covered(blocker));
  const isDraft = run.state === 'DRAFT';
  const released = run.released_for_confirmation_at !== null;
  // A load is asked for its approval when nothing stands: none was made, it ended, or it was recalled.
  const askable =
    loadStanding === 'none' || loadStanding === 'ended' || loadStanding === 'recalled';

  const approvalRows = (
    <>
      {run.approval !== null && (loadStanding === 'live' || loadStanding === 'expired') ? (
        <>
          <p>
            {badge === undefined ? null : <StatusBadge status={badge} map={LOAD_BADGE_MAP} />}{' '}
            {`Approved ${formatInstant(run.approval.approved_at) ?? run.approval.approved_at}. The hub keeps custody of the parcels until the rider acknowledges them.`}
          </p>
          {loadStanding === 'expired' ? (
            <Alert variant="danger" announce>
              <p>The day of this approval has ended, so it no longer stands.</p>
            </Alert>
          ) : null}
          <ApprovedParcels run={run} />
        </>
      ) : null}
      {run.approval !== null && loadStanding !== 'live' && loadStanding !== 'expired' ? (
        <p>
          <StatusBadge status={run.approval.state} map={APPROVAL_STATE_MAP} />{' '}
          {run.approval.ended_cause === null ? '' : `${END_CAUSE_WORDS[run.approval.ended_cause]}.`}
          {run.approval.end_note === null || run.approval.end_note === ''
            ? ''
            : ` ${run.approval.end_note}`}
        </p>
      ) : null}
    </>
  );

  return (
    <Panel title="Approval of the load">
      <DescriptionList
        items={[
          {
            label: 'Parcels',
            value: run.parcel_count === null ? 'Not told' : String(run.parcel_count),
          },
          {
            label: 'Visits',
            value: run.visit_count === null ? 'Not told' : String(run.visit_count),
          },
          {
            label: 'Possible collection',
            value:
              run.possible_collection_minor === null ? (
                'Not told'
              ) : (
                <span>
                  <MoneyAmount amountMinor={run.possible_collection_minor} currency="GHS" />
                  {' · what the recipients may owe at the door; nothing has been collected'}
                </span>
              ),
          },
        ]}
      />
      {approvalRows}
      {obsolete ? (
        <Alert variant="danger" announce>
          <p>
            The facts changed, so the choices you made were cleared. Look at the run again and
            choose again.
          </p>
        </Alert>
      ) : null}
      {!isDraft || !released || !askable || !canDispatch ? null : (
        <>
          {offers.length === 0 ? null : (
            <fieldset className="dispatch-run-choices">
              <legend>Parcels you may carry with a reason</legend>
              <p>
                Nothing is carried unless you choose it, parcel by parcel, and give your own reason.
              </p>
              {offers.map((offer) => {
                const stopId = offer.stop_id ?? '';
                const on = kept[stopId] !== undefined;
                return (
                  <div key={stopId} id={`carry-${stopId}`}>
                    <Checkbox
                      label={`Carry ${blockerReference(run, offer)} without the rider’s call`}
                      help={offer.carry_paths
                        .map((path) => CARRY_PATH_WORDS[path] ?? path)
                        .join('; ')}
                      checked={on}
                      onChange={(event) => {
                        choose({ ...kept, [stopId]: event.target.checked ? '' : undefined });
                        setMissing(new Set());
                      }}
                    />
                    {on ? (
                      <Field
                        label={`Why ${blockerReference(run, offer)} is carried`}
                        required
                        {...(missing.has(stopId)
                          ? { error: 'Give your reason for carrying this parcel.' }
                          : {})}
                      >
                        <Textarea
                          name={`reason-${stopId}`}
                          rows={2}
                          maxLength={500}
                          value={kept[stopId] ?? ''}
                          onChange={(event) => {
                            choose({ ...kept, [stopId]: event.target.value });
                            setMissing(new Set());
                          }}
                        />
                      </Field>
                    ) : null}
                  </div>
                );
              })}
            </fieldset>
          )}
          <div className="dispatch-run-acts">
            <Button
              type="button"
              disabled={unread || uncovered.length > 0 || run.review_token === null}
              onClick={() => {
                const empty = Object.entries(kept).filter(([, text]) => text?.trim() === '');
                if (empty.length > 0) {
                  setMissing(new Set(empty.map(([id]) => id)));
                  return;
                }
                const token = run.review_token;
                if (token === null) return;
                // The question is of the record and the choices of this moment, and is sent as they are: only a carry the server offers in the run as it reads now (a choice made for a parcel it no longer
                // offers is not sent), on the version and the token of this record.
                setAsked({
                  kind: 'approve',
                  opened: record,
                  token,
                  kept: offers.flatMap((offer) => {
                    const text = kept[offer.stop_id ?? ''];
                    return offer.stop_id === null || text === undefined
                      ? []
                      : [{ stop_id: offer.stop_id, reason: text.trim() }];
                  }),
                });
              }}
            >
              Approve the load
            </Button>
            {unread ? (
              <p>{CHECKS_UNREAD_WORDS.inApproval}</p>
            ) : uncovered.length === 0 ? null : (
              <p>{`Not approved yet: ${String(uncovered.length)} ${uncovered.length === 1 ? 'thing needs' : 'things need'} attention above.`}</p>
            )}
          </div>
        </>
      )}
      {live === null || !canDispatch || !isDraft ? null : (
        <div className="dispatch-run-acts">
          <Button
            type="button"
            variant="secondary"
            onClick={() => {
              setAsked({ kind: 'withdraw', opened: record });
            }}
          >
            Withdraw the approval
          </Button>
        </div>
      )}
      {asked?.kind === 'approve' ? (
        <LoadActDialog<ApproveCommand, RunRecord>
          title="Approve this load?"
          consequence={
            <p>
              The approval judges every parcel as shown now. It moves nothing: the hub keeps custody
              until the rider acknowledges the load, and any change of what was judged ends the
              approval.
            </p>
          }
          confirmLabel="Approve the load"
          operation="approveDeliveryRunLoad"
          retryable
          openedOn={loadFactsOf(asked.opened)}
          now={loadFactsOf(record)}
          build={() => ({
            runId: asked.opened.run.id,
            version: asked.opened.etag,
            token: asked.token,
            kept: asked.kept,
          })}
          send={async (command, key) => {
            try {
              return await approveDeliveryRunLoad(
                client,
                command.runId,
                command.version,
                {
                  review_token: command.token,
                  // The page asks only while no approval stands (a standing one is withdrawn first, or ended by the facts), so it replaces none: one that stands unseen is the server's `approval_replaced`.
                  replaces: null,
                  ...(command.kept.length === 0 ? {} : { kept: [...command.kept] }),
                },
                key,
              );
            } catch (failure) {
              if (failure instanceof LoadRefusal) {
                // The words of the table, never the failure's own message: that one is built from the status and the code for a log, and is no text for an officer.
                const problem = problemOf(failure, { operation: 'approveDeliveryRunLoad' });
                onRefused({
                  at: new Date().toISOString(),
                  code: failure.code,
                  message: problem.message,
                  reference: failure.requestId,
                  checks: failure.checks,
                });
              }
              throw failure;
            }
          }}
          onDone={(next) => {
            setAsked(undefined);
            choose(NO_CHOICES);
            onAnswered(next);
            onNotice?.(
              'The load is approved. The hub keeps the parcels until the rider acknowledges them.',
            );
          }}
          onCancel={() => {
            setAsked(undefined);
          }}
          onReload={() => {
            // The facts the officer approved on are not the facts now: the question closes, so that the run is looked at again and the approval is asked for on purpose.
            setAsked(undefined);
            return onReload();
          }}
        />
      ) : null}
      {asked?.kind === 'withdraw' ? (
        <WithdrawDialog
          opened={asked.opened}
          now={record}
          onDone={(next) => {
            setAsked(undefined);
            onAnswered(next);
            onNotice?.('The approval was withdrawn.');
          }}
          onCancel={() => {
            setAsked(undefined);
          }}
          onReload={() => {
            setAsked(undefined);
            return onReload();
          }}
        />
      ) : null}
    </Panel>
  );
}
