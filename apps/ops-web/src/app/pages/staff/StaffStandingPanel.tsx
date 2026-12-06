import { useEffect, useRef, useState } from 'react';

import { Alert } from '../../../components/ui/alert/Alert';
import { Button } from '../../../components/ui/button/Button';
import { DescriptionList } from '../../../components/ui/description-list/DescriptionList';
import { Field } from '../../../components/ui/field/Field';
import { Panel } from '../../../components/ui/panel/Panel';
import { Select } from '../../../components/ui/select/Select';
import { Textarea } from '../../../components/ui/textarea/Textarea';
import { copyFor, type Problem } from '../../../platform/problem/problem-copy';
import { RIDER_SUSPENSION_GROUNDS } from '../../../platform/rider/rider-shape';
import { useSignedInSession } from '../../../platform/session/use-permissions';
import type { StaffSuspensionRequest } from '../../../platform/staff/staff-commands';
import type { StaffIdentityView, StaffRecord } from '../../../platform/staff/staff-shape';
import { useStaffStandingActs } from '../../../platform/staff/use-staff-queries';
import { ActDialog } from '../manifests/ManifestActDialogs';
import { NOTE_LIMIT, noteRefused } from '../riders/rider-note';
import { RIDER_GROUNDS_WORDS } from '../riders/rider-presentation';
import {
  STAFF_STANDING_ACT_STARTS,
  STAFF_STANDING_ACTS,
  STAFF_STANDING_WORDS,
  STAFF_STATUS_MAP,
  type StaffStandingAct,
} from './staff-presentation';

const WORDS = STAFF_STANDING_WORDS;

/** The operation each act is, so that a refusal is worded for it (`platform/problem/staff-copy.ts`). */
const OPERATION = {
  suspend: 'suspendStaffIdentity',
  reactivate: 'reactivateStaffIdentity',
  offboard: 'offboardStaffIdentity',
} as const satisfies Readonly<Record<StaffStandingAct, string>>;

/**
 * Each command is **everything that makes the request what it is, the version the officer saw included** (`useConfirmedCommand` holds it as sent), so that what a dialog sends is what it was
 * confirmed with: the contract's own body, and the version.
 */
type SuspensionCommand = StaffSuspensionRequest & { readonly version: string };
/** The body of a reactivation and of an offboarding is the same one field, a reason. */
type ReasonCommand = Pick<StaffSuspensionRequest, 'reason'> & { readonly version: string };

type Grounds = StaffSuspensionRequest['grounds'];

/**
 * What the officer has chosen and written, **held by the panel and not by a dialog**, so that a conflict can clear the choice and keep the words (as a rider's does): the grounds are a choice, and the
 * reason of each act is words, kept apart so that what was written for one act is never offered for another.
 */
interface Entries {
  readonly grounds: Grounds | '';
  readonly words: Readonly<Record<StaffStandingAct, string>>;
}

const NO_ENTRIES: Entries = {
  grounds: '',
  words: { suspend: '', reactivate: '', offboard: '' },
};

/** What a field says is wrong with it, in the words of the table. */
interface Found {
  grounds?: string;
  reason?: string;
}

/** The words of the table for a place of an act. */
const copyAt = (act: StaffStandingAct, context: string | undefined, code: string): string =>
  copyFor({ operation: OPERATION[act], ...(context === undefined ? {} : { context }), code }) ?? '';

const groundsOf = (value: string): Grounds | undefined =>
  RIDER_SUSPENSION_GROUNDS.find((each) => each === value);

/** What an act did, **and never more**: by the act, and so by the status it made. */
const doneWords = (act: StaffStandingAct, name: string): string =>
  act === 'suspend'
    ? WORDS.done.suspended(name)
    : act === 'reactivate'
      ? WORDS.done.reactivated(name)
      : WORDS.done.offboarded(name);

