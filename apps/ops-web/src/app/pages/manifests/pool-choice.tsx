import type { UseQueryResult } from '@tanstack/react-query';
import { useState } from 'react';

import { Alert } from '../../../components/ui/alert/Alert';
import { Button } from '../../../components/ui/button/Button';
import { CardFacts } from '../../../components/ui/card-facts/CardFacts';
import {
  CellLines,
  NoWrap,
  RowTitle,
  type DataColumn,
} from '../../../components/ui/data-table/DataTable';
import { EmptyStateV2 } from '../../../components/ui/empty-state/EmptyStateV2';
import { Field } from '../../../components/ui/field/Field';
import { Input } from '../../../components/ui/input/Input';
import { ReadState } from '../../../components/ui/read-state/ReadState';
import { Select } from '../../../components/ui/select/Select';
import type { Violation } from '../../../platform/api/api-response';
import type {
  AttributedReason,
  PickupRequestPageView,
  PickupRequestView,
} from '../../../platform/pickup/pickup-shape';
import { refusalText } from '../../../platform/problem/capability-words';
import { problemOf } from '../../../platform/problem/problem-copy';
import { packagesText, serviceDateText } from '../pickup/pickup-presentation';
import { hubNameOf } from '../staff/staff-presentation';
import { creationRuleWords } from './manifest-presentation';
import './manifests-pages.css';

/**
 * What the builder of a pickup run (`/manifests/new`) and the draft that gains requests (`/manifests/{id}`, R14) share: the pool of confirmed requests no pickup run holds, the choice made from
 * it across its pages, the reason each carried-over request is given, and the places the server named when it refused a list. **Both decide nothing**: the pool is the server's list, a request chosen
 * is only a request asked for, and every refusal comes back at the place of the request it names.
 */

/** What the builder keeps of a request once it is chosen: enough to name it in the review, and the day it was promised. */
export interface Chosen {
  readonly id: string;
  readonly code: string;
  readonly sender: string;
  readonly address: string;
  readonly promised: string;
}

/** The reason a carried-over request is given, as the officer wrote it. */
export interface CarryoverEntry {
  readonly reasonCode: string;
  readonly note: string;
}

export const NOT_RECORDED = 'Not recorded';
/** What the pool says under the day of a request that was promised for an earlier day than the run's. */
export const CARRIED_OVER = 'Carried over: promised for an earlier day';

export function hasControlCharacter(text: string): boolean {
  for (let index = 0; index < text.length; index += 1) {
    const unit = text.charCodeAt(index);
    if (unit < 0x20 || unit === 0x7f) return true;
  }
  return false;
}

export const chosenOf = (request: PickupRequestView): Chosen => ({
  id: request.id,
  code: request.code,
  sender: request.sender_name ?? NOT_RECORDED,
  address: request.resolved_pickup_location?.address ?? NOT_RECORDED,
  promised: request.scheduled_service_date,
});

type HubNames = readonly { readonly id: string; readonly display_name: string }[];

/**
 * The pool's columns: **none is marked lesser** (nothing stands beside the pool that shows what a request holds, since the run lists only what was chosen, so the pool is where an officer reads the
 * promised day, the address and the count to choose by; this list marks nothing, and its table has nothing to take away). The columns wrap what is long; where the pool's own box is under 40rem
 * it is the cards, with every fact. A page that knows the day of the run (a draft) also says the requests promised for a later day than it, which the run cannot take (`later`).
 */
