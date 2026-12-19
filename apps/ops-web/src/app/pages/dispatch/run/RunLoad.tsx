import { useState } from 'react';

import { Alert } from '../../../../components/ui/alert/Alert';
import { Button } from '../../../../components/ui/button/Button';
import { Checkbox } from '../../../../components/ui/checkbox/Checkbox';
import { Field } from '../../../../components/ui/field/Field';
import { Input } from '../../../../components/ui/input/Input';
import { MoneyAmount } from '../../../../components/ui/money/MoneyAmount';
import { Panel } from '../../../../components/ui/panel/Panel';
import { RadioGroup } from '../../../../components/ui/radio/RadioGroup';
import { StatusBadge } from '../../../../components/ui/status-badge/StatusBadge';
import { Textarea } from '../../../../components/ui/textarea/Textarea';
import { useApiClient } from '../../../../platform/api/api-client';
import {
  LoadRefusal,
  recallDeliveryRunLoad,
  recordDeliveryRunLoadReceipt,
  resolveLoadDiscrepancy,
  type DiscrepancyResolutionBody,
} from '../../../../platform/dispatch/run-commands';
import type {
  DiscrepancyView,
  RefusedCheckView,
  RunRecord,
  RunView,
} from '../../../../platform/dispatch/run-shape';
import { useDeliveryRun } from '../../../../platform/dispatch/use-run-queries';
import { problemOf } from '../../../../platform/problem/problem-copy';
import { formatInstant } from '../../../../platform/time/format-time';
import { UUID } from '../../staff/WithProfile';
import { LoadActDialog } from './LoadActDialog';
import {
  ASSISTED_REASON_WORDS,
  CHECKS_UNREAD_WORDS,
  checksUnread,
  CONFIRMATION_METHOD_WORDS,
  DISCREPANCY_KIND_WORDS,
  DISCREPANCY_STATE_MAP,
  EXPECTATION_WORDS,
  loadFactsOf,
  loadStandingOf,
  PENDING_WORDS,
  RECALL_OUTCOME_MAP,
  RESOLUTION_WORDS,
  referenceOf,
  ruleText,
} from './run-presentation';

/**
 * The load after its approval (SLICE-002, E4 R13; D2, D3 and the recall): **the receipt, the reports against the load and the recall**, each its own panel with its own acts. Every act is the key
 * of the dispatch that no bundle holds (`dispatch.run.dispatch`): a reader keeps every read here and is offered none. **There is no start control anywhere**: the rider starts the run on its own device, and
 * the page says so; nothing here acts as the rider, works offline or makes a dispatch of the client's own.
 *
 * **Every question these panels ask is about the load it was opened on** (B9-04): the panel keeps the record it was opened on (the run, the approval, the token and the version) and the dialog sends those, with
 * what the officer wrote, as one command (`LoadActDialog`); when the load as the page reads it is no longer that one, the question cannot be answered and is opened again. **Where the load stands is decided by
 * `loadStandingOf`** and by nothing here: an approval whose day has ended is offered no receipt.
 */

/** The checks a refused receipt failed, each with its parcel: the same words as a refused approval. */
function RefusedChecks({
  run,
  checks,
}: {
  readonly run: RunView;
  readonly checks: readonly RefusedCheckView[];
}) {
  if (checks.length === 0) return null;
  return (
    <ul className="dispatch-run-blockers" aria-label="Checks that failed">
      {checks.map((check, index) => (
        <li key={`${check.rule}:${check.stop_id ?? check.order_id ?? 'run'}:${String(index)}`}>
          <strong>{referenceOf(run, check)}</strong>
          {`: ${ruleText(check.rule)}`}
        </li>
      ))}
    </ul>
  );
}

/* ------------------------------------------------------------------------------------------- the receipt */

/** What the receipt is sent as: the run, the approval, the token and the version the question was opened on, and how the rider's word reached the officer and why the rider could not acknowledge the load itself. */
interface ReceiptCommand {
  readonly runId: string;
  readonly approvalId: string;
  readonly token: string;
  readonly version: string;
  readonly method: 'IN_PERSON' | 'PHONE_CALL';
  readonly reason: 'CONNECTIVITY_LOSS' | 'TEMPORARY_TECHNICAL_PROBLEM';
}

