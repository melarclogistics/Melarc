import type { UseQueryResult } from '@tanstack/react-query';
import { useEffect, useLayoutEffect, useRef, useState, type SubmitEvent } from 'react';
import { useParams } from 'react-router';

import { Alert } from '../../../components/ui/alert/Alert';
import { Button } from '../../../components/ui/button/Button';
import { ButtonLink } from '../../../components/ui/button/ButtonLink';
import { CardFacts } from '../../../components/ui/card-facts/CardFacts';
import { ConfirmationDialog } from '../../../components/ui/confirmation/ConfirmationDialog';
import { DataTable, type DataColumn } from '../../../components/ui/data-table/DataTable';
import { DescriptionList } from '../../../components/ui/description-list/DescriptionList';
import { Field } from '../../../components/ui/field/Field';
import { ForbiddenPage } from '../../../components/ui/forbidden-state/ForbiddenState';
import { focusFirstInvalid } from '../../../components/ui/form/use-submission';
import { Link } from '../../../components/ui/link/Link';
import { PageHeader } from '../../../components/ui/page-header/PageHeader';
import { Panel } from '../../../components/ui/panel/Panel';
import { RadioGroup } from '../../../components/ui/radio/RadioGroup';
import { drawnData, ReadState, RefreshFailed } from '../../../components/ui/read-state/ReadState';
import { ReasonSelect } from '../../../components/ui/reason-select/ReasonSelect';
import { Skeleton } from '../../../components/ui/skeleton/Skeleton';
import { StatusBadge } from '../../../components/ui/status-badge/StatusBadge';
import { Textarea } from '../../../components/ui/textarea/Textarea';
import { RecordPage } from '../../../components/ui/templates/RecordPage';
import { cannotText } from '../../../platform/problem/capability-words';
import { copyFor, problemOf } from '../../../platform/problem/problem-copy';
import { useReasonDefinitions } from '../../../platform/reasons/reason-definitions';
import type { RiderDecision } from '../../../platform/rider/rider-commands';
import type {
  RiderApplicationView,
  RiderDetailView,
  RiderDeviceView,
} from '../../../platform/rider/rider-shape';
import {
  useRider,
  useRiderOnboardingActs,
  type RiderRecord,
} from '../../../platform/rider/use-rider-queries';
import { useSignedInSession } from '../../../platform/session/use-permissions';
import { formatInstant } from '../../../platform/time/format-time';
import { hubNameOf } from '../staff/staff-presentation';
import { UUID } from '../staff/WithProfile';
import { NOTE_LIMIT, noteRefused } from './rider-note';
import {
  actedBy,
  deviceSentence,
  mayBindDevice,
  noBindingSentence,
  pinSentence,
  readinessSentence,
  registeredBySentence,
  RIDER_DEVICE_STATUS_MAP,
  RIDER_ONBOARDING_WORDS,
  RIDER_STATUS_MAP,
  statusSentence,
} from './rider-presentation';
import { RiderStandingPanel } from './RiderStandingPanel';
import './riders.css';

/** The operation of the decision (SLICE-009), whose words the refusals and the field marks are. */
const DECIDE = 'approveRiderIdentity';
const WORDS = RIDER_ONBOARDING_WORDS.record;

/**
 * The way back from the rider's page, in every state of it (loading, read, not found): the roster, as one link above the heading, which a person who has pressed it while the rider was on its
 * way does not lose to the page replacing it. A record page has this and no breadcrumb; the tasks on the rider (the device pages) have the breadcrumb of their parents and no such link.
 */
function BackToRiders() {
  return (
    <p className="rider-back">
      <Link to="/admin/riders">Back to riders</Link>
    </p>
  );
}

/** Focus to the heading when a page replaces the one that was loading in the same place (see `WithProfile`). */
function useFocusFallenToHeading(): void {
  useLayoutEffect(() => {
    const active = document.activeElement;
    if (active === null || active === document.body)
      document.querySelector<HTMLElement>('h1')?.focus();
  }, []);
}

export function RiderNotFound() {
  useFocusFallenToHeading();
  return (
    <>
      <title>Rider not found · Melarc Ops Portal</title>
      <PageHeader title="Rider not found" />
      <p>{copyFor({ operation: 'getRider', code: 'NOT_FOUND' })}</p>
      <BackToRiders />
    </>
  );
}

