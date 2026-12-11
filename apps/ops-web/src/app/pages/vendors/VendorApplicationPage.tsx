import type { UseQueryResult } from '@tanstack/react-query';
import { useEffect, useLayoutEffect, useRef, useState, type SubmitEvent } from 'react';
import { useParams } from 'react-router';

import { Alert } from '../../../components/ui/alert/Alert';
import { Button } from '../../../components/ui/button/Button';
import { ConfirmationDialog } from '../../../components/ui/confirmation/ConfirmationDialog';
import { DescriptionList } from '../../../components/ui/description-list/DescriptionList';
import { Field } from '../../../components/ui/field/Field';
import { ForbiddenPage } from '../../../components/ui/forbidden-state/ForbiddenState';
import { focusFirstInvalid } from '../../../components/ui/form/use-submission';
import { Link } from '../../../components/ui/link/Link';
import { PageHeader } from '../../../components/ui/page-header/PageHeader';
import { Panel } from '../../../components/ui/panel/Panel';
import { RadioGroup } from '../../../components/ui/radio/RadioGroup';
import { ReadState } from '../../../components/ui/read-state/ReadState';
import { Skeleton } from '../../../components/ui/skeleton/Skeleton';
import { StatusBadge } from '../../../components/ui/status-badge/StatusBadge';
import { Textarea } from '../../../components/ui/textarea/Textarea';
import { RecordPage } from '../../../components/ui/templates/RecordPage';
import { useApiClient } from '../../../platform/api/api-client';
import { cannotText } from '../../../platform/problem/capability-words';
import { copyFor, problemOf } from '../../../platform/problem/problem-copy';
import { useSignedInSession } from '../../../platform/session/use-permissions';
import {
  decideVendorOrganization,
  useVendorOrganization,
  type VendorDecision,
  type VendorOrganizationRecord,
} from '../../../platform/vendor/vendor-organization-api';
import { hubNameOf } from '../staff/staff-presentation';
import { UUID } from '../staff/WithProfile';
import { ApplicationFacts } from './ApplicationFacts';
import { applicationSentence, VENDOR_APPLICATION_MAP } from './vendor-presentation';
import './vendors.css';

const OPERATION = 'decideVendorOrganization';
const REASON_LIMIT = 1000;

type Choice = 'approve' | 'reject';
type Kind = 'PHONE' | 'EMAIL';

const KIND_WORDS: Readonly<Record<Kind, string>> = { PHONE: 'phone', EMAIL: 'email' };

const wordsFor = (context: string): string =>
  copyFor({ operation: OPERATION, context, code: 'VALIDATION_FAILED' }) ?? '';

function BackToApprovals() {
  return (
    <p className="vendor-back">
      <Link to="/admin/vendors/approvals">Back to vendor approvals</Link>
    </p>
  );
}

/** Focus to the heading when a page replaces the one that was loading in the same place (see `VendorDetailPage`). */
function useFocusFallenToHeading(): void {
  useLayoutEffect(() => {
    const active = document.activeElement;
    if (active === null || active === document.body) {
      document.querySelector<HTMLElement>('h1')?.focus();
    }
  }, []);
}

function ApplicationNotFound() {
  useFocusFallenToHeading();
  return (
    <>
      <title>Application not found · Melarc Ops Portal</title>
      <PageHeader title="Application not found" />
      <p>{copyFor({ operation: 'getVendorOrganization', code: 'NOT_FOUND' })}</p>
      <BackToApprovals />
    </>
  );
}

function OutsideHubs() {
  useFocusFallenToHeading();
  return <ForbiddenPage kind="outside-hubs" />;
}

function NoAccess() {
  useFocusFallenToHeading();
  return (
    <ForbiddenPage
      kind="permission-missing"
      permission="vendor.read"
      capability="see vendor applications"
    />
  );
}

interface FormErrors {
  readonly choice?: string;
  readonly channel?: string;
  readonly reason?: string;
}