function ReceiptDialog({
  opened,
  now,
  onDone,
  onCancel,
  onReload,
}: {
  /** The record the question was opened on: what it lists and what it sends are this one's. */
  readonly opened: RunRecord;
  /** The record as the page reads it now: the question cannot be answered once it is no longer the one it was opened on. */
  readonly now: RunRecord;
  readonly onDone: (record: RunRecord) => void;
  readonly onCancel: () => void;
  readonly onReload: () => unknown;
}) {
  const { run, etag } = opened;
  const client = useApiClient();
  const approval = run.approval;
  const [method, setMethod] = useState<string | null>(null);
  const [reason, setReason] = useState<string | null>(null);
  const [direct, setDirect] = useState(false);
  const [error, setError] = useState<string | undefined>(undefined);
  const [checks, setChecks] = useState<readonly RefusedCheckView[]>([]);
  if (approval === null || run.review_token === null) return null;
  const token = run.review_token;
  const approvalId = approval.id;

  return (
    <LoadActDialog<ReceiptCommand, RunRecord>
      title="Record the receipt for the rider?"
      consequence={
        <p>
          Only if the rider has told you, themselves, that the parcels listed here are in their
          hands. A supervisor’s, a colleague’s or any relayed word is not enough. This is the
          rider’s acknowledgement and does not start the run: only the rider starts it.
        </p>
      }
      confirmLabel="Record the receipt"
      operation="recordDeliveryRunLoadReceipt"
      retryable
      openedOn={loadFactsOf(opened)}
      now={loadFactsOf(now)}
      build={() => {
        if (method !== 'IN_PERSON' && method !== 'PHONE_CALL') {
          setError('Say how the rider’s word reached you.');
          return undefined;
        }
        if (reason !== 'CONNECTIVITY_LOSS' && reason !== 'TEMPORARY_TECHNICAL_PROBLEM') {
          setError('Say why the rider could not acknowledge the load on their own handset.');
          return undefined;
        }
        if (!direct) {
          setError('Record the receipt only on the rider’s own direct word.');
          return undefined;
        }
        return { runId: run.id, approvalId, token, version: etag, method, reason };
      }}
      send={async (command, key) => {
        try {
          return await recordDeliveryRunLoadReceipt(
            client,
            command.runId,
            command.version,
            {
              approval_id: command.approvalId,
              review_token: command.token,
              confirmation_method: command.method,
              reason: command.reason,
            },
            key,
          );
        } catch (failure) {
          if (failure instanceof LoadRefusal) setChecks(failure.checks);
          throw failure;
        }
      }}
      onDone={onDone}
      onCancel={onCancel}
      onReload={onReload}
      aside={() => <RefusedChecks run={run} checks={checks} />}
    >
      <p>{`The exact load: ${String(approval.parcels.length)} ${approval.parcels.length === 1 ? 'parcel' : 'parcels'}.`}</p>
      <ul className="dispatch-run-approved" aria-label="The parcels of the approved load">
        {approval.parcels.map((parcel) => (
          <li key={parcel.stop_id}>{referenceOf(run, { stop_id: parcel.stop_id })}</li>
        ))}
      </ul>
      {error === undefined ? null : <p className="dispatch-run-error">{error}</p>}
      <RadioGroup
        legend="How did the rider’s word reach you?"
        name="confirmation_method"
        required
        value={method}
        onChange={(next) => {
          setMethod(next);
          setError(undefined);
        }}
        options={[
          { value: 'IN_PERSON', label: 'The rider told me in person' },
          { value: 'PHONE_CALL', label: 'The rider told me themselves on a call' },
        ]}
      />
      <RadioGroup
        legend="Why could the rider not acknowledge it on their own handset?"
        name="assisted_reason"
        required
        value={reason}
        onChange={(next) => {
          setReason(next);
          setError(undefined);
        }}
        options={[
          { value: 'CONNECTIVITY_LOSS', label: 'Their connection was lost' },
          { value: 'TEMPORARY_TECHNICAL_PROBLEM', label: 'They had a temporary technical problem' },
        ]}
      />
      <Checkbox
        label="The rider told me directly that these exact parcels are in their hands"
        checked={direct}
        onChange={(event) => {
          setDirect(event.target.checked);
          setError(undefined);
        }}
      />
    </LoadActDialog>
  );
}

export interface LoadPanelProps {
  readonly record: RunRecord;
  readonly canDispatch: boolean;
  readonly onAnswered: (record: RunRecord) => void;
  readonly onReload: () => unknown;
  readonly onNotice: (text: string) => void;
}

/**
 * **The receipt that stands is shown first** (its actual recorder, method and reason, which are not the caller's), and only then, for an approved load with none, the act that records one for the rider. The
 * cash a receipt expects is the server's record of what it expects and **never cash taken**: this page creates no cash entry. A received load is dispatched and **awaits the rider's start**, which is not
 * an act of this page; a notice that is late or has failed changes nothing here, and the load stays visible. **The act is offered for an approval that stands and no other** (`loadStandingOf`: one whose day
 * has ended offers no receipt), and **is off until the checks have been read**: the receipt is asked with the token of that read.
 */
