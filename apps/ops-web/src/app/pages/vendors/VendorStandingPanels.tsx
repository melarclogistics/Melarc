import { useRef, useState } from 'react';

import { Alert } from '../../../components/ui/alert/Alert';
import { Button } from '../../../components/ui/button/Button';
import { Field } from '../../../components/ui/field/Field';
import { Panel } from '../../../components/ui/panel/Panel';
import { ReadState } from '../../../components/ui/read-state/ReadState';
import { Select } from '../../../components/ui/select/Select';
import { Skeleton } from '../../../components/ui/skeleton/Skeleton';
import { Textarea } from '../../../components/ui/textarea/Textarea';
import { useApiClient } from '../../../platform/api/api-client';
import { copyFor, type Problem } from '../../../platform/problem/problem-copy';
import { useSignedInSession } from '../../../platform/session/use-permissions';
import { formatInstant } from '../../../platform/time/format-time';
import {
  useVendorOrganization,
  type VendorOrganizationRecord,
} from '../../../platform/vendor/vendor-organization-api';
import type { VendorOrganizationView } from '../../../platform/vendor/vendor-organization-shape';
import {
  GROUNDS_WORDS,
  SUSPENSION_GROUNDS,
  clearSecurityHold,
  openSecurityHold,
  reactivateVendor,
  suspendVendor,
  terminateVendor,
  useSecurityHolds,
  type SecurityHoldView,
  type SuspensionGrounds,
} from '../../../platform/vendor/vendor-standing-api';
import { ActDialog } from '../manifests/ManifestActDialogs';

const REASON_LIMIT = 1000;

/**
 * What a suspension, its lift, the end of a relationship and a security hold do and do not do, in one place (SLICE-008, Milestone D). **Approved by the Product Owner on 6 December 2026 (D-08-04).** They say what changes and what does not, and
 * promise nothing: no return, no refund and no recall.
 */
export const STANDING_WORDS = {
  suspend:
    'Suspending a vendor ends its sign-in and holds every order of its that has not been delivered. It changes no order, price or amount owed, and what Melarc already holds is still received, ordered and delivered.',
  lift: 'Lifting the suspension resumes every held item in one act and lets the vendor sign in again. It does not turn the allowance back on.',
  terminate:
    'Ending the relationship closes the vendor’s account for good: it can no longer sign in or recover its access. What the vendor owes stays owed and payable, and nothing is deleted. This cannot be undone.',
  hold: 'A security hold stops this vendor from booking new pickups and from having a vendor-paid order confirmed. Work already moving continues and the vendor can still sign in. The vendor and the hubs’ officers are not told that a hold exists.',
  notApproved: 'This vendor’s application has not been approved, so there is nothing to suspend.',
} as const;

type Act = 'suspend' | 'lift' | 'terminate';

const OPERATION: Readonly<Record<Act, 'suspendVendor' | 'reactivateVendor' | 'terminateVendor'>> = {
  suspend: 'suspendVendor',
  lift: 'reactivateVendor',
  terminate: 'terminateVendor',
};

function ReasonField({
  value,
  error,
  onChange,
}: {
  readonly value: string;
  readonly error: string | undefined;
  readonly onChange: (value: string) => void;
}) {
  return (
    <Field
      label="Reason"
      required
      help="One line. Leave out any email address or phone number."
      {...(error === undefined ? {} : { error })}
    >
      <Textarea
        name="reason"
        value={value}
        maxLength={REASON_LIMIT}
        autoComplete="off"
        onChange={(event) => {
          onChange(event.target.value);
        }}
      />
    </Field>
  );
}

/**
 * A vendor's standing on its record (surfaces/ops-portal.md section 7; SLICE-008, Milestone D, S8.27): whether it is active, suspended or ended, and the acts a session holds the keys of: **suspend** an active vendor
 * (one of the four grounds and a reason), **lift** a suspension (a reason) and **end the relationship** of a suspended one (a reason). The version an act is sent on is the one just read, the page decides nothing, and
 * **a suspension changes no order, price or amount owed**, which the words say next to every act.
 */