/**
 * The application that was read, and the decision on it. It is given the read itself and does not ask again. **The decision is made on the version read** (`If-Match`): a conflict clears
 * what was chosen (nothing is decided on what was not read again) and keeps the words typed as a reason, and the officer chooses again after the page is read again.
 */
function Application({
  record,
  query,
}: {
  readonly record: VendorOrganizationRecord;
  readonly query: UseQueryResult<VendorOrganizationRecord>;
}) {
  const client = useApiClient();
  const me = useSignedInSession();
  const { organization, etag } = record;
  const [choice, setChoice] = useState<Choice | null>(null);
  const [kind, setKind] = useState<Kind | null>(null);
  const [reason, setReason] = useState('');
  const [invalid, setInvalid] = useState<FormErrors>({});
  const [attempts, setAttempts] = useState(0);
  /** What the officer chose, held while the confirmation is open: the dialog says it and sends it whatever the form does behind it. */
  const [pending, setPending] = useState<VendorDecision | undefined>(undefined);
  const [changed, setChanged] = useState(false);
  const [notice, setNotice] = useState<string | undefined>(undefined);
  const form = useRef<HTMLFormElement>(null);
  const noticeBox = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (notice !== undefined) noticeBox.current?.focus();
  }, [notice]);
  useEffect(() => {
    if (attempts > 0) focusFirstInvalid(form.current);
  }, [attempts]);
  useFocusFallenToHeading();

  if (me === undefined) return null;
  const waiting = organization.operational_status === 'PENDING_SENIOR_OPS_REVIEW';
  const mayDecide = waiting && me.holds('vendor.organization.approve');
  const isMaker = organization.created_by.toLowerCase() === me.session.principal_id?.toLowerCase();
  const anyKind = organization.has_recovery_phone || organization.has_recovery_email;
  const bothKindsRegistered = organization.has_recovery_phone && organization.has_recovery_email;
  const name = organization.legal_name;

  async function reload(): Promise<unknown> {
    setPending(undefined);
    const read = await query.refetch();
    // The warning goes with a read of the application that succeeded, and with nothing less: not with the start of one (the SLICE-009 findings, item 4, 7 December 2026). A read that fails
    // replaces the page with its failure, and a read that mends draws it afresh.
    if (read.isSuccess) setChanged(false);
    return read;
  }

  function review(event: SubmitEvent<HTMLFormElement>): void {
    event.preventDefault();
    // Nothing is decided on what was not read again: the review waits for the read.
    if (changed) return;
    const found: { choice?: string; channel?: string; reason?: string } = {};
    if (choice === null) found.choice = wordsFor('choice');
    if (choice === 'approve' && kind === null) found.channel = wordsFor('channel');
    if (choice === 'reject' && reason.trim() === '') {
      found.reason = copyFor({ operation: OPERATION, code: 'REASON_REQUIRED' }) ?? '';
    }
    setInvalid(found);
    if (Object.keys(found).length > 0) {
      setAttempts((count) => count + 1);
      return;
    }
    if (choice === 'approve' && kind !== null)
      setPending({ approved: true, deliveryChannel: kind });
    if (choice === 'reject') setPending({ approved: false, reason: reason.trim() });
  }

  const decisionPanel = mayDecide ? (
    <Panel title="Decision" headingLevel={2}>
      <form ref={form} noValidate onSubmit={review} className="vendor-decision">
        {isMaker ? (
          <p>
            You made this application. An approver other than you decides it, unless your account is
            allowed to decide what it made.
          </p>
        ) : null}
        <RadioGroup
          legend="What do you decide?"
          name="decision"
          value={choice}
          required
          {...(invalid.choice === undefined ? {} : { error: invalid.choice })}
          {...(anyKind
            ? {}
            : {
                help: 'No setup channel was registered for this vendor, so it cannot be approved.',
              })}
          onChange={(value) => {
            setChoice(value === 'approve' ? 'approve' : 'reject');
            setInvalid({});
          }}
          options={[
            {
              value: 'approve',
              label: 'Approve',
              help: 'Approval queues a setup link for the channel you choose.',
              disabled: !anyKind,
            },
            {
              value: 'reject',
              label: 'Reject',
              help: 'A rejection is final. A new application is a new vendor.',
            },
          ]}
        />
        {choice === 'approve' ? (
          <RadioGroup
            legend="Send the setup link to"
            name="channel"
            value={kind}
            required
            help="You choose where it goes, from what the vendor registered."
            {...(invalid.channel === undefined ? {} : { error: invalid.channel })}
            onChange={(value) => {
              setKind(value === 'PHONE' ? 'PHONE' : 'EMAIL');
              setInvalid({});
            }}
            options={[
              {
                value: 'PHONE',
                label: 'Its registered phone',
                disabled: !organization.has_recovery_phone,
                ...(organization.has_recovery_phone
                  ? {}
                  : { help: 'No phone was registered for this vendor.' }),
              },
              {
                value: 'EMAIL',
                label: 'Its registered email',
                disabled: !organization.has_recovery_email,
                ...(organization.has_recovery_email
                  ? {}
                  : { help: 'No email was registered for this vendor.' }),
              },
            ]}
          />
        ) : null}
        {choice === 'reject' ? (
          <Field
            label="Reason"
            required
            help="One line. Leave out any email address or phone number."
            {...(invalid.reason === undefined ? {} : { error: invalid.reason })}
          >
            <Textarea
              name="reason"
              value={reason}
              maxLength={REASON_LIMIT}
              autoComplete="off"
              onChange={(event) => {
                setReason(event.target.value);
                setInvalid({});
              }}
            />
          </Field>
        ) : null}
        <div className="vendor-decision__actions">
          {/* While the page knows the application changed, the review waits for the read: what was typed stays, and the line says why (the Product Owner's ruling and words of 7 December 2026, the SLICE-009 findings, item 3). */}
          {changed ? (
            <p>Read the application again before you decide.</p>
          ) : (
            <Button type="submit">Review the decision</Button>
          )}
        </div>
      </form>
    </Panel>
  ) : waiting ? (
    <Panel title="Decision" headingLevel={2}>
      <p>{cannotText('vendor.organization.approve', 'decide a vendor’s application')}</p>
    </Panel>
  ) : null;

  return (
    <>
      <RecordPage
        header={{
          code: name,
          titleKind: 'name',
          status: (
            <StatusBadge status={organization.operational_status} map={VENDOR_APPLICATION_MAP} />
          ),
          sentence: applicationSentence(organization.operational_status),
        }}
        {...(changed
          ? {
              conflict: {
                message:
                  'This application changed after you opened it, so nothing was decided. Read it again, then choose again.',
                onReload: () => {
                  void reload();
                },
              },
            }
          : {})}
        notice={
          notice === undefined ? undefined : (
            <div ref={noticeBox} tabIndex={-1}>
              <Alert variant="success">
                <p>{notice}</p>
              </Alert>
            </div>
          )
        }
        main={
          <>
            {decisionPanel}
            <Panel title="The business" headingLevel={2}>
              <DescriptionList
                items={[
                  { label: 'Legal name', value: name },
                  { label: 'Trading name', value: organization.trading_name ?? undefined },
                  {
                    label: 'Hub',
                    value: hubNameOf(organization.responsible_hub_id, me.session.authorized_hubs),
                  },
                  { label: 'Business phone', value: organization.contact_phone ?? undefined },
                  { label: 'Business email', value: organization.contact_email ?? undefined },
                ]}
              />
            </Panel>
          </>
        }
        side={
          <Panel title="Application" headingLevel={2}>
            <ApplicationFacts organization={organization} />
            {me.holds('vendor.read') ? (
              <p>
                <Link to={`/admin/vendors/${organization.vendor_account_id}`}>
                  Open the vendor account
                </Link>
              </p>
            ) : null}
          </Panel>
        }
      />

      <ConfirmationDialog
        open={pending !== undefined}
        title={pending?.approved === false ? `Reject ${name}?` : `Approve ${name}?`}
        consequence={
          pending === undefined ? null : pending.approved ? (
            <>
              <p>
                Approval queues a setup link for its registered{' '}
                {KIND_WORDS[pending.deliveryChannel]}. It is not sent by this step: the message goes
                out through the delivery queue, and the vendor sets its own secret from it.
              </p>
              <p>
                {bothKindsRegistered
                  ? 'If that channel cannot be used, nothing is changed: choose another registered channel.'
                  : 'If that channel cannot be used, nothing is changed: try again when this channel is available.'}
              </p>
            </>
          ) : (
            <p>
              The application is rejected, and the rejection is final: a new application is a new
              vendor. Reason: {pending.reason}
            </p>
          )
        }
        confirmLabel={pending?.approved === false ? 'Reject' : 'Approve'}
        confirmVariant={pending?.approved === false ? 'danger' : 'primary'}
        operation={OPERATION}
        version={etag}
        send={(command) => {
          if (pending === undefined) return Promise.reject(new Error('Nothing was chosen.'));
          return decideVendorOrganization(
            client,
            organization.id,
            command.version ?? etag,
            pending,
          );
        }}
        onDone={() => {
          const decision = pending;
          setPending(undefined);
          setChoice(null);
          setKind(null);
          setReason('');
          setChanged(false);
          setNotice(
            decision?.approved === true
              ? `${name} is approved. The setup link was queued for its registered ${KIND_WORDS[decision.deliveryChannel]}.`
              : `${name} is rejected.`,
          );
          void query.refetch();
        }}
        onCancel={() => {
          setPending(undefined);
        }}
        onReload={reload}
        onConflict={() => {
          // Nothing is decided on what was not read again: the choice goes, and the words typed as a reason stay.
          setChanged(true);
          setChoice(null);
          setKind(null);
        }}
      />
    </>
  );
}