export function RunReceipt({
  record,
  canDispatch,
  onAnswered,
  onReload,
  onNotice,
}: LoadPanelProps) {
  const { run } = record;
  // The record the question was opened on: what it lists and sends are this one's, and the dialog is not answerable once the page reads another load.
  const [asked, setAsked] = useState<RunRecord | undefined>(undefined);
  const receipt = run.receipt;
  const standing = loadStandingOf(run);
  const unread = checksUnread(run);
  const canRecord = canDispatch && run.state === 'DRAFT' && standing === 'live';
  // The question stays in front of the officer when the load changes under it (an approval whose day ended has no panel of its own to draw): the dialog says so, and is closed by the officer.
  const question =
    asked === undefined ? null : (
      <ReceiptDialog
        opened={asked}
        now={record}
        onDone={(next) => {
          setAsked(undefined);
          onAnswered(next);
          onNotice('The receipt is recorded. The rider starts the run on their own device.');
        }}
        onCancel={() => {
          setAsked(undefined);
        }}
        onReload={() => {
          // The load the officer was asked to confirm may not be the load now: the question closes, and the run is looked at again.
          setAsked(undefined);
          return onReload();
        }}
      />
    );
  // The question is always the second child of the same fragment, so that it is the same dialog (and keeps what the officer ticked) whether or not the panel beside it has anything to draw.
  if (receipt === null && standing !== 'live')
    return (
      <>
        {null}
        {question}
      </>
    );
  return (
    <>
      <Panel title="Receipt of the load">
        {receipt === null ? (
          <p>The rider has not acknowledged the load. The hub keeps the parcels until they do.</p>
        ) : (
          <>
            <p>
              <strong>{receipt.state === 'ACTIVE' ? 'Received' : 'Recalled'}</strong>
              {` ${formatInstant(receipt.received_at) ?? receipt.received_at}: ${String(receipt.parcel_count)} ${receipt.parcel_count === 1 ? 'parcel' : 'parcels'}.`}
            </p>
            <p>
              {receipt.method === 'RIDER'
                ? 'Acknowledged by the rider on their own handset.'
                : `Recorded by ${receipt.recorded_by_display ?? 'an officer'} on the rider’s word${receipt.confirmation_method === null ? '' : `, ${CONFIRMATION_METHOD_WORDS[receipt.confirmation_method] ?? ''}`}${receipt.assisted_reason === null ? '' : `, because ${ASSISTED_REASON_WORDS[receipt.assisted_reason] ?? ''}`}.`}
            </p>
            {run.state === 'DISPATCHED' ? (
              <p>
                The load is received and awaits the rider’s start. Only the rider starts the run, on
                their own device: there is no start here.
              </p>
            ) : null}
            {receipt.expectations.length === 0 ? null : (
              <>
                <p>
                  What the server expects at the doors, parcel by parcel. Nothing has been
                  collected, and no cash entry is made from this page.
                </p>
                <ul className="dispatch-run-approved" aria-label="Cash the receipt expects">
                  {receipt.expectations.map((expectation) => (
                    <li key={expectation.order_id}>
                      <strong>{referenceOf(run, { order_id: expectation.order_id })}</strong>{' '}
                      <MoneyAmount amountMinor={expectation.expected_minor} currency="GHS" />
                      {expectation.conditional ? ', only if the recipient pays in cash' : ''}
                      {`: ${EXPECTATION_WORDS[expectation.state] ?? expectation.state}`}
                    </li>
                  ))}
                </ul>
              </>
            )}
          </>
        )}
        {run.receipt_history.length === 0 ? null : (
          <ul className="dispatch-run-approved" aria-label="Earlier receipts">
            {run.receipt_history.map((earlier) => (
              <li key={earlier.id}>
                {`${earlier.state === 'RECALLED' ? 'Recalled' : 'Received'} ${formatInstant(earlier.received_at) ?? earlier.received_at}, ${String(earlier.parcel_count)} parcels`}
                {earlier.recalled_at === null
                  ? ''
                  : `, recalled ${formatInstant(earlier.recalled_at) ?? earlier.recalled_at}`}
              </li>
            ))}
          </ul>
        )}
        {canRecord ? (
          <div className="dispatch-run-acts">
            <Button
              type="button"
              variant="secondary"
              disabled={unread || run.review_token === null}
              onClick={() => {
                setAsked(record);
              }}
            >
              Record the receipt for the rider
            </Button>
            {unread ? <p>{CHECKS_UNREAD_WORDS.inReceipt}</p> : null}
          </div>
        ) : null}
      </Panel>
      {question}
    </>
  );
}

/* ----------------------------------------------------------------------------------- reports against it */

