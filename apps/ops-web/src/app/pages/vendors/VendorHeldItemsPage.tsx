import { useLayoutEffect, useRef, useState } from 'react';

import { Alert } from '../../../components/ui/alert/Alert';
import { Button } from '../../../components/ui/button/Button';
import { CardFacts } from '../../../components/ui/card-facts/CardFacts';
import { DataTable, type DataColumn } from '../../../components/ui/data-table/DataTable';
import { Field } from '../../../components/ui/field/Field';
import { Link } from '../../../components/ui/link/Link';
import { PageHeader } from '../../../components/ui/page-header/PageHeader';
import { ReadState } from '../../../components/ui/read-state/ReadState';
import { Skeleton } from '../../../components/ui/skeleton/Skeleton';
import { Textarea } from '../../../components/ui/textarea/Textarea';
import { useApiClient } from '../../../platform/api/api-client';
import { copyFor } from '../../../platform/problem/problem-copy';
import { useSignedInSession } from '../../../platform/session/use-permissions';
import { formatInstant } from '../../../platform/time/format-time';
import {
  GROUNDS_WORDS,
  continueHold,
  escalateHeldItem,
  useHeldItems,
  type HeldItemView,
} from '../../../platform/vendor/vendor-standing-api';
import { ActDialog } from '../manifests/ManifestActDialogs';
import './vendors.css';

const REASON_LIMIT = 1000;

/**
 * What the hub is asked, in words (SLICE-008, Milestone D, S8.27; D-08-11). **Drafts for the Product Owner to approve.** They say what the officer decides and what the decision does not do: a return is not offered,
 * because the return record is a later slice's, and a held item has no end date. The escalation says who is told (the notices of 29.6) and that a notice names the order and nothing else; **it never says the
 * notices were sent**, because the answer does not say so: the message log does.
 */
export const HELD_WORDS = {
  intro:
    'These items belong to vendors that are suspended, and your hub answers for them. Each stays held until the suspension is lifted. You can record that you are keeping it held, with a reason; that changes nothing about where the item is.',
  empty: 'No item is held for your hub.',
  dialog:
    'The item stays held, with no end date, and the reason is kept with it. Where the item is, and what is owed, do not change.',
  escalate: {
    dialog:
      'Use this for a case that neither keeping the item held nor a return settles. The item stays where it is, and what is owed does not change. The reason is kept with it.',
    notices:
      'Melarc tells the vendor’s business contact that the order is held at the hub, and tells the recipient too if a delivery attempt had already started. Each notice names the order and nothing else. If a notice cannot be recorded, nothing is changed.',
    email:
      'Where the vendor registered only an email address, the notice is recorded but not delivered until an email service is connected.',
    done: (order: string): string =>
      `${order} is now an approved exception. The notices it needs are recorded; the message log shows what became of them.`,
  },
} as const;

const whereText = (item: HeldItemView): string => item.custody_location ?? 'At the hub';

interface HeldAct {
  readonly kind: 'keep' | 'escalate';
  readonly item: HeldItemView;
}

/**
 * The held items of the hub that answers for them (`/admin/vendors/held-items`; SLICE-008, Milestone D, S8.27). A Senior Ops sees the items of its own hub, a Platform Admin all of them: the vendor's name, the order,
 * where the item is, how long it has been held and why in a word (the grounds category). **The suspension's reason text and who suspended are not on any answer this page reads.** The one act is to continue the hold
 * with a reason and, for the account that holds the key (Platform Admin), to escalate it (S8.23), each on the version read; the return to the vendor is not offered.
 */
