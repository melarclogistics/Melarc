import type { UseQueryResult } from '@tanstack/react-query';
import { useEffect, useRef, useState } from 'react';
import { useParams } from 'react-router';

import { Alert } from '../../../components/ui/alert/Alert';
import { Button } from '../../../components/ui/button/Button';
import { ButtonLink } from '../../../components/ui/button/ButtonLink';
import { ConfirmationDialog } from '../../../components/ui/confirmation/ConfirmationDialog';
import {
  DescriptionList,
  type DescriptionItem,
} from '../../../components/ui/description-list/DescriptionList';
import { Link } from '../../../components/ui/link/Link';
import { Panel } from '../../../components/ui/panel/Panel';
import { ReasonConfirmationDialog } from '../../../components/ui/reason-confirmation/ReasonConfirmationDialog';
import { StatusBadge } from '../../../components/ui/status-badge/StatusBadge';
import { RecordPage } from '../../../components/ui/templates/RecordPage';
import { useApiClient } from '../../../platform/api/api-client';
import { cannotText } from '../../../platform/problem/capability-words';
import { useSignedInSession } from '../../../platform/session/use-permissions';
import {
  decideStaffIdentity,
  recoverStaffCredential,
  reissueSetupLink,
} from '../../../platform/staff/staff-commands';
import type { StaffIdentityView } from '../../../platform/staff/staff-shape';
import {
  useAssignableBundles,
  useStaffBundleChanges,
  type StaffRecord,
} from '../../../platform/staff/use-staff-queries';
import { formatInstant } from '../../../platform/time/format-time';
import { hubNameOf, roleNameOf, STAFF_STATUS_MAP } from './staff-presentation';
import { StaffAuthorityPanel } from './StaffAuthorityPanel';
import { StaffStandingPanel } from './StaffStandingPanel';
import { TrustedBrowsersSection } from './TrustedBrowsersSection';
import { useFocusFallenToHeading, WithProfile } from './WithProfile';
import './staff-pages.css';

const BUNDLE_READ = 'permission.assignable_bundle.read';

/** What each status means for the person, in a sentence. */
function statusSentence(identity: StaffIdentityView): string {
  switch (identity.status) {
    case 'PENDING_APPROVAL':
      return `${identity.full_name} cannot sign in until this profile is approved.`;
    case 'ACTIVE':
      return 'This profile is approved and in use.';
    case 'REJECTED':
      return 'This profile cannot be used, and its email address can be used for a new profile.';
    case 'SUSPENDED':
      return `${identity.full_name} cannot sign in until the suspension is lifted.`;
    case 'OFFBOARDED':
      return 'This profile is closed and cannot be used.';
  }
}

type Act = 'approve' | 'reject' | 'reissue' | 'recover';

/**
 * The profile that was read. It is given the read itself and does not ask again: a second observer of a query that is stale the moment it is
 * read would read the profile once more on mount, and a version read twice is a version that changes under the person's hand.
 */
