import { OperationalCode } from '../../../../components/ui/code/OperationalCode';
import { StatusBadge } from '../../../../components/ui/status-badge/StatusBadge';
import type { HeldParcelView } from '../../../../platform/dispatch/confirmation-shape';
import type { WorkListParams } from '../../../../platform/pickup-work/use-pickup-work-queries';
import { refusalText } from '../../../../platform/problem/capability-words';
import type { Problem } from '../../../../platform/problem/problem-copy';
import { useSignedInSession } from '../../../../platform/session/use-permissions';
import { WorkList } from '../../pickup-work/WorkList';
import { HELD_CATEGORY_MAP } from '../dispatch-presentation';
import '../dispatch-pages.css';
import { HeldCard, heldColumns, HeldPanel, useHeldWorkList } from './HeldParcelsPage';

const refusalWords = (problem: Problem): string =>
  refusalText(problem.forbidden, 'dispatch.read', { doing: 'see held parcels' });

const useEscalated = (params: WorkListParams) => useHeldWorkList(params, 'ESCALATED');

/**
 * Senior decisions (`/escalations`; SLICE-002, E2, R4): the parcels waiting for a senior decision, each with **the reason it is here** (the review that opened for it, or an officer's escalation) and since
 * when, never one reason said for all. A parcel that was confirmed but whose fee is still disputed is a different case, and says so: day 14 opens a review and settles nothing. The exits are the call's
 * and the extension's: a new call on a new avenue returns a parcel to work (it never lifts a refusal), the one extension is offered only where the row offers it, and **starting a return has no operation
 * yet**, so there is no button for it (the Return belongs to the returns slice).
 */
export function EscalationsPage() {
  const me = useSignedInSession();
  if (me === undefined) return null;
  const hubs = me.session.authorized_hubs;
  return (
    <WorkList<HeldParcelView>
      name="escalations"
      operation="listHeldParcels"
      title="Senior decisions"
      description="Parcels that wait for a senior decision at your hubs, with the reason each is here."
      viewsLabel="Views of the senior decisions"
      views={[
        {
          id: 'waiting',
          label: 'Waiting',
          open: undefined,
          none: 'No parcel waits for a senior decision.',
        },
      ]}
      noun={{ plural: 'parcels', one: 'parcel', other: 'parcels' }}
      tableLabel="Parcels waiting for a senior decision"
      note="There is no button here that starts a return yet. A new call does not lift a refusal, and an extension does not settle a dispute."
      refusal={refusalWords}
      useList={useEscalated}
      rowId={(item) => item.order_id}
      table={{
        columns: heldColumns(hubs),
        density: 'two-line',
        openLabel: (item) => `Open ${item.order_code}, ${item.recipient_name}`,
        card: (item) => <HeldCard item={item} />,
        cardTitle: (item) => <OperationalCode>{item.order_code}</OperationalCode>,
      }}
      panel={(item, tools) => ({
        code: item.order_code,
        status: <StatusBadge status={item.category} map={HELD_CATEGORY_MAP} />,
        fullPage: { to: `/pre-dispatch-confirmation/${item.order_id}` },
        body: <HeldPanel key={item.order_id} item={item} tools={tools} escalationView />,
      })}
    />
  );
}
