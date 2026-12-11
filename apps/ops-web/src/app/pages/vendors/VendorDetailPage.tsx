import type { UseQueryResult } from '@tanstack/react-query';
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { useParams } from 'react-router';

import { Alert } from '../../../components/ui/alert/Alert';
import { Button } from '../../../components/ui/button/Button';
import { CardFacts } from '../../../components/ui/card-facts/CardFacts';
import { DataTable, type DataColumn } from '../../../components/ui/data-table/DataTable';
import { DescriptionList } from '../../../components/ui/description-list/DescriptionList';
import { ForbiddenPage } from '../../../components/ui/forbidden-state/ForbiddenState';
import { Link } from '../../../components/ui/link/Link';
import { PageHeader } from '../../../components/ui/page-header/PageHeader';
import { Panel } from '../../../components/ui/panel/Panel';
import { ReadState } from '../../../components/ui/read-state/ReadState';
import { ReasonConfirmationDialog } from '../../../components/ui/reason-confirmation/ReasonConfirmationDialog';
import { Skeleton } from '../../../components/ui/skeleton/Skeleton';
import { StatusBadge } from '../../../components/ui/status-badge/StatusBadge';
import { RecordPage } from '../../../components/ui/templates/RecordPage';
import { useApiClient } from '../../../platform/api/api-client';
import { copyFor, problemOf } from '../../../platform/problem/problem-copy';
import { useSignedInSession } from '../../../platform/session/use-permissions';
import { formatInstant } from '../../../platform/time/format-time';
import { useVendorAccount, type VendorRecord } from '../../../platform/vendor/use-vendor-queries';
import {
  useVendorOrganization,
  type VendorOrganizationRecord,
} from '../../../platform/vendor/vendor-organization-api';
import {
  recoverVendorCredential,
  reissueVendorSetupLink,
} from '../../../platform/vendor/vendor-commands';
import type { RegisteredDeviceView } from '../../../platform/vendor/vendor-shape';
import { hubNameOf } from '../staff/staff-presentation';
import { UUID } from '../staff/WithProfile';
import { ApplicationFacts } from './ApplicationFacts';
import { VendorAllowancePanel, VendorEligibilityPanel } from './VendorAllowancePanel';
import { VendorContactPanel } from './VendorContactPanel';
import { VendorSecurityHoldsPanel, VendorSuspensionPanel } from './VendorStandingPanels';
import { VendorLocationsPanel } from './VendorLocationsPanel';
import {
  applicationSentence,
  channelSentence,
  DEVICE_STATUS_MAP,
  registeredBySentence,
  secretSentence,
  VENDOR_APPLICATION_MAP,
  VENDOR_STATUS_MAP,
} from './vendor-presentation';
import './vendors.css';

type Act = 'reissue' | 'recover';

/**
 * The way back from the account's page, in every state of it (loading, read, not found): the list of accounts, as one link above the heading, which a person who has pressed it while the
 * account was on its way does not lose to the page replacing it. A record page has this and no breadcrumb.
 */