function Profile({
  id,
  record,
  query,
}: {
  readonly id: string;
  readonly record: StaffRecord;
  readonly query: UseQueryResult<StaffRecord>;
}) {
  const client = useApiClient();
  const me = useSignedInSession();
  const bundles = useAssignableBundles(me?.holds(BUNDLE_READ) === true);
  // The person's changes of role (SLICE-009, Milestone D): read for every reader of the record, under the same key the record is read with.
  const history = useStaffBundleChanges(id);
  const [act, setAct] = useState<Act | undefined>(undefined);
  const [notice, setNotice] = useState<string | undefined>(undefined);
  /**
   * The profile changed under an act of the person's standing (SLICE-009, Milestone C) or of their authority (Milestone D): the words the act's refusal said, for the banner, **and the version the act was sent on**. The panel clears its own choice and keeps the words typed; here the page
   * is told that it is out of date, and nothing of the standing or the authority is offered on what was not read again: **the two panels go out of date together**. **The warning lasts until a read of this profile has succeeded**: while the page still draws the version the refused act was
   * sent on, the profile is as the server has already refused it, so a reload that is merely started, or that fails (the page then keeps drawing the record it has, with a line that says so), lifts nothing. A read that succeeds lifts it: the page's own Reload once **the record and the
   * history** have both been read, or any other read of the record whose version is another. **A change of role moves no version until it is approved** (a proposal and a refusal write nothing of the
   * person), so a conflict of the authority also keeps the moment of the history it was refused on (`history`, the `dataUpdatedAt` of that read): the warning lasts until the history too has been read
   * again, whatever the record's version.
   */
  const [standingChanged, setStandingChanged] = useState<
    { readonly message: string; readonly version: string; readonly history?: number } | undefined
  >(undefined);
  const noticeBox = useRef<HTMLDivElement>(null);
  // The record page draws the person's name as the heading (the one the wrapper drew while the profile loaded is gone): focus is put on it if the old one's has fallen.
  useFocusFallenToHeading();

  // The news replaces what the person was looking at, so a keyboard user lands on it.
  useEffect(() => {
    if (notice !== undefined) noticeBox.current?.focus();
  }, [notice]);

  if (me === undefined) return null;
  const { identity, etag } = record;
  /**
   * The warning in force: the refused act was sent on the version the page still draws, and no read of the profile has succeeded since; or the refused act was a change of role, and the history the page
   * draws is still the one it was refused on.
   */
  const outOfDate =
    standingChanged !== undefined &&
    (standingChanged.version === etag ||
      (standingChanged.history !== undefined && standingChanged.history === history.dataUpdatedAt))
      ? standingChanged
      : undefined;
  const name = identity.full_name;
  const roles = bundles.data;
  const role = roles === undefined ? undefined : roleNameOf(identity.role_bundle_id, roles);
  const needsAdmin =
    roles?.find((bundle) => bundle.id.toLowerCase() === identity.role_bundle_id.toLowerCase())
      ?.requires_platform_admin_approval === true;
  const mine = identity.created_by.toLowerCase() === me.session.principal_id?.toLowerCase();
  const canApprove = me.holds('staff.identity.approve');
  const refreshing = query.isFetching;

  const waiting = identity.status === 'PENDING_APPROVAL';
  // A first setup link is for a profile that has no password (STATE_CONFLICT otherwise), and an authenticator that exists or is being
  // set up belongs to a person who has one, as does a person who may be sent the link to a first authenticator (D-09-22): the record says
  // no more than that, so the server decides the rest.
  const mayReissue =
    identity.status === 'ACTIVE' &&
    canApprove &&
    identity.mfa_reset_state === 'NOT_ELIGIBLE' &&
    identity.mfa_first_enrolment_state === 'NOT_ELIGIBLE';
  const mayReset = identity.mfa_reset_state !== 'NOT_ELIGIBLE' && me.holds('staff.mfa.reset');
  // D-09-22: the link to a first authenticator, for a person the record says may be sent one (ACTIVE, a role that signs in without one, a password, no
  // authenticator); the hub of the person is the server's to judge against the officer's scope.
  const mayEnrol = identity.mfa_first_enrolment_state === 'ELIGIBLE' && me.holds('staff.mfa.enrol');
  // Recovery repairs a password that exists, for a profile that keeps one (a suspension is no bar); the record does not say whether a password is
  // set, so the server answers a profile that has none (STATE_CONFLICT: a setup link reaches it).
  const mayRecover =
    (identity.status === 'ACTIVE' || identity.status === 'SUSPENDED') &&
    me.holds('staff.credential.recover');
  const maySeeSessions = identity.status === 'ACTIVE' && me.holds('staff.session.revoke');
  // Only a person with an authenticator can have asked to be remembered, and ending standing access is the key that ends their sessions.
  const maySeeTrustedBrowsers = maySeeSessions && identity.mfa_enrolled;

  function finish(message: string): void {
    setAct(undefined);
    setNotice(message);
    void query.refetch();
  }
  async function reload(): Promise<unknown> {
    setAct(undefined);
    const [read, past] = await Promise.all([query.refetch(), history.refetch()]);
    // The warning goes with a read of this profile that succeeded, the record and its history both, and with nothing less: not with the start of one, and not with one that failed.
    if (!read.isError && !past.isError) setStandingChanged(undefined);
    return read;
  }
  /** A change of role was done: the record (an approval moves the role and the version) and the history are read again. It lifts no warning: none is in force while an act is offered. */
  function refresh(): void {
    void query.refetch();
    void history.refetch();
  }

  const shows = identity.mfa_enrolled || identity.mfa_reset_state !== 'NOT_ELIGIBLE';
  const facts: DescriptionItem[] = [
    { label: 'Work email', value: identity.work_email },
    { label: 'Phone', value: identity.phone ?? 'Not given' },
    ...(role === undefined ? [] : [{ label: 'Role', value: role }]),
    { label: 'Hub', value: hubNameOf(identity.primary_hub_id, me.session.authorized_hubs) },
    ...(shows
      ? [
          {
            label: 'Authenticator',
            value:
              identity.mfa_reset_state === 'ENROLMENT_UNFINISHED'
                ? 'Set-up not finished'
                : 'Set up',
          },
        ]
      : []),
  ];

  // The acts of the record are the header's (Stage 4.4; PRODUCT_DESIGN_DIRECTION section 6.2): the person never meets a panel that holds nothing but buttons. The decision is the primary act of a
  // profile that waits: the checker's half of the maker-checker rule, the one thing a waiting profile is for. The session lists permission keys and no tiers, so the page
  // cannot tell a Platform Admin (who decides what they made) from another maker (who needs a different person): it offers the acts to a holder of the key, says in one line who
  // may use them, and the server decides.
  const decide = waiting && canApprove;
  const approve = decide ? (
    <Button
      type="button"
      loading={refreshing}
      onClick={() => {
        setAct('approve');
      }}
    >
      Approve profile
    </Button>
  ) : undefined;

  // The other acts do not compete with the decision: rejecting a profile that waits, and the acts on the person's credentials (a first setup link for a profile that has no password, a
  // recovery of the password, the reset of an authenticator, and the link to a first one, the last two pages of their own). A profile has at most two of them at a time (the reset
  // is a privileged person's and the link to a first authenticator another's), so they are drawn beside the name and not kept in a menu; each is passed in only when the session may take it.
  const others = [
    decide ? (
      <Button
        key="reject"
        type="button"
        variant="danger"
        loading={refreshing}
        onClick={() => {
          setAct('reject');
        }}
      >
        Reject profile
      </Button>
    ) : null,
    mayReissue ? (
      <Button
        key="reissue"
        type="button"
        variant="secondary"
        loading={refreshing}
        onClick={() => {
          setAct('reissue');
        }}
      >
        Send a new setup link
      </Button>
    ) : null,
    mayRecover ? (
      <Button
        key="recover"
        type="button"
        variant="secondary"
        loading={refreshing}
        onClick={() => {
          setAct('recover');
        }}
      >
        Start password recovery
      </Button>
    ) : null,
    mayReset ? (
      <ButtonLink key="reset" variant="secondary" to={`/admin/staff/${identity.id}/mfa/reset`}>
        Reset authenticator
      </ButtonLink>
    ) : null,
    mayEnrol ? (
      <ButtonLink key="enrol" variant="secondary" to={`/admin/staff/${identity.id}/mfa/enrol`}>
        Send authenticator link
      </ButtonLink>
    ) : null,
  ].filter((act) => act !== null);

  // What changes whether to act now, in one short muted line under the acts (the Product Owner, 9 November 2026: a rule is in the act's own question, and a paragraph of rules is not
  // drawn above the content): why the session may not decide, that the maker's own profile needs a different person, and that the role needs a Platform Admin. Said in one line.
  const lines = [
    ...(waiting && !canApprove ? [cannotText('staff.identity.approve')] : []),
    ...(waiting && canApprove && mine
      ? [
          'You created this profile. A Platform Admin can approve or reject a profile they made; anyone else needs a different person to.',
        ]
      : []),
    ...(waiting && canApprove && needsAdmin ? ['This role needs a Platform Admin to decide.'] : []),
  ];

  return (
    <>
      <RecordPage
        header={{
          code: name,
          titleKind: 'name',
          status: <StatusBadge status={identity.status} map={STAFF_STATUS_MAP} />,
          sentence: statusSentence(identity),
        }}
        {...(approve === undefined && others.length === 0 && lines.length === 0
          ? {}
          : {
              acts: {
                ...(approve === undefined ? {} : { primary: approve }),
                ...(others.length === 0 ? {} : { secondary: others }),
                ...(lines.length === 0 ? {} : { note: lines.join(' ') }),
              },
            })}
        // One banner serves a conflict of the standing: a stale version or a status an act does not start from says the profile changed, with Reload (the older acts say it in their dialogs).
        {...(outOfDate === undefined
          ? {}
          : {
              conflict: {
                message: outOfDate.message,
                onReload: () => {
                  void reload();
                },
              },
            })}
        {...(notice === undefined
          ? {}
          : {
              notice: (
                <div className="staff-notice" ref={noticeBox} tabIndex={-1}>
                  <Alert variant="success">
                    <p>{notice}</p>
                  </Alert>
                </div>
              ),
            })}
        main={
          <>
            <StaffStandingPanel
              id={id}
              identity={identity}
              version={etag}
              outOfDate={outOfDate !== undefined}
              onChanged={(message) => {
                setStandingChanged({ message, version: etag });
              }}
              onReload={reload}
            />

            <StaffAuthorityPanel
              id={id}
              identity={identity}
              version={etag}
              outOfDate={outOfDate !== undefined}
              busy={refreshing || history.isFetching}
              bundles={bundles}
              history={history}
              onChanged={(message) => {
                setStandingChanged({ message, version: etag, history: history.dataUpdatedAt });
              }}
              onReload={reload}
              onDone={refresh}
            />

            <Panel title="Profile">
              <DescriptionList items={facts} />
            </Panel>

            {maySeeTrustedBrowsers ? <TrustedBrowsersSection id={identity.id} name={name} /> : null}
          </>
        }
        // The sessions are a page of their own (the list narrowed to this person): a link beside the work, in the panel of what is related, for a session that holds the key that lists them.
        {...(maySeeSessions
          ? {
              side: (
                <Panel title="Related" headingLevel={2}>
                  <p>
                    <Link to={`/admin/sessions?principal_type=STAFF&principal_id=${identity.id}`}>
                      See sessions
                    </Link>
                  </p>
                </Panel>
              ),
            }
          : {})}
      />

      <ConfirmationDialog<StaffIdentityView>
        open={act === 'approve'}
        title={`Approve ${name}?`}
        consequence={
          <p>
            {name} will be able to set a password and sign in
            {role === undefined ? '' : ` as ${role}`}. A setup link is sent to {identity.work_email}
            .
          </p>
        }
        confirmLabel="Approve profile"
        operation="approveStaffIdentity"
        version={etag}
        send={(command) =>
          decideStaffIdentity(client, id, command.version ?? etag, { approved: true })
        }
        onDone={() => {
          finish(`${name} is approved. A setup link is on its way to ${identity.work_email}.`);
        }}
        onCancel={() => {
          setAct(undefined);
        }}
        onReload={reload}
      />

      <ReasonConfirmationDialog<StaffIdentityView>
        open={act === 'reject'}
        title={`Reject ${name}?`}
        consequence={
          <p>
            Rejecting is final. {name} cannot use this profile, and the email address can be used
            for a new one.
          </p>
        }
        confirmLabel="Reject profile"
        operation="approveStaffIdentity"
        branch="APPROVAL_REJECTED"
        version={etag}
        send={(command) =>
          decideStaffIdentity(client, id, command.version ?? etag, {
            approved: false,
            reasonCode: command.reasonCode,
            ...(command.note === undefined ? {} : { note: command.note }),
          })
        }
        onDone={() => {
          finish(`The profile of ${name} is rejected.`);
        }}
        onCancel={() => {
          setAct(undefined);
        }}
        onReload={reload}
      />

      <ReasonConfirmationDialog
        open={act === 'reissue'}
        title="Send a new setup link?"
        consequence={
          <p>
            A new link is sent to {identity.work_email}. Any earlier link stops working. {name}{' '}
            still sets their own password.
          </p>
        }
        confirmLabel="Send new link"
        confirmVariant="primary"
        operation="reissueStaffCredentialSetup"
        version={etag}
        send={(command) =>
          reissueSetupLink(client, id, command.version ?? etag, {
            reasonCode: command.reasonCode,
            ...(command.note === undefined ? {} : { note: command.note }),
          })
        }
        onDone={(grant) => {
          const until = grant.expiresAt === null ? undefined : formatInstant(grant.expiresAt);
          finish(
            `A new setup link is on its way to ${identity.work_email}.${until === undefined ? '' : ` It works until ${until}.`}`,
          );
        }}
        onCancel={() => {
          setAct(undefined);
        }}
        onReload={reload}
      />

      <ReasonConfirmationDialog
        open={act === 'recover'}
        title="Start password recovery?"
        consequence={
          <p>
            A link to set a new password is sent to {identity.work_email}. {name}’s password and
            authenticator stay as they are until they use it; then every session they hold ends.
          </p>
        }
        confirmLabel="Send recovery link"
        confirmVariant="primary"
        operation="recoverStaffCredential"
        version={etag}
        send={(command) =>
          recoverStaffCredential(client, id, command.version ?? etag, {
            reasonCode: command.reasonCode,
            ...(command.note === undefined ? {} : { note: command.note }),
          })
        }
        onDone={(outcome) => {
          const until = formatInstant(outcome.expiresAt);
          finish(
            outcome.coalesced
              ? `A recovery link sent to ${identity.work_email} a moment ago can still be used, so no new one was sent.`
              : `A recovery link is on its way to ${identity.work_email}.${until === undefined ? '' : ` It works until ${until}.`}`,
          );
        }}
        onCancel={() => {
          setAct(undefined);
        }}
        onReload={reload}
      />
    </>
  );
}

