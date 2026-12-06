import { useEffect, useRef, useState } from 'react';

import { Alert } from '../../../components/ui/alert/Alert';
import { Button } from '../../../components/ui/button/Button';
import { DescriptionList } from '../../../components/ui/description-list/DescriptionList';
import { Field } from '../../../components/ui/field/Field';
import { Link } from '../../../components/ui/link/Link';
import { Panel } from '../../../components/ui/panel/Panel';
import { RadioGroup } from '../../../components/ui/radio/RadioGroup';
import { Select } from '../../../components/ui/select/Select';
import { Textarea } from '../../../components/ui/textarea/Textarea';
import { copyFor, type Problem } from '../../../platform/problem/problem-copy';
import type {
  RiderAvailabilityRequest,
  RiderSuspensionRequest,
} from '../../../platform/rider/rider-commands';
import {
  MAX_RUNS_NAMED,
  RIDER_AVAILABILITY_STATUSES,
  RIDER_SUSPENSION_GROUNDS,
  type RiderAvailability,
  type RiderGrounds,
  type RiderRecord,
  type RiderStandingRunView,
  type RiderStandingView,
  type RiderStatus,
  type RiderView,
} from '../../../platform/rider/rider-shape';
import { useRiderStandingActs } from '../../../platform/rider/use-rider-queries';
import { useSignedInSession } from '../../../platform/session/use-permissions';
import { ActDialog } from '../manifests/ManifestActDialogs';
import { serviceDateText } from '../pickup/pickup-presentation';
import { NOTE_LIMIT, noteRefused } from './rider-note';
import {
  RIDER_GROUNDS_WORDS,
  RIDER_STANDING_WORDS,
  RIDER_STATUS_MAP,
  STANDING_ACT_STARTS,
  STANDING_ACTS,
  type StandingAct,
} from './rider-presentation';

const WORDS = RIDER_STANDING_WORDS;

/**
 * The runs of one notice, each as a line that says whose it is and a link that opens it: **the run itself, never the general list**, so that the officer does not have to find it among every run of the hub. The server named them to this reader, so a link is only ever drawn to a run the reader may
 * open. The panel moves nothing: the goods change hands by the custody handover on the run, a dispatched run is cancelled on it, and neither is offered here.
 */
function RunList({
  runs,
  name,
}: {
  readonly runs: readonly RiderStandingRunView[];
  readonly name: string;
}) {
  if (runs.length === 0) return null;
  return (
    <ul className="rider-standing__runs">
      {runs.map((each) => {
        const date = serviceDateText(each.service_date);
        return (
          <li key={each.id}>
            {each.state === 'IN_PROGRESS' ? (
              <>{WORDS.run.holder(name, date, each.assigned_to_rider)} </>
            ) : null}
            <Link to={`/manifests/${each.id}`}>{WORDS.run.open(date)}</Link>
          </li>
        );
      })}
    </ul>
  );
}

/** The operation each act is, so that a refusal is worded for it (`platform/problem/rider-copy.ts`). */
const OPERATION = {
  availability: 'setRiderAvailability',
  suspend: 'suspendRider',
  reactivate: 'reactivateRider',
  offboard: 'offboardRider',
} as const satisfies Readonly<Record<StandingAct, string>>;

/**
 * Each command is **everything that makes the request what it is, the version the officer saw included** (`useConfirmedCommand` holds it as sent), so that what a dialog sends is what it was
 * confirmed with: the contract's own body, and the version.
 */
type AvailabilityCommand = RiderAvailabilityRequest & { readonly version: string };
type SuspensionCommand = RiderSuspensionRequest & { readonly version: string };
/** The body of a reactivation and of an offboarding is the same one field, a reason. */
type ReasonCommand = Pick<RiderSuspensionRequest, 'reason'> & { readonly version: string };

/**
 * What the officer has chosen and written, **held by the panel and not by a dialog**, so that a conflict can clear the choice and keep the words (as the decision's does): the status or the grounds
 * are a choice, and the note of the availability and the reason of each of the other acts are words, kept apart so that what was written for one act is never offered for another.
 */
interface Entries {
  readonly status: RiderAvailability | '';
  readonly grounds: RiderGrounds | '';
  readonly words: Readonly<Record<StandingAct, string>>;
}

