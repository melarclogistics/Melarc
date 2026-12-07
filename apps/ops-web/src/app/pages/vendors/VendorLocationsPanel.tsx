import { useRef, useState } from 'react';

import { Alert } from '../../../components/ui/alert/Alert';
import { Button } from '../../../components/ui/button/Button';
import { CardFacts } from '../../../components/ui/card-facts/CardFacts';
import { DataTable, type DataColumn } from '../../../components/ui/data-table/DataTable';
import { Field } from '../../../components/ui/field/Field';
import { Input } from '../../../components/ui/input/Input';
import { Panel } from '../../../components/ui/panel/Panel';
import { ReadState } from '../../../components/ui/read-state/ReadState';
import { Skeleton } from '../../../components/ui/skeleton/Skeleton';
import { useApiClient } from '../../../platform/api/api-client';
import { cannotText } from '../../../platform/problem/capability-words';
import { copyFor, type Problem } from '../../../platform/problem/problem-copy';
import { useVendorPickupLocations } from '../../../platform/pickup/use-pickup-queries';
import type { VendorPickupLocationView } from '../../../platform/pickup/pickup-shape';
import { useSignedInSession } from '../../../platform/session/use-permissions';
import {
  createVendorLocation,
  deactivateVendorLocation,
  setDefaultVendorLocation,
  updateVendorLocation,
  type LocationFields,
} from '../../../platform/vendor/vendor-location-api';
import type { VendorOrganizationStatus } from '../../../platform/vendor/vendor-shape';
import { ActDialog } from '../manifests/ManifestActDialogs';

type Act =
  | { readonly kind: 'add' }
  | { readonly kind: 'edit'; readonly location: VendorPickupLocationView }
  | { readonly kind: 'default'; readonly location: VendorPickupLocationView }
  | { readonly kind: 'retire'; readonly location: VendorPickupLocationView };

type FieldKey = 'label' | 'address' | 'landmark';
type FieldErrors = Partial<Record<FieldKey, string>>;

const POINTERS: Readonly<Record<string, FieldKey>> = {
  '/label': 'label',
  '/location/address': 'address',
  '/location/landmark': 'landmark',
};

const LINE = 200;
const LABEL_LINE = 120;
const ADDRESS_LINE = 300;

/** Where a location stands, in words: the default, in use, or retired and kept. */
const standingOf = (location: VendorPickupLocationView): string =>
  !location.active ? 'Retired' : location.is_default ? 'Default' : 'In use';

/**
 * The form of a location: its name, its address and what people find it by. It is the form of a new one and of a change, which differ in their act and their words and not in their fields; **no field is
 * a default or a standing**, because moving the default and retiring a location are acts of their own, each with its own confirmation.
 */