/** A line of free text, the reason of an act: one line, up to 1000 characters; the rest of its screening is the server's, told at the field. */
function ReasonField({
  label,
  value,
  error,
  onChange,
}: {
  readonly label: string;
  readonly value: string;
  readonly error: string | undefined;
  readonly onChange: (value: string) => void;
}) {
  return (
    <Field
      label={label}
      help={WORDS.reasonHelp}
      required
      {...(error === undefined ? {} : { error })}
    >
      <Textarea
        name="reason"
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
 * A person's standing on their record (surfaces/ops-portal.md, `/admin/staff/{id}`, *Staff standing*; SLICE-009, Milestone C, S9.24; the panel adapted from a rider's, `RiderStandingPanel`, which is itself the
 * vendor's *Standing*). **It is drawn for every reader of the record**: the status in words and one sentence on what it does and does not change. **The acts follow the held keys and the status and decide
 * nothing**: each is drawn only to the holder of its own key and only from the statuses it starts from, and the server judges the key, the hub, the tier of the person's authority, the status and the version on
 * every request. An officer who holds none of the three reads the person and is offered no act and no line.
 *
 * **No act is offered on the signed-in person's own record**, whatever the keys: the server refuses it (`act_on_oneself`, a Platform Admin included), so one line says so, to a session that holds a key that
 * would otherwise have offered an act. **While the page is out of date no act is offered** either.
 *
 * Each act is a dialog over the confirmed command (`ActDialog`, as a rider's are): *Suspend* (the grounds and a reason), *Reactivate* (a reason) and *Offboard* (a reason), each saying what it does and
 * does not do before it is sent, on the version read (`If-Match`, exactly as read) and with no key. **The version is the one on screen when the dialog was opened** (`open.version`), never the one the page
 * holds when it is confirmed: a profile read again beneath an open dialog is sent on the version reviewed, and the server's `STATE_CONFLICT` says it moved. **A stale version, or a status the act does not
 * start from, clears the choice and keeps the words typed, and the page says the profile changed with *Reload*;** a refusal that declares its rule (the person's own account, the last administrator, a bootstrap administrator's succession) is told in the dialog
 * in the words of the rule, and nothing is cleared, because nothing about the profile changed. What is said once an act is done is what it recorded and never more.
 */
export function StaffStandingPanel({
  id,
  identity,
  version,
  outOfDate,
  onChanged,
  onReload,
}: {
  /** The identifier the address gave: what an act is sent to and where its answer is written (the page's record is read under it). */
  readonly id: string;
  readonly identity: StaffIdentityView;
  /** The version the read gave: the `ETag`, exactly as sent. A dialog takes the one on screen when it is opened and sends no other, whatever this becomes while it is open. */
  readonly version: string;
  /** The page knows the profile is not as it was read: nothing is done on what was not read again until it is, so no act is offered. */
  readonly outOfDate: boolean;
  /** An act met a conflict: the page says the profile changed (these words) and offers *Reload*. */
  readonly onChanged: (message: string) => void;
  /** Reads the profile again. */
  readonly onReload: () => unknown;
}) {
  const me = useSignedInSession();
  const acts = useStaffStandingActs();
  /**
   * The dialog that is open, **with what it was opened on**: the version of the record the officer was looking at (the Authority panel's `Opened` does the same). What a dialog sends is never built from
   * the version the page holds when it is confirmed: a profile read again beneath an open confirmation is a record nobody has reviewed, so the act goes out on the version that was reviewed, and the
   * server answers `STATE_CONFLICT` if the profile has moved, which the dialog says as it says any change.
   */
  const [open, setOpen] = useState<
    { readonly act: StaffStandingAct; readonly version: string } | undefined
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
  const may: Readonly<Record<StaffStandingAct, boolean>> = {
    suspend: me.holds('staff.suspension.create'),
    reactivate: me.holds('staff.suspension.lift'),
    offboard: me.holds('staff.identity.offboard'),
  };
  const fits = STAFF_STANDING_ACTS.filter(
    (act) => may[act] && STAFF_STANDING_ACT_STARTS[act].includes(identity.status),
  );
  // The session knows its own principal: an act on one's own account is refused by the server, so it is not offered, and one line says why to the officer it would have been offered to.
  const mine = identity.id.toLowerCase() === me.session.principal_id?.toLowerCase();
  const offered = mine || outOfDate ? [] : fits;
  const name = identity.full_name;
  /** The dialog that asks for a reason alone, when it is the one open (reactivating or offboarding), with the version it was opened on. */
  const reasonOpen =
    open?.act === 'reactivate' || open?.act === 'offboard'
      ? { act: open.act, version: open.version }
      : undefined;

  /** Closes the dialog. What was typed goes with it, unless the profile changed under it: the words stay then, and the choice has already gone. */
  const close = (keepWords: boolean): void => {
    setOpen(undefined);
    setInvalid({});
    if (!keepWords) setEntries(NO_ENTRIES);
  };
  const finish = (act: StaffStandingAct): void => {
    close(false);
    setNotice(doneWords(act, name));
  };
  const write = (act: StaffStandingAct, text: string): void => {
    setEntries((current) => ({ ...current, words: { ...current.words, [act]: text } }));
    setInvalid((current) => ({ ...current, reason: undefined }));
  };

  /**
   * A refusal of the act. A conflict with no rule is a stale version or a status the act does not start from: the profile changed, the choice goes and the words stay, and the page is told. A conflict that
   * declares a rule is the platform's own refusal and is told in the dialog by its words: the profile did not change, so nothing is cleared and the page is not marked out of date. Any other
   * refusal is marked at the field it names.
   */
  const refused = (act: StaffStandingAct, problem: Problem): void => {
    if (problem.kind === 'conflict') {
      if (problem.rule !== undefined) return;
      setEntries((current) => ({ ...current, grounds: '' }));
      setInvalid({});
      onChanged(problem.message);
      return;
    }
    const places = new Set(problem.violations?.map((violation) => violation.pointer));
    const found: Found = {};
    if (places.has('/grounds')) found.grounds = copyAt(act, 'grounds', 'VALIDATION_FAILED');
    if (places.has('/reason')) found.reason = copyAt(act, 'reason', 'VALIDATION_FAILED');
    if (problem.code === 'REASON_REQUIRED')
      found.reason = copyAt(act, undefined, 'REASON_REQUIRED');
    setInvalid(found);
  };

  /** The reason of an act, trimmed; or nothing, with what is wrong with it put in `found`: blank (told in the act's own words) or more than one line. */
  const reasonOf = (act: StaffStandingAct, found: Found): string | undefined => {
    const typed = entries.words[act];
    if (typed.trim() === '') found.reason = copyAt(act, undefined, 'REASON_REQUIRED');
    else if (noteRefused(typed)) found.reason = copyAt(act, 'reason', 'VALIDATION_FAILED');
    return found.reason === undefined ? typed.trim() : undefined;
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

  return (
    <>
      <Panel title={WORDS.panel} headingLevel={2} region>
        <div className="staff-standing">
          {notice === undefined ? null : (
            <div className="staff-standing__notice" ref={noticeBox} tabIndex={-1}>
              <Alert variant="success">
                <p>{notice}</p>
              </Alert>
            </div>
          )}
          <DescriptionList
            items={[{ label: WORDS.statusFact, value: STAFF_STATUS_MAP[identity.status].label }]}
          />
          <p className="staff-standing__sentence">{WORDS.status[identity.status]}</p>
          {mine && fits.length > 0 ? (
            <p className="staff-standing__own">{WORDS.ownRecord}</p>
          ) : null}
          {offered.length === 0 ? null : (
            <div className="staff-standing__acts">
              {offered.map((act) => (
                <Button
                  key={act}
                  type="button"
                  variant={act === 'offboard' ? 'danger' : 'secondary'}
                  onClick={() => {
                    setNotice(undefined);
                    setOpen({ act, version });
                  }}
                >
                  {WORDS.buttons[act]}
                </Button>
              ))}
            </div>
          )}
        </div>
      </Panel>

      {open?.act === 'suspend' ? (
        <ActDialog<SuspensionCommand, StaffRecord>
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
            acts.suspend(id, command.version, { grounds: command.grounds, reason: command.reason })
          }
          onDone={() => {
            finish('suspend');
          }}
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
          <ReasonField
            label={WORDS.suspend.reason}
            value={entries.words.suspend}
            error={invalid.reason}
            onChange={(text) => {
              write('suspend', text);
            }}
          />
        </ActDialog>
      ) : null}

      {reasonOpen === undefined ? null : (
        <ActDialog<ReasonCommand, StaffRecord>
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
              ? acts.reactivate(id, command.version, command.reason)
              : acts.offboard(id, command.version, command.reason)
          }
          onDone={() => {
            finish(reasonOpen.act);
          }}
          onRefused={(problem) => {
            refused(reasonOpen.act, problem);
          }}
        >
          <ReasonField
            label={WORDS[reasonOpen.act].reason}
            value={entries.words[reasonOpen.act]}
            error={invalid.reason}
            onChange={(text) => {
              write(reasonOpen.act, text);
            }}
          />
        </ActDialog>
      )}
    </>
  );
}
