import { useEffect, useRef } from 'react';
import type { UseQueryResult } from '@tanstack/react-query';

import { Button } from '../../../../components/ui/button/Button';
import { Link } from '../../../../components/ui/link/Link';
import { StatusBadge } from '../../../../components/ui/status-badge/StatusBadge';
import { ViewTabs } from '../../../../components/ui/view-tabs/ViewTabs';
import { OperationalCode } from '../../../../components/ui/code/OperationalCode';
import type { RunListPageView } from '../../../../platform/dispatch/planning-shape';
import { problemOf } from '../../../../platform/problem/problem-copy';
import { parcelCount, type Draft } from './planning-drafts';
import { RUN_STATE_MAP } from '../run/run-presentation';
import { parcelsText, riderText } from './planning-presentation';
import './planning-pages.css';

/**
 * The strip of the day's runs above the pool and the load (Round 6 §6.1): the runs the officer is **building** (each with its own choice, filters and place, kept while another is open) and the runs
 * **already saved** for the hub and the day, each a link to its own page (rider or none, parcels, where it stands). Switching a draft loses nothing of another; a saved run is opened, never edited here.
 */
export function RunStrip({
  drafts,
  activeId,
  runs,
  locked,
  letGo,
  onSwitch,
  onNew,
  onDiscard,
}: {
  readonly drafts: readonly Draft[];
  readonly activeId: string;
  readonly runs: UseQueryResult<RunListPageView>;
  readonly locked: boolean;
  /** How many runs the officer has let go of (the page counts them): each one is a moment to see where the focus is. */
  readonly letGo: number;
  readonly onSwitch: (id: string) => void;
  readonly onNew: () => void;
  readonly onDiscard: (id: string) => void;
}) {
  const active = drafts.find((draft) => draft.id === activeId);
  const strip = useRef<HTMLElement>(null);
  // The question about a run was asked by a button that goes with the run when the run left in view is empty: the dialog has no control to go back to, and the focus is on nothing. It goes to the run in view.
  useEffect(() => {
    if (letGo === 0) return;
    const focused = document.activeElement;
    if (focused !== null && focused !== document.body) return;
    strip.current?.querySelector<HTMLElement>('[role="tab"][aria-selected="true"]')?.focus();
  }, [letGo]);
  return (
    <section ref={strip} className="planning-strip" aria-label="The day’s runs">
      <div className="planning-strip__row">
        <ViewTabs
          label="Runs being built"
          value={activeId}
          onValueChange={(id) => {
            if (!locked) onSwitch(id);
          }}
          tabs={drafts.map((draft) => ({
            id: draft.id,
            label: draft.label,
            count: parcelCount(draft),
            disabled: locked && draft.id !== activeId,
          }))}
        />
        <Button type="button" variant="secondary" disabled={locked} onClick={onNew}>
          Start another run
        </Button>
        {active === undefined || active.visits.length === 0 ? null : (
          <Button
            type="button"
            variant="secondary"
            disabled={locked}
            onClick={() => {
              onDiscard(active.id);
            }}
          >
            {`Discard ${active.label}`}
          </Button>
        )}
      </div>
      {runs.status === 'error' ? (
        <p className="planning-support" role="status">
          {problemOf(runs.error, { operation: 'listDeliveryRuns', context: 'strip' }).message}
        </p>
      ) : runs.data === undefined || runs.data.items.length === 0 ? (
        <p className="planning-support">
          {runs.data === undefined
            ? 'Reading the runs already saved for this day…'
            : 'No run is saved for this day yet.'}
        </p>
      ) : (
        <>
          <p className="planning-support">Runs already saved for this day:</p>
          <ul className="planning-runs" aria-label="Runs already saved for this day">
            {runs.data.items.map((run) => (
              <li key={run.id}>
                <Link to={`/delivery-runs/${run.id}`}>
                  <OperationalCode>{run.code}</OperationalCode>
                </Link>
                <StatusBadge status={run.state} map={RUN_STATE_MAP} />
                <span className="planning-support">
                  {`${riderText(run)}, ${run.parcel_count === null ? 'parcels not stated' : parcelsText(run.parcel_count)}`}
                </span>
              </li>
            ))}
          </ul>
          {runs.data.next_page_token === null ? null : (
            <p className="planning-support">
              More runs are saved for this day: open the delivery runs to see them all.
            </p>
          )}
        </>
      )}
    </section>
  );
}