export function RiderOutsideHubs() {
  useFocusFallenToHeading();
  return <ForbiddenPage kind="outside-hubs" />;
}

export function RiderNoAccess() {
  useFocusFallenToHeading();
  return <ForbiddenPage kind="permission-missing" permission="dispatch.read" />;
}

/** One device of the rider as a card, for a room too narrow for the columns: its status, then the facts, each a label and its value (`CardFacts`). */
function DeviceCard({ device }: { readonly device: RiderDeviceView }) {
  return (
    <CardFacts
      head={<StatusBadge status={device.status} map={RIDER_DEVICE_STATUS_MAP} />}
      facts={[
        { label: 'Registered', value: registeredAt(device) },
        { label: 'Registered by', value: registeredBySentence(device) },
      ]}
    />
  );
}

const registeredAt = (device: RiderDeviceView): string =>
  device.registered_at === undefined
    ? 'Not recorded'
    : (formatInstant(device.registered_at) ?? 'Not recorded');

const DEVICE_COLUMNS: readonly DataColumn<RiderDeviceView>[] = [
  {
    id: 'status',
    header: 'Status',
    rowHeader: true,
    cell: (row) => <StatusBadge status={row.status} map={RIDER_DEVICE_STATUS_MAP} />,
  },
  { id: 'registered', header: 'Registered', cell: (row) => registeredAt(row) },
  { id: 'by', header: 'Registered by', cell: (row) => registeredBySentence(row) },
];

/**
 * The reason of a rejection **in the catalogue's words, never as its code** (SLICE-009): the reasons of the rejecting branch are read for a session that may read them, and a code the
 * catalogue no longer offers, or one whose words cannot be read, is said as that.
 */
function RejectionReason({ code }: { readonly code: string }) {
  const me = useSignedInSession();
  const mayRead = me?.holds('settings.reason.read') === true;
  const reasons = useReasonDefinitions('approveRiderIdentity', 'APPROVAL_REJECTED', mayRead);
  if (!mayRead || reasons.status === 'error') return <>{WORDS.reasonUnread}</>;
  if (reasons.status === 'pending') return <>{WORDS.reasonLoading}</>;
  return <>{reasons.data.find((reason) => reason.code === code)?.label ?? WORDS.reasonRetired}</>;
}

/**
 * Who made the rider and who decided it, for a reader whose answer has the application (SLICE-009): *Made by* and *Decided by*, by name and moment. **The label is *Decided by* whatever
 * the outcome**, and the outcome is the status in the header, so a rejection never reads as an approval.
 */
function ApplicationFacts({ application }: { readonly application: RiderApplicationView }) {
  return (
    <Panel title={WORDS.application} headingLevel={2} region>
      <DescriptionList
        items={[
          { label: WORDS.madeBy, value: actedBy(application.made_by_name, application.made_at) },
          {
            label: WORDS.decidedBy,
            value:
              application.outcome === 'PENDING'
                ? WORDS.notDecided
                : actedBy(application.decided_by_name, application.decided_at),
          },
          ...(application.rejection_reason_code === null
            ? []
            : [
                {
                  label: WORDS.reason,
                  value: <RejectionReason code={application.rejection_reason_code} />,
                },
              ]),
        ]}
      />
    </Panel>
  );
}

type Choice = 'approve' | 'reject';

interface DecisionErrors {
  readonly choice?: string;
  readonly reason?: string;
  readonly note?: string;
}

const decisionWords = (context?: string, code = 'VALIDATION_FAILED'): string =>
  copyFor({ operation: DECIDE, ...(context === undefined ? {} : { context }), code }) ?? '';

