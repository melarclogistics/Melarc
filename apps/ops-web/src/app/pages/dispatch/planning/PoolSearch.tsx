import { useEffect, useState } from 'react';

import { Button } from '../../../../components/ui/button/Button';
import { OperationalCode } from '../../../../components/ui/code/OperationalCode';
import { Field } from '../../../../components/ui/field/Field';
import { Input } from '../../../../components/ui/input/Input';
import { problemOf } from '../../../../platform/problem/problem-copy';
import { useRecipientSearch } from '../../../../platform/dispatch/use-confirmation-queries';
import './planning-pages.css';

/**
 * The search of the pool by a recipient's name, an order's reference or an exact number (`lookupRecords`, the calls before departure): **the text is sent in the body and kept nowhere else**: not in the
 * address, not in a storage, not in the draft, and not in a key a screen could log. A result is **never chosen on the strength of being found**: it must also be in the pool (the pool is what the server judged
 * eligible, and a search finds parcels that are held, on a run or promised for another day), so the page looks for it through the pool's pages and says plainly when it is not there.
 *
 * It is not a form of its own: it sits inside the builder's form, so **Enter applies the search and never saves the run**.
 *
 * **The words of a result are the judge's** (`parseRecipientSearch`, `confirmation-shape.ts`), which masks a number typed into a name (B9-07): this draws no field the judge did not give it, and the end-to-end test of
 * the planning workspace (`PlanningWorkspace.test.tsx`) holds the label of the button and the line of the result to it.
 */
export function PoolSearch({
  hubId,
  inPool,
  poolDay,
  fullyRead,
  loadingMore,
  readMore,
  onChoose,
  locked,
}: {
  readonly hubId: string | undefined;
  /** Whether an order is among the parcels of the pool read so far. */
  readonly inPool: (orderId: string) => boolean;
  /** The day of the pool: a result promised for another day is told as that. */
  readonly poolDay: string;
  /** Every page of the pool has been read: a parcel not among them is not in it. */
  readonly fullyRead: boolean;
  readonly loadingMore: boolean;
  /** Reads the next page of the pool, to look for a result in it. */
  readonly readMore: () => void;
  readonly onChoose: (orderId: string) => void;
  readonly locked: boolean;
}) {
  const [typed, setTyped] = useState('');
  const [applied, setApplied] = useState('');
  const found = useRecipientSearch({ q: applied, ...(hubId === undefined ? {} : { hubId }) });
  const results = found.data?.results ?? [];
  const missing = results.some((result) => !inPool(result.id));

  // A result that is not among the pages read is looked for in the next one, until it is found or the pool is all read.
  useEffect(() => {
    if (missing && !fullyRead && !loadingMore) readMore();
  }, [missing, fullyRead, loadingMore, readMore]);

  function apply(): void {
    const text = typed.trim();
    setApplied(text.length >= 2 ? text : '');
  }

  return (
    <div className="planning-search" role="search" aria-label="Search the pool">
      <div className="planning-fields">
        <Field
          label="Search the pool"
          help="A name, an order’s reference or an exact number. At least two characters."
        >
          <Input
            type="search"
            name="pool-search"
            autoComplete="off"
            maxLength={64}
            value={typed}
            onChange={(event) => {
              setTyped(event.target.value);
            }}
            onKeyDown={(event) => {
              // The builder's form is around this field: Enter here applies the search, and never sends the form (which would save the run).
              if (event.key === 'Enter') {
                event.preventDefault();
                apply();
              }
            }}
          />
        </Field>
        <Button type="button" variant="secondary" onClick={apply}>
          Search
        </Button>
        {applied === '' ? null : (
          <Button
            type="button"
            variant="secondary"
            onClick={() => {
              setTyped('');
              setApplied('');
            }}
          >
            Clear the search
          </Button>
        )}
      </div>
      {applied === '' ? null : found.status === 'error' ? (
        <p role="alert">
          {problemOf(found.error, { operation: 'lookupRecords', context: 'pool-search' }).message}
        </p>
      ) : found.isPending ? (
        <p className="planning-support" role="status">
          Searching…
        </p>
      ) : results.length === 0 ? (
        <p className="planning-support" role="status">
          Nothing was found for that search.
        </p>
      ) : (
        <>
          <ul className="planning-search__results" aria-label="Search results">
            {results.map((result) => {
              const here = inPool(result.id);
              return (
                <li key={result.id} className="planning-search__result">
                  <span>
                    {result.code === null ? null : <OperationalCode>{result.code}</OperationalCode>}
                    {` ${result.title}`}
                    {result.phone_hint === null ? '' : `, ${result.phone_hint}`}
                  </span>
                  {here ? (
                    <Button
                      type="button"
                      variant="secondary"
                      disabled={locked}
                      aria-label={`Choose the visit of ${result.code ?? result.title}`}
                      onClick={() => {
                        onChoose(result.id);
                      }}
                    >
                      Choose its visit
                    </Button>
                  ) : fullyRead ? (
                    <span className="planning-support">
                      {result.service_date !== null && result.service_date !== poolDay
                        ? `Not in this day’s pool: it is promised for ${result.service_date}.`
                        : 'Not in this day’s pool: it may be held, on a run, or not ready.'}
                    </span>
                  ) : (
                    <span className="planning-support" role="status">
                      Looking for it in the pool…
                    </span>
                  )}
                </li>
              );
            })}
          </ul>
          {found.data.truncated ? (
            <p className="planning-support">
              More parcels share this number than are listed here. Search by an order’s reference to
              find a particular one.
            </p>
          ) : null}
        </>
      )}
    </div>
  );
}