const NO_ENTRIES: Entries = {
  status: '',
  grounds: '',
  words: { availability: '', suspend: '', reactivate: '', offboard: '' },
};

/** What a field says is wrong with it, in the words of the table. `text` is the note of the availability or the reason of another act. */
interface Found {
  status?: string;
  grounds?: string;
  text?: string;
}

/** The words of the table for a place of an act. */
const copyAt = (act: StandingAct, context: string | undefined, code: string): string =>
  copyFor({ operation: OPERATION[act], ...(context === undefined ? {} : { context }), code }) ?? '';

const availabilityOf = (value: string): RiderAvailability | undefined =>
  RIDER_AVAILABILITY_STATUSES.find((each) => each === value);

const groundsOf = (value: string): RiderGrounds | undefined =>
  RIDER_SUSPENSION_GROUNDS.find((each) => each === value);

/** What an act did, **and never more**: from the record the act answered with. A rider awaiting approval or rejected is no answer of an act of the standing, and has none. */
function doneWords(record: RiderRecord): string | undefined {
  const name = record.rider.full_name;
  switch (record.rider.status) {
    case 'ACTIVE':
      return WORDS.done.activeAgain(name);
    case 'INACTIVE':
      return WORDS.done.inactive(name);
    case 'TEMPORARILY_UNAVAILABLE':
      return WORDS.done.unavailable(name);
    case 'SUSPENDED':
      return WORDS.done.suspended(name);
    case 'OFFBOARDED':
      return WORDS.done.offboarded(name);
    case 'PENDING_APPROVAL':
    case 'REJECTED':
      return undefined;
  }
}

/** A line of free text: the note of an availability, or the reason of another act. One line, up to 1000 characters; the rest of its screening is the server's, told at the field. */
function TextField({
  label,
  help,
  required,
  value,
  error,
  onChange,
}: {
  readonly label: string;
  readonly help: string;
  readonly required: boolean;
  readonly value: string;
  readonly error: string | undefined;
  readonly onChange: (value: string) => void;
}) {
  return (
    <Field
      label={label}
      help={help}
      required={required}
      {...(error === undefined ? {} : { error })}
    >
      <Textarea
        name={required ? 'reason' : 'note'}
        value={value}
        maxLength={NOTE_LIMIT}
        autoComplete="off"
        onChange={(event) => {
          onChange(event.target.value);
        }}
      />
    </Field>
  );
}

/**
 * A rider's standing on its record (surfaces/ops-portal.md section 7, `/admin/riders/{id}`; SLICE-009, Milestone B, S9.18; the panel adapted from the vendor's *Standing*, `VendorSuspensionPanel`).
 * **It is drawn for every reader of the record**: the status in words, the grounds of a suspension in force, one sentence on what the status does and does not change and, **only when the read says the
 * rider holds a run in progress, the notice of it** (a derived fact and never an act: a status does not move a run, and custody moves only by the custody handover that Ops opens on the run).
 * **The acts follow the held keys and the status and decide nothing**: each is drawn only to the holder of its own key and only from the statuses it starts from, and the server judges the key, the
 * hub, the status and the version on every request. An officer who holds none of the four reads the rider and is offered no act.
 *
 * Each act is a dialog over the confirmed command (`ActDialog`, as the vendor's panel's are): *Set availability* (the other statuses of the three and an optional note), *Suspend* (the grounds and a
 * reason), *Reactivate* (a reason) and *Offboard* (a reason), each saying what it does and does not do before it is sent, on the version read (`If-Match`, exactly as read) and with no key. **The version is
 * the one on screen when the dialog was opened** (`open.version`), never the one the page holds when it is confirmed: a rider read again beneath an open dialog is sent on the version reviewed, and the
 * server's `STATE_CONFLICT` says it moved. **A conflict clears the choice and keeps the words typed, and the page says the rider changed with *Reload*.** What is said once an act is done is what it recorded
 * and never more.
 */