interface ResolutionOption {
  readonly value: DiscrepancyResolutionBody['resolution'];
  readonly label: string;
  readonly help?: string;
  readonly needs: readonly ('incident_reference' | 'reference' | 'identified_order_id' | 'note')[];
}

/** The resolutions the contract allows for a report of this kind at this moment (before the receipt, after it, and the second step of an unexpected parcel): the page offers nothing else. */
function resolutionsOf(report: DiscrepancyView, received: boolean): readonly ResolutionOption[] {
  if (received) {
    return [
      {
        value: 'VERIFIED',
        label: 'Verified: the outcome in words',
        help: 'The load stays received. A parcel reported missing needs the reference of the check that found it.',
        needs: report.kind === 'MISSING' ? ['note', 'reference'] : ['note'],
      },
    ];
  }
  switch (report.kind) {
    case 'MISSING':
      return [
        {
          value: 'REMOVED_AND_HELD',
          label: 'Take it off the load and hold it at the hub',
          needs: ['incident_reference'],
        },
      ];
    case 'DAMAGED':
      return [
        {
          value: 'ISOLATED_FOR_SENIOR',
          label: 'Take it off the load and set it apart for a senior officer',
          needs: ['incident_reference'],
        },
      ];
    case 'OTHER':
      return [{ value: 'NOTED', label: 'Note it in words', needs: ['note'] }];
    case 'UNEXPECTED':
      if (report.pending_action === 'RETURN') {
        return [
          { value: 'RETURN_VERIFIED', label: 'Its return was verified', needs: ['reference'] },
        ];
      }
      if (report.pending_action === 'ADD') {
        return [{ value: 'ADDED', label: 'It is now a parcel of this run', needs: [] }];
      }
      return [
        {
          value: 'IDENTIFIED_RETURNED',
          label: 'Identified: it goes back to its own assignment',
          needs: ['identified_order_id'],
        },
        {
          value: 'IDENTIFIED_TO_ADD',
          label: 'Identified: to be added to this run after the checks',
          needs: ['identified_order_id'],
        },
      ];
  }
}

/** What the closing of a report is sent as: the run and the report it is of, how it is closed and what the officer wrote (what was not written is an empty text and is not sent). */
interface ResolveCommand {
  readonly runId: string;
  readonly reportId: string;
  readonly resolution: DiscrepancyResolutionBody['resolution'];
  readonly incident_reference: string;
  readonly reference: string;
  readonly identified_order_id: string;
  readonly note: string;
}