function BackToVendors() {
  return (
    <p className="vendor-back">
      <Link to="/admin/vendors">Back to vendors</Link>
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

function AccountNotFound() {
  useFocusFallenToHeading();
  return (
    <>
      <title>Account not found · Melarc Ops Portal</title>
      <PageHeader title="Account not found" />
      <p>{copyFor({ operation: 'getVendorAccount', code: 'NOT_FOUND' })}</p>
      <BackToVendors />
    </>
  );
}

function OutsideHubs() {
  useFocusFallenToHeading();
  return <ForbiddenPage kind="outside-hubs" />;
}

function NoAccess() {
  useFocusFallenToHeading();
  return <ForbiddenPage kind="permission-missing" permission="vendor.read" />;
}

/** One browser of the account as a card, for a room too narrow for the columns: its status, then the facts, each a label and its value (`CardFacts`). */
function BrowserCard({
  device,
  organisation,
}: {
  readonly device: RegisteredDeviceView;
  readonly organisation: ReactNode;
}) {
  return (
    <CardFacts
      head={<StatusBadge status={device.status} map={DEVICE_STATUS_MAP} />}
      facts={[
        {
          label: 'Registered',
          value:
            device.registered_at === undefined
              ? 'Not recorded'
              : (formatInstant(device.registered_at) ?? 'Not recorded'),
        },
        { label: 'Registered by', value: organisation },
      ]}
    />
  );
}

/**
 * The application of the vendor (SLICE-008): the organisation's own read, **apart from the account's**, so that an application that could not be read leaves the sign-in section in place
 * and says so, and is never inferred from the account's status. It draws what the server states of the application and one link to its page; it has nowhere to draw an address or a link.
 */
function ApplicationSection({ organizationId }: { readonly organizationId: string }) {
  const query = useVendorOrganization(organizationId);
  return (
    <Panel title="Application" headingLevel={2}>
      <ReadState<VendorOrganizationRecord>
        query={query}
        isEmpty={() => false}
        empty={null}
        loadingLabel="Loading the application…"
        skeleton={<Skeleton lines={3} />}
        permission="vendor.read"
        operation="getVendorOrganization"
      >
        {(record) => (
          <>
            <ApplicationFacts organization={record.organization} />
            <p>
              <Link to={`/admin/vendors/approvals/${record.organization.id}`}>
                Open the application
              </Link>
            </p>
          </>
        )}
      </ReadState>
    </Panel>
  );
}

/** The account that was read, and what the session may do with it. It is given the read itself and does not ask again. */
function Account({
  id,
  record,
  query,
}: {
  readonly id: string;
  readonly record: VendorRecord;
  readonly query: UseQueryResult<VendorRecord>;
}) {
  const client = useApiClient();
  const me = useSignedInSession();
  const [act, setAct] = useState<Act | undefined>(undefined);
  const [notice, setNotice] = useState<string | undefined>(undefined);
  const noticeBox = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (notice !== undefined) noticeBox.current?.focus();
  }, [notice]);
  // The page draws its own heading once the account is read (the one the wrapper drew while it loaded is gone): focus is put on it, as on any record page.
  useFocusFallenToHeading();

  if (me === undefined) return null;
  const { account, devices, etag } = record;
  const refreshing = query.isFetching;
  // An account that already holds a secret is recovered, not set up again (STATE_CONFLICT on a re-issue); one that holds none is set up. **A vendor whose application is not approved is sent no
  // link at all**: the approval is what issues the first one and the server refuses a re-issue before it, so the act is not offered and the page says why (the Sign-in list, below).
  const approved = account.operational_status === 'ACTIVE';
  // Whether the application still waits for its decision: only then is "no link yet, the application first" true. A suspended or terminated vendor was sent a link at its approval, and a rejected one
  // never will be (the Product Owner's ruling of 7 December 2026 on the wording of this page).
  const waiting =
    account.operational_status === 'PENDING_SENIOR_OPS_REVIEW' ||
    account.operational_status === 'CREATED_BY_OPS';
  const mayReissue =
    !account.credential_established && approved && me.holds('vendor.organization.approve');
  const mayRecover = account.credential_established && me.holds('vendor.credential.recover');
  const where = channelSentence(account).toLowerCase();

  function finish(message: string): void {
    setAct(undefined);
    setNotice(message);
    void query.refetch();
  }
  function reload(): Promise<unknown> {
    setAct(undefined);
    return query.refetch();
  }

  // A browser the vendor registered itself is the organisation's act, never a person's: the account is shared (AC-SLICE-000-15).
  const columns: DataColumn<RegisteredDeviceView>[] = [
    {
      id: 'status',
      header: 'Status',
      cell: (row) => <StatusBadge status={row.status} map={DEVICE_STATUS_MAP} />,
    },
    {
      id: 'registered',
      header: 'Registered',
      cell: (row) =>
        row.registered_at === undefined
          ? 'Not recorded'
          : (formatInstant(row.registered_at) ?? 'Not recorded'),
    },
    { id: 'by', header: 'Registered by', cell: (row) => registeredBySentence(row, account) },
  ];

  return (
    <>
      <RecordPage
        header={{
          code: account.account_identifier,
          // The vendor's standing is its application's, in the organisation's words: the account's own standing is in the Sign-in list, and never takes its place.
          status: <StatusBadge status={account.operational_status} map={VENDOR_APPLICATION_MAP} />,
          sentence:
            account.operational_status !== 'ACTIVE'
              ? applicationSentence(account.operational_status)
              : account.status === 'SUSPENDED'
                ? 'This account cannot sign in while it is suspended.'
                : 'This account can sign in once it has set its secret.',
        }}
        // The acts follow the account's secret and the held keys and decide nothing: a new setup link for an account with no secret, a recovery for one that holds one.
        acts={{
          ...(mayReissue
            ? {
                primary: (
                  <Button
                    type="button"
                    loading={refreshing}
                    onClick={() => {
                      setAct('reissue');
                    }}
                  >
                    Send a new setup link
                  </Button>
                ),
              }
            : {}),
          ...(mayRecover
            ? {
                secondary: (
                  <Button
                    type="button"
                    variant="secondary"
                    loading={refreshing}
                    onClick={() => {
                      setAct('recover');
                    }}
                  >
                    Start recovery
                  </Button>
                ),
              }
            : {}),
        }}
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
            <Panel title="The account" headingLevel={2}>
              <div className="vendor-facts-groups">
                <DescriptionList
                  items={[
                    { label: 'Organisation', value: account.legal_name },
                    {
                      label: 'Hub',
                      value: hubNameOf(account.responsible_hub_id, me.session.authorized_hubs),
                    },
                  ]}
                />
                <DescriptionList
                  heading="Sign-in"
                  headingLevel={3}
                  items={[
                    {
                      label: 'Account status',
                      value: <StatusBadge status={account.status} map={VENDOR_STATUS_MAP} />,
                    },
                    { label: 'Shared secret', value: secretSentence(account) },
                    { label: 'Where links go', value: channelSentence(account) },
                    { label: 'Active browsers', value: String(account.active_device_count) },
                  ]}
                />
              </div>
              {!account.credential_established && waiting ? (
                <p>
                  No setup link has been sent: the application has to be approved first.{' '}
                  <Link to={`/admin/vendors/approvals/${account.vendor_organization_id}`}>
                    Open the application
                  </Link>
                </p>
              ) : null}
            </Panel>
            <ApplicationSection organizationId={account.vendor_organization_id} />
            {/* The business contact (SLICE-008, D-08-15 (4)): read and corrected on its own, for the holders of `vendor.contact.correct` alone. */}
            <VendorContactPanel organizationId={account.vendor_organization_id} />
            {/* The saved pickup locations (SLICE-008, Milestone B): read and changed on their own, apart from the account's sign-in. */}
            <VendorLocationsPanel
              organizationId={account.vendor_organization_id}
              standing={account.operational_status}
            />
            {/* The account allowance and what the platform says of booking and payment (SLICE-008, Milestone C): a decision that changes no order. */}
            <VendorAllowancePanel
              organizationId={account.vendor_organization_id}
              standing={account.operational_status}
            />
            <VendorEligibilityPanel organizationId={account.vendor_organization_id} />
            {/* The standing beyond approval (SLICE-008, Milestone D): suspending, lifting and ending, and a Platform Admin's security holds. Each is for the holders of its keys alone. */}
            <VendorSuspensionPanel organizationId={account.vendor_organization_id} />
            <VendorSecurityHoldsPanel organizationId={account.vendor_organization_id} />
            {devices.length === 0 ? (
              <Panel title="Browsers" headingLevel={2}>
                <p>No browser has been registered for this account.</p>
              </Panel>
            ) : (
              <Panel title="Browsers" headingLevel={2} padding="none">
                <DataTable<RegisteredDeviceView>
                  label="Browsers of the account"
                  columns={columns}
                  rows={devices}
                  rowId={(row) => row.id}
                  card={(row) => (
                    <BrowserCard device={row} organisation={registeredBySentence(row, account)} />
                  )}
                  cardHeadingLevel={3}
                />
              </Panel>
            )}
          </>
        }
      />

      <ReasonConfirmationDialog
        open={act === 'reissue'}
        title="Send a new setup link?"
        consequence={
          <p>
            A new link is sent to {where}, with the account identifier. Any earlier link stops
            working. The vendor still sets its own secret.
          </p>
        }
        confirmLabel="Send new link"
        confirmVariant="primary"
        operation="reissueVendorCredentialSetup"
        version={etag}
        send={(command) =>
          reissueVendorSetupLink(client, id, command.version ?? etag, {
            reasonCode: command.reasonCode,
            ...(command.note === undefined ? {} : { note: command.note }),
          })
        }
        onDone={(grant) => {
          const until = formatInstant(grant.expiresAt);
          finish(
            `A new setup link is on its way to ${where}.${until === undefined ? '' : ` It works until ${until}.`}`,
          );
        }}
        onCancel={() => {
          setAct(undefined);
        }}
        onReload={reload}
      />

      <ReasonConfirmationDialog
        open={act === 'recover'}
        title="Start recovery?"
        consequence={
          <p>
            A recovery link is sent to {where}, with the account identifier. Nothing changes until
            the vendor uses it; then its secret is replaced, every session ends and every browser
            but the one used must be registered again. You never see the new secret.
          </p>
        }
        confirmLabel="Send recovery link"
        confirmVariant="primary"
        operation="recoverVendorCredential"
        version={etag}
        send={(command) =>
          recoverVendorCredential(client, id, command.version ?? etag, {
            reasonCode: command.reasonCode,
            ...(command.note === undefined ? {} : { note: command.note }),
          })
        }
        onDone={(outcome) => {
          const until = formatInstant(outcome.expiresAt);
          finish(
            outcome.coalesced
              ? `A recovery link sent to ${where} a moment ago can still be used, so no new one was sent.`
              : `A recovery link is on its way to ${where}.${until === undefined ? '' : ` It works until ${until}.`}`,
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

function Reading({ id }: { readonly id: string }) {
  const query = useVendorAccount(id);
  if (query.status === 'error') {
    const problem = problemOf(query.error, { operation: 'getVendorAccount' });
    if (problem.kind === 'not-found') return <AccountNotFound />;
    if (problem.kind === 'forbidden' && problem.forbidden === 'outside-hubs')
      return <OutsideHubs />;
    if (problem.kind === 'forbidden' && problem.forbidden === 'permission-missing')
      return <NoAccess />;
  }
  const title = query.data?.account.account_identifier ?? 'Vendor account';
  return (
    <>
      <title>{`${title} · Melarc Ops Portal`}</title>
      <BackToVendors />
      {query.status === 'success' ? (
        <Account id={id} record={query.data} query={query} />
      ) : (
        // Loading, or a failure that is not one of the pages above: the page still has its heading and its way back, and says what is happening.
        <>
          <PageHeader title="Vendor account" />
          <ReadState<VendorRecord>
            query={query}
            isEmpty={() => false}
            empty={null}
            loadingLabel="Loading the account…"
            skeleton={<Skeleton lines={4} />}
            permission="vendor.read"
            operation="getVendorAccount"
          >
            {() => null}
          </ReadState>
        </>
      )}
    </>
  );
}

/**
 * One vendor account (surfaces/ops-portal.md section 7, `/admin/vendors/{id}`; S0.52b; redesign step R7b, the record template, as the pickup run's page is): its authentication status and
 * its browsers, and the two acts on its credential: **re-issue a lapsed setup link** for an account with no secret (the approval authority, at the vendor's own hub) and **start
 * exceptional recovery** for one that holds one (Platform Admin, every hub). Each act sends the version the page read and a reason, in the question of its own dialog, which is also where
 * what it does is told; each refusal names its own capability in plain words. **The secret and every link are never displayed**: no answer holds one and the page has no field for one.
 * An account outside the session's hubs and one that does not exist are pages of their own. A browser the vendor registered is attributed to the organisation, never to a person
 * (AC-SLICE-000-15).
 */
export function VendorDetailPage() {
  const { id = '' } = useParams();
  if (!UUID.test(id)) return <AccountNotFound />;
  return <Reading key={id} id={id} />;
}