/**
 * One staff profile (surfaces/ops-portal.md section 7, `/admin/staff/{id}`; redesign step R7b, Stage 4.4): who the person is, where the profile stands, and what the
 * session may do with it, on the record page template (COMPONENT_PATTERNS, *RecordPage*). The header carries the name, the status, the sentence of what it means and **every act**: for a profile
 * that waits, the decision (approve it, which is the primary act, or reject it: the checker's half of the maker-checker rule); for a person who has a credential, the acts on it (a new first
 * setup link, a recovery of the password, and the reset of an authenticator, which is a page of its own), beside the name and not in a panel of buttons. The body holds the facts and the browsers the person chose to
 * be remembered at (staff-authentication.md section 5.8), each in a panel, and the side column the sessions (a page of their own) as a link in the panel of what is related.
 *
 * A person's standing (SLICE-009, Milestone C, S9.24; the *Standing* panel adapted from a rider's, `/admin/riders/{id}`): **the panel is drawn for every reader of the profile** (`StaffStandingPanel`): the
 * status in words and what it does and does not change; the three acts (*Suspend staff member*, *Reactivate staff member*, *Offboard staff member*) are drawn only to the holder of each one's key, only from
 * the statuses it starts from, never on the signed-in person's own account (one line says so) and not while the page is out of date. A stale version says the profile changed in a banner with *Reload*.
 *
 * A person's authority (SLICE-009, Milestone D, S9.29; the *Authority* panel, the sibling of *Standing*, `StaffAuthorityPanel`): **drawn for every reader of the profile**, the role the person holds now,
 * the one change of role awaiting a decision and the history of every change (`listStaffBundleChanges`, read beside the record); *Propose a new role*, *Approve change* and *Refuse change* to the
 * holders of their keys, for an active person, never on the signed-in person's own account and not while the page is out of date, which a conflict of either panel makes it until the record and the
 * history have both been read again.
 *
 * Every act sends the version the page read (`If-Match`, the `ETag` exactly as the server gave it), so a record that moved is a conflict that
 * is explained and read again, never a silent overwrite. The page can show nothing that opens an account: no credential, no link and no
 * grant is in any answer it reads, and it has no field to put one in. A profile in a hub the session does not act in, and one that is not
 * there, are pages of their own. What the page hides decides nothing: the server refuses every act it should refuse.
 */
export function StaffDetailPage() {
  const { id = '' } = useParams();
  return (
    <WithProfile
      id={id}
      ownsHeading
      heading={(identity) => {
        const title = identity?.full_name ?? 'Staff profile';
        return { title, documentTitle: title };
      }}
    >
      {(record, query) => <Profile id={id} record={record} query={query} />}
    </WithProfile>
  );
}