function ResolveDialog({
  opened,
  now,
  report,
  onDone,
  onCancel,
  onReload,
}: {
  /** The record the question was opened on. */
  readonly opened: RunRecord;
  /** The record as the page reads it now. */
  readonly now: RunRecord;
  readonly report: DiscrepancyView;
  readonly onDone: (record: RunRecord) => void;
  readonly onCancel: () => void;
  readonly onReload: () => unknown;
}) {
  const { run } = opened;
  const client = useApiClient();
  const options = resolutionsOf(report, run.state !== 'DRAFT');
  const [choice, setChoice] = useState<string | null>(
    options.length === 1 ? (options[0]?.value ?? null) : null,
  );
  const [fields, setFields] = useState<Readonly<Record<string, string>>>({});
  const [error, setError] = useState<string | undefined>(undefined);
  const selected = options.find((option) => option.value === choice);
  const text = (name: string): string => (fields[name] ?? '').trim();
  const set = (name: string, value: string) => {
    setFields({ ...fields, [name]: value });
    setError(undefined);
  };

  return (
    <LoadActDialog<ResolveCommand, RunRecord>
      title="Close this report?"
      consequence={
        <p>
          A report is closed once. What you record here is kept with the report, and the load
          changes only as the resolution says.
        </p>
      }
      confirmLabel="Close the report"
      operation="resolveLoadDiscrepancy"
      retryable
      openedOn={loadFactsOf(opened)}
      now={loadFactsOf(now)}
      build={() => {
        if (selected === undefined) {
          setError('Choose how the report is closed.');
          return undefined;
        }
        for (const need of selected.needs) {
          if (text(need) === '') {
            setError('Fill in what the resolution needs, marked below.');
            return undefined;
          }
        }
        if (
          selected.needs.includes('identified_order_id') &&
          !UUID.test(text('identified_order_id'))
        ) {
          setError('The identifier of an order looks like 8-4-4-4-12 letters and digits.');
          return undefined;
        }
        return {
          runId: run.id,
          reportId: report.id,
          resolution: selected.value,
          incident_reference: text('incident_reference'),
          reference: text('reference'),
          identified_order_id: text('identified_order_id'),
          note: text('note'),
        };
      }}
      send={(command, key) =>
        resolveLoadDiscrepancy(
          client,
          command.runId,
          command.reportId,
          {
            resolution: command.resolution,
            ...(command.incident_reference === ''
              ? {}
              : { incident_reference: command.incident_reference }),
            ...(command.reference === '' ? {} : { reference: command.reference }),
            ...(command.identified_order_id === ''
              ? {}
              : { identified_order_id: command.identified_order_id }),
            ...(command.note === '' ? {} : { note: command.note }),
          },
          key,
        )
      }
      onDone={onDone}
      onCancel={onCancel}
      onReload={onReload}
    >
      {error === undefined ? null : <p className="dispatch-run-error">{error}</p>}
      {options.length === 1 ? (
        <p>{options[0]?.label}</p>
      ) : (
        <RadioGroup
          legend="How is it closed?"
          name="resolution"
          required
          value={choice}
          onChange={(next) => {
            setChoice(next);
            setError(undefined);
          }}
          options={options.map((option) => ({
            value: option.value,
            label: option.label,
            ...(option.help === undefined ? {} : { help: option.help }),
          }))}
        />
      )}
      {selected?.help === undefined || options.length > 1 ? null : <p>{selected.help}</p>}
      {selected?.needs.includes('incident_reference') ? (
        <Field label="Incident reference" required>
          <Input
            name="incident_reference"
            maxLength={120}
            value={fields.incident_reference ?? ''}
            onChange={(event) => {
              set('incident_reference', event.target.value);
            }}
          />
        </Field>
      ) : null}
      {selected?.needs.includes('reference') ? (
        <Field label="Reference of the check" required>
          <Input
            name="reference"
            maxLength={200}
            value={fields.reference ?? ''}
            onChange={(event) => {
              set('reference', event.target.value);
            }}
          />
        </Field>
      ) : null}
      {selected?.needs.includes('identified_order_id') ? (
        <Field
          label="Identifier of the order"
          required
          help="The identifier shown on the order’s own page, as an order of this hub that is not one of this run’s parcels."
        >
          <Input
            name="identified_order_id"
            maxLength={36}
            value={fields.identified_order_id ?? ''}
            onChange={(event) => {
              set('identified_order_id', event.target.value);
            }}
          />
        </Field>
      ) : null}
      {selected?.needs.includes('note') ? (
        <Field label="In words" required>
          <Textarea
            name="note"
            rows={3}
            maxLength={500}
            value={fields.note ?? ''}
            onChange={(event) => {
              set('note', event.target.value);
            }}
          />
        </Field>
      ) : null}
    </LoadActDialog>
  );
}

function Report({
  run,
  report,
  canDispatch,
  onResolve,
}: {
  readonly run: RunView;
  readonly report: DiscrepancyView;
  readonly canDispatch: boolean;
  readonly onResolve: () => void;
}) {
  return (
    <li>
      <p>
        <strong>{DISCREPANCY_KIND_WORDS[report.kind]}</strong>
        {report.order_id === null && report.parcel_reference === null
          ? ''
          : `: ${report.parcel_reference ?? referenceOf(run, { order_id: report.order_id })}`}{' '}
        <StatusBadge status={report.state} map={DISCREPANCY_STATE_MAP} />
      </p>
      <p>
        {`Reported ${formatInstant(report.reported_at) ?? report.reported_at}.`}
        {report.evidence_ids.length === 0
          ? ''
          : ` ${String(report.evidence_ids.length)} ${report.evidence_ids.length === 1 ? 'photograph is' : 'photographs are'} kept with it.`}
        {report.note === null || report.note === '' ? '' : ` ${report.note}`}
      </p>
      {report.state === 'RESOLVED' ? (
        <p>
          {RESOLUTION_WORDS[report.resolution ?? ''] ?? 'Closed'}
          {report.resolved_at === null
            ? ''
            : `, ${formatInstant(report.resolved_at) ?? report.resolved_at}`}
          {report.resolution_note === null || report.resolution_note === ''
            ? ''
            : `: ${report.resolution_note}`}
        </p>
      ) : report.pending_action === null ? null : (
        <p>{PENDING_WORDS[report.pending_action]}</p>
      )}
      {report.state === 'OPEN' && canDispatch ? (
        <Button type="button" variant="secondary" onClick={onResolve}>
          {`Close the report: ${DISCREPANCY_KIND_WORDS[report.kind]}${
            report.order_id === null && report.parcel_reference === null
              ? ''
              : ` (${report.parcel_reference ?? referenceOf(run, { order_id: report.order_id })})`
          }`}
        </Button>
      ) : null}
    </li>
  );
}

