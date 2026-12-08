import { useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';

import { Button } from '../../../components/ui/button/Button';
import { Panel } from '../../../components/ui/panel/Panel';
import { ReadState } from '../../../components/ui/read-state/ReadState';
import { Skeleton } from '../../../components/ui/skeleton/Skeleton';
import { StatusBadge } from '../../../components/ui/status-badge/StatusBadge';
import { useApiClient } from '../../../platform/api/api-client';
import {
  acceptRunCustodyHandover,
  failRunCustodyHandover,
  initiateRunCustodyHandover,
  type HandoverRecord,
  type ManifestRecord,
} from '../../../platform/manifest/manifest-commands';
import type { ClosedByView, HandoverView } from '../../../platform/manifest/manifest-shape';
import { handoverKey, usePendingHandover } from '../../../platform/manifest/use-manifest-queries';
import { usePickupReasons } from '../../../platform/pickup/use-pickup-queries';
import { writeAnswer } from '../../../platform/query/write-answer';
import { useRiderName } from '../../../platform/rider/use-rider-queries';
import { useSignedInSession } from '../../../platform/session/use-permissions';
import { useStaffIdentity } from '../../../platform/staff/use-staff-queries';
import { formatInstant } from '../../../platform/time/format-time';
import { hubNameOf } from '../staff/staff-presentation';
import { NoteActDialog } from '../pickup/PickupActDialogs';
import { ActBlock } from './ActBlock';
import { CloseInHubsNameDialog } from './CloseInHubsNameDialog';
import { AcceptHandoverDialog, InitiateHandoverDialog } from './ManifestActDialogs';
import {
  HANDOVER_STATE_MAP,
  RUN_CLOSE_OUTCOME_WORDS,
  runCloseOf,
  type RunClose,
} from './manifest-presentation';
import { cannotText } from '../../../platform/problem/capability-words';
import '../pickup/pickup-pages.css';
import './manifests-pages.css';

/**
 * A rider by name, as the roster knows them (`getRider`, `dispatch.read`); a rider the session cannot read is told as a rider. The name is read once and kept for the page's life
 * (`useRiderName`), however many places name the rider.
 */
export function RiderName({
  id,
  fallback = 'A rider',
}: {
  readonly id: string;
  readonly fallback?: string;
}) {
  const rider = useRiderName(id);
  if (rider.status === 'success') return <>{rider.data}</>;
  return <>{rider.status === 'pending' ? 'Reading the rider…' : fallback}</>;
}

/** An officer by name, as the staff profiles know them (`getStaffIdentity`, `staff.read`); one the session cannot read is told as an officer. */
export function OfficerName({ id }: { readonly id: string }) {
  const me = useSignedInSession();
  const canRead = me?.holds('staff.read') === true;
  const officer = useStaffIdentity(id, canRead);
  if (officer.status === 'success') return <>{officer.data.identity.full_name}</>;
  return <>{canRead && officer.status === 'pending' ? 'Reading the officer…' : 'An officer'}</>;
}

/**
 * Who closed a run in the hub's name (contract 5.149.0; D-CL2), as the run's facts tell it: the officer, the reason in the catalogue's words where the session reads the catalogue and it
 * still offers the code, and what became of the parcels where that was recorded. Never the code itself.
 */
export function ClosedInHubsName({
  closedBy,
}: {
  readonly closedBy: Extract<ClosedByView, { readonly kind: 'OFFICER' }>;
}) {
  const me = useSignedInSession();
  const reasons = usePickupReasons('PICKUP_RUN_CLOSE', me?.holds('settings.reason.read') === true);
  const label = reasons.data?.find((reason) => reason.code === closedBy.reason_code)?.label;
  return (
    <>
      <OfficerName id={closedBy.staff_id} />
      {', in the hub’s name'}
      {label === undefined ? '' : `: ${label}`}
      {closedBy.outcome === undefined
        ? ''
        : `. ${RUN_CLOSE_OUTCOME_WORDS[closedBy.outcome].label}.`}
    </>
  );
}

type Act = 'initiate' | 'fail' | 'accept' | 'close';

export interface CustodySectionProps {
  readonly record: ManifestRecord;
  /** The act was done: the page says what it came to and reads the manifest again, because the API may have completed the run in the same act. */
  readonly onDone: (notice: string) => void;
  readonly onReload: () => unknown;
}

function Pending({ handover }: { readonly handover: HandoverView }) {
  const me = useSignedInSession();
  return (
    <div className="manifest-handover">
      <p>
        <StatusBadge status={handover.state} map={HANDOVER_STATE_MAP} />
      </p>
      <p>
        {'Custody is to go to '}
        {handover.to_hub_id !== undefined ? (
          <strong>{`the hub: ${hubNameOf(handover.to_hub_id, me?.session.authorized_hubs ?? [])}`}</strong>
        ) : (
          <strong>
            <RiderName id={handover.to_rider_id ?? ''} />
          </strong>
        )}
        {'. It is held now by '}
        <strong>
          <RiderName id={handover.from_rider_id} />
        </strong>
        {' and stays with them until it is accepted.'}
      </p>
      <p>{`Opened ${formatInstant(handover.initiated_at) ?? ''}.`.trim()}</p>
    </div>
  );
}

/** The office's close in the hub's name, offered where the run waits for it (D-CL2); a session without the key is told what it cannot do. */
function CloseBlock({
  close,
  holds,
  onOpen,
}: {
  readonly close: RunClose;
  readonly holds: boolean;
  readonly onOpen: () => void;
}) {
  return (
    <ActBlock
      title="Close the run in the hub’s name"
      permission="hub.handover.record"
      holds={holds}
      text={
        close === 'HUB_HANDOVER'
          ? 'Every stop is worked and the hub holds the parcels, so no rider can hand them over. Record the hub handover in the hub’s name: one intake for each collected pickup, with the counts you confirm.'
          : 'Every stop is worked and nothing was collected, but a custody handover took parcels, so the system did not complete the run. Record what became of them.'
      }
      control={
        <Button type="button" onClick={onOpen}>
          Close the run
        </Button>
      }
    />
  );
}

/**
 * The Ops side of a run's custody handover (surfaces/ops-portal.md section 7, `/manifests/{id}`; S1.25), **only while the run is in progress**:
 * open one (to another rider, or to the hub), see the one that waits, mark it failed with a note, and accept it as Ops where the destination is
 * the hub. Each is its own act with its own confirmation. **Opening a handover moves nothing**: custody stays with the rider who holds it until
 * the receiver accepts. A handover to a rider is the rider's to accept in the Rider app, and Ops is not offered it. The number an acceptance
 * records is a custody record of what was taken; it is never shown as the hub's count and never used as one.
 *
 * What is offered follows the record and the keys the session lists (`fleet.custody.read`, `.initiate`, `.accept`) and decides nothing: the
 * server checks the key, the hub, the run and the handover on every act.
 *
 * **A run no rider can close is closed here in the hub's name** (`hub.handover.record`; SLICE-001 Stage 5, 1c, D-CL2): once every stop is worked and no handover waits, a run
 * whose parcels the hub holds and that collected something is handed over by the office, and a run that collected nothing while a custody handover took parcels, which the system
 * no longer completes, is closed with what became of them (`runCloseOf`, `CloseInHubsNameDialog`).
 */
export function CustodySection({ record, onDone, onReload }: CustodySectionProps) {
  const client = useApiClient();
  const me = useSignedInSession();
  const { manifest, etag } = record;
  const canRead = me?.holds('fleet.custody.read') === true;
  const pending = usePendingHandover(manifest.id, canRead);
  const queryClient = useQueryClient();
  const [open, setOpen] = useState<Act | undefined>(undefined);
  if (me === undefined) return null;

  function close(): void {
    setOpen(undefined);
  }
  /**
   * The act was done. What it answered is the run's pending handover now: the one it opened (with the version of its answer), or none, for a handover that has ended (failed or completed). It is written
   * into the read of the pending handover, which is two requests (the list, then the handover) and was made again after every act (the review of f6cf02b); an answer that is not one of those is
   * read again. The run is read again by the page, because the same act may have completed it and the answer does not say so.
   */
  function done(text: string, pendingNow?: HandoverRecord | null): void {
    setOpen(undefined);
    if (pendingNow === undefined) {
      void pending.refetch();
    } else {
      void writeAnswer<HandoverRecord | null>(queryClient, handoverKey(manifest.id), pendingNow);
    }
    onDone(text);
  }
  function reload(): unknown {
    setOpen(undefined);
    void pending.refetch();
    return onReload();
  }

  const holdsInitiate = me.holds('fleet.custody.initiate');
  const runClose = runCloseOf(manifest);
  const closeBlock =
    runClose === undefined ? null : (
      <CloseBlock
        close={runClose}
        holds={me.holds('hub.handover.record')}
        onOpen={() => {
          setOpen('close');
        }}
      />
    );

  return (
    <Panel title="Custody of the parcels" headingLevel={2} region>
      {!canRead ? (
        <p className="pickup-act__text">{cannotText('fleet.custody.read')}</p>
      ) : (
        <ReadState<HandoverRecord | null>
          query={pending}
          isEmpty={() => false}
          empty={null}
          loadingLabel="Loading the custody handover…"
          skeleton={<Skeleton lines={3} />}
          permission="fleet.custody.read"
          operation="listRunCustodyHandovers"
        >
          {(handover) =>
            handover === null && manifest.custody?.held_by === 'HUB' ? (
              // A run the hub holds (D-CL4): a handover is opened only from a rider who holds the parcels, so none is offered here; once every stop is worked, the office closes it (D-CL2).
              <>
                <p className="pickup-act__text">
                  The hub holds the parcels of this run. A custody handover is opened only from a
                  rider who holds them, so none is offered here.
                </p>
                {closeBlock}
              </>
            ) : handover === null ? (
              <>
                {closeBlock}
                <ActBlock
                  title="No handover is waiting"
                  permission="fleet.custody.initiate"
                  holds={holdsInitiate}
                  text="Custody of the parcels is with the rider who holds it. If that rider cannot go on, with parcels aboard, open a handover to another rider or to the hub."
                  control={
                    <Button
                      type="button"
                      variant="secondary"
                      onClick={() => {
                        setOpen('initiate');
                      }}
                    >
                      Open a custody handover
                    </Button>
                  }
                />
              </>
            ) : (
              <>
                <Pending handover={handover.handover} />
                <ActBlock
                  title="Mark the handover as failed"
                  permission="fleet.custody.initiate"
                  holds={holdsInitiate}
                  text="Use this when the receiver did not take custody. Custody stays with the rider who holds it and the run stays in progress; another handover can then be opened."
                  control={
                    <Button
                      type="button"
                      variant="secondary"
                      onClick={() => {
                        setOpen('fail');
                      }}
                    >
                      Mark the handover as failed
                    </Button>
                  }
                />
                {handover.handover.to_hub_id === undefined ? (
                  <div className="pickup-act">
                    <h3>Accept the handover</h3>
                    <p className="pickup-act__text">
                      A handover to a rider is accepted by that rider, in the Rider app. Ops does
                      not accept it.
                    </p>
                  </div>
                ) : (
                  <ActBlock
                    title="Accept the handover for the hub"
                    permission="fleet.custody.accept"
                    holds={me.holds('fleet.custody.accept')}
                    text="Use this when the parcels have reached the hub. You record how many were taken; that is a record of custody, not the hub’s count."
                    control={
                      <Button
                        type="button"
                        onClick={() => {
                          setOpen('accept');
                        }}
                      >
                        Accept the handover
                      </Button>
                    }
                  />
                )}
                <NoteActDialog<HandoverView>
                  open={open === 'fail'}
                  title="Mark this handover as failed?"
                  consequence={
                    <p>
                      The receiver did not take custody. Custody stays with the rider who holds it,
                      and the run stays in progress. Your note is kept with the handover.
                    </p>
                  }
                  confirmLabel="Mark the handover as failed"
                  noteLabel="Why it did not happen"
                  noteHelp="One line, kept with the handover. Leave out phone numbers and email addresses."
                  operation="failRunCustodyHandover"
                  notePointer="/note"
                  version={handover.etag}
                  retryable
                  send={(note, version, key) =>
                    failRunCustodyHandover(client, manifest.id, version, note, key)
                  }
                  onDone={(ended) => {
                    done(
                      'The handover is marked as failed. Custody is where it was.',
                      ended.state === 'PENDING' ? undefined : null,
                    );
                  }}
                  onCancel={close}
                  onReload={reload}
                />
                <AcceptHandoverDialog<HandoverView>
                  open={open === 'accept'}
                  version={handover.etag}
                  send={(count, version, key) =>
                    acceptRunCustodyHandover(client, manifest.id, version, count, key)
                  }
                  onDone={(accepted) => {
                    done(
                      `Custody is handed over to the hub. You recorded ${String(
                        accepted.parcel_count_taken ?? 0,
                      )} parcels taken: a record of custody, not the hub’s count.`,
                      accepted.state === 'PENDING' ? undefined : null,
                    );
                  }}
                  onCancel={close}
                  onReload={reload}
                />
              </>
            )
          }
        </ReadState>
      )}
      <InitiateHandoverDialog<HandoverRecord>
        open={open === 'initiate'}
        hubId={manifest.responsible_hub_id}
        hubName={hubNameOf(manifest.responsible_hub_id, me.session.authorized_hubs)}
        version={etag}
        send={(destination, note, version) =>
          initiateRunCustodyHandover(client, manifest.id, version, destination, note)
        }
        onDone={(opened) => {
          done(
            'A custody handover is opened. Custody stays where it is until it is accepted.',
            opened.handover.state === 'PENDING' ? opened : undefined,
          );
        }}
        onCancel={close}
        onReload={reload}
      />
      <CloseInHubsNameDialog
        open={open === 'close'}
        close={runClose}
        record={record}
        onDone={(notice) => {
          // The run is closed, and no handover waits on it: the page reads the run again, completed.
          done(notice, null);
        }}
        onCancel={close}
        onReload={reload}
      />
    </Panel>
  );
}
