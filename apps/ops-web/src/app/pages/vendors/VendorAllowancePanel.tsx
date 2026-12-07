import { useRef, useState } from 'react';

import { Alert } from '../../../components/ui/alert/Alert';
import { Button } from '../../../components/ui/button/Button';
import { Field } from '../../../components/ui/field/Field';
import { Panel } from '../../../components/ui/panel/Panel';
import { ReadState } from '../../../components/ui/read-state/ReadState';
import { Skeleton } from '../../../components/ui/skeleton/Skeleton';
import { Textarea } from '../../../components/ui/textarea/Textarea';
import { useApiClient } from '../../../platform/api/api-client';
import { copyFor, type Problem } from '../../../platform/problem/problem-copy';
import { useSignedInSession } from '../../../platform/session/use-permissions';
import { formatInstant } from '../../../platform/time/format-time';
import {
  decideAllowance,
  useVendorAllowance,
  useVendorEligibility,
  type VendorAllowanceView,
} from '../../../platform/vendor/vendor-allowance-api';
import type { VendorOrganizationStatus } from '../../../platform/vendor/vendor-shape';
import { ActDialog } from '../manifests/ManifestActDialogs';

const REASON_LIMIT = 1000;

/**
 * What the allowance is and is not, in one place: **the Product Owner's decision of 30 November 2026 (D-08-10, option (b))**. The words were approved by the Product Owner on 30 November 2026, and the *Booking and payment* panel's on 6 December 2026 (D-08-04). They say what turning it on
 * or off changes and what it does not, and nothing in them promises credit.
 */
export const ALLOWANCE_WORDS = {
  what: 'Turning the allowance on does not let goods leave unpaid. Whatever part of a delivery charge the vendor owes is still paid before dispatch, whether the allowance is on or off.',
  changes:
    'Turning it on or off changes no existing order, price or amount owed. Credit, billing and statements come later, with the financial work.',
  notApproved: 'The allowance can be decided once the vendor’s application is approved.',
  // Approved by the Product Owner on 7 December 2026 with the correction D-08-03: shown for a suspended vendor whose allowance is off.
  suspended: 'The allowance can be turned on once the suspension is lifted.',
  // Written on 7 December 2026 at the Product Owner's request: a rejection and a termination are final (state-machines.md §24), so no approval is to come and the server decides nothing for either.
  rejected: 'A rejected vendor’s allowance cannot be changed.',
  terminated: 'A terminated vendor’s allowance cannot be changed.',
} as const;

/**
 * What stands in the way of a decision, said above the allowance, by where the vendor stands: an application still waiting is approved in time, and a rejection and a termination are final. An approved
 * vendor has nothing in the way, and a suspended one's words are beside the allowance, because they depend on whether it is on.
 */
function standingWords(standing: VendorOrganizationStatus): string | undefined {
  switch (standing) {
    case 'ACTIVE':
    case 'SUSPENDED':
      return undefined;
    case 'CREATED_BY_OPS':
    case 'PENDING_SENIOR_OPS_REVIEW':
      return ALLOWANCE_WORDS.notApproved;
    case 'REJECTED':
      return ALLOWANCE_WORDS.rejected;
    case 'TERMINATED':
      return ALLOWANCE_WORDS.terminated;
  }
}

type Direction = 'enable' | 'disable';

/**
 * A vendor's account allowance on the vendor's record (surfaces/ops-portal.md section 7; SLICE-008, Milestone C, S8.19), for a Platform Admin, who holds the two keys: where it stands, when and why it was last
 * decided, and the act that moves it with a reason in either direction. **It records a decision and changes no order** (the words above say so on the screen, next to the act), the eligibility beneath it is the
 * server's, and the page decides nothing: the version an act is sent on is the one just read, and a stale one is refused. The acts follow the vendor's standing as the server does: both while the vendor is
 * approved, only turning it off while the vendor is suspended (D-08-03, the Product Owner's correction of 6 December 2026: a suspension does not move the allowance), and none for a vendor whose application
 * waits or whose standing is final, with the words of that standing.
 */
