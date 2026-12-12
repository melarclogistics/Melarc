CREATE TABLE "collection_parcel_photo_release" (
	"evidence_id" uuid PRIMARY KEY NOT NULL,
	"pickup_stop_id" uuid NOT NULL,
	"responsible_hub_id" uuid NOT NULL,
	"released_by_rider" uuid NOT NULL,
	"released_at" timestamp with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "collection_parcel_photo_release" ADD CONSTRAINT "collection_parcel_photo_release_staged_fkey" FOREIGN KEY ("evidence_id") REFERENCES "public"."collection_parcel_photo_staged"("evidence_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "collection_parcel_photo_release" ADD CONSTRAINT "collection_parcel_photo_release_stop_fkey" FOREIGN KEY ("pickup_stop_id","responsible_hub_id") REFERENCES "public"."pickup_stop"("id","responsible_hub_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "collection_parcel_photo_release" ADD CONSTRAINT "collection_parcel_photo_release_rider_fkey" FOREIGN KEY ("released_by_rider") REFERENCES "public"."rider_identity"("id") ON DELETE restrict ON UPDATE no action;
--> statement-breakpoint
-- Stage 5, 9a, 11 December 2026 (the Product Owner's decision D-CL22 of 6 December 2026, OB-S1-126; pickup-collection.md section 5.5): the assigned rider may release a mistaken staged parcel photo
-- before the count is made. Everything above this comment is generated (drizzle-kit, from src/pickup/collection-parcel-photo-release.schema.ts); everything below is in this migration so that the table never
-- exists for a moment without its owner, row-level security, policies, grants and guard. Forward of 0108; nothing earlier is edited. Applied as melarc_migration_elevated, a member of melarc_owner
-- (MIGRATION_AND_SEEDING.md section 5.1).
--
--   * collection_parcel_photo_release holds the record of a staged photo that the rider took back: which photo, who released it and when. The staged row and the evidence record are not changed or
--     removed (the photo stays evidence of the stop that no count attached, AC-SLICE-001-106); what changes is what the count reads: the photos it counts and attaches are the staged photos that have no
--     row here (the service reads them so; the guard of the link, restated at the end of this file, refuses a released photo for every writer).
--   * APPEND-ONLY, AND ONCE. The guard refuses an update and a delete for every writer, and the staged photo is the key, so a photo is released once and never undone.
--   * WHAT MAY BE RELEASED. The guard takes the stop's row lock first, as the staged guard does and as the count does, and then judges: the photo is staged, the stop is ARRIVED on a run in progress that
--     is assigned to the rider who staged the photo, the stop has no collection record and Ops has not let it through without parcel photos. A release and the count both take that lock before they
--     judge, so one of them commits first and the other finds the stop as it then is: a release that commits before the count is left out of it, a release that meets the count is refused
--     (STATE_CONFLICT). The stop, the hub, the rider and the moment are derived, never given.

-- 1. The table: its owner, row-level security and who reads and writes.
ALTER TABLE "collection_parcel_photo_release" OWNER TO melarc_owner;
--> statement-breakpoint
ALTER TABLE "collection_parcel_photo_release" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "collection_parcel_photo_release" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
-- Who reads: the rider, what it released, under the key of the count (the count reads them to leave them out). No staff, vendor or system context reads a release: Ops reads the stop's photos from the
-- evidence list, which this record does not change.
CREATE POLICY "collection_parcel_photo_release_read" ON "collection_parcel_photo_release" FOR SELECT USING (
  CASE melarc.principal_type()
    WHEN 'RIDER' THEN coalesce(current_setting('melarc.authorization_key', true), '') = 'pickup.collection.confirm'
      AND "collection_parcel_photo_release"."released_by_rider" = melarc.current_rider_id()
    ELSE false
  END
);
--> statement-breakpoint
-- Who writes: the rider, under the key of the count, for a photo it staged (the guard derives the rider from the staged photo and the policy ties it to the session).
CREATE POLICY "collection_parcel_photo_release_release" ON "collection_parcel_photo_release" FOR INSERT WITH CHECK (
  CASE melarc.principal_type()
    WHEN 'RIDER' THEN coalesce(current_setting('melarc.authorization_key', true), '') = 'pickup.collection.confirm'
      AND "collection_parcel_photo_release"."released_by_rider" = melarc.current_rider_id()
    ELSE false
  END
);
--> statement-breakpoint
-- The writer names the photo and nothing else: the stop, the hub, the rider and the moment are the guard's.
GRANT SELECT ON "collection_parcel_photo_release" TO melarc_api_runtime;
--> statement-breakpoint
GRANT INSERT ("evidence_id") ON "collection_parcel_photo_release" TO melarc_api_runtime;
--> statement-breakpoint
-- 2. The guard, for every writer: what may be released, and when the set is closed.
CREATE FUNCTION melarc.collection_parcel_photo_release_guard() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  held public.collection_parcel_photo_staged%ROWTYPE;
  stop_row public.pickup_stop%ROWTYPE;
BEGIN
  IF TG_OP <> 'INSERT' THEN
    RAISE EXCEPTION 'the release of a staged photo is kept as it was made: never changed and never removed' USING ERRCODE = '23514';
  END IF;
  -- Only a photo that is staged is released (a rider reads its own staged photos and no other's, so the photo of another rider is not there to be found, as one that was never staged is not).
  SELECT * INTO held FROM public.collection_parcel_photo_staged WHERE evidence_id = NEW.evidence_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'only a photo that is staged for a count is released' USING ERRCODE = '23514', DETAIL = 'reason=EVIDENCE_NOT_STORED';
  END IF;
  -- The stop's lock first, and then the judgement (as the staged guard does): a count, a skip or a failure that began after the stop was read as arrived cannot commit beside a release, in either order.
  SELECT * INTO stop_row FROM public.pickup_stop WHERE id = held.pickup_stop_id FOR UPDATE;
  IF NOT FOUND THEN
    SELECT * INTO stop_row FROM public.pickup_stop WHERE id = held.pickup_stop_id;
  END IF;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'a photo is released for a pickup stop that is not there' USING ERRCODE = '23514', DETAIL = 'reason=STATE_CONFLICT';
  END IF;
  IF stop_row.state <> 'ARRIVED' OR stop_row.released_at IS NOT NULL
     OR NOT EXISTS (
       SELECT 1 FROM public.pickup_manifest m
        WHERE m.id = stop_row.pickup_manifest_id AND m.state = 'IN_PROGRESS' AND m.assigned_rider_id = held.staged_by_rider
     ) THEN
    RAISE EXCEPTION 'a photo is released for a stop the rider has arrived at, on a run in progress that is assigned to it' USING ERRCODE = '23514', DETAIL = 'reason=STATE_CONFLICT', HINT = 'rule=stop_not_arrived';
  END IF;
  -- The count closes the set: once the stop has its collection record the photos are as the count left them, and nothing is released.
  IF EXISTS (SELECT 1 FROM public.collection_record WHERE pickup_stop_id = stop_row.id) THEN
    RAISE EXCEPTION 'the count of this stop is made, and its photos are as the count left them' USING ERRCODE = '23514', DETAIL = 'reason=STATE_CONFLICT', HINT = 'rule=collection_recorded';
  END IF;
  -- A stop that Ops let through without parcel photos takes none, staged or named: there is nothing left to take back.
  IF EXISTS (SELECT 1 FROM public.parcel_photo_exception WHERE pickup_stop_id = stop_row.id) THEN
    RAISE EXCEPTION 'Ops let this stop through without parcel photos, so none of its photos is released' USING ERRCODE = '23514', DETAIL = 'reason=STATE_CONFLICT', HINT = 'rule=parcel_photo_exception';
  END IF;
  -- The stop, the hub, the rider and the moment are derived, never given.
  NEW.pickup_stop_id := stop_row.id;
  NEW.responsible_hub_id := stop_row.responsible_hub_id;
  NEW.released_by_rider := held.staged_by_rider;
  NEW.released_at := pg_catalog.date_trunc('milliseconds', pg_catalog.clock_timestamp());
  RETURN NEW;
END
$$;
--> statement-breakpoint
ALTER FUNCTION melarc.collection_parcel_photo_release_guard() OWNER TO melarc_owner;
--> statement-breakpoint
REVOKE ALL ON FUNCTION melarc.collection_parcel_photo_release_guard() FROM PUBLIC;
--> statement-breakpoint
CREATE TRIGGER "collection_parcel_photo_release_guard" BEFORE INSERT OR UPDATE OR DELETE ON "collection_parcel_photo_release"
  FOR EACH ROW EXECUTE FUNCTION melarc.collection_parcel_photo_release_guard();
--> statement-breakpoint
-- 3. THE LINK GUARD, WITH ONE MORE REFUSAL: A RELEASED PHOTO IS ATTACHED TO NO COUNT. melarc.collection_parcel_photo_guard is 0108's, word for word, beside the lines marked 0198: the count leaves a
-- released photo out (the operation attaches the staged photos that are not released and refuses to name one that is staged), and the database holds the same for every writer. The refusal comes first, before
-- the shortcut for a photo staged for this stop and before the judgement of any other, and it costs one read of the release table's key for each photo (and a rider that has released none reads none).
CREATE OR REPLACE FUNCTION melarc.collection_parcel_photo_guard() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  counted_stop uuid;
  counted_rider uuid;
  made_here boolean;
  staged public.collection_parcel_photo_staged%ROWTYPE;
  stop_row public.pickup_stop%ROWTYPE;
  proof public.evidence%ROWTYPE;
BEGIN
  IF TG_OP <> 'INSERT' THEN
    RAISE EXCEPTION 'the photos of a count are kept as they were attached: never changed and never removed' USING ERRCODE = '23514';
  END IF;
  SELECT counted.pickup_stop_id, counted.recorded_by,
         counted.xmin::text = (pg_catalog.pg_current_xact_id()::text::bigint % 4294967296)::text
    INTO counted_stop, counted_rider, made_here
    FROM public.collection_record AS counted WHERE counted.id = NEW.collection_record_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'a photo is attached to a count that is not there' USING ERRCODE = '23514', DETAIL = 'reason=STATE_CONFLICT';
  END IF;
  -- 0198: a photo the rider released is attached to no count, by any writer.
  IF EXISTS (SELECT 1 FROM public.collection_parcel_photo_release AS released WHERE released.evidence_id = NEW.evidence_id) THEN
    RAISE EXCEPTION 'a photo the rider released is not attached to a count' USING ERRCODE = '23514', DETAIL = 'reason=EVIDENCE_NOT_STORED';
  END IF;
  -- 0108: a photo staged for this stop by the rider who makes this count, for a count this transaction made: judged when it was staged, and the stop and the run when the count was made.
  IF made_here THEN
    SELECT * INTO staged FROM public.collection_parcel_photo_staged AS held
     WHERE held.evidence_id = NEW.evidence_id AND held.pickup_stop_id = counted_stop AND held.staged_by_rider = counted_rider;
    IF FOUND THEN
      NEW.pickup_stop_id := staged.pickup_stop_id;
      NEW.responsible_hub_id := staged.responsible_hub_id;
      NEW.attached_by_rider := staged.staged_by_rider;
      NEW.attached_at := pg_catalog.date_trunc('milliseconds', pg_catalog.clock_timestamp());
      RETURN NEW;
    END IF;
  END IF;
  -- The stop's lock first, and then the judgement (as the failure photo's guard does): a skip or a failure that began after the stop was read as arrived cannot commit beside a link.
  SELECT * INTO stop_row FROM public.pickup_stop WHERE id = counted_stop FOR UPDATE;
  IF NOT FOUND THEN
    SELECT * INTO stop_row FROM public.pickup_stop WHERE id = counted_stop;
  END IF;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'a photo is attached to a pickup stop that is not there' USING ERRCODE = '23514', DETAIL = 'reason=STATE_CONFLICT';
  END IF;
  SELECT * INTO proof FROM public.evidence WHERE id = NEW.evidence_id;
  IF NOT FOUND OR proof.state <> 'STORED' OR proof.owner_type <> 'PICKUP_STOP' OR proof.owner_id <> stop_row.id
     OR proof.purpose <> 'PARCEL_PHOTO' OR proof.captured_by_principal_type <> 'RIDER' OR proof.captured_by_actor <> counted_rider THEN
    RAISE EXCEPTION 'only a stored photo of this very stop, captured as a parcel''s photo by the rider who made the count, is attached to the count' USING ERRCODE = '23514', DETAIL = 'reason=EVIDENCE_NOT_STORED';
  END IF;
  IF stop_row.state <> 'ARRIVED' OR stop_row.released_at IS NOT NULL
     OR NOT EXISTS (
       SELECT 1 FROM public.pickup_manifest m
        WHERE m.id = stop_row.pickup_manifest_id AND m.state = 'IN_PROGRESS' AND m.assigned_rider_id = proof.captured_by_actor
     ) THEN
    RAISE EXCEPTION 'a photo is attached to the count of a stop the rider has arrived at, on a run in progress that is assigned to it' USING ERRCODE = '23514', DETAIL = 'reason=STATE_CONFLICT';
  END IF;
  -- The stop, the hub, the rider and the moment are derived, never given.
  NEW.pickup_stop_id := stop_row.id;
  NEW.responsible_hub_id := stop_row.responsible_hub_id;
  NEW.attached_by_rider := proof.captured_by_actor;
  NEW.attached_at := pg_catalog.date_trunc('milliseconds', pg_catalog.clock_timestamp());
  RETURN NEW;
END
$$;
