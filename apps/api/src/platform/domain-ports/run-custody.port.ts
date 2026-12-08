import type { TransactionHandle } from '../auth/ports/unit-of-work.port.js';

/**
 * The port through which the run (the `pickup` domain) learns what it must know of the custody of its parcels (the `fleet` domain) (S1.24; F-32; see
 * `run-access.port.ts`, whose rules this port keeps).
 *
 * - **Owner:** `fleet` implements it (`fleet/fleet-run-custody.adapter.ts`); `pickup` is the caller (the completion of a run). The composition root
 *   binds it (`domain-ports.module.ts`).
 * - **Inputs:** the caller's transaction handle and the identifier of a run.
 * - **Transactional requirement: the caller's own transaction.** It reads on the handle it is given, under the caller's security context, and so sees
 *   the custody records the caller's key may read (the table's policy lists them), including what the same transaction has written and not yet
 *   committed. It opens no transaction and writes nothing.
 * - **Timing:** the completion of a run asks it **after** it holds the run's lock. The acts that change a run's custody take the run's lock first, so
 *   while the completion holds it the answer cannot change under it.
 */
export interface RunCustody {
  /** Whether a custody handover of the run is pending: opened, and neither accepted nor failed. */
  hasPendingHandover(handle: TransactionHandle, runId: string): Promise<boolean>;

  /**
   * The rider who holds the custody of the run's parcels now (S1.31, the hub handover; `melarc.run_custody_holder`): the receiver of its latest completed handover, or its
   * assigned rider where none was completed. `null` where **the hub holds the custody** (the latest completed handover was to the hub) and where the caller's context shows
   * no such run: no rider holds it. Read through the caller's own row-level security, after the run's lock is held (the acts that move custody take it first).
   */
  holderOf(handle: TransactionHandle, runId: string): Promise<string | null>;

  /**
   * Who holds the parcels of each run named (D-CL4, contract 5.146.0), for the read of a run by staff: the rider who holds them (the receiver of the latest completed handover,
   * or the assigned rider where none was completed), or the hub (the latest completed handover was to the hub). Read through the caller's own row-level security on the
   * handle it is given; a run the caller's context shows no holder of is left out of the answer. The read names runs in progress only.
   */
  holdingsOf(
    handle: TransactionHandle,
    runIds: readonly string[],
  ): Promise<ReadonlyMap<string, RunCustodyHolding>>;

  /**
   * The runs whose parcels **the calling rider** holds by an accepted custody handover (OB-S1-87, contract 5.148.0): those of which it received the latest completed
   * handover, and so never a run it handed on, nor one a handover to it is still pending on. The runs it is assigned are not named here: it reads those by its assignment.
   * For the rider's list of its runs, which names them so that the database starts from them and not from a hub's runs. Read through the caller's own row-level security
   * (a rider reads the handovers it is a party to under `pickup.read`, migration 0180); a caller that is not a rider holds none.
   */
  heldByCaller(handle: TransactionHandle): Promise<readonly string[]>;
}

/** Who holds the parcels of a run in progress: a rider, by its identifier, or the hub (D-CL4). */
export type RunCustodyHolding =
  { readonly held_by: 'RIDER'; readonly rider_id: string } | { readonly held_by: 'HUB' };

/** The injection token of the port; bound once, by the composition root. */
export const RUN_CUSTODY = Symbol('RUN_CUSTODY');
