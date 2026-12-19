import { useEffect, useRef } from 'react';

import { Button } from '../../../../components/ui/button/Button';
import { Link } from '../../../../components/ui/link/Link';
import { BuilderRunList, type BuilderRunItem } from '../../../../components/ui/templates/Builder';
import { isComplete, type Draft } from './planning-drafts';
import { parcelsText } from './planning-presentation';
import './planning-pages.css';

/** What the server said of one parcel of the list it refused: its rule in the officer's words, and the run that holds it where the answer named one. */
export interface ParcelMark {
  readonly text: string;
  readonly runId: string | null;
}

type Act = 'earlier' | 'later' | 'out';

/** Where the focus is to go once a press has been drawn: the control pressed moves with its visit, is switched off at the end of the list, or goes with the visit taken out. */
type Refocus =
  | { readonly kind: 'move'; readonly visit: string; readonly act: 'earlier' | 'later' }
  | { readonly kind: 'out'; readonly at: number };

/**
 * The visits chosen for a run, in the order its stops will take, **each whole and each parcel by its own reference**. A visit moves, or is taken out, as a whole; **a refusal is drawn on the parcel it names**
 * and the parcel and its visit stay (the rest of the choice is kept), and a parcel that is no longer in the pool is flagged and never dropped without a word. These are the officer's choice, **proposed and not
 * saved**: nothing here is reserved until the run is saved.
 */
export function LoadList({
  draft,
  marks,
  staleOf,
  progressOf,
  locked,
  onMove,
  onDrop,
}: {
  readonly draft: Draft;
  readonly marks: ReadonlyMap<string, ParcelMark>;
  /** Why a parcel chosen is no longer to be trusted (taken by another run, gone from the pool), in the page's words. */
  readonly staleOf: (orderId: string) => string | undefined;
  /** What is said of a visit whose parcels have not all been read, or `undefined` when it is whole. */
  readonly progressOf: (visitKey: string) => string | undefined;
  readonly locked: boolean;
  readonly onMove: (visitKey: string, by: -1 | 1) => void;
  readonly onDrop: (visitKey: string) => void;
}) {
  const list = useRef<HTMLOListElement>(null);
  const empty = useRef<HTMLParagraphElement>(null);
  const refocus = useRef<Refocus | undefined>(undefined);
  // A press on a control of the load moves the control with its visit, switches it off at the end of the list or takes it away with the visit: the focus goes to a control of the same visit that still
  // works, or to the neighbour that took its place, or to the line that says nothing is chosen, and never to the top of the page.
  useEffect(() => {
    const wanted = refocus.current;
    if (wanted === undefined) return;
    refocus.current = undefined;
    const controls = Array.from(list.current?.querySelectorAll<HTMLElement>('[data-act]') ?? []);
    const find = (visit: string, act: Act) =>
      controls.find(
        (control) =>
          control.dataset.visit === visit &&
          control.dataset.act === act &&
          !control.hasAttribute('disabled'),
      );
    if (wanted.kind === 'move') {
      const other = wanted.act === 'earlier' ? 'later' : 'earlier';
      (find(wanted.visit, wanted.act) ?? find(wanted.visit, other))?.focus();
      return;
    }
    const next = draft.visits[wanted.at] ?? draft.visits[wanted.at - 1];
    (next === undefined ? empty.current : find(next.key, 'out'))?.focus();
  }, [draft.visits]);

  if (draft.visits.length === 0) {
    return (
      <p className="planning-support" ref={empty} tabIndex={-1}>
        Nothing is chosen yet. Choose a visit in the pool: its parcels come with it.
      </p>
    );
  }
  return (
    <ol
      ref={list}
      className="planning-visits"
      aria-label="The visits chosen, in the order of the stops"
    >
      {draft.visits.map((visit, index) => {
        const name = visit.parcels[0]?.recipient_name ?? 'this recipient';
        const items: BuilderRunItem[] = visit.parcels.map((parcel) => {
          const mark = marks.get(parcel.order_id);
          const stale = staleOf(parcel.order_id);
          return {
            id: parcel.order_id,
            code: parcel.order_code,
            title: parcel.recipient_name,
            detail: `${parcel.address}, ${parcel.zone_name}`,
            ...(mark === undefined ? {} : { refusal: mark.text }),
            ...(stale === undefined ? {} : { stale }),
          };
        });
        const held = visit.parcels.filter((parcel) => marks.get(parcel.order_id)?.runId);
        const progress = isComplete(visit) ? undefined : progressOf(visit.key);
        return (
          <li key={visit.key} className="planning-visit">
            <div className="planning-visit__head">
              <h3>{`${String(index + 1)}. ${name}`}</h3>
              <div className="planning-visit__actions">
                <Button
                  type="button"
                  variant="secondary"
                  disabled={locked || index === 0}
                  aria-label={`Move the visit of ${name} earlier`}
                  data-visit={visit.key}
                  data-act="earlier"
                  onClick={() => {
                    refocus.current = { kind: 'move', visit: visit.key, act: 'earlier' };
                    onMove(visit.key, -1);
                  }}
                >
                  Earlier
                </Button>
                <Button
                  type="button"
                  variant="secondary"
                  disabled={locked || index === draft.visits.length - 1}
                  aria-label={`Move the visit of ${name} later`}
                  data-visit={visit.key}
                  data-act="later"
                  onClick={() => {
                    refocus.current = { kind: 'move', visit: visit.key, act: 'later' };
                    onMove(visit.key, 1);
                  }}
                >
                  Later
                </Button>
                <Button
                  type="button"
                  variant="secondary"
                  disabled={locked}
                  aria-label={`Take the visit of ${name} out of the run`}
                  data-visit={visit.key}
                  data-act="out"
                  onClick={() => {
                    refocus.current = { kind: 'out', at: index };
                    onDrop(visit.key);
                  }}
                >
                  Take out
                </Button>
              </div>
            </div>
            <p className="planning-support">
              {`${parcelsText(visit.parcels.length)}${isComplete(visit) ? '' : ` of ${String(visit.size)}`}, ${[
                ...new Set(visit.parcels.map((parcel) => parcel.zone_name)),
              ].join(', ')}`}
            </p>
            {progress === undefined ? null : (
              <p className="planning-support" role="status">
                {progress}
              </p>
            )}
            <BuilderRunList
              label={`Parcels of the visit of ${name}`}
              items={items}
              emptyText="This visit has no parcel."
            />
            {held.map((parcel) => (
              <p key={parcel.order_id} className="planning-support">
                <Link to={`/delivery-runs/${marks.get(parcel.order_id)?.runId ?? ''}`}>
                  {`Open the run that holds ${parcel.order_code}`}
                </Link>
              </p>
            ))}
          </li>
        );
      })}
    </ol>
  );
}
