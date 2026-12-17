import type { AuditWriter } from '../auth/ports/audit-writer.port.js';
import type { TransactionHandle } from '../auth/ports/unit-of-work.port.js';

/**
 * What `melarc.reconcile_recipient_confirmation` answered a writer of a recipient's facts or of the payer with (SLICE-002, task B4; migration 0200):
 * whether the confirmation was reset, and whether the order returned to await its recipient or was cleared for dispatch.
 */
export interface ReconciliationRow {
  readonly confirmation_reset: boolean;
  readonly order_returned: boolean;
  readonly order_cleared: boolean;
}

/** What called the reconciliation, as the version it writes records it. */
export type ReconciliationCause =
  'RECIPIENT_CORRECTION' | 'TERMS_CHANGE' | 'PAYER_CORRECTION' | 'COMMITMENT_REVISION';

/**
 * The events of what a writer's reconciliation did to the recipient's call (audit.md section 5.3), written in the writer's transaction beside its own:
 * a confirmed call returned to the checkpoint (`dispatch.confirmation.reset`, with whether a cleared order returned to await its recipient) and an
 * order cleared by a gate that opened after its call (`delivery.dispatch.cleared`). Nothing where nothing moved; no number and no place is kept.
 */
export async function auditReconciliation(
  audit: AuditWriter,
  handle: TransactionHandle,
  order: { readonly id: string; readonly hubId: string },
  cause: ReconciliationCause,
  done: ReconciliationRow,
): Promise<void> {
  if (done.confirmation_reset) {
    await audit.write(handle, {
      code: 'dispatch.confirmation.reset',
      enhanced: false,
      outcome: 'SUCCEEDED',
      object: { type: 'Order', id: order.id },
      responsibleHubId: order.hubId,
      previousState: 'CONFIRMED',
      resultingState: 'AWAITING_ATTEMPT',
      detail: { cause, order_returned: done.order_returned },
    });
  }
  if (done.order_cleared) {
    await audit.write(handle, {
      code: 'delivery.dispatch.cleared',
      enhanced: false,
      outcome: 'SUCCEEDED',
      object: { type: 'Order', id: order.id },
      responsibleHubId: order.hubId,
      previousState: 'AWAITING_RECIPIENT_CONFIRMATION',
      resultingState: 'READY_FOR_DISPATCH',
      detail: { cause },
    });
  }
}
