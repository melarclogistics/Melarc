import { CardFacts } from '../../../../components/ui/card-facts/CardFacts';
import { OperationalCode } from '../../../../components/ui/code/OperationalCode';
import {
  CellLines,
  DataTable,
  NoWrap,
  RowTitle,
  type DataColumn,
  type DataTableHandle,
} from '../../../../components/ui/data-table/DataTable';
import { Icon } from '../../../../components/ui/icon/Icon';
import type { PoolOrderView } from '../../../../platform/dispatch/planning-shape';
import { CALL_STATE_MAP } from '../../orders/orders-presentation';
import {
  HANDLING_WORDS,
  parcelsText,
  PLANNING_WORDS,
  priorityText,
  SIZE_WORDS,
  whereText,
} from './planning-presentation';
import './planning-pages.css';

/**
 * A visit as the pool shows it: **the parcels of one recipient at one place, by the server's key** (`visit_key`), in the order the pool gave their first. A number alone makes none and this groups by nothing
 * else: the page never works a visit out from a name, an address or a number. It is chosen whole.
 */
export interface VisitRow {
  readonly key: string;
  /** How many parcels the visit has in the whole day's pool, which may be more than the pages read so far hold. */
  readonly size: number;
  readonly orders: readonly PoolOrderView[];
  /** What changed in this visit since the officer chose it (B9-05), one sentence for each way, when it is a visit that was chosen and has changed: the row says it where it is drawn. */
  readonly changed?: readonly string[];
}

/** The visits of the pool as it was read, in the order the pool gave their first; `changed` names the visits chosen that have changed, by key, with what is said of each. */
export function visitRowsOf(
  items: readonly PoolOrderView[],
  changed?: ReadonlyMap<string, readonly string[]>,
): readonly VisitRow[] {
  const groups = new Map<string, PoolOrderView[]>();
  for (const item of items) {
    const group = groups.get(item.visit_key);
    if (group === undefined) groups.set(item.visit_key, [item]);
    else group.push(item);
  }
  return [...groups].map(([key, orders]) => {
    const sentences = changed?.get(key);
    return {
      key,
      size: orders[0]?.visit_size ?? orders.length,
      orders,
      ...(sentences === undefined ? {} : { changed: sentences }),
    };
  });
}

/** What a visit chosen says of its change where the pool draws it: the way it changed, in the words of the load, and no control (the way forward is the load's). */
function ChangedLine({
  sentences,
  prefix,
}: {
  readonly sentences: readonly string[];
  readonly prefix?: string;
}) {
  return (
    <span className="planning-changed planning-changed--row">
      <Icon name="warning" size="sm" />
      {prefix === undefined ? null : <span>{prefix}</span>}
      {sentences.map((sentence) => (
        <span key={sentence}>{sentence}</span>
      ))}
    </span>
  );
}

/** The facts of a visit, made once so that the row and the card cannot tell different things. */
function factsOf(row: VisitRow) {
  const first = row.orders[0];
  const strongest = row.orders.reduce((best, order) =>
    order.priority.level < best.priority.level ? order : best,
  );
  const calls = [...new Set(row.orders.map((order) => order.confirmation_state))];
  const sizes = [...new Set(row.orders.map((order) => SIZE_WORDS[order.card.size_class]))];
  const handling = [
    ...new Set(
      row.orders.flatMap((order) => order.card.handling_flags.map((flag) => HANDLING_WORDS[flag])),
    ),
  ];
  const suggested = row.orders
    .map((order) => order.suggested_position)
    .filter((place): place is number => place !== undefined);
  return {
    name: first?.card.recipient_name ?? '',
    where: first === undefined ? { first: '', second: '' } : whereText(first),
    parcels: row.orders,
    partial: row.orders.length < row.size,
    priority: priorityText(strongest.priority),
    call:
      calls.length === 1 && calls[0] !== undefined
        ? CALL_STATE_MAP[calls[0]].label
        : 'Some called, some not',
    size: [...sizes, ...handling].join(', '),
    suggested:
      suggested.length === 0 ? undefined : `Suggested place ${String(Math.min(...suggested))}`,
    changed: row.changed,
  };
}