function LocationDialog({
  operation,
  title,
  consequence,
  confirmLabel,
  initial,
  send,
  onDone,
  onCancel,
  onReload,
}: {
  readonly operation: 'createVendorPickupLocation' | 'updateVendorPickupLocation';
  readonly title: string;
  readonly consequence: string;
  readonly confirmLabel: string;
  readonly initial: LocationFields;
  readonly send: (fields: LocationFields, key: string) => Promise<VendorPickupLocationView>;
  readonly onDone: (saved: VendorPickupLocationView) => void;
  readonly onCancel: () => void;
  readonly onReload: () => unknown;
}) {
  const [fields, setFields] = useState<LocationFields>(initial);
  const [errors, setErrors] = useState<FieldErrors>({});
  const wordsFor = (context: FieldKey): string =>
    copyFor({ operation, context, code: 'VALIDATION_FAILED' }) ?? '';
  const change = (patch: Partial<LocationFields>, field: FieldKey): void => {
    setFields((current) => ({ ...current, ...patch }));
    setErrors((current) => ({ ...current, [field]: undefined }));
  };
  return (
    <ActDialog<LocationFields, VendorPickupLocationView>
      open
      title={title}
      consequence={<p>{consequence}</p>}
      confirmLabel={confirmLabel}
      operation={operation}
      // The creation takes a key and may be sent again after a lost answer; a change is on the version read, and a look at the list is what an unknown outcome offers.
      retryable={operation === 'createVendorPickupLocation'}
      build={() => {
        const found: FieldErrors = {};
        if (fields.label.trim() === '') found.label = wordsFor('label');
        if (fields.address.trim() === '') found.address = wordsFor('address');
        setErrors(found);
        return Object.keys(found).length > 0
          ? undefined
          : {
              label: fields.label.trim(),
              address: fields.address.trim(),
              landmark: fields.landmark.trim(),
            };
      }}
      send={send}
      onDone={onDone}
      onCancel={onCancel}
      onReload={onReload}
      onRefused={(problem: Problem) => {
        const found: FieldErrors = {};
        for (const violation of problem.violations ?? []) {
          const field = POINTERS[violation.pointer];
          if (field !== undefined && found[field] === undefined) found[field] = wordsFor(field);
        }
        if (Object.keys(found).length > 0) setErrors(found);
      }}
    >
      <Field
        label="Name"
        required
        help="What your team calls this place, for example Main shop."
        {...(errors.label === undefined ? {} : { error: errors.label })}
      >
        <Input
          name="label"
          autoComplete="off"
          maxLength={LABEL_LINE}
          value={fields.label}
          onChange={(event) => {
            change({ label: event.target.value }, 'label');
          }}
        />
      </Field>
      <Field
        label="Address"
        required
        help="Where the parcels are collected from."
        {...(errors.address === undefined ? {} : { error: errors.address })}
      >
        <Input
          name="address"
          autoComplete="off"
          maxLength={ADDRESS_LINE}
          value={fields.address}
          onChange={(event) => {
            change({ address: event.target.value }, 'address');
          }}
        />
      </Field>
      <Field
        label="Landmark"
        help="Optional. What people find it by."
        {...(errors.landmark === undefined ? {} : { error: errors.landmark })}
      >
        <Input
          name="landmark"
          autoComplete="off"
          maxLength={LINE}
          value={fields.landmark}
          onChange={(event) => {
            change({ landmark: event.target.value }, 'landmark');
          }}
        />
      </Field>
    </ActDialog>
  );
}

/**
 * Why no location is added, by where the vendor stands, or nothing for an approved vendor, the only one the server adds a location for (`STATE_CONFLICT` otherwise): an application still waiting is
 * approved in time, a suspension is lifted, and a rejection and a termination are final (state-machines.md §24). The sentences of the last three were written on 7 December 2026 at the Product Owner's
 * request, for the standings the sentence of a waiting application did not fit.
 */
function noNewLocationSentence(standing: VendorOrganizationStatus): string | undefined {
  switch (standing) {
    case 'ACTIVE':
      return undefined;
    case 'CREATED_BY_OPS':
    case 'PENDING_SENIOR_OPS_REVIEW':
      return 'A location can be saved once the vendor’s application is approved.';
    case 'SUSPENDED':
      return 'A location can be added once the suspension is lifted.';
    case 'REJECTED':
      return 'No location can be added for a rejected vendor.';
    case 'TERMINATED':
      return 'No location can be added for a terminated vendor.';
  }
}

/**
 * A vendor's saved pickup locations, on the vendor's record (surfaces/ops-portal.md section 7, `/admin/vendors/{id}`; SLICE-008, Milestone B): every location, in use or retired, the default
 * first, and the four acts on them, each for the session that holds the key and none by a role. **The list is the server's**: it is read again after every act and whenever the officer asks, never
 * kept in the browser, and what an act is sent on is the version of the location as it was read. A location is added for an approved vendor alone, and for any other the panel says why, in the words
 * of where it stands; the default moves in one act and a retired location is kept; **a booking already made is never changed by anything here**, and the words say so.
 */