export const poolColumns = (
  isCarriedOver: (promised: string) => boolean,
  hubs: HubNames,
  later?: { readonly is: (promised: string) => boolean; readonly words: string },
): readonly DataColumn<PickupRequestView>[] => [
  {
    id: 'request',
    header: 'Request / sender',
    rowHeader: true,
    cell: (row) => <RowTitle code={row.code} name={row.sender_name ?? NOT_RECORDED} />,
  },
  {
    id: 'promised',
    header: 'Promised for',
    cell: (row) => {
      const promised = <NoWrap>{serviceDateText(row.scheduled_service_date)}</NoWrap>;
      if (isCarriedOver(row.scheduled_service_date)) {
        return <CellLines first={promised} second={CARRIED_OVER} />;
      }
      return later?.is(row.scheduled_service_date) === true ? (
        <CellLines first={promised} second={later.words} />
      ) : (
        promised
      );
    },
  },
  {
    id: 'where',
    header: 'Pickup address / hub',
    cell: (row) => (
      <CellLines
        first={row.resolved_pickup_location?.address ?? NOT_RECORDED}
        second={hubNameOf(row.responsible_hub_id, hubs)}
      />
    ),
  },
  {
    id: 'packages',
    header: 'Packages',
    cell: (row) => <NoWrap>{packagesText(row)}</NoWrap>,
  },
];

/**
 * A request of the pool as a card, for a pool too narrow for the columns: the sender, and every fact of the row, each a label and its value (`CardFacts`). The table draws the card's one control
 * (the box that chooses it), so the card holds none.
 */
export function PoolCard({
  request,
  carriedOver,
  hubs,
  laterWords,
}: {
  readonly request: PickupRequestView;
  readonly carriedOver: boolean;
  readonly hubs: HubNames;
  /** The words under the day of a request promised for a later day than the run's, for the page that says it; none for a request that is not. */
  readonly laterWords?: string | undefined;
}) {
  const promised = serviceDateText(request.scheduled_service_date);
  return (
    <CardFacts
      lead={request.sender_name ?? NOT_RECORDED}
      facts={[
        {
          label: 'Promised for',
          value: carriedOver ? (
            <CellLines first={promised} second={CARRIED_OVER} />
          ) : laterWords === undefined ? (
            promised
          ) : (
            <CellLines first={promised} second={laterWords} />
          ),
        },
        {
          label: 'Pickup address / hub',
          value: (
            <CellLines
              first={request.resolved_pickup_location?.address ?? NOT_RECORDED}
              second={hubNameOf(request.responsible_hub_id, hubs)}
            />
          ),
        },
        { label: 'Packages', value: packagesText(request) },
      ]}
    />
  );
}

/** What stands in the place of the pool's rows: loading, a failure in the page's words with the way to try again, or the rows. */
export interface PoolView {
  readonly loading: boolean;
  readonly rows: readonly PickupRequestView[];
  readonly failure: { readonly message: string; readonly onRetry?: () => void } | undefined;
}

export function poolViewOf(pool: UseQueryResult<PickupRequestPageView>): PoolView {
  const loading = pool.status === 'pending' || (pool.isFetching && pool.status === 'success');
  const problem =
    pool.status === 'error'
      ? problemOf(pool.error, { operation: 'listPickupRequests', context: 'pool' })
      : undefined;
  const failure =
    problem === undefined || problem.kind === 'session-ended' || problem.kind === 'stale'
      ? undefined
      : {
          message:
            problem.kind === 'forbidden'
              ? refusalText(problem.forbidden, 'pickup.read', { of: 'pickup requests' })
              : problem.reference === undefined
                ? problem.message
                : `${problem.message} Reference: ${problem.reference}`,
          ...(problem.kind === 'unavailable' || problem.kind === 'rate-limited'
            ? {
                onRetry: () => {
                  void pool.refetch();
                },
              }
            : {}),
        };
  return { loading, rows: pool.isSuccess && !loading ? pool.data.items : [], failure };
}

/** A page of the pool that has no requests now, with the way back to the first: earlier pages may still have some. */
export function NoRequestsOnThisPage({
  page,
  onFirstPage,
}: {
  readonly page: number;
  readonly onFirstPage: () => void;
}) {
  return (
    <EmptyStateV2
      variant="filtered-empty"
      title="No requests on this page"
      headingLevel={3}
      announce
      action={
        <Button type="button" variant="secondary" onClick={onFirstPage}>
          Back to first page
        </Button>
      }
    >
      {`Page ${String(page)} has no requests now. Earlier pages may still have some.`}
    </EmptyStateV2>
  );
}

