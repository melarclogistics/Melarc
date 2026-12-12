import {
  foreignKey,
  pgTable,
  type PgTableExtraConfigValue,
  timestamp,
  uuid,
} from 'drizzle-orm/pg-core';

import { riderIdentity } from '../staff/rider-identity.schema.js';
import { collectionParcelPhotoStaged } from './collection-parcel-photo-staged.schema.js';
import { pickupStop } from './pickup-stop.schema.js';

/**
 * A staged parcel photo that the rider took back before the count was made (the Product Owner's decision D-CL22 of 6 December 2026, OB-S1-126; pickup-collection.md section 5.5): one row for
 * each photo the rider released with `releaseParcelPhotos`, the record of **who released it and when**. A rider with five parcels who staged six photos, because one parcel was photographed
 * twice, puts it right by releasing the sixth, and the count is made by the five that remain.
 *
 * - **Append-only, and a photo is released once**: a row is never changed or removed, for every writer, and the staged photo is its key, so a release sent again, under the same key or another,
 *   is the same set (a duplicate key is a no-op for the operation, and refused for a direct writer). **Nothing is taken back from a release**: it is never undone.
 * - **Nothing else changes**: the staged row and the evidence record are as they were, so the released photo stays evidence of the stop that no count attached (AC-SLICE-001-106). What changes
 *   is what the count reads: **the photos it counts and attaches are the staged photos that are not released** (`collection_parcel_photo_staged` with no row here), and no writer can attach a
 *   released photo (`melarc.collection_parcel_photo_guard`, migration 0198).
 * - **What may be released, held by the guard (migration 0198) for every writer**: a photo that is staged, for a stop the rider has arrived at on a run in progress that is assigned to it, with
 *   no collection record and no exception that let it through without photos. The stop's row lock orders a release and the count, as it orders a batch and the count: one of them commits first and
 *   the other finds the stop as it then is, so the count that commits first is final.
 * - **Scope**: the stop's hub, by a composite key; the rider reads and writes only what it released, and no other principal reads it.
 */
export const collectionParcelPhotoRelease = pgTable(
  'collection_parcel_photo_release',
  {
    /** The staged photo that was released: its own key, so that a photo is released once. */
    evidenceId: uuid('evidence_id').primaryKey(),
    /** The stop the photo is of, set by the guard from the staged photo. */
    pickupStopId: uuid('pickup_stop_id').notNull(),
    /** The stop's hub, set by the guard from the stop and carried by a composite key. */
    responsibleHubId: uuid('responsible_hub_id').notNull(),
    /** The rider who released the photo: set by the guard from the staged photo (the rider who captured and staged it), and tied to the session by the policy. */
    releasedByRider: uuid('released_by_rider').notNull(),
    /** The database's own moment (the guard). */
    releasedAt: timestamp('released_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (table): PgTableExtraConfigValue[] => [
    foreignKey({
      name: 'collection_parcel_photo_release_staged_fkey',
      columns: [table.evidenceId],
      foreignColumns: [collectionParcelPhotoStaged.evidenceId],
    }).onDelete('restrict'),
    foreignKey({
      name: 'collection_parcel_photo_release_stop_fkey',
      columns: [table.pickupStopId, table.responsibleHubId],
      foreignColumns: [pickupStop.id, pickupStop.responsibleHubId],
    }).onDelete('restrict'),
    foreignKey({
      name: 'collection_parcel_photo_release_rider_fkey',
      columns: [table.releasedByRider],
      foreignColumns: [riderIdentity.id],
    }).onDelete('restrict'),
  ],
);