export function VendorHeldItemsPage() {
  const client = useApiClient();
  const me = useSignedInSession();
  const holds = me?.holds('vendor.held_parcel.decide') === true;
  const canEscalate = me?.holds('vendor.held_parcel.escalate') === true;
  const query = useHeldItems('HELD', holds);
  // One act at a time: keeping an item held, or escalating it.
  const [act, setAct] = useState<HeldAct | undefined>(undefined);
  const [reason, setReason] = useState('');
  const [invalid, setInvalid] = useState<string | undefined>(undefined);
  const [notice, setNotice] = useState<string | undefined>(undefined);
  const noticeBox = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const active = document.activeElement;
    if (active === null || active === document.body)
      document.querySelector<HTMLElement>('h1')?.focus();
  }, []);

  const close = (): void => {
    setAct(undefined);
    setReason('');
    setInvalid(undefined);
  };

  /** The reason of either act: one line, and the words of what is missing when there is none. */
  const reasonOf = (operation: 'decideHeldParcelDisposition' | 'escalateHeldParcel') => {
    if (reason.trim() === '') {
      setInvalid(copyFor({ operation, code: 'REASON_REQUIRED' }) ?? '');
      return undefined;
    }
    return { reason: reason.trim() };
  };
  const reasonField = (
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
  );

  const columns: DataColumn<HeldItemView>[] = [
    {
      id: 'order',
      header: 'Order',
      rowHeader: true,
      cell: (row) => (
        <span>
          <strong>{row.order_code}</strong>
          <br />
          {row.vendor_name}
        </span>
      ),
    },
    { id: 'where', header: 'Where it is', cell: (row) => whereText(row) },
    { id: 'grounds', header: 'Held because', cell: (row) => GROUNDS_WORDS[row.grounds] },
    {
      id: 'since',
      header: 'Held since',
      cell: (row) => formatInstant(row.held_since) ?? 'Not recorded',
    },
    {
      id: 'decision',
      header: 'Decision',
      cell: (row) => row.decision_reason ?? 'None yet',
    },
    {
      id: 'acts',
      header: 'Act',
      cell: (row) => (
        <span className="vendor-held-acts">
          <Button
            type="button"
            variant="secondary"
            aria-label={`Keep ${row.order_code} held`}
            onClick={() => {
              setNotice(undefined);
              setAct({ kind: 'keep', item: row });
            }}
          >
            Keep held
          </Button>
          {canEscalate ? (
            <Button
              type="button"
              variant="secondary"
              aria-label={`Escalate ${row.order_code}`}
              onClick={() => {
                setNotice(undefined);
                setAct({ kind: 'escalate', item: row });
              }}
            >
              Escalate
            </Button>
          ) : null}
        </span>
      ),
    },
  ];

  return (
    <>
      <title>Held items · Melarc Ops Portal</title>
      <PageHeader
        title="Held items"
        description="The items of suspended vendors that your hub answers for."
      />
      <p className="vendor-back">
        <Link to="/admin/vendors">Back to vendors</Link>
      </p>
      {notice === undefined ? null : (
        <div ref={noticeBox} tabIndex={-1}>
          <Alert variant="success">
            <p>{notice}</p>
          </Alert>
        </div>
      )}
      <p>{HELD_WORDS.intro}</p>
      <ReadState<readonly HeldItemView[]>
        query={query}
        isEmpty={(items) => items.length === 0}
        empty={<p>{HELD_WORDS.empty}</p>}
        loadingLabel="Loading the held items…"
        skeleton={<Skeleton lines={3} />}
        permission="vendor.held_parcel.decide"
        operation="listVendorSuspensionHolds"
      >
        {(items) => (
          <DataTable<HeldItemView>
            label="Held items"
            columns={columns}
            rows={items}
            rowId={(row) => row.id}
            card={(row) => (
              <>
                <CardFacts
                  head={row.order_code}
                  lead={row.vendor_name}
                  facts={[
                    { label: 'Where it is', value: whereText(row) },
                    { label: 'Held because', value: GROUNDS_WORDS[row.grounds] },
                    { label: 'Held since', value: formatInstant(row.held_since) ?? 'Not recorded' },
                  ]}
                />
                <span className="vendor-held-acts">
                  <Button
                    type="button"
                    variant="secondary"
                    aria-label={`Keep ${row.order_code} held`}
                    onClick={() => {
                      setNotice(undefined);
                      setAct({ kind: 'keep', item: row });
                    }}
                  >
                    Keep held
                  </Button>
                  {canEscalate ? (
                    <Button
                      type="button"
                      variant="secondary"
                      aria-label={`Escalate ${row.order_code}`}
                      onClick={() => {
                        setNotice(undefined);
                        setAct({ kind: 'escalate', item: row });
                      }}
                    >
                      Escalate
                    </Button>
                  ) : null}
                </span>
              </>
            )}
            cardHeadingLevel={2}
          />
        )}
      </ReadState>
      {act?.kind !== 'keep' ? null : (
        <ActDialog<{ readonly reason: string }, HeldItemView>
          open
          title={`Keep ${act.item.order_code} held?`}
          consequence={<p>{HELD_WORDS.dialog}</p>}
          confirmLabel="Keep held"
          operation="decideHeldParcelDisposition"
          retryable={false}
          build={() => reasonOf('decideHeldParcelDisposition')}
          send={(command) => continueHold(client, act.item.id, act.item.version, command.reason)}
          onDone={(saved) => {
            close();
            setNotice(`${saved.order_code} stays held.`);
            void query.refetch();
            queueMicrotask(() => noticeBox.current?.focus());
          }}
          onCancel={close}
          onReload={() => {
            close();
            return query.refetch();
          }}
        >
          {reasonField}
        </ActDialog>
      )}
      {act?.kind !== 'escalate' ? null : (
        <ActDialog<{ readonly reason: string }, HeldItemView>
          open
          title={`Escalate ${act.item.order_code}?`}
          consequence={
            <>
              <p>{HELD_WORDS.escalate.dialog}</p>
              <p>{HELD_WORDS.escalate.notices}</p>
              <p>{HELD_WORDS.escalate.email}</p>
            </>
          }
          confirmLabel="Escalate"
          operation="escalateHeldParcel"
          retryable={false}
          build={() => reasonOf('escalateHeldParcel')}
          send={(command) =>
            escalateHeldItem(client, act.item.id, act.item.version, command.reason)
          }
          onDone={(saved) => {
            close();
            setNotice(HELD_WORDS.escalate.done(saved.order_code));
            void query.refetch();
            queueMicrotask(() => noticeBox.current?.focus());
          }}
          onCancel={close}
          onReload={() => {
            close();
            return query.refetch();
          }}
        >
          {reasonField}
        </ActDialog>
      )}
    </>
  );
}