function Reading({ id }: { readonly id: string }) {
  const query = useVendorOrganization(id);
  if (query.status === 'error') {
    const problem = problemOf(query.error, { operation: 'getVendorOrganization' });
    if (problem.kind === 'not-found') return <ApplicationNotFound />;
    if (problem.kind === 'forbidden' && problem.forbidden === 'outside-hubs') {
      return <OutsideHubs />;
    }
    if (problem.kind === 'forbidden' && problem.forbidden === 'permission-missing') {
      return <NoAccess />;
    }
  }
  const title = query.data?.organization.legal_name ?? 'Vendor application';
  return (
    <>
      <title>{`${title} · Melarc Ops Portal`}</title>
      <BackToApprovals />
      {query.status === 'success' ? (
        <Application record={query.data} query={query} />
      ) : (
        <>
          <PageHeader title="Vendor application" />
          <ReadState<VendorOrganizationRecord>
            query={query}
            isEmpty={() => false}
            empty={null}
            loadingLabel="Loading the application…"
            skeleton={<Skeleton lines={4} />}
            permission="vendor.read"
            capability="see vendor applications"
            operation="getVendorOrganization"
          >
            {() => null}
          </ReadState>
        </>
      )}
    </>
  );
}

/**
 * One vendor application and its decision (surfaces/ops-portal.md section 7, `/admin/vendors/approvals/{id}`; SLICE-008, Milestone A; the record template, with the decision as the act and a
 * confirmation that says what it will do before it is sent). **It is read from the server whoever opens it**: the address names the application, so a reload, another browser or another
 * officer's session shows the same standing, maker, version and history, and nothing of an application is kept in the browser. An approval is made with the kind of channel chosen from what the
 * vendor registered (the approver chooses, the vendor never does); a rejection needs a reason and is final. **Nothing it draws is a number, an address or a link**, and its success says what was
 * recorded and never more: a setup link was queued, not that it was sent or received.
 */
export function VendorApplicationPage() {
  const { id = '' } = useParams();
  if (!UUID.test(id)) return <ApplicationNotFound />;
  return <Reading key={id} id={id} />;
}
