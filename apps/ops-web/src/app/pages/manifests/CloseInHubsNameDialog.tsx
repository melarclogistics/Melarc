import { useState } from 'react';

import { Field } from '../../../components/ui/field/Field';
import { Input } from '../../../components/ui/input/Input';
import { RadioGroup } from '../../../components/ui/radio/RadioGroup';
import { ReadState } from '../../../components/ui/read-state/ReadState';
import { Select } from '../../../components/ui/select/Select';
import { Skeleton } from '../../../components/ui/skeleton/Skeleton';
import { useApiClient } from '../../../platform/api/api-client';
import { countOfText } from '../../../platform/api/count-range';
import {
  recordHubHandover,
  type HubHandoverRecordBody,
  type ManifestRecord,
} from '../../../platform/manifest/manifest-commands';
import {
  RUN_CLOSE_OUTCOMES,
  type HubHandoverFormRow,
  type RunCloseOutcome,
  type StopView,
} from '../../../platform/manifest/manifest-shape';
import { useHubHandoverForm } from '../../../platform/manifest/use-manifest-queries';
import type { AttributedReason } from '../../../platform/pickup/pickup-shape';
import { usePickupReasons } from '../../../platform/pickup/use-pickup-queries';
import type { Problem } from '../../../platform/problem/problem-copy';
import { ActDialog, noteProblem } from './ManifestActDialogs';
import { RUN_CLOSE_OUTCOME_WORDS, type RunClose } from './manifest-presentation';

export interface CloseInHubsNameDialogProps {
  readonly open: boolean;
  /** Which close the run waits for, as the page found it (`runCloseOf`); the server judges it again. */
  readonly close: RunClose | undefined;
  /** The run as the page read it: its stops name the rows, and its version is the `If-Match` of the close. */
  readonly record: ManifestRecord;
  /** The run is closed: the page says what it came to and reads the run again. */
  readonly onDone: (notice: string) => void;
  readonly onCancel: () => void;
  readonly onReload: () => unknown;
}

interface Invalid {
  readonly rows?: Readonly<Record<string, string>>;
  readonly outcome?: string;
  readonly reason?: string;
  readonly note?: string;
}

interface Command {
  readonly body: HubHandoverRecordBody;
  readonly version: string;
}

/**
 * An officer's close of a run in the hub's name (`recordHubHandover`, `hub.handover.record`; SLICE-001 Stage 5, 1c; the Product Owner's decisions D-CL2 of 5 and 8 December 2026), on
 * the run's custody section, with its own confirmation like each custody act. Two cases, which the run decides:
 *
 * - **The hub holds the parcels and something was collected** (`HUB_HANDOVER`): the hub handover no rider can make. One count for each collected pickup, **pre-filled with what was
 *   counted at the stop and confirmed by the officer** (`getHubHandoverForm`, read when the dialog opens): the office's declaration, kept beside the pre-fill. The hub then counts the
 *   parcels blind, and its counter is shown neither number.
 * - **Nothing was collected, and a custody handover took parcels** (`OUTCOME`): the system did not complete the run, and the officer records what became of the parcels, one of three.
 *
 * Either way the reason is a code of the `PICKUP_RUN_CLOSE` catalogue, chosen from the list the server gives, with a note where the reason asks for one. The dialog decides nothing:
 * the server judges the run, the key, the hub, the rows and the reason again.
 */
export function CloseInHubsNameDialog(props: CloseInHubsNameDialogProps) {
  const { open, close } = props;
  return open && close !== undefined ? <OpenClose {...props} close={close} /> : null;
}

/** A collected pickup as the officer sees it in the form: its reference and its sender, or its place on the run where the run does not name it. */
function rowLabel(row: HubHandoverFormRow, stops: readonly StopView[]): string {
  const stop = stops.find((each) => each.pickup_request_id.toLowerCase() === row.pickup_request_id);
  if (stop === undefined) return 'A collected pickup';
  const summary = stop.pickup_summary;
  return summary === undefined
    ? `Stop ${String(stop.sequence)}`
    : `${summary.reference} · ${summary.sender_display_name}`;
}

const intakesText = (count: number): string =>
  `${String(count)} ${count === 1 ? 'intake' : 'intakes'}`;

/**
 * Where a refusal of the close puts its marks, so that the words "check what is marked below" are true: a row the server names by its place (`/rows/n/...`), every row for a
 * refusal of the rows as a whole, and the outcome, the note or the reason by their pointers. A reason no longer offered is marked on the reason, and a required note on the note.
 */