/** The reports of a later page of the run's reports: read with the token the first read named, and told in the same words. */
function LaterReports({
  run,
  token,
  canDispatch,
  onResolve,
}: {
  readonly run: RunView;
  readonly token: string;
  readonly canDispatch: boolean;
  readonly onResolve: (report: DiscrepancyView) => void;
}) {
  const later = useDeliveryRun(run.id, { discrepanciesPageToken: token });
  if (later.status === 'pending') return <p>Loading more reports…</p>;
  if (later.status === 'error') {
    return (
      <Alert variant="danger" announce>
        <p>{problemOf(later.error, { operation: 'getDeliveryRun' }).message}</p>
        <Button
          type="button"
          variant="secondary"
          onClick={() => {
            void later.refetch();
          }}
        >
          Try again
        </Button>
      </Alert>
    );
  }
  const next = later.data.run.discrepancies_next_page_token;
  return (
    <>
      <ul className="dispatch-run-reports" aria-label="Later reports against the load">
        {later.data.run.discrepancies.map((report) => (
          <Report
            key={report.id}
            run={run}
            report={report}
            canDispatch={canDispatch}
            onResolve={() => {
              onResolve(report);
            }}
          />
        ))}
      </ul>
      {next === null ? null : (
        <MoreReports run={run} token={next} canDispatch={canDispatch} onResolve={onResolve} />
      )}
    </>
  );
}

function MoreReports(props: {
  readonly run: RunView;
  readonly token: string;
  readonly canDispatch: boolean;
  readonly onResolve: (report: DiscrepancyView) => void;
}) {
  const [shown, setShown] = useState(false);
  return shown ? (
    <LaterReports {...props} />
  ) : (
    <Button
      type="button"
      variant="secondary"
      onClick={() => {
        setShown(true);
      }}
    >
      Show more reports
    </Button>
  );
}

/**
 * The reports made against the load (missing, damaged, not expected, another fault), **the open ones first and the history behind them, later pages included**. A report before the receipt ends the
 * approval; **an unresolved report after the receipt blocks the rider's departure, an assisted receipt included**. The evidence is told as a count: the photographs are read where they are held. A report is
 * closed once, with what its kind and the moment allow, and the page invents no closure.
 */
export function RunReports({
  record,
  canDispatch,
  onAnswered,
  onReload,
  onNotice,
}: LoadPanelProps) {
  const { run } = record;
  // The report and the record the question was opened on: the closing is of that report on that load, and the dialog is not answerable once the page reads another.
  const [resolving, setResolving] = useState<
    { readonly report: DiscrepancyView; readonly opened: RunRecord } | undefined
  >(undefined);
  const question =
    resolving === undefined ? null : (
      <ResolveDialog
        opened={resolving.opened}
        now={record}
        report={resolving.report}
        onDone={(next) => {
          setResolving(undefined);
          onAnswered(next);
          onNotice('The report is closed.');
        }}
        onCancel={() => {
          setResolving(undefined);
        }}
        onReload={() => {
          // The report may have been closed by someone else, or the load may have changed: the question closes and the run is looked at again.
          setResolving(undefined);
          return onReload();
        }}
      />
    );
  // The question stays when the list it came from has gone (the last report was closed under it): the dialog says the load changed.
  if (run.discrepancies.length === 0 && run.discrepancies_open_count === 0) {
    return (
      <>
        {null}
        {question}
      </>
    );
  }
  return (
    <>
      <Panel title={`Reports against the load: ${String(run.discrepancies_open_count)} open`}>
        <div id="reports">
          {run.discrepancies_open_count > 0 ? (
            <p>
              {run.state === 'DRAFT'
                ? 'An open report ends the approval of the load and keeps it from being approved.'
                : 'An open report blocks the rider’s start, even for a receipt recorded by the office.'}
            </p>
          ) : null}
          <ul className="dispatch-run-reports" aria-label="Reports against the load">
            {run.discrepancies.map((report) => (
              <Report
                key={report.id}
                run={run}
                report={report}
                canDispatch={canDispatch}
                onResolve={() => {
                  setResolving({ report, opened: record });
                }}
              />
            ))}
          </ul>
          {run.discrepancies_next_page_token === null ? null : (
            <MoreReports
              run={run}
              token={run.discrepancies_next_page_token}
              canDispatch={canDispatch}
              onResolve={(report) => {
                setResolving({ report, opened: record });
              }}
            />
          )}
        </div>
      </Panel>
      {question}
    </>
  );
}

/* ------------------------------------------------------------------------------------------- the recall */

interface RecallCommand {
  readonly runId: string;
  readonly version: string;
  readonly verified: readonly { readonly order_id: string; readonly reference: string }[];
  readonly held: readonly { readonly order_id: string; readonly incident_reference: string }[];
  readonly escalate: boolean;
}