/** The rider that was read, and what the session may do with it. It is given the read itself and does not ask again. */
function Rider({
  id,
  record,
  query,
}: {
  readonly id: string;
  readonly record: RiderRecord;
  readonly query: UseQueryResult<RiderRecord>;
}) {
  const me = useSignedInSession();
  const acts = useRiderOnboardingActs();
  const { rider, devices, application, standing, etag } = record;
  const waiting = rider.status === 'PENDING_APPROVAL';
  const mayDecide = waiting && me?.holds('staff.identity.approve') === true;
  const reasons = useReasonDefinitions('approveRiderIdentity', 'APPROVAL_REJECTED', mayDecide);
  // The decision as the officer is making it (SLICE-009): kept in the page while it is open, and never anywhere else. A conflict clears the choice and keeps the words typed.
  const [choice, setChoice] = useState<Choice | null>(null);
  const [reasonCode, setReasonCode] = useState('');
  const [note, setNote] = useState('');
  const [invalid, setInvalid] = useState<DecisionErrors>({});
  const [attempts, setAttempts] = useState(0);
  /** What the officer chose, held while the confirmation is open: the dialog says it and sends it whatever the form does behind it. */
  const [pending, setPending] = useState<RiderDecision | undefined>(undefined);
  /**
   * The decision met a conflict: **the version the page was drawing when it was refused**. The warning lasts while the page still draws that version, so that it goes with a read of this rider that
   * succeeded (the page's own *Reload*, the *Try again* of a page kept after a read that failed, any other) and with nothing less: a reload that is merely started, or that fails, lifts nothing.
   */
  const [changed, setChanged] = useState<string | undefined>(undefined);
  /**
   * The rider's standing changed under an act of it (SLICE-009, Milestone B): the words the act's refusal said, for the banner, **and the version the page was drawing when it was refused**. The panel
   * clears its own choice and keeps the words typed; here the page is told that it is out of date, as a decision's conflict does, and nothing is done on what was not read again. **The warning lasts
   * until a read of this rider has succeeded**: while the page still draws the version the act was refused on, the rider is as the server has already refused it, so a reload that is merely started, or
   * that fails (the page then keeps drawing the record it has, with a line that says so), lifts nothing. The state is this rider's alone: the page is drawn anew for each rider (`Reading` is keyed on the
   * address), and a read that answers for another rider is no answer (`useRider`), so a read of another person never lifts it.
   */
  const [standingChanged, setStandingChanged] = useState<
    { readonly message: string; readonly version: string } | undefined
  >(undefined);
  const [notice, setNotice] = useState<string | undefined>(undefined);
  const form = useRef<HTMLFormElement>(null);
  const noticeBox = useRef<HTMLDivElement>(null);
  // The page draws its own heading once the rider is read (the one the wrapper drew while it loaded is gone): focus is put on it, as on any record page.
  useFocusFallenToHeading();
  useEffect(() => {
    if (notice !== undefined) noticeBox.current?.focus();
  }, [notice]);
  useEffect(() => {
    if (attempts > 0) focusFirstInvalid(form.current);
  }, [attempts]);

  if (me === undefined) return null;
  const noDevice = devices.length === 0;
  const mayBind = mayBindDevice(rider.status);
  const holdsRegister = me.holds('staff.device.register');
  const holdsRevoke = me.holds('staff.device.revoke');
  // The maker is known only to a reader whose answer has the application; the session lists keys and no tiers, so the maker is offered the acts with a note, and the server decides.
  const isMaker =
    application !== undefined &&
    application.made_by.toLowerCase() === me.session.principal_id?.toLowerCase();
  const chosenReason = reasons.data?.find((reason) => reason.code === reasonCode);
  const withNote = note.trim() === '' ? {} : { note };

  // The acts follow the held keys and what the record says and decide nothing (the server checks every request): the decision for a rider who waits, to a holder of the key that decides;
  // the first binding for a rider who has held no device, revoking or replacing for one who has. What the session cannot do is told in one muted line in plain words, and the explanation
  // of each act is on its own page.
  const deviceNote: string | undefined =
    noDevice && !mayBind
      ? noBindingSentence(rider.status)
      : noDevice && !holdsRegister
        ? cannotText('staff.device.register')
        : !noDevice && !holdsRevoke
          ? cannotText('staff.device.revoke')
          : undefined;
  const notes = [
    waiting && !mayDecide
      ? cannotText('staff.identity.approve', 'approve or reject a rider')
      : undefined,
    deviceNote,
  ].filter((line) => line !== undefined);

  // The page knows the rider is not as it was read: a decision met a conflict, or an act of the standing did, on the version the page still draws. Nothing is decided or done on what was not read again.
  const standingStale = standingChanged?.version === etag ? standingChanged : undefined;
  const outOfDate = changed === etag || standingStale !== undefined;

  async function reload(): Promise<unknown> {
    setPending(undefined);
    const read = await query.refetch();
    // The warning goes with a read of this rider that succeeded, and with nothing less: not with the start of one, and not with one that failed, which leaves the record the server has refused on the page.
    if (read.isSuccess) {
      setChanged(undefined);
      setStandingChanged(undefined);
    }
    return read;
  }

  function review(event: SubmitEvent<HTMLFormElement>): void {
    event.preventDefault();
    // Nothing is decided on what was not read again: the review waits for the read, as the header's approval does.
    if (outOfDate) return;
    const found: { choice?: string; reason?: string; note?: string } = {};
    if (choice === null) found.choice = decisionWords('choice');
    if (choice === 'reject' && chosenReason === undefined) {
      found.reason = decisionWords(undefined, 'REASON_REQUIRED');
    }
    if (noteRefused(note)) found.note = decisionWords('note');
    setInvalid(found);
    if (Object.keys(found).length > 0) {
      setAttempts((count) => count + 1);
      return;
    }
    if (choice === 'approve') setPending({ approved: true, ...withNote });
    if (choice === 'reject' && chosenReason !== undefined) {
      setPending({ approved: false, reasonCode: chosenReason.code, ...withNote });
    }
  }

  const decisionPanel = mayDecide ? (
    <Panel title={WORDS.decision} headingLevel={2} region>
      <form ref={form} noValidate onSubmit={review} className="rider-decision">
        {isMaker ? <p className="rider-note">{WORDS.maker}</p> : null}
        <RadioGroup
          legend={WORDS.choice}
          name="decision"
          value={choice}
          required
          {...(invalid.choice === undefined ? {} : { error: invalid.choice })}
          onChange={(value) => {
            setChoice(value === 'approve' ? 'approve' : 'reject');
            setInvalid({});
          }}
          options={[
            { value: 'approve', label: WORDS.approve, help: WORDS.approveHelp },
            { value: 'reject', label: WORDS.reject, help: WORDS.rejectHelp },
          ]}
        />
        {choice === 'reject' ? (
          <ReasonSelect
            query={reasons}
            value={chosenReason === undefined ? '' : reasonCode}
            {...(invalid.reason === undefined ? {} : { error: invalid.reason })}
            onChange={(code) => {
              setReasonCode(code);
              setInvalid((current) => ({ ...current, reason: undefined }));
            }}
          />
        ) : null}
        <Field
          label={WORDS.note}
          help={WORDS.noteHelp}
          {...(invalid.note === undefined ? {} : { error: invalid.note })}
        >
          <Textarea
            name="note"
            value={note}
            maxLength={NOTE_LIMIT}
            autoComplete="off"
            onChange={(event) => {
              setNote(event.target.value);
              setInvalid((current) => ({ ...current, note: undefined }));
            }}
          />
        </Field>
        <div className="rider-decision__actions">
          {/* While the page knows the rider changed, the review waits for the read: what was typed stays, and the line says why (the SLICE-009 findings, item 3). */}
          {outOfDate ? (
            <p className="rider-note">{WORDS.readAgain}</p>
          ) : (
            <Button type="submit" variant="secondary">
              {WORDS.reviewDecision}
            </Button>
          )}
        </div>
      </form>
    </Panel>
  ) : null;

  return (
    <>
      <RecordPage
        header={{
          code: rider.full_name,
          titleKind: 'name',
          status: <StatusBadge status={rider.status} map={RIDER_STATUS_MAP} />,
          sentence: statusSentence(rider.status),
        }}
        acts={{
          // The decision is the primary act of a rider who waits; approving from the header asks for the same confirmation as the panel's, with the note typed there. It is not offered
          // while the page knows the rider changed: nothing is decided on what was not read again, and the banner offers the read.
          ...(mayDecide
            ? outOfDate
              ? {}
              : {
                  primary: (
                    <Button
                      type="button"
                      loading={query.isFetching}
                      onClick={() => {
                        if (noteRefused(note)) {
                          setInvalid({ note: decisionWords('note') });
                          setAttempts((count) => count + 1);
                          return;
                        }
                        setPending({ approved: true, ...withNote });
                      }}
                    >
                      {WORDS.approveRider}
                    </Button>
                  ),
                }
            : noDevice && mayBind && holdsRegister
              ? {
                  primary: (
                    <ButtonLink to={`/admin/riders/${id}/device/register`}>
                      Register the first device
                    </ButtonLink>
                  ),
                }
              : {}),
          ...(!noDevice && holdsRevoke
            ? {
                secondary: (
                  <ButtonLink to={`/admin/riders/${id}/device`} variant="secondary">
                    Revoke or replace the device
                  </ButtonLink>
                ),
              }
            : {}),
          ...(notes.length === 0 ? {} : { note: notes.join(' ') }),
        }}
        {...(outOfDate
          ? {
              conflict: {
                // The words of the refusal that made the page out of date: the standing's, or the decision's.
                message: standingStale?.message ?? decisionWords(undefined, 'STATE_CONFLICT'),
                onReload: () => {
                  void reload();
                },
              },
            }
          : {})}
        {...(notice === undefined
          ? {}
          : {
              notice: (
                <div className="rider-notice" ref={noticeBox} tabIndex={-1}>
                  <Alert variant="success">
                    <p>{notice}</p>
                  </Alert>
                </div>
              ),
            })}
        {...(application === undefined
          ? {}
          : { side: <ApplicationFacts application={application} /> })}
        main={
          <>
            {decisionPanel}
            <RiderStandingPanel
              rider={rider}
              standing={standing}
              version={etag}
              outOfDate={outOfDate}
              onChanged={(message) => {
                setStandingChanged({ message, version: etag });
              }}
              onReload={reload}
            />
            <Panel title="The rider" headingLevel={2}>
              <div className="rider-facts-groups">
                <DescriptionList
                  items={[
                    { label: 'Phone', value: rider.phone },
                    {
                      label: 'Hub',
                      value: hubNameOf(rider.primary_hub_id, me.session.authorized_hubs),
                    },
                  ]}
                />
                <DescriptionList
                  heading="Sign-in"
                  headingLevel={3}
                  items={[
                    { label: 'PIN', value: pinSentence(rider) },
                    { label: 'Device', value: deviceSentence(rider) },
                    { label: 'Readiness', value: readinessSentence(rider) },
                  ]}
                />
              </div>
            </Panel>
            {noDevice ? (
              <Panel title="Devices" headingLevel={2}>
                <p>No device has been registered for this rider.</p>
              </Panel>
            ) : (
              <Panel title="Devices" headingLevel={2} padding="none">
                <DataTable<RiderDeviceView>
                  label="Devices of the rider"
                  columns={DEVICE_COLUMNS}
                  rows={devices}
                  rowId={(row) => row.id}
                  card={(row) => <DeviceCard device={row} />}
                  cardHeadingLevel={3}
                />
              </Panel>
            )}
          </>
        }
      />

      <ConfirmationDialog<RiderDetailView>
        open={pending !== undefined}
        title={
          pending?.approved === false
            ? WORDS.rejectTitle(rider.full_name)
            : WORDS.approveTitle(rider.full_name)
        }
        consequence={
          pending === undefined ? null : pending.approved ? (
            <p>{WORDS.approveConsequence(rider.full_name)}</p>
          ) : (
            <>
              <p>{WORDS.rejectConsequence}</p>
              {chosenReason === undefined ? null : <p>{WORDS.rejectReason(chosenReason.label)}</p>}
            </>
          )
        }
        confirmLabel={pending?.approved === false ? WORDS.reject : WORDS.approve}
        confirmVariant={pending?.approved === false ? 'danger' : 'primary'}
        operation={DECIDE}
        version={etag}
        send={(command) => {
          if (pending === undefined) return Promise.reject(new Error('Nothing was chosen.'));
          return acts.decide(rider.id, command.version ?? etag, pending);
        }}
        onDone={() => {
          const decision = pending;
          setPending(undefined);
          setChoice(null);
          setReasonCode('');
          setNote('');
          setChanged(undefined);
          setNotice(
            decision?.approved === false
              ? WORDS.rejected(rider.full_name)
              : WORDS.approved(rider.full_name),
          );
          void query.refetch();
        }}
        onCancel={() => {
          setPending(undefined);
        }}
        onReload={reload}
        onConflict={() => {
          // Nothing is decided on what was not read again: the choice goes, and the words typed as a note stay.
          setChanged(etag);
          setChoice(null);
          setReasonCode('');
        }}
      />
    </>
  );
}

