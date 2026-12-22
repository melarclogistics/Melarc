import { useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';

import { Alert } from '../../../../components/ui/alert/Alert';
import { Button } from '../../../../components/ui/button/Button';
import { Checkbox } from '../../../../components/ui/checkbox/Checkbox';
import { Field } from '../../../../components/ui/field/Field';
import { Input } from '../../../../components/ui/input/Input';
import { LoadingIndicator } from '../../../../components/ui/loading/LoadingIndicator';
import { Panel } from '../../../../components/ui/panel/Panel';
import { RadioGroup } from '../../../../components/ui/radio/RadioGroup';
import { Textarea } from '../../../../components/ui/textarea/Textarea';
import { Link } from '../../../../components/ui/link/Link';
import { useApiClient } from '../../../../platform/api/api-client';
import {
  clearMotorcycleForService,
  recordRiderReadiness,
  reportMotorcycleIssue,
} from '../../../../platform/dispatch/run-commands';
import type {
  OpenMotorcycleReportView,
  RiderReadinessView,
  RunView,
} from '../../../../platform/dispatch/run-shape';
import { readinessKey, useRiderReadiness } from '../../../../platform/dispatch/use-run-queries';
import { problemOf } from '../../../../platform/problem/problem-copy';
import { useRiderName } from '../../../../platform/rider/use-rider-queries';
import { ActDialog } from '../../manifests/ManifestActDialogs';
import { READINESS_FAILURE_WORDS } from './run-presentation';

type Dialog = 'check-in' | 'report' | 'clear' | undefined;

/** The readiness verdict of the run's rider for the run's day, as the server gave it: never worked out here. A run with no rider has none to read. */
export function useRunRiderReadiness(run: RunView) {
  const readiness = useRiderReadiness({
    serviceDate: run.service_date,
    hubId: run.responsible_hub_id,
    pageSize: 100,
    enabled: run.assigned_rider_id !== null,
  });
  const verdict: RiderReadinessView | undefined = readiness.data?.items.find(
    (item) => item.rider_id === run.assigned_rider_id,
  );
  const reports: readonly OpenMotorcycleReportView[] = readiness.data?.open_reports ?? [];
  return { readiness, verdict, reports };
}

/**
 * The check-in of the rider for the day, and the motorcycle the rider takes. **A change of the motorcycle held is a substitution**, which is the act of an officer who holds its own key (`canSubstitute`): the
 * session that does not is offered no way to change the bike held, and says so in words. A bike given back today and another taken after it is a substitution too, which the read does not say, so
 * the field is offered where none is held and the server judges (its refusal is told in the table's words). A substitution never clears a report open on the first bike.
 */
function CheckInDialog({
  run,
  riderId,
  current,
  canSubstitute,
  onDone,
  onCancel,
}: {
  readonly run: RunView;
  readonly riderId: string;
  readonly current: RiderReadinessView | undefined;
  /** The session holds the key that gives a rider another motorcycle. */
  readonly canSubstitute: boolean;
  readonly onDone: () => void;
  readonly onCancel: () => void;
}) {
  const client = useApiClient();
  const held = current?.motorcycle?.registration ?? '';
  const [status, setStatus] = useState<string | null>(null);
  const [registration, setRegistration] = useState('');
  const [substituting, setSubstituting] = useState(false);
  const [registrationError, setRegistrationError] = useState<string | undefined>(undefined);
  const [giveBack, setGiveBack] = useState(false);
  const [checked, setChecked] = useState(false);
  const [note, setNote] = useState('');
  const [error, setError] = useState<string | undefined>(undefined);

  return (
    <ActDialog<{ readonly status: 'CHECKED_IN' | 'NOT_AVAILABLE' }, RiderReadinessView>
      open
      title="Record the rider’s check-in?"
      consequence={<p>A check-in is for today. A later one corrects it.</p>}
      confirmLabel="Record the check-in"
      operation="recordRiderReadiness"
      retryable
      build={() => {
        if (status !== 'CHECKED_IN' && status !== 'NOT_AVAILABLE') {
          setError('Say whether the rider is checked in or not available.');
          return undefined;
        }
        if (held !== '' && substituting && registration.trim() === '') {
          setRegistrationError('Give the registration of the other motorcycle.');
          return undefined;
        }
        return { status };
      }}
      send={(command, key) =>
        recordRiderReadiness(
          client,
          riderId,
          {
            service_date: run.service_date,
            status: command.status,
            // Left out keeps the bike held, `null` gives it back, and a registration takes that bike (instead of the one held, which is a substitution).
            ...(giveBack
              ? { motorcycle_registration: null }
              : registration.trim() !== '' && (held === '' || substituting)
                ? { motorcycle_registration: registration.trim() }
                : {}),
            ...(checked ? { motorcycle_serviceable: true } : {}),
            ...(note.trim() === '' ? {} : { note: note.trim() }),
          },
          key,
        )
      }
      onDone={onDone}
      onCancel={onCancel}
      onReload={() => undefined}
    >
      <RadioGroup
        legend="Today"
        name="status"
        required
        value={status}
        onChange={(next) => {
          setStatus(next);
          setError(undefined);
        }}
        options={[
          { value: 'CHECKED_IN', label: 'Checked in' },
          { value: 'NOT_AVAILABLE', label: 'Not available' },
        ]}
        {...(error === undefined ? {} : { error })}
      />
      {held === '' ? (
        <Field
          label="Motorcycle registration"
          help="Leave it empty if the rider takes no motorcycle today."
        >
          <Input
            name="motorcycle_registration"
            maxLength={32}
            value={registration}
            onChange={(event) => {
              setRegistration(event.target.value);
            }}
          />
        </Field>
      ) : (
        <>
          <p>{`The rider holds ${held}.`}</p>
          {canSubstitute ? (
            <>
              <Checkbox
                label="Give the rider another motorcycle (a substitution)"
                help="A substitution never clears a report open on the first motorcycle."
                checked={substituting}
                disabled={giveBack}
                onChange={(event) => {
                  setSubstituting(event.target.checked);
                  setRegistrationError(undefined);
                }}
              />
              {substituting ? (
                <Field
                  label="Registration of the other motorcycle"
                  required
                  {...(registrationError === undefined ? {} : { error: registrationError })}
                >
                  <Input
                    name="motorcycle_registration"
                    maxLength={32}
                    value={registration}
                    onChange={(event) => {
                      setRegistration(event.target.value);
                      setRegistrationError(undefined);
                    }}
                  />
                </Field>
              ) : null}
            </>
          ) : (
            <p>Giving the rider another motorcycle is for an officer who may substitute one.</p>
          )}
          <Checkbox
            label="Give the motorcycle back"
            checked={giveBack}
            disabled={substituting}
            onChange={(event) => {
              setGiveBack(event.target.checked);
            }}
          />
        </>
      )}
      <Checkbox
        label="The motorcycle passed today’s check"
        checked={checked}
        onChange={(event) => {
          setChecked(event.target.checked);
        }}
      />
      <Field label="Note">
        <Textarea
          name="note"
          rows={2}
          maxLength={500}
          value={note}
          onChange={(event) => {
            setNote(event.target.value);
          }}
        />
      </Field>
    </ActDialog>
  );
}

function ReportDialog({
  hubId,
  registration: given,
  onDone,
  onCancel,
}: {
  readonly hubId: string;
  readonly registration: string;
  readonly onDone: () => void;
  readonly onCancel: () => void;
}) {
  const client = useApiClient();
  const [registration, setRegistration] = useState(given);
  const [reference, setReference] = useState('');
  const [description, setDescription] = useState('');
  const [error, setError] = useState<string | undefined>(undefined);
  return (
    <ActDialog<
      { readonly registration: string; readonly reference: string; readonly description: string },
      undefined
    >
      open
      title="Report a motorcycle?"
      consequence={
        <p>
          The motorcycle is blocked from every new release, approval and start at once, whoever
          holds it, until a senior officer clears it. A spare never clears it.
        </p>
      }
      confirmLabel="Report the motorcycle"
      confirmVariant="danger"
      operation="reportMotorcycleIssue"
      retryable
      build={() => {
        if (registration.trim() === '' || reference.trim() === '' || description.trim() === '') {
          setError('Give the registration, a reference and what is wrong.');
          return undefined;
        }
        return {
          registration: registration.trim(),
          reference: reference.trim(),
          description: description.trim(),
        };
      }}
      send={async (command, key) => {
        await reportMotorcycleIssue(
          client,
          {
            motorcycle_registration: command.registration,
            reference: command.reference,
            description: command.description,
            hub_id: hubId,
          },
          key,
        );
        return undefined;
      }}
      onDone={onDone}
      onCancel={onCancel}
      onReload={() => undefined}
    >
      {error === undefined ? null : <p className="dispatch-run-error">{error}</p>}
      <Field label="Motorcycle registration" required>
        <Input
          name="registration"
          maxLength={32}
          value={registration}
          onChange={(event) => {
            setRegistration(event.target.value);
          }}
        />
      </Field>
      <Field
        label="Reference"
        required
        help="The reference of the report, for example a work order or an incident number."
      >
        <Input
          name="reference"
          maxLength={120}
          value={reference}
          onChange={(event) => {
            setReference(event.target.value);
          }}
        />
      </Field>
      <Field label="What is wrong" required>
        <Textarea
          name="description"
          rows={3}
          maxLength={500}
          value={description}
          onChange={(event) => {
            setDescription(event.target.value);
          }}
        />
      </Field>
    </ActDialog>
  );
}

function ClearDialog({
  report,
  onDone,
  onCancel,
  onReload,
}: {
  readonly report: OpenMotorcycleReportView;
  readonly onDone: () => void;
  readonly onCancel: () => void;
  readonly onReload: () => unknown;
}) {
  const client = useApiClient();
  const [reason, setReason] = useState('');
  const [error, setError] = useState<string | undefined>(undefined);
  return (
    <ActDialog<{ readonly reason: string; readonly version: string }, undefined>
      open
      title={`Clear ${report.registration} for service?`}
      consequence={
        <p>
          This is the one way back for a reported motorcycle, and it is done once. A repair invoice
          is never clearance: say what was checked.
        </p>
      }
      confirmLabel="Clear for service"
      operation="clearMotorcycleForService"
      retryable={false}
      build={() => {
        if (reason.trim() === '') {
          setError('Say what was checked.');
          return undefined;
        }
        return { reason: reason.trim(), version: report.etag };
      }}
      send={async (command) => {
        await clearMotorcycleForService(client, report.id, command.version, command.reason);
        return undefined;
      }}
      onDone={onDone}
      onCancel={onCancel}
      onReload={onReload}
    >
      <Field label="What was checked" required {...(error === undefined ? {} : { error })}>
        <Textarea
          name="reason"
          rows={3}
          maxLength={500}
          value={reason}
          onChange={(event) => {
            setReason(event.target.value);
            setError(undefined);
          }}
        />
      </Field>
    </ActDialog>
  );
}

/**
 * The rider of a run and **whether the rider is ready for the day**, as `listRiderReadiness` says it: the check-in, the motorcycle held and every failure the release would refuse for, each with the act that
 * mends it (a check-in, a report or its clearance) for the session that holds the key of that act. **The page works out no verdict**: a rider with no verdict in the read is told as one the read did not
 * list, and the release is the server's to judge. The checks of the rider's record (an active rider, a registered device) are told as facts of that record and are not acts of this page.
 */
export function RunReadiness({
  run,
  canRecord,
  canClear,
  canSubstitute,
  onChanged,
}: {
  readonly run: RunView;
  /** The session holds the key that records a check-in and reports a motorcycle. */
  readonly canRecord: boolean;
  /** The session holds the key that clears a reported motorcycle. */
  readonly canClear: boolean;
  /** The session holds the key that gives a rider another motorcycle (a substitution): the check-in offers it to that session alone. */
  readonly canSubstitute: boolean;
  /** An act of this section was done: the page reads the run again, because a release or an approval may now be possible (or no longer). */
  readonly onChanged: () => void;
}) {
  const riderId = run.assigned_rider_id;
  const name = useRiderName(riderId ?? '', riderId !== null);
  const { readiness, verdict, reports } = useRunRiderReadiness(run);
  const queryClient = useQueryClient();
  const [dialog, setDialog] = useState<Dialog>(undefined);

  if (riderId === null) {
    return (
      <Panel title="Rider and readiness">
        <p>This run has no rider yet. Assign one to read whether they are ready.</p>
      </Panel>
    );
  }

  const done = () => {
    setDialog(undefined);
    void queryClient.invalidateQueries({ queryKey: readinessKey });
    onChanged();
  };
  const bike = verdict?.motorcycle ?? null;
  const open =
    bike === null ? undefined : reports.find((report) => report.registration === bike.registration);

  return (
    <Panel title="Rider and readiness">
      <p>
        <strong>{name.data ?? 'The assigned rider'}</strong>
        {' · '}
        <Link to={`/admin/riders/${riderId}`}>Rider’s record</Link>
      </p>
      {readiness.status === 'pending' ? (
        <LoadingIndicator label="Reading the rider’s check-in…" />
      ) : null}
      {readiness.status === 'error' ? (
        <Alert variant="danger" announce>
          <p>{problemOf(readiness.error, { operation: 'listRiderReadiness' }).message}</p>
          <Button
            type="button"
            variant="secondary"
            onClick={() => {
              void readiness.refetch();
            }}
          >
            Try again
          </Button>
        </Alert>
      ) : null}
      {readiness.status === 'success' && verdict === undefined ? (
        <p>
          The check-ins read do not list this rider for the day: read them again, or check the rider
          in.
        </p>
      ) : null}
      {verdict === undefined ? null : (
        <>
          <p>
            {verdict.ready
              ? 'Ready for the day: checked in with a motorcycle that can be used.'
              : 'Not ready for the day:'}
          </p>
          {verdict.ready ? null : (
            <ul className="dispatch-run-issues">
              {verdict.failures.map((failure) => (
                <li key={failure}>{READINESS_FAILURE_WORDS[failure]}</li>
              ))}
            </ul>
          )}
          <p>
            {bike === null
              ? 'No motorcycle is held.'
              : `Motorcycle ${bike.registration}${bike.blocked ? ' (has a report open)' : bike.serviceable === true ? ' (passed today’s check)' : bike.serviceable === false ? ' (failed today’s check)' : ' (not checked today)'}.`}
          </p>
        </>
      )}
      <div className="dispatch-run-acts">
        {canRecord ? (
          <Button
            type="button"
            variant="secondary"
            onClick={() => {
              setDialog('check-in');
            }}
          >
            Record the check-in
          </Button>
        ) : null}
        {canRecord && bike !== null && open === undefined ? (
          <Button
            type="button"
            variant="secondary"
            onClick={() => {
              setDialog('report');
            }}
          >
            Report the motorcycle
          </Button>
        ) : null}
        {canClear && open !== undefined ? (
          <Button
            type="button"
            variant="secondary"
            onClick={() => {
              setDialog('clear');
            }}
          >
            Clear the motorcycle for service
          </Button>
        ) : null}
      </div>
      {open === undefined ? null : (
        <p>{`A report is open on ${open.registration} (${open.reference}): ${open.description}`}</p>
      )}
      {dialog === 'check-in' ? (
        <CheckInDialog
          run={run}
          riderId={riderId}
          current={verdict}
          canSubstitute={canSubstitute}
          onDone={done}
          onCancel={() => {
            setDialog(undefined);
          }}
        />
      ) : null}
      {dialog === 'report' && bike !== null ? (
        <ReportDialog
          hubId={run.responsible_hub_id}
          registration={bike.registration}
          onDone={done}
          onCancel={() => {
            setDialog(undefined);
          }}
        />
      ) : null}
      {dialog === 'clear' && open !== undefined ? (
        <ClearDialog
          report={open}
          onDone={done}
          onCancel={() => {
            setDialog(undefined);
          }}
          onReload={() => readiness.refetch()}
        />
      ) : null}
    </Panel>
  );
}