export function VendorSuspensionPanel({ organizationId }: { readonly organizationId: string }) {
  const client = useApiClient();
  const me = useSignedInSession();
  const mayCreate = me?.holds('vendor.suspension.create') === true;
  const mayLift = me?.holds('vendor.suspension.lift') === true;
  const mayTerminate = me?.holds('vendor.organization.terminate') === true;
  const holdsAny = mayCreate || mayLift || mayTerminate;
  const query = useVendorOrganization(organizationId, holdsAny);
  const [act, setAct] = useState<Act | undefined>(undefined);
  const [notice, setNotice] = useState<string | undefined>(undefined);
  const [reason, setReason] = useState('');
  const [grounds, setGrounds] = useState<SuspensionGrounds | ''>('');
  const [invalid, setInvalid] = useState<{ reason?: string; grounds?: string }>({});
  const noticeBox = useRef<HTMLDivElement>(null);
  if (!holdsAny) return null;

  const close = (): void => {
    setAct(undefined);
    setReason('');
    setGrounds('');
    setInvalid({});
  };
  const finish = (message: string): void => {
    close();
    setNotice(message);
    void query.refetch();
    queueMicrotask(() => noticeBox.current?.focus());
  };
  const wordsFor = (operation: string, context: 'reason' | 'grounds', code: string): string =>
    copyFor({ operation, context, code }) ?? '';

  return (
    <Panel title="Standing" headingLevel={2}>
      {notice === undefined ? null : (
        <div ref={noticeBox} tabIndex={-1}>
          <Alert variant="success">
            <p>{notice}</p>
          </Alert>
        </div>
      )}
      <ReadState<VendorOrganizationRecord>
        query={query}
        isEmpty={() => false}
        empty={null}
        loadingLabel="Loading the standing…"
        skeleton={<Skeleton lines={2} />}
        permission="vendor.read"
        capability="see vendor accounts"
        operation="getVendorOrganization"
      >
        {(record) => {
          const status = record.organization.operational_status;
          const version = record.etag;
          const buttons: { act: Act; label: string; danger?: boolean }[] = [];
          if (status === 'ACTIVE' && mayCreate)
            buttons.push({ act: 'suspend', label: 'Suspend this vendor' });
          if (status === 'SUSPENDED' && mayLift)
            buttons.push({ act: 'lift', label: 'Lift the suspension' });
          if (status === 'SUSPENDED' && mayTerminate) {
            buttons.push({ act: 'terminate', label: 'End the relationship', danger: true });
          }
          return (
            <>
              <p>
                <strong>{statusText(record.organization)}</strong>
              </p>
              {status === 'ACTIVE' ? <p>{STANDING_WORDS.suspend}</p> : null}
              {status === 'SUSPENDED' ? (
                <>
                  <p>{STANDING_WORDS.lift}</p>
                  <p>{STANDING_WORDS.terminate}</p>
                </>
              ) : null}
              {status === 'PENDING_SENIOR_OPS_REVIEW' || status === 'REJECTED' ? (
                <p>{STANDING_WORDS.notApproved}</p>
              ) : null}
              <div className="vendor-standing-acts">
                {buttons.map((button) => (
                  <Button
                    key={button.act}
                    type="button"
                    variant="secondary"
                    onClick={() => {
                      setNotice(undefined);
                      setAct(button.act);
                    }}
                  >
                    {button.label}
                  </Button>
                ))}
              </div>
              {act === undefined ? null : (
                <ActDialog<
                  { readonly reason: string; readonly grounds?: SuspensionGrounds },
                  VendorOrganizationView
                >
                  open
                  title={
                    act === 'suspend'
                      ? 'Suspend this vendor?'
                      : act === 'lift'
                        ? 'Lift the suspension?'
                        : 'End the relationship?'
                  }
                  consequence={
                    <p>
                      {act === 'suspend'
                        ? STANDING_WORDS.suspend
                        : act === 'lift'
                          ? STANDING_WORDS.lift
                          : STANDING_WORDS.terminate}
                    </p>
                  }
                  confirmLabel={
                    act === 'suspend'
                      ? 'Suspend'
                      : act === 'lift'
                        ? 'Lift the suspension'
                        : 'End the relationship'
                  }
                  confirmVariant={act === 'terminate' ? 'danger' : 'primary'}
                  operation={OPERATION[act]}
                  retryable={false}
                  build={() => {
                    const found: { reason?: string; grounds?: string } = {};
                    if (reason.trim() === '')
                      found.reason = wordsFor(OPERATION[act], 'reason', 'REASON_REQUIRED');
                    if (act === 'suspend' && grounds === '') {
                      found.grounds = wordsFor('suspendVendor', 'grounds', 'VALIDATION_FAILED');
                    }
                    setInvalid(found);
                    if (found.reason !== undefined || found.grounds !== undefined) return undefined;
                    return act === 'suspend' && grounds !== ''
                      ? { reason: reason.trim(), grounds }
                      : { reason: reason.trim() };
                  }}
                  send={(command) =>
                    act === 'suspend'
                      ? suspendVendor(client, organizationId, version, {
                          grounds: command.grounds ?? 'NON_PAYMENT_OVERDUE',
                          reason: command.reason,
                        })
                      : act === 'lift'
                        ? reactivateVendor(client, organizationId, version, command.reason)
                        : terminateVendor(client, organizationId, version, command.reason)
                  }
                  onDone={() => {
                    finish(
                      act === 'suspend'
                        ? 'The vendor is suspended. Nothing it owes or has ordered was changed.'
                        : act === 'lift'
                          ? 'The suspension is lifted and every held item is resumed.'
                          : 'The relationship has ended.',
                    );
                  }}
                  onCancel={close}
                  onReload={() => {
                    close();
                    return query.refetch();
                  }}
                  onRefused={(problem: Problem) => {
                    if (problem.violations?.some((violation) => violation.pointer === '/reason')) {
                      setInvalid({
                        reason: wordsFor(OPERATION[act], 'reason', 'VALIDATION_FAILED'),
                      });
                    }
                  }}
                >
                  {act === 'suspend' ? (
                    <Field
                      label="Grounds"
                      required
                      {...(invalid.grounds === undefined ? {} : { error: invalid.grounds })}
                    >
                      <Select
                        name="grounds"
                        value={grounds}
                        onChange={(event) => {
                          setGrounds(
                            SUSPENSION_GROUNDS.find((each) => each === event.target.value) ?? '',
                          );
                          setInvalid((current) => ({ ...current, grounds: undefined }));
                        }}
                      >
                        <option value="">Choose the grounds</option>
                        {SUSPENSION_GROUNDS.map((each) => (
                          <option key={each} value={each}>
                            {GROUNDS_WORDS[each]}
                          </option>
                        ))}
                      </Select>
                    </Field>
                  ) : null}
                  <ReasonField
                    value={reason}
                    error={invalid.reason}
                    onChange={(value) => {
                      setReason(value);
                      setInvalid((current) => ({ ...current, reason: undefined }));
                    }}
                  />
                </ActDialog>
              )}
            </>
          );
        }}
      </ReadState>
    </Panel>
  );
}