export function VendorLocationsPanel({
  organizationId,
  standing,
}: {
  readonly organizationId: string;
  /** Where the vendor stands: a location is added only while it is approved (`STATE_CONFLICT` otherwise). */
  readonly standing: VendorOrganizationStatus;
}) {
  const approved = standing === 'ACTIVE';
  const notAdded = noNewLocationSentence(standing);
  const client = useApiClient();
  const me = useSignedInSession();
  const holds = me?.holds('vendor.pickup_location.manage') === true;
  const query = useVendorPickupLocations(organizationId, holds);
  const [act, setAct] = useState<Act | undefined>(undefined);
  const [notice, setNotice] = useState<string | undefined>(undefined);
  const noticeBox = useRef<HTMLDivElement>(null);

  const finish = (message: string): void => {
    setAct(undefined);
    setNotice(message);
    void query.refetch();
    // The notice is where the dialog's focus returns to: a keyboard user lands on what changed.
    queueMicrotask(() => noticeBox.current?.focus());
  };
  const reload = (): Promise<unknown> => {
    setAct(undefined);
    return query.refetch();
  };

  if (!holds) {
    return (
      <Panel title="Saved pickup locations" headingLevel={2}>
        <p>{cannotText('vendor.pickup_location.manage', 'manage a vendor’s saved locations')}</p>
      </Panel>
    );
  }

  return (
    <Panel
      title="Saved pickup locations"
      headingLevel={2}
      {...(approved
        ? {
            action: (
              <Button
                type="button"
                variant="secondary"
                onClick={() => {
                  setNotice(undefined);
                  setAct({ kind: 'add' });
                }}
              >
                Add a location
              </Button>
            ),
          }
        : {})}
    >
      {notice === undefined ? null : (
        <div ref={noticeBox} tabIndex={-1}>
          <Alert variant="success">
            <p>{notice}</p>
          </Alert>
        </div>
      )}
      {notAdded === undefined ? null : <p>{notAdded}</p>}
      <ReadState<VendorPickupLocationView[]>
        query={query}
        isEmpty={(locations) => locations.length === 0}
        empty={
          <p>
            {approved
              ? 'This vendor has no saved location yet. The first one you add becomes its default.'
              : 'This vendor has no saved location.'}
          </p>
        }
        loadingLabel="Loading the saved locations…"
        skeleton={<Skeleton lines={3} />}
        permission="vendor.pickup_location.manage"
        capability="manage a vendor’s saved locations"
        operation="listVendorPickupLocations"
      >
        {(locations) => (
          <LocationList
            locations={locations}
            onEdit={(location) => {
              setNotice(undefined);
              setAct({ kind: 'edit', location });
            }}
            onDefault={(location) => {
              setNotice(undefined);
              setAct({ kind: 'default', location });
            }}
            onRetire={(location) => {
              setNotice(undefined);
              setAct({ kind: 'retire', location });
            }}
          />
        )}
      </ReadState>

      {act?.kind === 'add' ? (
        <LocationDialog
          operation="createVendorPickupLocation"
          title="Add a saved location?"
          consequence="A vendor’s first location becomes its default. A later one does not: choose the default as a separate act. No booking is changed."
          confirmLabel="Save the location"
          initial={{ label: '', address: '', landmark: '' }}
          send={(fields, key) => createVendorLocation(client, organizationId, fields, key)}
          onDone={(saved) => {
            finish(`${saved.label} is saved${saved.is_default ? ' and is the default' : ''}.`);
          }}
          onCancel={() => {
            setAct(undefined);
          }}
          onReload={reload}
        />
      ) : null}
      {act?.kind === 'edit' ? (
        <LocationDialog
          operation="updateVendorPickupLocation"
          title={`Change ${act.location.label}?`}
          consequence="Only the name and the address change. A booking already made keeps the place it was made for."
          confirmLabel="Save the change"
          initial={{
            label: act.location.label,
            address: act.location.location.address,
            landmark: act.location.location.landmark ?? '',
          }}
          send={(fields) =>
            updateVendorLocation(
              client,
              organizationId,
              act.location.id,
              act.location.version,
              fields,
            )
          }
          onDone={(saved) => {
            finish(`${saved.label} is changed.`);
          }}
          onCancel={() => {
            setAct(undefined);
          }}
          onReload={reload}
        />
      ) : null}
      {act?.kind === 'default' ? (
        <ActDialog<object, VendorPickupLocationView>
          open
          title={`Make ${act.location.label} the default?`}
          consequence={
            <p>
              Bookings from now on use this location unless another is chosen, and the one that was
              the default stops being it. A booking already made is not changed.
            </p>
          }
          confirmLabel="Make default"
          operation="setDefaultVendorPickupLocation"
          retryable={false}
          build={() => ({})}
          send={() =>
            setDefaultVendorLocation(client, organizationId, act.location.id, act.location.version)
          }
          onDone={(saved) => {
            finish(`${saved.label} is now the default.`);
          }}
          onCancel={() => {
            setAct(undefined);
          }}
          onReload={reload}
        />
      ) : null}
      {act?.kind === 'retire' ? (
        <ActDialog<object, VendorPickupLocationView>
          open
          title={`Retire ${act.location.label}?`}
          consequence={
            <p>
              A retired location is kept and can no longer be chosen for a booking. A booking
              already made is not changed.
            </p>
          }
          confirmLabel="Retire"
          confirmVariant="danger"
          operation="deactivateVendorPickupLocation"
          retryable={false}
          build={() => ({})}
          send={() =>
            deactivateVendorLocation(client, organizationId, act.location.id, act.location.version)
          }
          onDone={(saved) => {
            finish(`${saved.label} is retired.`);
          }}
          onCancel={() => {
            setAct(undefined);
          }}
          onReload={reload}
        />
      ) : null}
    </Panel>
  );
}

