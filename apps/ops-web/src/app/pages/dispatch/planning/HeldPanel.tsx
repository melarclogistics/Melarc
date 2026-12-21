import { OperationalCode } from '../../../../components/ui/code/OperationalCode';
import { Link } from '../../../../components/ui/link/Link';
import { Panel } from '../../../../components/ui/panel/Panel';
import { ReadState } from '../../../../components/ui/read-state/ReadState';
import { StatusBadge } from '../../../../components/ui/status-badge/StatusBadge';
import { useHeldParcels } from '../../../../platform/dispatch/use-confirmation-queries';
import {
  ARRANGEMENT_WHY,
  HELD_CATEGORY_MAP,
  ISSUE_WORDS,
  latestCallText,
  nextStepText,
  sentenceOf,
} from '../dispatch-presentation';
import { PLANNING_WORDS } from './planning-presentation';
import './planning-pages.css';

/**
 * The held work beside the pool (R9): **not in the pool, never selectable, and never hidden.** A held parcel is shown held, with the heading it is listed under, why and what comes next, as `listHeldParcels`
 * gives them (the holding area's own read: the pool excludes held and reserved parcels, so they are read apart). Working a hold is the held parcels' page; nothing here releases one or puts one on a run.
 */
export function HeldPanel({
  hubId,
  enabled,
}: {
  readonly hubId: string | undefined;
  readonly enabled: boolean;
}) {
  const held = useHeldParcels({ ...(hubId === undefined ? {} : { hubId }), enabled });
  return (
    <Panel
      title={PLANNING_WORDS.pool.held}
      headingLevel={3}
      action={<Link to="/held-parcels">Open the held parcels</Link>}
    >
      <p className="planning-note">{PLANNING_WORDS.pool.heldNote}</p>
      <ReadState
        query={held}
        operation="listHeldParcels"
        context="pool"
        permission="dispatch.read"
        capability="see held parcels"
        loadingLabel="Loading the held parcels…"
        isEmpty={(page) => page.items.length === 0}
        empty={<p className="planning-support">No parcel of your hubs is held now.</p>}
      >
        {(page) => (
          <>
            <ul className="planning-held" aria-label="Held parcels, not available to choose">
              {page.items.map((parcel) => (
                <li key={parcel.order_id} className="planning-held__row">
                  <span>
                    <OperationalCode>{parcel.order_code}</OperationalCode>
                    {` ${parcel.recipient_name} `}
                    <StatusBadge status={parcel.category} map={HELD_CATEGORY_MAP} />
                  </span>
                  <span className="planning-support">
                    {parcel.issue !== null
                      ? `Why: ${ISSUE_WORDS[parcel.issue] ?? sentenceOf(parcel.issue)}.`
                      : parcel.category === 'ARRANGEMENT'
                        ? `Why: ${ARRANGEMENT_WHY}.${parcel.last_reason === null ? '' : ` Latest call: ${latestCallText(parcel.last_reason)}.`}`
                        : parcel.last_reason === null
                          ? 'No reason is given.'
                          : `Why: ${sentenceOf(parcel.last_reason)}.`}
                    {` Next: ${nextStepText(parcel.next_step)}.`}
                    {parcel.committed_date === null
                      ? ''
                      : ` Promised for ${parcel.committed_date}.`}
                  </span>
                </li>
              ))}
            </ul>
            {page.next_page_token === null ? null : (
              <p className="planning-support">
                More held parcels are listed on the held parcels page.
              </p>
            )}
          </>
        )}
      </ReadState>
    </Panel>
  );
}