const statusText = (organization: VendorOrganizationView): string => {
  switch (organization.operational_status) {
    case 'ACTIVE':
      return 'This vendor is active.';
    case 'SUSPENDED':
      return 'This vendor is suspended.';
    case 'TERMINATED':
      return 'The relationship with this vendor has ended.';
    case 'REJECTED':
      return 'This vendor’s application was rejected.';
    default:
      return 'This vendor’s application is waiting for approval.';
  }
};

/**
 * The security holds on a vendor, for a Platform Admin (SLICE-008, S8.26 and S8.27): every hold, open and cleared, with when and why; **open one** with a reason and **clear one** with a reason, each under a key of its own so
 * that a lost answer sent again changes nothing twice. The hub's officers and the vendor are not told a hold exists; this panel is for the holders of the key alone.
 */
export function VendorSecurityHoldsPanel({ organizationId }: { readonly organizationId: string }) {
  const client = useApiClient();
  const me = useSignedInSession();
  const holds = me?.holds('vendor.security_hold.manage') === true;
  const query = useSecurityHolds(organizationId, holds);
  const [act, setAct] = useState<
    | { readonly kind: 'open' }
    | { readonly kind: 'clear'; readonly hold: SecurityHoldView }
    | undefined
  >(undefined);
  const [notice, setNotice] = useState<string | undefined>(undefined);
  const [reason, setReason] = useState('');
  const [invalid, setInvalid] = useState<string | undefined>(undefined);
  const noticeBox = useRef<HTMLDivElement>(null);
  if (!holds) return null;

  const close = (): void => {
    setAct(undefined);
    setReason('');
    setInvalid(undefined);
  };
  const finish = (message: string): void => {
    close();
    setNotice(message);
    void query.refetch();
    queueMicrotask(() => noticeBox.current?.focus());
  };

  return (
    <Panel
      title="Security holds"
      headingLevel={2}
      action={
        <Button
          type="button"
          variant="secondary"
          onClick={() => {
            setNotice(undefined);
            setAct({ kind: 'open' });
          }}
        >
          Open a security hold
        </Button>
      }
    >
      {notice === undefined ? null : (
        <div ref={noticeBox} tabIndex={-1}>
          <Alert variant="success">
            <p>{notice}</p>
          </Alert>
        </div>
      )}
      <p>{STANDING_WORDS.hold}</p>
      <ReadState<readonly SecurityHoldView[]>
        query={query}
        isEmpty={(items) => items.length === 0}
        empty={<p>This vendor has no security hold.</p>}
        loadingLabel="Loading the security holds…"
        skeleton={<Skeleton lines={2} />}
        permission="vendor.read"
        capability="see vendor accounts"
        operation="listSecurityRiskHolds"
      >
        {(items) => (
          <ul className="vendor-standing-holds">
            {items.map((hold) => (
              <li key={hold.id}>
                <strong>{hold.state === 'OPEN' ? 'Open' : 'Cleared'}</strong>
                {`: opened ${formatInstant(hold.opened_at) ?? 'at a time not recorded'}, ${hold.open_reason}`}
                {hold.state === 'CLEARED'
                  ? `. Cleared ${formatInstant(hold.cleared_at ?? '') ?? 'at a time not recorded'}${hold.clear_reason === null ? '' : `: ${hold.clear_reason}`}`
                  : null}{' '}
                {hold.state === 'OPEN' ? (
                  <Button
                    type="button"
                    variant="secondary"
                    aria-label={`Clear the hold opened ${formatInstant(hold.opened_at) ?? 'earlier'}`}
                    onClick={() => {
                      setNotice(undefined);
                      setAct({ kind: 'clear', hold });
                    }}
                  >
                    Clear
                  </Button>
                ) : null}
              </li>
            ))}
          </ul>
        )}
      </ReadState>
      {act === undefined ? null : (
        <ActDialog<{ readonly reason: string }, SecurityHoldView>
          open
          title={act.kind === 'open' ? 'Open a security hold?' : 'Clear this security hold?'}
          consequence={
            <p>
              {act.kind === 'open'
                ? STANDING_WORDS.hold
                : 'The vendor may book again once no other hold on it is open. The hold stays on the record with who cleared it and why.'}
            </p>
          }
          confirmLabel={act.kind === 'open' ? 'Open the hold' : 'Clear the hold'}
          operation={act.kind === 'open' ? 'openSecurityRiskHold' : 'clearSecurityRiskHold'}
          retryable
          build={() => {
            if (reason.trim() === '') {
              setInvalid(
                copyFor({
                  operation: act.kind === 'open' ? 'openSecurityRiskHold' : 'clearSecurityRiskHold',
                  code: 'REASON_REQUIRED',
                }) ?? '',
              );
              return undefined;
            }
            return { reason: reason.trim() };
          }}
          send={(command, key) =>
            act.kind === 'open'
              ? openSecurityHold(client, organizationId, command.reason, key)
              : clearSecurityHold(client, organizationId, act.hold.id, command.reason, key)
          }
          onDone={() => {
            finish(
              act.kind === 'open' ? 'The security hold is open.' : 'The security hold is cleared.',
            );
          }}
          onCancel={close}
          onReload={() => {
            close();
            return query.refetch();
          }}
        >
          <ReasonField
            value={reason}
            error={invalid}
            onChange={(value) => {
              setReason(value);
              setInvalid(undefined);
            }}
          />
        </ActDialog>
      )}
    </Panel>
  );
}