/** The locations as a table, and as cards in a room too narrow for it: the same facts and the same acts, drawn once from one list. */
function LocationList({
  locations,
  onEdit,
  onDefault,
  onRetire,
}: {
  readonly locations: readonly VendorPickupLocationView[];
  readonly onEdit: (location: VendorPickupLocationView) => void;
  readonly onDefault: (location: VendorPickupLocationView) => void;
  readonly onRetire: (location: VendorPickupLocationView) => void;
}) {
  const othersInUse = (location: VendorPickupLocationView): boolean =>
    locations.some((other) => other.id !== location.id && other.active);

  const acts = (location: VendorPickupLocationView) => (
    <span className="vendor-location-acts">
      <Button
        type="button"
        variant="secondary"
        aria-label={`Change ${location.label}`}
        onClick={() => {
          onEdit(location);
        }}
      >
        Change
      </Button>
      {location.active && !location.is_default ? (
        <Button
          type="button"
          variant="secondary"
          aria-label={`Make ${location.label} the default`}
          onClick={() => {
            onDefault(location);
          }}
        >
          Make default
        </Button>
      ) : null}
      {location.active && !(location.is_default && othersInUse(location)) ? (
        <Button
          type="button"
          variant="secondary"
          aria-label={`Retire ${location.label}`}
          onClick={() => {
            onRetire(location);
          }}
        >
          Retire
        </Button>
      ) : null}
    </span>
  );

  const where = (location: VendorPickupLocationView): string =>
    location.location.landmark === undefined
      ? location.location.address
      : `${location.location.address} (${location.location.landmark})`;

  const columns: DataColumn<VendorPickupLocationView>[] = [
    {
      id: 'location',
      header: 'Location',
      rowHeader: true,
      cell: (row) => (
        <span>
          <strong>{row.label}</strong>
          <br />
          {where(row)}
        </span>
      ),
    },
    {
      id: 'standing',
      header: 'Standing',
      cell: (row) => (
        <span>
          {standingOf(row)}
          {row.active && row.is_default && othersInUse(row) ? (
            <>
              <br />
              <span className="vendor-location-note">Choose another default to retire it.</span>
            </>
          ) : null}
        </span>
      ),
    },
    { id: 'acts', header: 'Acts', cell: acts },
  ];

  return (
    <DataTable<VendorPickupLocationView>
      label="Saved pickup locations"
      columns={columns}
      rows={locations}
      rowId={(row) => row.id}
      card={(row) => (
        <>
          <CardFacts
            head={standingOf(row)}
            lead={where(row)}
            facts={[{ label: 'Name', value: row.label }]}
          />
          {acts(row)}
        </>
      )}
      cardHeadingLevel={3}
    />
  );
}