/**
 * The recall of a received load, **before the rider's start only**. The first request opens it and freezes the load; each later one is repeated as the hub verifies parcels back. **Only a parcel the hub has
 * physically verified, with the reference of that verification, is restored**; one that cannot be found stays the rider's to account for, and a senior officer may hold it as not recovered with its incident,
 * after which it keeps its claim and its open expectation outside planning. The recall completes in the request that settles the last parcel. After the rider's departure the page offers none, and says so.
 * **The recall that is asked is the one the officer saw when they opened the question**: the parcels still waiting, the version and the run are taken from that record at that moment and sent as one command, and
 * the question is not answerable once the load as the page reads it is another (a parcel another officer recorded, a start).
 */
export function RunRecall({ record, canDispatch, onAnswered, onReload, onNotice }: LoadPanelProps) {
  const { run, etag } = record;
  const client = useApiClient();
  const [asked, setAsked] = useState<
    { readonly opened: RunRecord; readonly command: RecallCommand } | undefined
  >(undefined);
  const [verified, setVerified] = useState<Readonly<Record<string, string | undefined>>>({});
  const [held, setHeld] = useState<Readonly<Record<string, string | undefined>>>({});
  const [escalate, setEscalate] = useState(false);
  const [error, setError] = useState<string | undefined>(undefined);

  // The question stays in front of the officer when the load changes under it (the rider started the run, a parcel was recorded): the dialog says so, and is closed by the officer.
  const question =
    asked === undefined ? null : (
      <LoadActDialog<RecallCommand, RunRecord>
        title={asked.opened.run.recall === null ? 'Recall this load?' : 'Record the recall so far?'}
        consequence={
          <p>
            The load is frozen: no start, no edit and no new receipt. The rider stays accountable
            for every parcel the hub has not verified back. The recall completes only when every
            parcel is verified back or held as not recovered, and the run is then a draft again.
          </p>
        }
        confirmLabel={asked.opened.run.recall === null ? 'Recall the load' : 'Record it'}
        confirmVariant="danger"
        operation="recallDeliveryRunLoad"
        retryable={false}
        openedOn={loadFactsOf(asked.opened)}
        now={loadFactsOf(record)}
        build={() => asked.command}
        send={(command) =>
          recallDeliveryRunLoad(client, command.runId, command.version, {
            verified: [...command.verified],
            held: [...command.held],
            ...(command.escalate ? { escalate: true } : {}),
          })
        }
        onDone={(next) => {
          setAsked(undefined);
          setVerified({});
          setHeld({});
          setEscalate(false);
          onAnswered(next);
          onNotice(
            next.run.state === 'DRAFT'
              ? 'The recall is complete: the run is a draft again.'
              : 'The recall is recorded. Parcels not yet verified back stay the rider’s to account for.',
          );
        }}
        onCancel={() => {
          setAsked(undefined);
        }}
        onReload={() => {
          // What the hub verified is of the run as it was read: the question closes, and what is still waiting is looked at again.
          setAsked(undefined);
          return onReload();
        }}
      />
    );
  if (run.state === 'IN_PROGRESS' || run.state === 'COMPLETED') {
    return (
      <>
        <Panel title="Recall of the load">
          <p>
            The rider has started the run. A recall is possible before the start only: what happens
            after the departure is not part of this page.
          </p>
        </Panel>
        {question}
      </>
    );
  }
  const received = run.state === 'DISPATCHED' && loadStandingOf(run) === 'received';
  if (!received && run.recall === null)
    return (
      <>
        {null}
        {question}
      </>
    );

  const recalled = new Map(
    (run.recall?.parcels ?? []).map((parcel) => [parcel.order_id, parcel] as const),
  );
  const loadOrders =
    run.recall === null
      ? (run.approval?.parcels.map((parcel) => parcel.order_id) ?? [])
      : run.recall.parcels.map((parcel) => parcel.order_id);
  const outstanding = loadOrders.filter(
    (orderId) => (recalled.get(orderId)?.outcome ?? 'PENDING') === 'PENDING',
  );

  return (
    <>
      <Panel title="Recall of the load">
        <div id="recall">
          {run.recall === null ? (
            <p>
              No recall is open. Until the rider starts, the load can be recalled: the hub then
              verifies each parcel back.
            </p>
          ) : (
            <p>
              {run.recall.state === 'OPEN'
                ? 'A recall is open: the load is frozen, and the rider stays accountable for every parcel the hub has not verified back.'
                : 'The recall is complete.'}
              {run.recall.escalated_at === null
                ? ''
                : ' The gap was recorded for a senior decision.'}
            </p>
          )}
          <ul className="dispatch-run-approved" aria-label="Parcels of the received load">
            {loadOrders.map((orderId) => {
              const parcel = recalled.get(orderId);
              const outcome = parcel?.outcome ?? 'PENDING';
              return (
                <li key={orderId}>
                  <strong>{referenceOf(run, { order_id: orderId })}</strong>{' '}
                  <StatusBadge status={outcome} map={RECALL_OUTCOME_MAP} />
                  {outcome === 'PENDING'
                    ? ' The rider is accountable for it.'
                    : outcome === 'VERIFIED'
                      ? ` Verified back${parcel?.reference === null || parcel?.reference === undefined ? '' : `, reference ${parcel.reference}`}. It returns to the state it held before the receipt.`
                      : ` The hub holds the claim${parcel?.reference === null || parcel?.reference === undefined ? '' : `, incident ${parcel.reference}`}. It stays outside planning.`}
                </li>
              );
            })}
          </ul>
          {canDispatch && received && (run.recall === null || run.recall.state === 'OPEN') ? (
            <>
              {outstanding.length === 0 ? null : (
                <fieldset className="dispatch-run-choices">
                  <legend>Parcels not yet verified back</legend>
                  <p>
                    Restore only a parcel the hub has physically verified, with the reference of
                    that verification.
                  </p>
                  {error === undefined ? null : <p className="dispatch-run-error">{error}</p>}
                  {outstanding.map((orderId) => {
                    const code = referenceOf(run, { order_id: orderId });
                    return (
                      <div key={orderId}>
                        <Checkbox
                          label={`${code} was physically verified back at the hub`}
                          checked={verified[orderId] !== undefined}
                          onChange={(event) => {
                            setVerified({
                              ...verified,
                              [orderId]: event.target.checked ? '' : undefined,
                            });
                            setHeld({ ...held, [orderId]: undefined });
                            setError(undefined);
                          }}
                        />
                        {verified[orderId] === undefined ? null : (
                          <Field label={`Reference of the verification of ${code}`} required>
                            <Input
                              name={`verified-${orderId}`}
                              maxLength={120}
                              value={verified[orderId] ?? ''}
                              onChange={(event) => {
                                setVerified({ ...verified, [orderId]: event.target.value });
                              }}
                            />
                          </Field>
                        )}
                        <Checkbox
                          label={`${code} cannot be found: hold it as not recovered`}
                          help="This needs the authority of a senior officer, with the incident it is held for."
                          checked={held[orderId] !== undefined}
                          onChange={(event) => {
                            setHeld({ ...held, [orderId]: event.target.checked ? '' : undefined });
                            setVerified({ ...verified, [orderId]: undefined });
                            setError(undefined);
                          }}
                        />
                        {held[orderId] === undefined ? null : (
                          <Field label={`Incident for ${code}`} required>
                            <Input
                              name={`held-${orderId}`}
                              maxLength={120}
                              value={held[orderId] ?? ''}
                              onChange={(event) => {
                                setHeld({ ...held, [orderId]: event.target.value });
                              }}
                            />
                          </Field>
                        )}
                      </div>
                    );
                  })}
                </fieldset>
              )}
              <Checkbox
                label="Record the gap for a senior decision"
                help="This records that parcels are still unaccounted for and clears nothing."
                checked={escalate}
                onChange={(event) => {
                  setEscalate(event.target.checked);
                }}
              />
              <div className="dispatch-run-acts">
                <Button
                  type="button"
                  variant="secondary"
                  onClick={() => {
                    const missing = [...Object.values(verified), ...Object.values(held)].some(
                      (value) => value?.trim() === '',
                    );
                    if (missing) {
                      setError('Give the reference or the incident of each parcel you chose.');
                      return;
                    }
                    // The question is of this record and of what the officer wrote now: the parcels still waiting in the run as it reads at this moment (what another officer has verified since is not sent
                    // again), the version and the run. All of it is held with the question, and none of it is read again when the question is answered.
                    setAsked({
                      opened: record,
                      command: {
                        runId: run.id,
                        version: etag,
                        verified: outstanding.flatMap((order_id) => {
                          const reference = verified[order_id];
                          return reference === undefined
                            ? []
                            : [{ order_id, reference: reference.trim() }];
                        }),
                        held: outstanding.flatMap((order_id) => {
                          const incident = held[order_id];
                          return incident === undefined
                            ? []
                            : [{ order_id, incident_reference: incident.trim() }];
                        }),
                        escalate,
                      },
                    });
                  }}
                >
                  {run.recall === null ? 'Open the recall' : 'Record what the hub has verified'}
                </Button>
              </div>
            </>
          ) : null}
        </div>
      </Panel>
      {question}
    </>
  );
}