/** The places the server named in a refusal, as the officer reads them: by the request or the day, and never by a position. */
export interface Marks {
  readonly requests: ReadonlyMap<string, string>;
  readonly carryover: ReadonlyMap<string, string>;
  readonly date: string | undefined;
  /** What the server refused of the list as a whole, naming no request (the most a pickup run holds), in the officer's words. */
  readonly list: readonly string[];
}

/** The note of a carried-over request that the ledger would not keep: the field says what to change, and the words of the note are never repeated. */
const NOTE_NOT_ACCEPTED =
  'The note was not accepted. Keep it to one line, and leave out email addresses and telephone numbers.';

/**
 * Each place a refusal names, by the request it is about: `/pickup_request_ids/n` and `/carryover/n` (and, of an entry, `/carryover/n/pickup_request_id` and `/carryover/n/note`) are read by the
 * position in what was sent, never from a position the page still holds; `/service_date` is the day; `/pickup_request_ids` alone is the list as a whole. The first refusal of a place is told.
 */
export function marksOf(
  violations: readonly Violation[],
  sentIds: readonly string[],
  sentCarryover: readonly string[],
): Marks {
  const requests = new Map<string, string>();
  const carryover = new Map<string, string>();
  const list: string[] = [];
  let date: string | undefined;
  for (const violation of violations) {
    const place = /^\/(pickup_request_ids|carryover)\/(\d+)(?:\/(pickup_request_id|note))?$/.exec(
      violation.pointer,
    );
    if (violation.pointer === '/service_date') date = creationRuleWords(violation.rule);
    else if (violation.pointer === '/pickup_request_ids') {
      const words = creationRuleWords(violation.rule);
      if (!list.includes(words)) list.push(words);
    } else if (place?.[1] === 'pickup_request_ids' && place[3] === undefined) {
      const id = sentIds[Number(place[2])];
      if (id !== undefined && !requests.has(id))
        requests.set(id, creationRuleWords(violation.rule));
    } else if (place?.[1] === 'carryover') {
      const id = sentCarryover[Number(place[2])];
      if (id !== undefined && !carryover.has(id)) {
        carryover.set(
          id,
          place[3] === 'note' ? NOTE_NOT_ACCEPTED : creationRuleWords(violation.rule),
        );
      }
    }
  }
  return { requests, carryover, date, list };
}

/**
 * What is wrong with the reasons of the carried-over requests before anything is sent: only what the server would certainly refuse (no reason, a note the reason asks for and lacks, a note that is
 * not one line). The server judges again; a reason it will not take comes back at the request it names.
 */
export function carryoverProblems(
  overdue: readonly Chosen[],
  carryover: ReadonlyMap<string, CarryoverEntry>,
  reasons: readonly AttributedReason[] | undefined,
): ReadonlyMap<string, string> {
  const found = new Map<string, string>();
  for (const request of overdue) {
    const entry = carryover.get(request.id);
    const reason = reasons?.find((candidate) => candidate.code === entry?.reasonCode);
    if (reason === undefined) found.set(request.id, 'Choose why this request is carried over.');
    else if (reason.requiresNote && (entry?.note.trim() ?? '') === '') {
      found.set(request.id, 'This reason needs a note.');
    } else if (hasControlCharacter(entry?.note ?? '')) {
      found.set(request.id, 'The note must be one line.');
    }
  }
  return found;
}

