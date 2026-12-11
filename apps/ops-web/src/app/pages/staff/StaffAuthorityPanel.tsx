import type { UseQueryResult } from '@tanstack/react-query';
import { memo, useEffect, useRef, useState } from 'react';

import { Alert } from '../../../components/ui/alert/Alert';
import { Button } from '../../../components/ui/button/Button';
import {
  DescriptionList,
  type DescriptionItem,
} from '../../../components/ui/description-list/DescriptionList';
import { Field } from '../../../components/ui/field/Field';
import { Panel } from '../../../components/ui/panel/Panel';
import { ReadState } from '../../../components/ui/read-state/ReadState';
import { ReasonSelect } from '../../../components/ui/reason-select/ReasonSelect';
import { Select } from '../../../components/ui/select/Select';
import { StatusBadge } from '../../../components/ui/status-badge/StatusBadge';
import { Textarea } from '../../../components/ui/textarea/Textarea';
import { copyFor, type Problem } from '../../../platform/problem/problem-copy';
import { useReasonDefinitions } from '../../../platform/reasons/reason-definitions';
import { useSignedInSession } from '../../../platform/session/use-permissions';
import type {
  BundleChangeDecisionRequest,
  BundleChangeProposalRequest,
} from '../../../platform/staff/staff-commands';
import type {
  AssignableBundleView,
  BundleChangeView,
  StaffIdentityView,
} from '../../../platform/staff/staff-shape';
import { useBundleChangeActs } from '../../../platform/staff/use-staff-queries';
import { formatInstant } from '../../../platform/time/format-time';
import { ActDialog } from '../manifests/ManifestActDialogs';
import { NOTE_LIMIT, noteRefused } from '../riders/rider-note';
import {
  authorityRoleNameOf,
  BUNDLE_CHANGE_STATE_MAP,
  STAFF_AUTHORITY_WORDS,
  type StaffAuthorityAct,
} from './staff-presentation';

const WORDS = STAFF_AUTHORITY_WORDS;

/** The operation each act is, so that a refusal is worded for it (`platform/problem/staff-copy.ts`). */
const OPERATION = {
  propose: 'proposeBundleChange',
  approve: 'approveBundleChange',
  refuse: 'approveBundleChange',
} as const satisfies Readonly<Record<StaffAuthorityAct, string>>;

/** Each command is everything that makes the request what it is, the version the officer saw included (`useConfirmedCommand` holds it as sent): the contract's own body, and the version. */
type ProposalCommand = BundleChangeProposalRequest & { readonly version: string };
type DecisionCommand = BundleChangeDecisionRequest & { readonly version: string };

/**
 * The dialog that is open, **with what it was opened on**: the version of the record the officer read and, for a decision, the very change they are looking at. A decision names that change and no
 * other; what the page reads meanwhile does not change what a dialog that is open is about (the server refuses a change that moved, and the page is then read again).
 */
type Opened =
  | {
      readonly act: 'propose';
      readonly version: string;
      readonly fromBundleId: string;
      readonly fromName: string | undefined;
    }
  | {
      readonly act: 'approve' | 'refuse';
      readonly version: string;
      readonly change: BundleChangeView;
    };

/**
 * What the officer has chosen and written, **held by the panel and not by a dialog**, so that a conflict can clear a choice and keep the rest: the new role is a choice that follows the role in force, so
 * a profile that moved clears it; the reason and the notes are the officer's own and stay. The note of each act is kept apart, so that what was written for one is never offered for another.
 */
interface Entries {
  readonly role: string;
  readonly reason: string;
  readonly notes: Readonly<Record<StaffAuthorityAct, string>>;
}

const NO_ENTRIES: Entries = {
  role: '',
  reason: '',
  notes: { propose: '', approve: '', refuse: '' },
};

/** What a field says is wrong with it, in the words of the table. */
interface Found {
  role?: string;
  reason?: string;
  note?: string;
}

/** The words of the table for a place of an act. */
const copyAt = (act: StaffAuthorityAct, context: string | undefined, code: string): string =>
  copyFor({ operation: OPERATION[act], ...(context === undefined ? {} : { context }), code }) ?? '';