function refusedFields(
  problem: Problem,
  rows: readonly HubHandoverFormRow[],
  handover: boolean,
  reason: AttributedReason | undefined,
): Invalid {
  const marked: Record<string, string> = {};
  const fields: { outcome?: string; reason?: string; note?: string } = {};
  const markRow = (row: HubHandoverFormRow | undefined): void => {
    if (row !== undefined)
      marked[row.pickup_request_id] = 'Not accepted as sent: check this number.';
  };
  for (const violation of problem.violations ?? []) {
    const place = /^\/rows\/(\d+)(\/|$)/.exec(violation.pointer);
    if (place !== null) markRow(rows[Number(place[1])]);
    else if (violation.pointer === '/rows' && handover) rows.forEach(markRow);
    else if (violation.pointer === '/outcome')
      fields.outcome = 'Choose what became of the parcels.';
    else if (violation.pointer === '/note') fields.note = 'The note was not accepted as written.';
    else if (violation.pointer === '/reason_code') fields.reason = 'Choose a reason.';
  }
  if (problem.code === 'REASON_NOT_ACTIVE') {
    fields.reason = 'That reason is no longer offered. Choose another.';
  }
  if (problem.code === 'REASON_REQUIRED') {
    if (reason?.requiresNote === true) fields.note = 'This reason needs a note.';
    else fields.reason = 'Choose a reason.';
  }
  return {
    ...(Object.keys(marked).length === 0 ? {} : { rows: marked }),
    ...(fields.outcome === undefined ? {} : { outcome: fields.outcome }),
    ...(fields.reason === undefined ? {} : { reason: fields.reason }),
    ...(fields.note === undefined ? {} : { note: fields.note }),
  };
}

