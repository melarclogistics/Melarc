import type { TransactionHandle } from '../platform/auth/ports/unit-of-work.port.js';
import type { RunCustody } from '../platform/domain-ports/run-custody.port.js';
import { ApiException } from '../platform/http/api-exception.js';
import { ErrorCode } from '../platform/http/error-codes.js';

/**
 * **Custody only** (D-CL3, the Product Owner's decision of 5 December 2026; OB-S1-43, OB-S1-55). Once a custody handover of a run is accepted, the rider who handed it over
 * starts no new work at the run's stops: no arrival, no count (with the staging of its photos), no failure; and no rider does at a run the hub holds. The receiving party,
 * a rider or the hub, has custody rights alone: it holds the parcels, hands them in and closes the run, and the stops still to be worked are Ops's to skip
 * (`AC-SLICE-001-67`). Before an acceptance nothing changes (`AC-SLICE-001-68`): a handover that is only opened leaves the custody where it was.
 *
 * The acts ask the custody port who holds the run now (`RunCustody.holderOf`, `melarc.run_custody_holder`), on their own transaction and so through the rider's own
 * row-level security, which shows a rider the handovers it is a party to under the keys of these acts (migration 0179): a transfer out of a holder is always one it is
 * a party to. Anyone else is refused with `NOT_CUSTODY_HOLDER`, after the run is known to be in progress (a run that is over or not started is refused as before) and
 * before anything is judged of the stop itself. The holder is read without the run's lock, as these acts take the stop's alone: an acceptance that has committed when it
 * is read refuses the act, and one that commits after it follows the act, as one serial order would.
 *
 * The handshake of a stop already counted is not such an act: the first rider finishes it, whoever holds the run since.
 */
export async function requireCustodyHolder(
  custody: Pick<RunCustody, 'holderOf'>,
  handle: TransactionHandle,
  runId: string,
  riderId: string,
): Promise<void> {
  const holder = await custody.holderOf(handle, runId);
  if (holder?.toLowerCase() !== riderId.toLowerCase()) {
    throw ApiException.of(
      ErrorCode.NotCustodyHolder,
      'You no longer hold the parcels of this run: its stops are not yours to work',
    );
  }
}