export function RiderStandingPanel({
  rider,
  standing,
  version,
  outOfDate,
  onChanged,
  onReload,
}: {
  readonly rider: RiderView;
  readonly standing: RiderStandingView;
  /** The version the read gave: the `ETag`, exactly as sent. A dialog takes the one on screen when it is opened and sends no other, whatever this becomes while it is open. */
  readonly version: string;
  /** The page knows the rider is not as it was read: nothing is done on what was not read again until it is, so no act is offered. */
  readonly outOfDate: boolean;
  /** An act met a conflict: the page says the rider changed (these words) and offers *Reload*. */
  readonly onChanged: (message: string) => void;
  /** Reads the rider again. */
  readonly onReload: () => unknown;
}) {
  const me = useSignedInSession();
  const acts = useRiderStandingActs();
  /**
   * The dialog that is open, **with what it was opened on**: the status the rider had and **the version of the record the officer was looking at**. What it offers does not move under the officer when an
   * answer rewrites the record, and what it sends is never built from the version the page holds when it is confirmed: a rider read again beneath an open confirmation is a record nobody has reviewed, so
   * the act goes out on the version that was reviewed, and the server answers `STATE_CONFLICT` if the rider has moved, which the dialog says as it says any change.
   */
  const [open, setOpen] = useState<
    { readonly act: StandingAct; readonly from: RiderStatus; readonly version: string } | undefined
  >(undefined);
  const [entries, setEntries] = useState<Entries>(NO_ENTRIES);
  const [invalid, setInvalid] = useState<Found>({});
  const [notice, setNotice] = useState<string | undefined>(undefined);
  const noticeBox = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (notice !== undefined) noticeBox.current?.focus();
  }, [notice]);

  if (me === undefined) return null;

  // The acts follow the held keys and the status, and decide nothing: the server checks every request. A key is written where it is asked for and nowhere else.
  const may: Readonly<Record<StandingAct, boolean>> = {
    availability: me.holds('staff.rider_availability.set'),
    suspend: me.holds('staff.suspension.create'),
    reactivate: me.holds('staff.suspension.lift'),
    offboard: me.holds('staff.identity.offboard'),
  };
  const offered = outOfDate
    ? []
    : STANDING_ACTS.filter((act) => may[act] && STANDING_ACT_STARTS[act].includes(rider.status));
  const name = rider.full_name;
  // The runs the server named to this reader (it names a run only to one who may read it): goods in hand, and dispatched runs that cannot start.
  const runs = standing.runs ?? [];
  const inProgress = runs.filter((each) => each.state === 'IN_PROGRESS');
  const dispatched = runs.filter((each) => each.state === 'DISPATCHED');
  /** The dialog that asks for a reason alone, when it is the one open (reactivating or offboarding), with the version it was opened on. */
  const reasonOpen =
    open?.act === 'reactivate' || open?.act === 'offboard'
      ? { act: open.act, version: open.version }
      : undefined;

  /** Closes the dialog. What was typed goes with it, unless the rider changed under it: the words stay then, and the choice has already gone. */
  const close = (keepWords: boolean): void => {
    setOpen(undefined);
    setInvalid({});
    if (!keepWords) setEntries(NO_ENTRIES);
  };
  const finish = (record: RiderRecord): void => {
    close(false);
    setNotice(doneWords(record));
  };
  const write = (act: StandingAct, text: string): void => {
    setEntries((current) => ({ ...current, words: { ...current.words, [act]: text } }));
    setInvalid((current) => ({ ...current, text: undefined }));
  };

  /** A refusal of the act: a conflict says the rider changed (the choice goes, the words stay); any other is marked at the field it names. */
  const refused = (act: StandingAct, problem: Problem): void => {
    if (problem.kind === 'conflict') {
      setEntries((current) => ({ ...current, status: '', grounds: '' }));
      setInvalid({});
      onChanged(problem.message);
      return;
    }
    const places = new Set(problem.violations?.map((violation) => violation.pointer));
    const found: Found = {};
    if (places.has('/status')) found.status = copyAt(act, 'status', 'VALIDATION_FAILED');
    if (places.has('/grounds')) found.grounds = copyAt(act, 'grounds', 'VALIDATION_FAILED');
    if (places.has('/note')) found.text = copyAt(act, 'note', 'VALIDATION_FAILED');
    if (places.has('/reason')) found.text = copyAt(act, 'reason', 'VALIDATION_FAILED');
    if (problem.code === 'REASON_REQUIRED') found.text = copyAt(act, undefined, 'REASON_REQUIRED');
    setInvalid(found);
  };

  /** The reason of an act that asks for one, trimmed; or nothing, with what is wrong with it put in `found`: blank (told in the act's own words) or more than one line. */
  const reasonOf = (
    act: Exclude<StandingAct, 'availability'>,
    found: Found,
  ): string | undefined => {
    const typed = entries.words[act];
    if (typed.trim() === '') found.text = copyAt(act, undefined, 'REASON_REQUIRED');
    else if (noteRefused(typed)) found.text = copyAt(act, 'reason', 'VALIDATION_FAILED');
    return found.text === undefined ? typed.trim() : undefined;
  };

  const common = {
    open: true,
    retryable: false,
    onCancel: () => {
      close(outOfDate);
    },
    onReload: () => {
      close(true);
      return onReload();
    },
  } as const;

  const facts = [
    { label: WORDS.statusFact, value: RIDER_STATUS_MAP[rider.status].label },
    ...(standing.suspension_grounds === null
      ? []
      : [{ label: WORDS.groundsFact, value: RIDER_GROUNDS_WORDS[standing.suspension_grounds] }]),
  ];

  return (
    <>
      <Panel title={WORDS.panel} headingLevel={2} region>
        <div className="rider-standing">
          {notice === undefined ? null : (
            <div className="rider-notice" ref={noticeBox} tabIndex={-1}>
              <Alert variant="success">
                <p>{notice}</p>
              </Alert>
            </div>
          )}
          <DescriptionList items={facts} />
          <p className="rider-standing__sentence">{WORDS.status[rider.status]}</p>
          {standing.holds_run_in_progress ? (
            <>
              <p className="rider-standing__run" role="note">
                {WORDS.run.inProgress(name)}
              </p>
              <RunList runs={inProgress} name={name} />
            </>
          ) : null}
          {dispatched.length === 0 ? null : (
            <>
              <p className="rider-standing__run" role="note">
                {WORDS.run.dispatched(name, dispatched.length)}
              </p>
              <RunList runs={dispatched} name={name} />
            </>
          )}
          {/* Ten runs are the most the record names: the list of that state, filtered, takes the officer to the rest. */}
          {runs.length < MAX_RUNS_NAMED ? null : (
            <p className="rider-standing__run-link">
              {dispatched.length === 0 ? null : (
                <Link to="/manifests?state=DISPATCHED">{WORDS.run.everyDispatched}</Link>
              )}
              {dispatched.length === 0 || inProgress.length === 0 ? null : ' '}
              {inProgress.length === 0 ? null : (
                <Link to="/manifests?state=IN_PROGRESS">{WORDS.run.everyInProgress}</Link>
              )}
            </p>
          )}
          {offered.length === 0 ? null : (
            <div className="rider-standing__acts">
              {offered.map((act) => (
                <Button
                  key={act}
                  type="button"
                  variant={act === 'offboard' ? 'danger' : 'secondary'}
                  onClick={() => {
                    setNotice(undefined);
                    setOpen({ act, from: rider.status, version });
                  }}
                >
                  {WORDS.buttons[act]}
                </Button>
              ))}
            </div>
          )}
        </div>
      </Panel>

      {open?.act === 'availability' ? (
        <ActDialog<AvailabilityCommand, RiderRecord>
          {...common}
          title={WORDS.availability.title(name)}
          consequence={<p>{WORDS.availability.consequence}</p>}
          confirmLabel={WORDS.availability.confirm}
          operation={OPERATION.availability}
          build={() => {
            const { status, words } = entries;
            const found: Found = {};
            if (status === '') found.status = copyAt('availability', 'status', 'VALIDATION_FAILED');
            if (noteRefused(words.availability)) {
              found.text = copyAt('availability', 'note', 'VALIDATION_FAILED');
            }
            setInvalid(found);
            if (status === '' || found.text !== undefined) return undefined;
            const note = words.availability.trim();
            return { status, version: open.version, ...(note === '' ? {} : { note }) };
          }}
          send={(command) =>
            acts.setAvailability(rider.id, command.version, {
              status: command.status,
              ...(command.note === undefined ? {} : { note: command.note }),
            })
          }
          onDone={finish}
          onRefused={(problem) => {
            refused('availability', problem);
          }}
        >
          <RadioGroup
            legend={WORDS.availability.choice}
            name="availability"
            value={entries.status === '' ? null : entries.status}
            required
            {...(invalid.status === undefined ? {} : { error: invalid.status })}
            onChange={(value) => {
              setEntries((current) => ({ ...current, status: availabilityOf(value) ?? '' }));
              setInvalid((current) => ({ ...current, status: undefined }));
            }}
            options={RIDER_AVAILABILITY_STATUSES.filter((each) => each !== open.from).map(
              (each) => ({ value: each, label: RIDER_STATUS_MAP[each].label }),
            )}
          />
          <TextField
            label={WORDS.availability.note}
            help={WORDS.availability.noteHelp}
            required={false}
            value={entries.words.availability}
            error={invalid.text}
            onChange={(text) => {
              write('availability', text);
            }}
          />
        </ActDialog>
      ) : null}

      {open?.act === 'suspend' ? (
        <ActDialog<SuspensionCommand, RiderRecord>
          {...common}
          title={WORDS.suspend.title(name)}
          consequence={<p>{WORDS.suspend.consequence}</p>}
          confirmLabel={WORDS.suspend.confirm}
          confirmVariant="danger"
          operation={OPERATION.suspend}
          build={() => {
            const { grounds } = entries;
            const found: Found = {};
            if (grounds === '') found.grounds = copyAt('suspend', 'grounds', 'VALIDATION_FAILED');
            const reason = reasonOf('suspend', found);
            setInvalid(found);
            if (grounds === '' || reason === undefined) return undefined;
            return { grounds, reason, version: open.version };
          }}
          send={(command) =>
            acts.suspend(rider.id, command.version, {
              grounds: command.grounds,
              reason: command.reason,
            })
          }
          onDone={finish}
          onRefused={(problem) => {
            refused('suspend', problem);
          }}
        >
          <Field
            label={WORDS.suspend.grounds}
            required
            {...(invalid.grounds === undefined ? {} : { error: invalid.grounds })}
          >
            <Select
              name="grounds"
              value={entries.grounds}
              onChange={(event) => {
                setEntries((current) => ({
                  ...current,
                  grounds: groundsOf(event.target.value) ?? '',
                }));
                setInvalid((current) => ({ ...current, grounds: undefined }));
              }}
            >
              <option value="">{WORDS.suspend.chooseGrounds}</option>
              {RIDER_SUSPENSION_GROUNDS.map((each) => (
                <option key={each} value={each}>
                  {RIDER_GROUNDS_WORDS[each]}
                </option>
              ))}
            </Select>
          </Field>
          <TextField
            label={WORDS.suspend.reason}
            help={WORDS.reasonHelp}
            required
            value={entries.words.suspend}
            error={invalid.text}
            onChange={(text) => {
              write('suspend', text);
            }}
          />
        </ActDialog>
      ) : null}

      {reasonOpen === undefined ? null : (
        <ActDialog<ReasonCommand, RiderRecord>
          {...common}
          title={WORDS[reasonOpen.act].title(name)}
          consequence={<p>{WORDS[reasonOpen.act].consequence}</p>}
          confirmLabel={WORDS[reasonOpen.act].confirm}
          confirmVariant={reasonOpen.act === 'reactivate' ? 'primary' : 'danger'}
          operation={OPERATION[reasonOpen.act]}
          build={() => {
            const found: Found = {};
            const reason = reasonOf(reasonOpen.act, found);
            setInvalid(found);
            return reason === undefined ? undefined : { reason, version: reasonOpen.version };
          }}
          send={(command) =>
            reasonOpen.act === 'reactivate'
              ? acts.reactivate(rider.id, command.version, command.reason)
              : acts.offboard(rider.id, command.version, command.reason)
          }
          onDone={finish}
          onRefused={(problem) => {
            refused(reasonOpen.act, problem);
          }}
        >
          <TextField
            label={WORDS[reasonOpen.act].reason}
            help={WORDS.reasonHelp}
            required
            value={entries.words[reasonOpen.act]}
            error={invalid.text}
            onChange={(text) => {
              write(reasonOpen.act, text);
            }}
          />
        </ActDialog>
      )}
    </>
  );
}