/** The entries a request body carries for the overdue requests, in the order they are chosen: the reason, and the note where one was written. */
export function carryoverBody(
  overdue: readonly Chosen[],
  carryover: ReadonlyMap<string, CarryoverEntry>,
): { pickup_request_id: string; reason_code: string; note?: string }[] {
  return overdue.map((request) => {
    const entry = carryover.get(request.id);
    const note = entry?.note.trim() ?? '';
    return {
      pickup_request_id: request.id,
      reason_code: entry?.reasonCode ?? '',
      ...(note === '' ? {} : { note }),
    };
  });
}

/**
 * The requests chosen from the pool, kept across its pages, with the reason each carried-over request is given. **A request of another hub than the pool's is never chosen** (a stale answer, a
 * foreign row), and no more than `limit` are: the choice is ticked from the table (`choose`), taken out one by one (`remove`) or cleared. `onChange` is told after each change of the choice or of an
 * entry, so that a page puts away the refusal that was about what was there.
 */
export interface PoolChoice {
  readonly chosen: ReadonlyMap<string, Chosen>;
  readonly carryover: ReadonlyMap<string, CarryoverEntry>;
  /** What is wrong with the entry of an overdue request, found when the entries were last checked, by request. */
  readonly entryErrors: ReadonlyMap<string, string>;
  /** Whether as many requests are chosen as the choice allows. */
  readonly full: boolean;
  /** The ids ticked in the table, from every page of it; a request is read from `items`, the page now shown, when it is new. */
  readonly choose: (ids: readonly string[], items: readonly PickupRequestView[]) => void;
  readonly remove: (id: string) => void;
  readonly setEntry: (id: string, patch: Partial<CarryoverEntry>) => void;
  /** Judges the entries of the overdue requests, keeps what is wrong with each, and says whether every one is right. */
  readonly checkEntries: (
    overdue: readonly Chosen[],
    reasons: readonly AttributedReason[] | undefined,
  ) => boolean;
  readonly clear: () => void;
}

export function usePoolChoice(options: {
  /** The hub the requests must belong to: a run is for one hub. */
  readonly hubId: string | undefined;
  /** The most requests that can be chosen. */
  readonly limit: number;
  readonly onChange: () => void;
}): PoolChoice {
  const { hubId, limit, onChange } = options;
  const [chosen, setChosen] = useState<ReadonlyMap<string, Chosen>>(new Map());
  const [carryover, setCarryover] = useState<ReadonlyMap<string, CarryoverEntry>>(new Map());
  const [entryErrors, setEntryErrors] = useState<ReadonlyMap<string, string>>(new Map());

  return {
    chosen,
    carryover,
    entryErrors,
    full: chosen.size >= limit,
    /**
     * The rows ticked in the pool, as the table reports them (every id of the choice, from every page): what is new is read from the page now shown, and what is gone is taken out. A
     * ticked row can always be cleared; a row can be ticked while there is room, and only the pool's own rows can be.
     */
    choose(ids, items) {
      const wanted = new Set(ids);
      setChosen((current) => {
        const next = new Map<string, Chosen>();
        for (const [id, entry] of current) if (wanted.has(id)) next.set(id, entry);
        for (const id of ids) {
          if (next.has(id) || current.has(id)) continue;
          const request = items.find((candidate) => candidate.id === id);
          // A request of another hub is never chosen: the pool is the hub's, so this holds off a row that is not (a stale answer, a foreign one).
          if (request !== undefined && request.responsible_hub_id === hubId && next.size < limit) {
            next.set(id, chosenOf(request));
          }
        }
        return next;
      });
      setCarryover((current) => {
        const next = new Map(current);
        for (const id of current.keys()) if (!wanted.has(id)) next.delete(id);
        return next;
      });
      onChange();
    },
    remove(id) {
      setChosen((current) => {
        const next = new Map(current);
        next.delete(id);
        return next;
      });
      setCarryover((current) => {
        const next = new Map(current);
        next.delete(id);
        return next;
      });
      setEntryErrors((current) => {
        const next = new Map(current);
        next.delete(id);
        return next;
      });
      onChange();
    },
    setEntry(id, patch) {
      setCarryover((current) => {
        const next = new Map(current);
        next.set(id, { reasonCode: '', note: '', ...current.get(id), ...patch });
        return next;
      });
      setEntryErrors((current) => {
        const next = new Map(current);
        next.delete(id);
        return next;
      });
      onChange();
    },
    checkEntries(overdue, reasons) {
      const found = carryoverProblems(overdue, carryover, reasons);
      setEntryErrors(found);
      return found.size === 0;
    },
    clear() {
      setChosen(new Map());
      setCarryover(new Map());
      setEntryErrors(new Map());
    },
  };
}