/** The references of a visit, each parcel by its own code: a visit is chosen whole and never loses one of them. */
function References({ row }: { readonly row: VisitRow }) {
  return (
    <span>
      {row.orders.map((order, index) => (
        <span key={order.order_id}>
          {index === 0 ? null : ' '}
          <NoWrap>
            <OperationalCode>{order.card.order_code}</OperationalCode>
          </NoWrap>
        </span>
      ))}
    </span>
  );
}

const COLUMNS: readonly DataColumn<VisitRow>[] = [
  {
    id: 'visit',
    header: 'Visit',
    rowHeader: true,
    cell: (row) => {
      const facts = factsOf(row);
      const title = (
        <RowTitle
          title={facts.name}
          name={`${parcelsText(row.size)}${facts.partial ? `, ${String(row.orders.length)} read so far` : ''}`}
        />
      );
      return facts.changed === undefined ? (
        title
      ) : (
        <span className="planning-visit-cell">
          {title}
          <ChangedLine sentences={facts.changed} prefix={PLANNING_WORDS.changed.row} />
        </span>
      );
    },
  },
  { id: 'references', header: 'References', cell: (row) => <References row={row} /> },
  {
    id: 'where',
    header: 'Where',
    cell: (row) => {
      const facts = factsOf(row);
      return <CellLines first={facts.where.first} second={facts.where.second} />;
    },
  },
  {
    id: 'priority',
    header: 'Priority',
    cell: (row) => {
      const facts = factsOf(row);
      return <CellLines first={facts.priority} second={facts.suggested ?? ''} />;
    },
  },
  { id: 'call', header: 'Call', cell: (row) => factsOf(row).call },
  { id: 'size', header: 'Size', cell: (row) => factsOf(row).size },
];

function VisitCard({ row }: { readonly row: VisitRow }) {
  const facts = factsOf(row);
  return (
    <CardFacts
      lead={facts.name}
      facts={[
        { label: 'Parcels', value: <References row={row} /> },
        {
          label: 'Where',
          value: <CellLines first={facts.where.first} second={facts.where.second} />,
        },
        ...(facts.changed === undefined
          ? []
          : [{ label: 'Changed', value: <ChangedLine sentences={facts.changed} /> }]),
        { label: 'Priority', value: facts.priority },
        ...(facts.suggested === undefined ? [] : [{ label: 'Suggested', value: facts.suggested }]),
        { label: 'Call', value: facts.call },
        { label: 'Size', value: facts.size },
      ]}
    />
  );
}

export interface VisitTableProps {
  readonly rows: readonly VisitRow[];
  /** The visits chosen, by key: the page holds them, across pages and filters. */
  readonly chosen: readonly string[];
  readonly onChoose: (keys: readonly string[]) => void;
  readonly status: 'ready' | 'loading' | 'error';
  readonly error?: { readonly message: string; readonly onRetry?: () => void };
  readonly emptyState: React.ReactNode;
  readonly footer?: React.ReactNode;
  readonly tableRef?: React.Ref<DataTableHandle>;
  /** Whether the choice may not be changed now (a save is on its way). */
  readonly locked?: boolean;
  /** Whether the visits can be chosen at all: an officer who may not build a run reads the pool and has no box to tick. */
  readonly selectable?: boolean;
}

/** The pool's visits as rows of a table, or as cards in a room under 40rem: **a box on each visit chooses it whole**; a parcel is never chosen alone. */
export function VisitTable({
  rows,
  chosen,
  onChoose,
  status,
  error,
  emptyState,
  footer,
  tableRef,
  locked = false,
  selectable = true,
}: VisitTableProps) {
  return (
    <DataTable<VisitRow>
      {...(tableRef === undefined ? {} : { ref: tableRef })}
      label="Visits in the ready pool"
      columns={COLUMNS}
      rows={rows}
      rowId={(row) => row.key}
      density="two-line"
      {...(selectable
        ? {
            selection: {
              selectedIds: chosen,
              onChange: onChoose,
              selectLabel: (row: VisitRow) => `Choose the visit of ${factsOf(row).name}`,
              isSelectable: () => !locked,
            },
          }
        : {})}
      card={(row) => <VisitCard row={row} />}
      cardTitle={(row) => <OperationalCode>{row.orders[0]?.card.order_code ?? ''}</OperationalCode>}
      cardHeadingLevel={3}
      status={status}
      loadingLabel="Loading the ready pool"
      {...(error === undefined ? {} : { error })}
      emptyState={emptyState}
      {...(footer === undefined ? {} : { footer })}
    />
  );
}