export function VendorAllowancePanel({
  organizationId,
  standing,
}: {
  readonly organizationId: string;
  readonly standing: VendorOrganizationStatus;
}) {
  const approved = standing === 'ACTIVE';
  const suspended = standing === 'SUSPENDED';
  const blocked = standingWords(standing);
  const client = useApiClient();
  const me = useSignedInSession();
  const mayEnable = me?.holds('vendor.allowance.enable') === true;
  const mayDisable = me?.holds('vendor.allowance.disable') === true;
  const query = useVendorAllowance(organizationId, mayEnable || mayDisable);
  const [act, setAct] = useState<{ readonly direction: Direction } | undefined>(undefined);
  const [notice, setNotice] = useState<string | undefined>(undefined);
  const [reason, setReason] = useState('');
  const [invalid, setInvalid] = useState<string | undefined>(undefined);
  const noticeBox = useRef<HTMLDivElement>(null);

  // The panel is for the holders of the keys; a reader of one hub is shown none of it.
  if (!mayEnable && !mayDisable) return null;

  const close = (): void => {
    setAct(undefined);
    setReason('');
    setInvalid(undefined);
  };
  const finish = (saved: VendorAllowanceView): void => {
    close();
    setNotice(
      saved.state === 'ENABLED'
        ? 'The allowance is on. Every amount the vendor owes is still paid before dispatch.'
        : 'The allowance is off.',
    );
    void query.refetch();
    queueMicrotask(() => noticeBox.current?.focus());
  };

  return (
    <Panel title="Account allowance" headingLevel={2}>
      {notice === undefined ? null : (
        <div ref={noticeBox} tabIndex={-1}>
          <Alert variant="success">
            <p>{notice}</p>
          </Alert>
        </div>
      )}
      <p>{ALLOWANCE_WORDS.what}</p>
      <p>{ALLOWANCE_WORDS.changes}</p>
      {blocked === undefined ? null : <p>{blocked}</p>}
      <ReadState<VendorAllowanceView>
        query={query}
        isEmpty={() => false}
        empty={null}
        loadingLabel="Loading the allowance…"
        skeleton={<Skeleton lines={2} />}
        permission="vendor.read"
        capability="see vendor accounts"
        operation="getVendorAllowance"
      >
        {(allowance) => {
          const on = allowance.state === 'ENABLED';
          const direction: Direction = on ? 'disable' : 'enable';
          const may = on ? mayDisable : mayEnable;
          const decidable = approved || (suspended && on);
          return (
            <>
              <p>
                <strong>{on ? 'The allowance is on.' : 'The allowance is off.'}</strong>
                {allowance.decided_at === null
                  ? ' It has never been changed.'
                  : ` Last decided ${formatInstant(allowance.decided_at) ?? 'a time not recorded'}${
                      allowance.reason === null ? '.' : `: ${allowance.reason}`
                    }`}
              </p>
              {suspended && !on ? <p>{ALLOWANCE_WORDS.suspended}</p> : null}
              {decidable && may ? (
                <Button
                  type="button"
                  variant="secondary"
                  onClick={() => {
                    setNotice(undefined);
                    setAct({ direction });
                  }}
                >
                  {on ? 'Turn the allowance off' : 'Turn the allowance on'}
                </Button>
              ) : null}
              {act === undefined ? null : (
                <ActDialog<{ readonly reason: string }, VendorAllowanceView>
                  open
                  title={
                    act.direction === 'enable'
                      ? 'Turn the allowance on?'
                      : 'Turn the allowance off?'
                  }
                  consequence={
                    <>
                      <p>{ALLOWANCE_WORDS.what}</p>
                      <p>{ALLOWANCE_WORDS.changes}</p>
                    </>
                  }
                  confirmLabel={act.direction === 'enable' ? 'Turn on' : 'Turn off'}
                  operation={
                    act.direction === 'enable' ? 'enableVendorAllowance' : 'disableVendorAllowance'
                  }
                  retryable={false}
                  build={() => {
                    if (reason.trim() === '') {
                      setInvalid(
                        copyFor({
                          operation:
                            act.direction === 'enable'
                              ? 'enableVendorAllowance'
                              : 'disableVendorAllowance',
                          code: 'REASON_REQUIRED',
                        }) ?? '',
                      );
                      return undefined;
                    }
                    return { reason: reason.trim() };
                  }}
                  send={(command) =>
                    decideAllowance(
                      client,
                      organizationId,
                      act.direction,
                      allowance.version,
                      command.reason,
                    )
                  }
                  onDone={finish}
                  onCancel={close}
                  onReload={() => {
                    close();
                    return query.refetch();
                  }}
                  onRefused={(problem: Problem) => {
                    if (problem.violations?.some((violation) => violation.pointer === '/reason')) {
                      setInvalid(
                        copyFor({
                          operation:
                            act.direction === 'enable'
                              ? 'enableVendorAllowance'
                              : 'disableVendorAllowance',
                          context: 'reason',
                          code: 'VALIDATION_FAILED',
                        }) ?? '',
                      );
                    }
                  }}
                >
                  <Field
                    label="Reason"
                    required
                    help="One line. Leave out any email address or phone number."
                    {...(invalid === undefined ? {} : { error: invalid })}
                  >
                    <Textarea
                      name="reason"
                      value={reason}
                      maxLength={REASON_LIMIT}
                      autoComplete="off"
                      onChange={(event) => {
                        setReason(event.target.value);
                        setInvalid(undefined);
                      }}
                    />
                  </Field>
                </ActDialog>
              )}
            </>
          );
        }}
      </ReadState>
    </Panel>
  );
}

/**
 * What the platform says of whether a vendor may book and pays before dispatch, for a holder of `vendor.read` (SLICE-008, S8.17 and S8.19): the two facts of `getVendorOperationalEligibility`, in words, and
 * **nothing about why**. Today every vendor pays before dispatch, whatever its allowance says.
 */
export function VendorEligibilityPanel({ organizationId }: { readonly organizationId: string }) {
  const me = useSignedInSession();
  const holds = me?.holds('vendor.read') === true;
  const query = useVendorEligibility(organizationId, holds);
  if (!holds) return null;
  return (
    <Panel title="Booking and payment" headingLevel={2}>
      <ReadState
        query={query}
        isEmpty={() => false}
        empty={null}
        loadingLabel="Loading…"
        skeleton={<Skeleton lines={2} />}
        permission="vendor.read"
        capability="see vendor accounts"
        operation="getVendorOperationalEligibility"
      >
        {(eligibility) => (
          <ul>
            <li>
              {eligibility.mayCreatePickup
                ? 'This vendor may book pickups.'
                : 'This vendor may not book pickups now.'}
            </li>
            <li>
              {eligibility.requiresPrepayment
                ? 'What this vendor owes on an order is paid before dispatch.'
                : 'What this vendor owes on an order is not paid before dispatch.'}
            </li>
          </ul>
        )}
      </ReadState>
    </Panel>
  );
}