function Reading({ id }: { readonly id: string }) {
  const query = useRider(id);
  if (query.status === 'error') {
    const problem = problemOf(query.error, { operation: 'getRider' });
    if (problem.kind === 'not-found') return <RiderNotFound />;
    if (problem.kind === 'forbidden' && problem.forbidden === 'outside-hubs') {
      return <RiderOutsideHubs />;
    }
    if (problem.kind === 'forbidden' && problem.forbidden === 'permission-missing') {
      return <RiderNoAccess />;
    }
  }
  const title = query.data?.rider.full_name ?? 'Rider';
  // A page that is kept after a read that failed again is a page that is drawn (`ReadState`): the rider is shown as it was read, with a line that says so.
  const record = drawnData(query, { operation: 'getRider' });
  return (
    <>
      <title>{`${title} · Melarc Ops Portal`}</title>
      <BackToRiders />
      {record === undefined ? (
        // Loading, or a failure that is not one of the pages above: the page still has its heading and its way back, and says what is happening.
        <>
          <PageHeader title="Rider" />
          <ReadState<RiderRecord>
            query={query}
            isEmpty={() => false}
            empty={null}
            loadingLabel="Loading the rider…"
            skeleton={<Skeleton lines={4} />}
            permission="dispatch.read"
            operation="getRider"
          >
            {() => null}
          </ReadState>
        </>
      ) : (
        <>
          <RefreshFailed query={query} operation="getRider" />
          <Rider id={id} record={record} query={query} />
        </>
      )}
    </>
  );
}