/**
 * The reason each carried-over request is given (`PICKUP_CARRYOVER`, read from the catalogue and never written here): one entry for each request promised for an earlier day than the run's, with
 * its reason and, where the reason asks for one, its note. The catalogue may be empty, which is said in the page's words (`noReasons`). Where an entry is wrong, the page says how (`errors`).
 */
export function CarryoverReasons({
  overdue,
  carryover,
  errors,
  reasons,
  locked,
  onEntry,
  headingId,
  noReasons,
}: {
  readonly overdue: readonly Chosen[];
  readonly carryover: ReadonlyMap<string, CarryoverEntry>;
  readonly errors: ReadonlyMap<string, string>;
  readonly reasons: UseQueryResult<AttributedReason[]>;
  readonly locked: boolean;
  readonly onEntry: (id: string, patch: Partial<CarryoverEntry>) => void;
  /** Names the section; unique in the page. */
  readonly headingId: string;
  readonly noReasons: string;
}) {
  return (
    <section className="manifest-carryover" aria-labelledby={headingId}>
      <h3 id={headingId}>Carried over from an earlier day</h3>
      <p className="manifest-note">
        These pickups were promised for an earlier day than the run’s. Each is carried over for a
        reason you give for that pickup, and it keeps the day it was promised, so it stays late
        against that promise.
      </p>
      <ReadState
        query={reasons}
        operation="listReasonDefinitions"
        context="carryover"
        permission="settings.reason.read"
        loadingLabel="Loading the carry-over reasons…"
        isEmpty={(list) => list.length === 0}
        empty={
          <Alert variant="danger">
            <p>{noReasons}</p>
          </Alert>
        }
      >
        {(list) => (
          <>
            {overdue.map((request) => {
              const entry = carryover.get(request.id);
              const reason = list.find((candidate) => candidate.code === entry?.reasonCode);
              const error = errors.get(request.id);
              return (
                <div key={request.id} className="manifest-carryover__entry">
                  <h4>{request.code}</h4>
                  <p className="manifest-support">
                    {`${request.sender}. Promised for ${serviceDateText(request.promised)}.`}
                  </p>
                  {error === undefined ? null : (
                    <p className="manifest-carryover__error">{error}</p>
                  )}
                  <Field label="Why it is carried over" required>
                    <Select
                      name={`carryover-reason-${request.id}`}
                      value={reason === undefined ? '' : reason.code}
                      disabled={locked}
                      onChange={(event) => {
                        onEntry(request.id, { reasonCode: event.target.value });
                      }}
                    >
                      <option value="">Choose a reason</option>
                      {list.map((candidate) => (
                        <option key={candidate.code} value={candidate.code}>
                          {candidate.label}
                        </option>
                      ))}
                    </Select>
                  </Field>
                  <Field
                    label="Note"
                    required={reason?.requiresNote === true}
                    help="One line, kept with the stop. Leave out phone numbers and email addresses."
                  >
                    <Input
                      name={`carryover-note-${request.id}`}
                      value={entry?.note ?? ''}
                      autoComplete="off"
                      readOnly={locked}
                      onChange={(event) => {
                        onEntry(request.id, { note: event.target.value });
                      }}
                    />
                  </Field>
                </div>
              );
            })}
          </>
        )}
      </ReadState>
    </section>
  );
}