const sameId = (one: string, other: string): boolean => one.toLowerCase() === other.toLowerCase();

/** Whether a Platform Admin decides a change: either bundle is flagged in the list of assignable roles. A bundle the list does not hold is not judged here; the server decides. */
const privileged = (
  ids: readonly string[],
  bundles: readonly AssignableBundleView[] | undefined,
): boolean =>
  ids.some(
    (id) =>
      bundles?.find((bundle) => sameId(bundle.id, id))?.requires_platform_admin_approval === true,
  );

/** Who did it and when, in words. */
const byAt = (name: string, at: string): string => WORDS.byAt(name, formatInstant(at) ?? at);

/** The note of an act: optional, on one line, up to 1000 characters; its other screening is the server's, told at the field. */
function NoteField({
  value,
  error,
  required,
  onChange,
}: {
  readonly value: string;
  readonly error: string | undefined;
  readonly required: boolean;
  readonly onChange: (value: string) => void;
}) {
  return (
    <Field
      label={WORDS.note}
      help={WORDS.noteHelp}
      required={required}
      {...(error === undefined ? {} : { error })}
    >
      <Textarea
        name="note"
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

/** The facts of one change, as the open change and each decision dialog restate it: from what to what, why, and who proposed it when. Never a note: the API returns none. */
function changeFacts(change: BundleChangeView): DescriptionItem[] {
  return [
    {
      label: WORDS.open.change,
      value: WORDS.fromTo(change.from_role_bundle_name, change.to_role_bundle_name),
    },
    { label: WORDS.open.reason, value: change.reason_label },
    { label: WORDS.open.proposedBy, value: byAt(change.proposed_by_name, change.proposed_at) },
  ];
}

/**
 * The history of the person's changes of role, newest first as the server ordered them: the state in words, from what to what, why, and who proposed and who decided each, when. **Memoized**: it is
 * drawn again when the history read or the name changes, and not on each key typed in a dialog of the panel (the Product Owner's ruling of 7 December 2026, the SLICE-009 findings, item 5).
 */
const History = memo(function History({
  name,
  changes,
}: {
  readonly name: string;
  readonly changes: readonly BundleChangeView[];
}) {
  return (
    <section className="staff-authority__history" aria-labelledby="staff-authority-history">
      <h3 id="staff-authority-history" className="staff-authority__heading">
        {WORDS.history.heading}
      </h3>
      {changes.length === 0 ? (
        <p className="staff-authority__sentence">{WORDS.history.empty(name)}</p>
      ) : (
        <ol className="staff-authority__changes" aria-label={WORDS.history.label(name)}>
          {changes.map((change) => (
            <li key={change.id} className="staff-authority__change">
              <p className="staff-authority__change-title">
                <StatusBadge status={change.state} map={BUNDLE_CHANGE_STATE_MAP} />{' '}
                <span>
                  {WORDS.fromTo(change.from_role_bundle_name, change.to_role_bundle_name)}
                </span>
              </p>
              <DescriptionList
                items={[
                  { label: WORDS.history.reason, value: change.reason_label },
                  {
                    label: WORDS.history.proposedBy,
                    value: byAt(change.proposed_by_name, change.proposed_at),
                  },
                  ...(change.approved_by_name === null || change.decided_at === null
                    ? []
                    : [
                        {
                          label: WORDS.history.decidedBy,
                          value: byAt(change.approved_by_name, change.decided_at),
                        },
                      ]),
                ]}
              />
            </li>
          ))}
        </ol>
      )}
    </section>
  );
});

/**
 * A person's authority on their record (surfaces/ops-portal.md, `/admin/staff/{id}`; SLICE-009, Milestone D, S9.29; the sibling of the *Standing* panel, `StaffStandingPanel`, whose pattern it adapts: a
 * region of the record template with its acts as dialogs over the confirmed command). **It is drawn for every reader of the record**: the role the person holds now, by name; the one change awaiting a
 * decision, if any (from what to what, why, who proposed it and when, that approving it signs the person out of every session and that refusing it changes nothing, and that a Platform Admin decides it
 * where either bundle is privileged); and the history of every change, newest first. **No note and no free text is ever drawn**: the history carries none.
 *
 * **The acts follow the held keys, the status and the history, and decide nothing**: *Propose a new role* to a holder of the proposing key (who can read the roles it offers) for an active person with no
 * change awaiting a decision; *Approve change* and *Refuse change* to a holder of the deciding key for an active person with one. **None is offered on the signed-in person's own record** (one line says so:
 * the server refuses it, `act_on_oneself`, and the Product Owner decided on 6 December 2026 to keep it refused, D-09-21), **none while the page is out of date**, and none on a history that was not read (a read that failed offers
 * nothing on what it last showed). The proposer of the open change is offered the decision too, as the maker of a profile is: the session lists keys and no tiers, so the server says whether they may.
 *
 * Each act is a dialog that says what it does before it is sent on the version read (`If-Match`, as read when the dialog was opened) with no key. **A decision restates the exact change and names it, and
 * sends no bundle.** A conflict with no rule clears the new role and keeps the reason and the notes, and the page says the profile changed with *Reload*; a conflict that declares its rule (the person's
 * own account, the last administrator) is told in the dialog and changes nothing on the page.
 */
export function StaffAuthorityPanel({
  id,
  identity,
  version,
  outOfDate,
  busy,
  bundles,
  history,
  onChanged,
  onReload,
  onDone,
}: {
  /** The identifier the address gave: what an act is sent to (the page's record is read under it). */
  readonly id: string;
  readonly identity: StaffIdentityView;
  /** The version the read gave: the `ETag`, exactly as sent. */
  readonly version: string;
  /** The page knows the profile is not as it was read: nothing is done on what was not read again until it is, so no act is offered. */
  readonly outOfDate: boolean;
  /** The record or the history is being read again: an act waits for the read. */
  readonly busy: boolean;
  /** The roles a profile can be given (`useAssignableBundles`): their names, their flags, and what a proposal offers. Not asked for by a session that cannot read them. */
  readonly bundles: UseQueryResult<AssignableBundleView[]>;
  /** The person's changes of role (`useStaffBundleChanges`). */
  readonly history: UseQueryResult<BundleChangeView[]>;
  /** An act met a conflict: the page says the profile changed (these words) and offers *Reload*. */
  readonly onChanged: (message: string) => void;
  /** Reads the profile and its history again. */
  readonly onReload: () => unknown;
  /** An act was done: the page reads the profile and its history again. */
  readonly onDone: () => void;
}) {
  const me = useSignedInSession();
  const acts = useBundleChangeActs();
  const [opened, setOpened] = useState<Opened | undefined>(undefined);
  const [entries, setEntries] = useState<Entries>(NO_ENTRIES);
  const [invalid, setInvalid] = useState<Found>({});
  const [notice, setNotice] = useState<string | undefined>(undefined);
  const noticeBox = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (notice !== undefined) noticeBox.current?.focus();
  }, [notice]);
  const mayPropose = me?.holds('permission.bundle.assign') === true;
  // The reasons of a proposal (the catalogue filtered to the operation: the `BUNDLE_CHANGE` domain's), read only for an officer who may propose and while the dialog is open.
  const reasons = useReasonDefinitions(
    'proposeBundleChange',
    undefined,
    mayPropose && opened?.act === 'propose',
  );

  if (me === undefined) return null;

  const name = identity.full_name;
  const roles = bundles.data;
  // A history drawn from a read that failed again is shown, with a line that says so; nothing is offered on it.
  const fresh = history.status === 'success' ? history.data : undefined;
  const changes = history.data;
  const open = fresh?.find((change) => change.state === 'PROPOSED');
  const roleNow = authorityRoleNameOf(identity.role_bundle_id, roles, changes);
  const active = identity.status === 'ACTIVE';

  // The acts follow the held keys, the status and the history, and decide nothing: the server checks every request. A key is written where it is asked for and nowhere else. A proposal needs the
  // roles it offers, which only a session that may read them is given.
  const fits: StaffAuthorityAct[] = [];
  if (
    active &&
    fresh !== undefined &&
    open === undefined &&
    mayPropose &&
    me.holds('permission.assignable_bundle.read')
  ) {
    fits.push('propose');
  }
  if (active && open !== undefined && me.holds('permission.bundle.approve')) {
    fits.push('approve', 'refuse');
  }
  // The session knows its own principal: a change of one's own role is refused by the server, so it is not offered, and one line says why to the officer it would have been offered to.
  const mine = sameId(identity.id, me.session.principal_id ?? '');
  const offered = mine || outOfDate ? [] : fits;
  const proposer =
    open !== undefined &&
    fits.includes('approve') &&
    !mine &&
    sameId(open.proposed_by, me.session.principal_id ?? '');

  /** Closes the dialog. What was typed goes with it, unless the profile changed under it: the reason and the notes stay then, and the new role has already gone. */
  const close = (keep: boolean): void => {
    setOpened(undefined);
    setInvalid({});
    if (!keep) setEntries(NO_ENTRIES);
  };
  const finish = (message: string): void => {
    close(false);
    setNotice(message);
    onDone();
  };
  const writeNote = (act: StaffAuthorityAct, text: string): void => {
    setEntries((current) => ({ ...current, notes: { ...current.notes, [act]: text } }));
    setInvalid((current) => ({ ...current, note: undefined }));
  };

  /**
   * A refusal of an act. A conflict with no rule is a profile or a change that moved (a stale version, a person no longer active, a proposal opened, decided or replaced meanwhile): the new role goes, the
   * reason and the notes stay, and the page is told. A conflict that declares a rule is the platform's own refusal, told in the dialog: nothing about the profile changed, so nothing is cleared and the page
   * is not marked out of date. Any other refusal is marked at the field it names.
   */
  const refused = (act: StaffAuthorityAct, problem: Problem): void => {
    if (problem.kind === 'conflict') {
      if (problem.rule !== undefined) return;
      setEntries((current) => ({ ...current, role: '' }));
      setInvalid({});
      onChanged(problem.message);
      return;
    }
    const places = new Set(problem.violations?.map((violation) => violation.pointer));
    const found: Found = {};
    if (places.has('/to_role_bundle_id')) {
      found.role = copyAt(act, 'to_role_bundle_id', 'VALIDATION_FAILED');
    }
    if (places.has('/reason_code')) found.reason = copyAt(act, 'reason_code', 'VALIDATION_FAILED');
    if (problem.code === 'REASON_REQUIRED' || problem.code === 'REASON_NOT_ACTIVE') {
      found.reason = copyAt(act, undefined, problem.code);
    }
    // The catalogue may have changed under the officer: it is read again, and the reason is chosen from what it now says.
    if (problem.code === 'REASON_NOT_ACTIVE') void reasons.refetch();
    if (places.has('/note')) found.note = copyAt(act, 'note', 'VALIDATION_FAILED');
    setInvalid(found);
  };

  /** The note of an act, trimmed, or nothing for a blank one; `false` with what is wrong put in `found` when it cannot be sent. */
  const noteOf = (
    act: StaffAuthorityAct,
    required: boolean,
    found: Found,
  ): string | false | undefined => {
    const typed = entries.notes[act];
    if (noteRefused(typed)) found.note = copyAt(act, 'note', 'VALIDATION_FAILED');
    else if (required && typed.trim() === '') found.note = WORDS.noteRequired;
    if (found.note !== undefined) return false;
    return typed.trim() === '' ? undefined : typed.trim();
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

  /** The roles a proposal offers: every assignable role but the one in force when the dialog was opened. */
  const choicesOf = (all: readonly AssignableBundleView[], fromBundleId: string) =>
    all.filter((bundle) => !sameId(bundle.id, fromBundleId));
  const chosenReason = reasons.data?.find((reason) => reason.code === entries.reason);

  return (
    <>
      <Panel title={WORDS.panel} headingLevel={2} region>
        <div className="staff-authority">
          {notice === undefined ? null : (
            <div className="staff-authority__notice" ref={noticeBox} tabIndex={-1}>
              <Alert variant="success">
                <p>{notice}</p>
              </Alert>
            </div>
          )}
          {roleNow === undefined ? null : (
            <DescriptionList items={[{ label: WORDS.roleFact, value: roleNow }]} />
          )}
          {active ? null : <p className="staff-authority__sentence">{WORDS.notActive}</p>}
          <ReadState<BundleChangeView[]>
            query={history}
            isEmpty={() => false}
            empty={null}
            loadingLabel={WORDS.history.loading}
            permission="staff.read"
            operation="listStaffBundleChanges"
          >
            {(drawn) => {
              const waiting = drawn.find((change) => change.state === 'PROPOSED');
              return (
                <>
                  {waiting === undefined ? null : (
                    <section
                      className="staff-authority__open"
                      aria-labelledby="staff-authority-open"
                    >
                      <h3 id="staff-authority-open" className="staff-authority__heading">
                        {WORDS.open.heading}
                      </h3>
                      <DescriptionList items={changeFacts(waiting)} />
                      <p className="staff-authority__sentence">{WORDS.open.consequence(name)}</p>
                      {privileged(
                        [waiting.from_role_bundle_id, waiting.to_role_bundle_id],
                        roles,
                      ) ? (
                        <p className="staff-authority__line">{WORDS.open.platformAdmin}</p>
                      ) : null}
                      {proposer ? (
                        <p className="staff-authority__line">{WORDS.open.proposer}</p>
                      ) : null}
                    </section>
                  )}
                  {mine && fits.length > 0 ? (
                    <p className="staff-authority__line">{WORDS.ownRecord}</p>
                  ) : null}
                  {offered.length === 0 ? null : (
                    <div className="staff-authority__acts">
                      {offered.map((act) => (
                        <Button
                          key={act}
                          type="button"
                          variant={act === 'approve' ? 'primary' : 'secondary'}
                          loading={busy}
                          onClick={() => {
                            setNotice(undefined);
                            if (act === 'propose') {
                              setOpened({
                                act,
                                version,
                                fromBundleId: identity.role_bundle_id,
                                fromName: roleNow,
                              });
                            } else if (open !== undefined) {
                              setOpened({ act, version, change: open });
                            }
                          }}
                        >
                          {WORDS.buttons[act]}
                        </Button>
                      ))}
                    </div>
                  )}
                  <History name={name} changes={drawn} />
                </>
              );
            }}
          </ReadState>
        </div>
      </Panel>

      {opened?.act === 'propose' ? (
        <ActDialog<ProposalCommand, BundleChangeView>
          {...common}
          title={WORDS.propose.title(name)}
          consequence={<p>{WORDS.propose.consequence(name)}</p>}
          confirmLabel={WORDS.propose.confirm}
          confirmVariant="primary"
          operation={OPERATION.propose}
          build={() => {
            const found: Found = {};
            const role = choicesOf(roles ?? [], opened.fromBundleId).find((bundle) =>
              sameId(bundle.id, entries.role),
            );
            if (role === undefined) found.role = WORDS.propose.chooseRoleError;
            if (chosenReason === undefined) {
              found.reason = copyAt('propose', undefined, 'REASON_REQUIRED');
            }
            const note = noteOf('propose', chosenReason?.requiresNote === true, found);
            setInvalid(found);
            if (role === undefined || chosenReason === undefined || note === false)
              return undefined;
            return {
              to_role_bundle_id: role.id,
              reason_code: chosenReason.code,
              ...(note === undefined ? {} : { note }),
              version: opened.version,
            };
          }}
          send={(command) =>
            acts.propose(id, command.version, {
              to_role_bundle_id: command.to_role_bundle_id,
              reason_code: command.reason_code,
              ...(command.note === undefined ? {} : { note: command.note }),
            })
          }
          onDone={(change) => {
            finish(WORDS.done.proposed(name, change.to_role_bundle_name));
          }}
          onRefused={(problem) => {
            refused('propose', problem);
          }}
        >
          {opened.fromName === undefined ? null : (
            <DescriptionList items={[{ label: WORDS.propose.current, value: opened.fromName }]} />
          )}
          <ReadState<AssignableBundleView[]>
            query={bundles}
            isEmpty={(all) => choicesOf(all, opened.fromBundleId).length === 0}
            empty={
              <Alert variant="danger">
                <p>{WORDS.propose.noOtherRole}</p>
              </Alert>
            }
            permission="permission.assignable_bundle.read"
            operation="listAssignableStaffRoleBundles"
            context="bundle-change"
          >
            {(all) => {
              const choices = choicesOf(all, opened.fromBundleId);
              const chosen = choices.find((bundle) => sameId(bundle.id, entries.role));
              return (
                <>
                  <Field
                    label={WORDS.propose.role}
                    required
                    {...(invalid.role === undefined ? {} : { error: invalid.role })}
                  >
                    <Select
                      name="role"
                      value={chosen?.id ?? ''}
                      onChange={(event) => {
                        const value = event.target.value;
                        setEntries((current) => ({ ...current, role: value }));
                        setInvalid((current) => ({ ...current, role: undefined }));
                      }}
                    >
                      <option value="">{WORDS.propose.chooseRole}</option>
                      {choices.map((bundle) => (
                        <option key={bundle.id} value={bundle.id}>
                          {bundle.requires_platform_admin_approval
                            ? WORDS.propose.flagged(bundle.name)
                            : bundle.name}
                        </option>
                      ))}
                    </Select>
                  </Field>
                  {chosen !== undefined && privileged([opened.fromBundleId, chosen.id], all) ? (
                    <p className="staff-authority__line">{WORDS.open.platformAdmin}</p>
                  ) : null}
                </>
              );
            }}
          </ReadState>
          <ReasonSelect
            query={reasons}
            value={chosenReason?.code ?? ''}
            {...(invalid.reason === undefined ? {} : { error: invalid.reason })}
            onChange={(code) => {
              setEntries((current) => ({ ...current, reason: code }));
              setInvalid((current) => ({ ...current, reason: undefined }));
            }}
          />
          <NoteField
            value={entries.notes.propose}
            error={invalid.note}
            required={chosenReason?.requiresNote === true}
            onChange={(text) => {
              writeNote('propose', text);
            }}
          />
        </ActDialog>
      ) : null}

      {opened?.act === 'approve' || opened?.act === 'refuse' ? (
        <ActDialog<DecisionCommand, BundleChangeView>
          {...common}
          title={WORDS[opened.act].title(name)}
          consequence={
            <>
              <DescriptionList items={changeFacts(opened.change)} />
              <p>
                {opened.act === 'approve'
                  ? WORDS.approve.consequence(name, opened.change.to_role_bundle_name)
                  : WORDS.refuse.consequence(name, opened.change.from_role_bundle_name)}
              </p>
            </>
          }
          confirmLabel={WORDS[opened.act].confirm}
          confirmVariant="primary"
          operation={OPERATION[opened.act]}
          build={() => {
            const found: Found = {};
            const note = noteOf(opened.act, false, found);
            setInvalid(found);
            if (note === false) return undefined;
            return {
              bundle_change_id: opened.change.id,
              approved: opened.act === 'approve',
              ...(note === undefined ? {} : { note }),
              version: opened.version,
            };
          }}
          send={(command) =>
            acts.decide(id, command.version, {
              bundle_change_id: command.bundle_change_id,
              approved: command.approved,
              ...(command.note === undefined ? {} : { note: command.note }),
            })
          }
          onDone={(change) => {
            finish(
              change.state === 'APPROVED'
                ? WORDS.done.approved(name, change.to_role_bundle_name)
                : WORDS.done.refused(name),
            );
          }}
          onRefused={(problem) => {
            refused(opened.act, problem);
          }}
        >
          <NoteField
            value={entries.notes[opened.act]}
            error={invalid.note}
            required={false}
            onChange={(text) => {
              writeNote(opened.act, text);
            }}
          />
        </ActDialog>
      ) : null}
    </>
  );
}