/**
 * One rider (surfaces/ops-portal.md section 7, `/admin/riders/{id}`; S0.60a; redesign step R7b, the record template, as the pickup run's page is): the rider's name for its heading, the
 * administrative status in the header, whether a PIN is set and a device is active (readiness, told as facts and apart from the status), and the devices the rider has held. The two
 * device pages are entered from the header, and the page offers the one that fits the rider: the **first binding** for a rider who has held no device, and revoking or replacing for one
 * who has. **A PIN, a hash and a key are never shown**: no answer holds one and the page has no field for one. A rider in a hub the session does not act in and one that does not exist are
 * pages of their own. Only what can be done is offered, and a hint is not the authority: the server checks the key and the hub on every request.
 *
 * Rider onboarding (SLICE-009, S9.9; the decision adapted from the vendor application's, `/admin/vendors/approvals/{id}`): **the *Application* section is drawn for a reader whose answer
 * has the application** (the API gives it only where the reader's grant of the approve key reaches the rider's hub), *Made by* and *Decided by* with names and moments and the reason
 * of a rejection in the catalogue's words; **the decision is offered for a rider who waits, to a holder of the key that decides**: *Approve rider* in the header, or the *Decision*
 * panel (approve, or reject with a reason of the catalogue), each with a note and a confirmation, sent with the record's `ETag` as `If-Match` exactly as read. A conflict says the rider
 * changed, with *Reload*, clears the choice and keeps the note typed; a decided rider shows its outcome and offers no decision. **Nothing of an application is kept in the browser**: the
 * record is read from the server on every visit (`useRider`, `gcTime: 0`).
 *
 * Rider standing (SLICE-009, Milestone B, S9.18; the *Standing* panel adapted from the vendor's, `/admin/vendors/{id}`): **the *Standing* panel is drawn for every reader of the record**
 * (`RiderStandingPanel`): the status in words, the grounds of a suspension in force, what the status does and does not change, and **the notice of a run in progress, only when the read says the
 * rider holds one**; the four acts (*Set availability*, *Suspend rider*, *Reactivate rider*, *Offboard rider*) are drawn only to the holder of each one's key and only from the statuses it starts
 * from. A conflict of one of them says the rider changed in the same banner as a decision's, with *Reload*, clears the choice and keeps the words typed. **The warning lasts until a read of the rider has
 * succeeded** (the banner's *Reload*, or any other read that replaces the record): a reload that is started, or that fails, lifts nothing, and nothing is offered on the record the server refused.
 */
export function RiderDetailPage() {
  const { id = '' } = useParams();
  if (!UUID.test(id)) return <RiderNotFound />;
  return <Reading key={id} id={id} />;
}