function OpenClose({
  close,
  record,
  onDone,
  onCancel,
  onReload,
}: CloseInHubsNameDialogProps & { readonly close: RunClose }) {
  const client = useApiClient();
  const { manifest, etag } = record;
  const handover = close === 'HUB_HANDOVER';
  const form = useHubHandoverForm(manifest.id, handover);
  const reasons = usePickupReasons('PICKUP_RUN_CLOSE');
  const [counts, setCounts] = useState<Readonly<Record<string, string>>>({});
  const [outcome, setOutcome] = useState<RunCloseOutcome | null>(null);
  const [reasonCode, setReasonCode] = useState('');
  const [note, setNote] = useState('');
  const [invalid, setInvalid] = useState<Invalid>({});
  const reason: AttributedReason | undefined = reasons.data?.find(
    (each) => each.code === reasonCode,
  );
  const textOf = (row: HubHandoverFormRow): string =>
    counts[row.pickup_request_id] ?? String(row.collected_count);

  function build(): Command | undefined {
    const rowProblems: Record<string, string> = {};
    const declared: { pickup_request_id: string; declared_count: number }[] = [];
    const rows = form.data;
    if (handover) {
      // Nothing is sent before the rows are read: the form is the run's collected pickups, and a close with none of them is not this case.
      if (rows === undefined) return undefined;
      for (const row of rows) {
        const count = countOfText(textOf(row));
        if (count === undefined) {
          rowProblems[row.pickup_request_id] =
            'Enter the parcels handed over, as a whole number: 0 or more.';
        } else {
          declared.push({ pickup_request_id: row.pickup_request_id, declared_count: count });
        }
      }
    }
    const noteNeeded = reason?.requiresNote === true;
    const noteProblemNow =
      noteNeeded || note.trim() !== ''
        ? noteNeeded && note.trim() === ''
          ? 'This reason needs a note.'
          : noteProblem(note)
        : undefined;
    const found: Invalid = {
      ...(Object.keys(rowProblems).length === 0 ? {} : { rows: rowProblems }),
      ...(!handover && outcome === null ? { outcome: 'Choose what became of the parcels.' } : {}),
      ...(reason === undefined ? { reason: 'Choose a reason.' } : {}),
      ...(noteProblemNow === undefined ? {} : { note: noteProblemNow }),
    };
    setInvalid(found);
    if (Object.keys(found).length > 0 || reason === undefined) return undefined;
    const trimmed = note.trim();
    const body: HubHandoverRecordBody = {
      reason_code: reason.code,
      ...(trimmed === '' ? {} : { note: trimmed }),
      ...(handover ? { rows: declared } : outcome === null ? {} : { outcome }),
    };
    return { body, version: etag };
  }

  return (
    <ActDialog<Command, { readonly intakesOpened: number }>
      open
      title="Close this run in the hub’s name?"
      consequence={
        handover ? (
          <>
            <p>
              The run is completed in the hub’s name, with you as the one who closed it and the
              reason you choose. One intake opens for each collected pickup, with the counts you
              confirm here as the office’s declaration.
            </p>
            <p>
              The hub then counts the parcels blind: whoever counts them is not shown these numbers.
            </p>
          </>
        ) : (
          <p>
            Nothing was collected on this run, but a custody handover took parcels, so the system
            did not complete it. The run is completed in the hub’s name, with what became of the
            parcels. That is a record only: nothing else changes.
          </p>
        )
      }
      confirmLabel="Close the run"
      operation="recordHubHandover"
      retryable
      build={build}
      send={(command, key) =>
        recordHubHandover(client, manifest.id, command.version, command.body, key)
      }
      onDone={(answer) => {
        onDone(
          handover
            ? `The run is closed in the hub’s name. ${intakesText(answer.intakesOpened)} opened for the hub’s blind count.`
            : 'The run is closed in the hub’s name, with what became of its parcels.',
        );
      }}
      onCancel={onCancel}
      onReload={onReload}
      onRefused={(problem) => {
        setInvalid(refusedFields(problem, form.data ?? [], handover, reason));
        if (problem.code === 'REASON_NOT_ACTIVE') setReasonCode('');
      }}
    >
      {handover ? (
        <ReadState<readonly HubHandoverFormRow[]>
          query={form}
          isEmpty={(rows) => rows.length === 0}
          empty={<p>No collected pickup was found on this run. Reload the pickup run.</p>}
          loadingLabel="Loading what was collected…"
          skeleton={<Skeleton lines={2} />}
          permission="hub.handover.record"
          operation="getHubHandoverForm"
        >
          {(rows) => (
            <fieldset className="manifest-close-rows">
              <legend>Parcels handed over</legend>
              {rows.map((row) => {
                const problem = invalid.rows?.[row.pickup_request_id];
                return (
                  <Field
                    key={row.pickup_request_id}
                    label={rowLabel(row, manifest.stops)}
                    required
                    help={`Counted at the stop: ${String(row.collected_count)}.`}
                    {...(problem === undefined ? {} : { error: problem })}
                  >
                    <Input
                      name={`declared-${row.pickup_request_id}`}
                      value={textOf(row)}
                      inputMode="numeric"
                      autoComplete="off"
                      onChange={(event) => {
                        const text = event.target.value;
                        setCounts((current) => ({ ...current, [row.pickup_request_id]: text }));
                        setInvalid((current) => ({
                          ...current,
                          rows: Object.fromEntries(
                            Object.entries(current.rows ?? {}).filter(
                              ([request]) => request !== row.pickup_request_id,
                            ),
                          ),
                        }));
                      }}
                    />
                  </Field>
                );
              })}
            </fieldset>
          )}
        </ReadState>
      ) : (
        <RadioGroup
          legend="What became of the parcels"
          name="run-close-outcome"
          required
          value={outcome}
          options={RUN_CLOSE_OUTCOMES.map((value) => ({
            value,
            label: RUN_CLOSE_OUTCOME_WORDS[value].label,
            help: RUN_CLOSE_OUTCOME_WORDS[value].help,
          }))}
          onChange={(value) => {
            setOutcome(RUN_CLOSE_OUTCOMES.find((each) => each === value) ?? null);
            setInvalid((current) => ({ ...current, outcome: undefined }));
          }}
          {...(invalid.outcome === undefined ? {} : { error: invalid.outcome })}
        />
      )}
      <ReadState<readonly AttributedReason[]>
        query={reasons}
        isEmpty={(list) => list.length === 0}
        empty={<p>No reason is configured for closing a run. Ask an administrator.</p>}
        loadingLabel="Loading the reasons…"
        skeleton={<Skeleton lines={1} />}
        permission="settings.reason.read"
        operation="listReasonDefinitions"
      >
        {(list) => (
          <Field
            label="Reason"
            required
            {...(invalid.reason === undefined ? {} : { error: invalid.reason })}
          >
            <Select
              name="reason"
              value={reason === undefined ? '' : reasonCode}
              onChange={(event) => {
                setReasonCode(event.target.value);
                setInvalid((current) => ({ ...current, reason: undefined, note: undefined }));
              }}
            >
              <option value="">Choose a reason</option>
              {list.map((each) => (
                <option key={each.code} value={each.code}>
                  {each.label}
                </option>
              ))}
            </Select>
          </Field>
        )}
      </ReadState>
      <Field
        label="Note"
        required={reason?.requiresNote === true}
        help="One line, kept with the close and shown to staff only. Leave out phone numbers and email addresses."
        {...(invalid.note === undefined ? {} : { error: invalid.note })}
      >
        <Input
          name="note"
          value={note}
          autoComplete="off"
          onChange={(event) => {
            setNote(event.target.value);
            setInvalid((current) => ({ ...current, note: undefined }));
          }}
        />
      </Field>
    </ActDialog>
  );
}
