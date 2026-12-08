ALTER TABLE "reason_code" DROP CONSTRAINT "reason_code_domain_closed";--> statement-breakpoint
ALTER TABLE "pickup_manifest" DROP CONSTRAINT "pickup_manifest_closed_by_facts";--> statement-breakpoint
ALTER TABLE "pickup_manifest" ADD COLUMN "closed_by_staff_id" uuid;--> statement-breakpoint
ALTER TABLE "pickup_manifest" ADD COLUMN "close_reason_snapshot" jsonb;--> statement-breakpoint
ALTER TABLE "pickup_manifest" ADD COLUMN "close_outcome" text;--> statement-breakpoint
ALTER TABLE "pickup_manifest" ADD COLUMN "close_note" text;--> statement-breakpoint
ALTER TABLE "pickup_intake" ADD COLUMN "declared_by_staff_id" uuid;--> statement-breakpoint
ALTER TABLE "pickup_manifest" ADD CONSTRAINT "pickup_manifest_closed_by_staff_fkey" FOREIGN KEY ("closed_by_staff_id") REFERENCES "public"."staff_identity"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "reason_code" ADD CONSTRAINT "reason_code_domain_closed" CHECK ("reason_code"."domain" IN ('DELIVERY_FAILURE', 'RECIPIENT_CONTACT', 'PICKUP_STOP_SKIP', 'HANDOFF_FAILURE', 'PICKUP_CANCELLATION', 'PICKUP_FAILURE', 'PICKUP_SHORT_COUNT', 'PICKUP_CARRYOVER', 'PICKUP_OVER_COUNT', 'PICKUP_RUN_CLOSE', 'SESSION_REVOCATION', 'STAFF_PROFILE_REJECTION', 'STAFF_MFA_RESET', 'CREDENTIAL_ADMINISTRATION', 'RIDER_DEVICE_REPLACEMENT', 'RIDER_DEVICE_REVOCATION', 'RIDER_PROFILE_REJECTION', 'BUNDLE_CHANGE'));--> statement-breakpoint
ALTER TABLE "pickup_manifest" ADD CONSTRAINT "pickup_manifest_close_facts" CHECK (("pickup_manifest"."close_outcome" IS NULL OR ("pickup_manifest"."closed_by_type" = 'OFFICER' AND "pickup_manifest"."close_outcome" IN ('NO_PARCELS', 'PARCELS_AT_HUB', 'PARCELS_MISSING'))) AND ("pickup_manifest"."close_note" IS NULL OR ("pickup_manifest"."closed_by_type" = 'OFFICER' AND char_length("pickup_manifest"."close_note") BETWEEN 1 AND 1000 AND btrim("pickup_manifest"."close_note") <> '')));--> statement-breakpoint
ALTER TABLE "pickup_manifest" ADD CONSTRAINT "pickup_manifest_closed_by_facts" CHECK (("pickup_manifest"."state" = 'COMPLETED') = ("pickup_manifest"."closed_by_type" IS NOT NULL) AND ("pickup_manifest"."closed_by_type" IS NULL OR "pickup_manifest"."closed_by_type" IN ('RIDER', 'SYSTEM', 'OFFICER')) AND ("pickup_manifest"."closed_by_rider_id" IS NULL) = ("pickup_manifest"."closed_by_type" IS DISTINCT FROM 'RIDER') AND ("pickup_manifest"."closed_by_staff_id" IS NULL) = ("pickup_manifest"."closed_by_type" IS DISTINCT FROM 'OFFICER') AND ("pickup_manifest"."close_reason_snapshot" IS NULL) = ("pickup_manifest"."closed_by_type" IS DISTINCT FROM 'OFFICER'));
--> statement-breakpoint
-- THE HAND-WRITTEN PART. S1 STAGE 5, 1c (D-CL2, the Product Owner's decisions of 5 and 8 December 2026; OB-S1-48, OB-S1-59): A RUN NO RIDER CAN CLOSE IS CLOSED BY AN OFFICER IN THE HUB'S NAME,
-- AND A RUN WHOSE CUSTODY TOOK PARCELS IS NOT CLOSED AS EMPTY BY THE SYSTEM. Everything above is generated (drizzle-kit, from the schemas): the facts of an officer's close on the run, the officer who
-- declared an intake, and the reason domain PICKUP_RUN_CLOSE. Applied as melarc_migration_elevated, a member of melarc_owner (MIGRATION_AND_SEEDING.md section 5.1).
--
--   * The key hub.handover.record (Senior Ops at their own hub, Platform Admin at all hubs, approved on 8 December 2026) closes a run in progress, every stop terminal and no custody handover pending,
--     in the hub's name: where something was collected and the hub holds the parcels (a custody handover to the hub accepted), by the hub handover the rider could not submit, one intake for each collected
--     request with the counts the officer confirms, the office's declaration (declared_by_staff_id; handed_over_by is the rider who gave the parcels to the hub); where nothing was collected and a custody
--     handover took parcels, with what became of them (an outcome). Either way the officer is the run's closer, with a reason of PICKUP_RUN_CLOSE as it was given and, where given, a note.
--   * The system no longer completes as empty a run whose custody was taken with parcels (OB-S1-59): an accepted custody handover with a positive count holds the completion for an officer. Both counts
--     stay what they are; neither is copied into the other.
--   * The reads and writes of the key, in the hubs of the grant: the run (read, lock, complete), its stops, the counts of their collections and the links of their photos (which fix an intake's mode), the
--     custody handovers of the run, the intakes it declares and their parcels. The guards of the run and of an intake are restated from their last definitions (0178 and 0115) with the office's path;
--     the opener of a photo intake's parcels (0103) admits the officer for an intake of its own declaration. The ledger's staff arm (0072) admits the officer's events as it admits any staff event.
--   * The key reaches a database the seed filled before it, with its two grants (the pattern of 0043 and 0169), and so do the drafted codes of PICKUP_RUN_CLOSE (the pattern of 0100).

-- Whether an accepted custody handover of the run recorded parcels taken: the hold of the system's completion as empty (D-CL2, OB-S1-59). Read through the caller's own row-level security, as the guards
-- that call it are, and by the custody port.
CREATE FUNCTION melarc.run_custody_parcels_taken(p_manifest uuid) RETURNS boolean LANGUAGE sql STABLE
SET search_path = pg_catalog, pg_temp AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.run_custody_handover h
     WHERE h.manifest_id = p_manifest AND h.state = 'COMPLETED' AND h.parcel_count_taken > 0
  )
$$;
--> statement-breakpoint
ALTER FUNCTION melarc.run_custody_parcels_taken(uuid) OWNER TO melarc_owner;
--> statement-breakpoint
REVOKE ALL ON FUNCTION melarc.run_custody_parcels_taken(uuid) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION melarc.run_custody_parcels_taken(uuid) TO melarc_api_runtime;
--> statement-breakpoint
-- The rider who gave a run's parcels to the hub: the giver of the run's latest completed custody handover where that handover was to the hub, and null otherwise. An intake the office declares in the
-- hub's name names that rider as the one who handed the parcels over. Read through the caller's own row-level security.
CREATE FUNCTION melarc.run_custody_hub_giver(p_manifest uuid) RETURNS uuid LANGUAGE sql STABLE
SET search_path = pg_catalog, pg_temp AS $$
  SELECT CASE WHEN latest.to_hub_id IS NOT NULL THEN latest.from_rider_id END
    FROM (
      SELECT h.from_rider_id, h.to_hub_id FROM public.run_custody_handover h
       WHERE h.manifest_id = p_manifest AND h.state = 'COMPLETED'
       ORDER BY h.resolved_at DESC, h.id DESC LIMIT 1
    ) AS latest
$$;
--> statement-breakpoint
ALTER FUNCTION melarc.run_custody_hub_giver(uuid) OWNER TO melarc_owner;
--> statement-breakpoint
REVOKE ALL ON FUNCTION melarc.run_custody_hub_giver(uuid) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION melarc.run_custody_hub_giver(uuid) TO melarc_api_runtime;
--> statement-breakpoint
GRANT UPDATE ("closed_by_staff_id", "close_reason_snapshot", "close_outcome", "close_note") ON "pickup_manifest" TO melarc_api_runtime;
--> statement-breakpoint
GRANT SELECT ("declared_by_staff_id"), INSERT ("declared_by_staff_id") ON "pickup_intake" TO melarc_api_runtime;
--> statement-breakpoint
-- What the key of the close reads and writes, in the hubs of the grant.
CREATE POLICY "pickup_manifest_office_close_read" ON "pickup_manifest" FOR SELECT USING (
  CASE melarc.principal_type()
    WHEN 'STAFF' THEN coalesce(current_setting('melarc.authorization_key', true), '') = 'hub.handover.record' AND (melarc.hub_scope_mode() = 'ALL' OR "pickup_manifest"."responsible_hub_id" = ANY (melarc.authorized_hub_ids()))
    ELSE false
  END
);
--> statement-breakpoint
-- The lock of the run (select ... for update) is judged by this USING as well as by the read's, so it names the hub and not the state: the run in any state is locked and answered as it is, and what the
-- update may leave is the WITH CHECK's, the guard holding the move.
CREATE POLICY "pickup_manifest_office_close_settle" ON "pickup_manifest" FOR UPDATE USING (
  CASE melarc.principal_type()
    WHEN 'STAFF' THEN coalesce(current_setting('melarc.authorization_key', true), '') = 'hub.handover.record' AND (melarc.hub_scope_mode() = 'ALL' OR "pickup_manifest"."responsible_hub_id" = ANY (melarc.authorized_hub_ids()))
    ELSE false
  END
) WITH CHECK (
  CASE melarc.principal_type()
    WHEN 'STAFF' THEN coalesce(current_setting('melarc.authorization_key', true), '') = 'hub.handover.record' AND "pickup_manifest"."state" = 'COMPLETED' AND (melarc.hub_scope_mode() = 'ALL' OR "pickup_manifest"."responsible_hub_id" = ANY (melarc.authorized_hub_ids()))
    ELSE false
  END
);
--> statement-breakpoint
CREATE POLICY "pickup_stop_office_close_read" ON "pickup_stop" FOR SELECT USING (
  CASE melarc.principal_type()
    WHEN 'STAFF' THEN coalesce(current_setting('melarc.authorization_key', true), '') = 'hub.handover.record' AND (melarc.hub_scope_mode() = 'ALL' OR "pickup_stop"."responsible_hub_id" = ANY (melarc.authorized_hub_ids()))
    ELSE false
  END
);
--> statement-breakpoint
CREATE POLICY "collection_record_office_close_read" ON "collection_record" FOR SELECT USING (
  CASE melarc.principal_type()
    WHEN 'STAFF' THEN coalesce(current_setting('melarc.authorization_key', true), '') = 'hub.handover.record' AND (melarc.hub_scope_mode() = 'ALL' OR "collection_record"."responsible_hub_id" = ANY (melarc.authorized_hub_ids()))
    ELSE false
  END
);
--> statement-breakpoint
-- The links of the photos of the stops the key reads, so that the mode of an intake and its parcels are derived from the stop's photos as the database sees them (as 0103 gives the rider's key).
CREATE POLICY "collection_parcel_photo_office_close_read" ON "collection_parcel_photo" FOR SELECT USING (
  CASE melarc.principal_type()
    WHEN 'STAFF' THEN coalesce(current_setting('melarc.authorization_key', true), '') = 'hub.handover.record'
      AND EXISTS (SELECT 1 FROM "pickup_stop" AS s WHERE s.id = "collection_parcel_photo"."pickup_stop_id")
    ELSE false
  END
);
--> statement-breakpoint
-- The intakes the officer declares, and nobody else's: read back by the act that made them, inserted by it at AWAITING_COUNT in the officer's own name.
CREATE POLICY "pickup_intake_office_close_read" ON "pickup_intake" FOR SELECT USING (
  CASE melarc.principal_type()
    WHEN 'STAFF' THEN coalesce(current_setting('melarc.authorization_key', true), '') = 'hub.handover.record' AND "pickup_intake"."declared_by_staff_id" = melarc.current_principal_id()
      AND (melarc.hub_scope_mode() = 'ALL' OR "pickup_intake"."responsible_hub_id" = ANY (melarc.authorized_hub_ids()))
    ELSE false
  END
);
--> statement-breakpoint
CREATE POLICY "pickup_intake_office_close_insert" ON "pickup_intake" FOR INSERT WITH CHECK (
  CASE melarc.principal_type()
    WHEN 'STAFF' THEN coalesce(current_setting('melarc.authorization_key', true), '') = 'hub.handover.record' AND "pickup_intake"."declared_by_staff_id" = melarc.current_principal_id()
      AND "pickup_intake"."state" = 'AWAITING_COUNT'
      AND (melarc.hub_scope_mode() = 'ALL' OR "pickup_intake"."responsible_hub_id" = ANY (melarc.authorized_hub_ids()))
    ELSE false
  END
);
--> statement-breakpoint
CREATE POLICY "intake_parcel_office_close_read" ON "intake_parcel" FOR SELECT USING (
  CASE melarc.principal_type()
    WHEN 'STAFF' THEN coalesce(current_setting('melarc.authorization_key', true), '') = 'hub.handover.record'
      AND EXISTS (SELECT 1 FROM "pickup_intake" AS i WHERE i.id = "intake_parcel"."pickup_intake_id" AND i.declared_by_staff_id = melarc.current_principal_id())
    ELSE false
  END
);
--> statement-breakpoint
-- The door parcels of a photo intake the officer declared, opened as the owner by melarc.open_intake_parcels, as 0103 opens the rider's.
CREATE POLICY "intake_parcel_office_close_insert" ON "intake_parcel" FOR INSERT WITH CHECK (
  CASE melarc.principal_type()
    WHEN 'STAFF' THEN current_user = 'melarc_owner' AND coalesce(current_setting('melarc.authorization_key', true), '') = 'hub.handover.record'
      AND "intake_parcel"."origin" = 'DOOR_PHOTO' AND "intake_parcel"."state" = 'EXPECTED'
      AND (melarc.hub_scope_mode() = 'ALL' OR "intake_parcel"."responsible_hub_id" = ANY (melarc.authorized_hub_ids()))
    ELSE false
  END
);
--> statement-breakpoint
-- The staff's read of the custody handovers and the rider's, restated from its last definition (0180) with the key of the close in the staff's arm: the guards and the act ask who holds the run, whether
-- the hub does, who gave it the parcels and whether parcels were taken.
ALTER POLICY "run_custody_handover_read" ON "run_custody_handover" USING (
  CASE melarc.principal_type()
    WHEN 'STAFF' THEN coalesce(current_setting('melarc.authorization_key', true), '') IN ('fleet.custody.read', 'fleet.custody.initiate', 'fleet.custody.accept', 'pickup.stop.skip', 'pickup.request.cancel', 'pickup.read', 'hub.handover.record') AND (melarc.hub_scope_mode() = 'ALL' OR "run_custody_handover"."responsible_hub_id" = ANY (melarc.authorized_hub_ids()))
    WHEN 'RIDER' THEN coalesce(current_setting('melarc.authorization_key', true), '') IN ('fleet.custody.read', 'fleet.custody.accept', 'pickup.failure.report', 'pickup.run.execute', 'pickup.collection.confirm', 'pickup.read') AND ("run_custody_handover"."from_rider_id" = melarc.current_rider_id() OR "run_custody_handover"."to_rider_id" = melarc.current_rider_id())
    ELSE false
  END
);
--> statement-breakpoint
-- The opener of a photo intake's parcels (0103), restated with the office's path: the rider that hands its run over under the key of the handover, or the officer who declares the intake in the hub's
-- name under the key of the close, each for an intake of its own that this transaction made and that is waiting to be checked in.
CREATE OR REPLACE FUNCTION melarc.open_intake_parcels(p_intake uuid) RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  held record;
  opened integer;
  act_key text := coalesce(pg_catalog.current_setting('melarc.authorization_key', true), '');
  by_rider boolean := melarc.principal_type() = 'RIDER' AND act_key = 'hub.handover.submit';
  by_office boolean := melarc.principal_type() = 'STAFF' AND act_key = 'hub.handover.record';
BEGIN
  IF NOT (by_rider OR by_office) THEN
    RAISE EXCEPTION 'the parcels of an intake are opened by the rider that hands it over, or the officer who declares it in the hub''s name, under the key of that act, and by nobody else' USING ERRCODE = '42501';
  END IF;
  IF p_intake IS NULL THEN
    RAISE EXCEPTION 'the parcels opened are the parcels of an intake' USING ERRCODE = '22023';
  END IF;
  SELECT i.receiving_mode, i.pickup_manifest_id, i.pickup_request_id, i.responsible_hub_id, i.handed_over_by, i.declared_by_staff_id, i.handed_over_at, i.state INTO held
    FROM public.pickup_intake AS i WHERE i.id = p_intake;
  IF NOT FOUND OR held.handed_over_at < pg_catalog.transaction_timestamp() OR held.state <> 'AWAITING_COUNT'
     OR (by_rider AND (held.handed_over_by IS DISTINCT FROM melarc.current_rider_id() OR held.declared_by_staff_id IS NOT NULL))
     OR (by_office AND held.declared_by_staff_id IS DISTINCT FROM melarc.current_principal_id()) THEN
    RAISE EXCEPTION 'the parcels of an intake are opened by the handover that opened it, in the same transaction' USING ERRCODE = '42501';
  END IF;
  IF held.receiving_mode <> 'PHOTO_CHECK_IN' THEN
    RETURN 0;
  END IF;
  IF EXISTS (SELECT 1 FROM public.intake_parcel AS p WHERE p.pickup_intake_id = p_intake) THEN
    RAISE EXCEPTION 'the parcels of an intake are opened once' USING ERRCODE = '23514';
  END IF;
  INSERT INTO public.intake_parcel (id, pickup_intake_id, responsible_hub_id, ordinal, origin, door_photo_evidence_id, state)
    SELECT pg_catalog.uuidv7(), p_intake, held.responsible_hub_id, d.ordinal, 'DOOR_PHOTO', d.evidence_id, 'EXPECTED'
      FROM melarc.intake_door_photos(held.pickup_manifest_id, held.pickup_request_id) AS d
     ORDER BY d.ordinal;
  GET DIAGNOSTICS opened = ROW_COUNT;
  RETURN opened;
END
$$;
--> statement-breakpoint
-- The guard of a manifest as 0178 left it, with the office's close in the hub's name and the hold of the system's completion as empty where custody took parcels.
CREATE OR REPLACE FUNCTION melarc.pickup_manifest_guard() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp AS $$
BEGIN
  IF NEW.id IS DISTINCT FROM OLD.id
     OR NEW.code IS DISTINCT FROM OLD.code
     OR NEW.responsible_hub_id IS DISTINCT FROM OLD.responsible_hub_id
     OR NEW.service_date IS DISTINCT FROM OLD.service_date
     OR NEW.created_by IS DISTINCT FROM OLD.created_by
     OR NEW.created_at IS DISTINCT FROM OLD.created_at THEN
    RAISE EXCEPTION 'a pickup manifest keeps its identity, its hub and its service date' USING ERRCODE = '23514';
  END IF;
  IF NEW.state IS DISTINCT FROM OLD.state
     AND NOT (
       (OLD.state = 'DRAFT' AND NEW.state IN ('DISPATCHED', 'CANCELLED'))
       OR (OLD.state = 'DISPATCHED' AND NEW.state IN ('IN_PROGRESS', 'CANCELLED'))
       OR (OLD.state = 'IN_PROGRESS' AND NEW.state = 'COMPLETED')
     ) THEN
    RAISE EXCEPTION 'a pickup manifest moves from DRAFT to DISPATCHED or CANCELLED, from DISPATCHED to IN_PROGRESS or CANCELLED and from IN_PROGRESS to COMPLETED, and no other way' USING ERRCODE = '23514';
  END IF;
  -- A cancellation states its moment (D-CL13), whoever cancels; the moment is set in the transaction of the cancellation and never later.
  IF NEW.state = 'CANCELLED' AND OLD.state IS DISTINCT FROM 'CANCELLED' AND NEW.cancelled_at IS NULL THEN
    RAISE EXCEPTION 'a pickup manifest is cancelled with the moment of its cancellation' USING ERRCODE = '23514';
  END IF;
  IF OLD.state IN ('COMPLETED', 'CANCELLED')
     AND (to_jsonb(NEW) - 'version') IS DISTINCT FROM (to_jsonb(OLD) - 'version') THEN
    RAISE EXCEPTION 'a completed or cancelled pickup manifest is frozen' USING ERRCODE = '23514';
  END IF;
  -- Whoever completes a run: none of its stops is still to be worked, and no custody handover of it is pending. The arrival at a stop reads its
  -- run without locking it and is correct only because a run in progress cannot leave that state while one of its stops is still to be worked.
  IF NEW.state = 'COMPLETED' AND OLD.state IS DISTINCT FROM 'COMPLETED' THEN
    IF EXISTS (SELECT 1 FROM public.pickup_stop s WHERE s.pickup_manifest_id = NEW.id AND s.state IN ('PENDING', 'ARRIVED')) THEN
      RAISE EXCEPTION 'a pickup manifest is completed only when none of its stops is still to be worked' USING ERRCODE = '23514';
    END IF;
    IF EXISTS (SELECT 1 FROM public.run_custody_handover h WHERE h.manifest_id = NEW.id AND h.state = 'PENDING') THEN
      RAISE EXCEPTION 'a pickup manifest is completed only when no custody handover of it is pending' USING ERRCODE = '23514';
    END IF;
  END IF;
  IF coalesce(current_setting('melarc.authorization_key', true), '') = 'pickup.manifest.assign' THEN
    IF OLD.state <> 'DRAFT' THEN
      RAISE EXCEPTION 'a rider is given to a draft manifest only' USING ERRCODE = '23514';
    END IF;
    IF (to_jsonb(NEW) - 'assigned_rider_id' - 'assigned_at' - 'version') IS DISTINCT FROM (to_jsonb(OLD) - 'assigned_rider_id' - 'assigned_at' - 'version') THEN
      RAISE EXCEPTION 'the assignment of a rider changes the rider and the moment and nothing else' USING ERRCODE = '23514';
    END IF;
    IF NEW.assigned_rider_id IS NULL
       OR NOT EXISTS (SELECT 1 FROM public.rider_identity r WHERE r.id = NEW.assigned_rider_id AND r.status = 'ACTIVE' AND r.primary_hub_id = NEW.responsible_hub_id) THEN
      RAISE EXCEPTION 'a manifest is given an active rider of its own hub' USING ERRCODE = '23514';
    END IF;
  ELSIF coalesce(current_setting('melarc.authorization_key', true), '') = 'pickup.manifest.create' THEN
    IF (to_jsonb(NEW) - 'state' - 'cancelled_at' - 'version') IS DISTINCT FROM (to_jsonb(OLD) - 'state' - 'cancelled_at' - 'version') THEN
      RAISE EXCEPTION 'the cancellation of a manifest changes its state and the moment of its cancellation and nothing else' USING ERRCODE = '23514';
    END IF;
  ELSIF coalesce(current_setting('melarc.authorization_key', true), '') = 'pickup.manifest.dispatch' THEN
    IF OLD.state <> 'DRAFT' OR NEW.state <> 'DISPATCHED' THEN
      RAISE EXCEPTION 'the dispatch of a manifest sends a draft out and does nothing else' USING ERRCODE = '23514';
    END IF;
    IF (to_jsonb(NEW) - 'state' - 'dispatched_at' - 'version') IS DISTINCT FROM (to_jsonb(OLD) - 'state' - 'dispatched_at' - 'version') THEN
      RAISE EXCEPTION 'the dispatch of a manifest changes its state and the moment of dispatch and nothing else' USING ERRCODE = '23514';
    END IF;
    IF NEW.assigned_rider_id IS NULL
       OR NOT EXISTS (SELECT 1 FROM public.rider_identity r WHERE r.id = NEW.assigned_rider_id AND r.status = 'ACTIVE' AND r.primary_hub_id = NEW.responsible_hub_id) THEN
      RAISE EXCEPTION 'a manifest is dispatched to an active rider of its own hub' USING ERRCODE = '23514';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM public.pickup_stop s WHERE s.pickup_manifest_id = NEW.id AND s.state IN ('PENDING', 'ARRIVED')) THEN
      RAISE EXCEPTION 'a manifest with no stop still to be worked is not dispatched' USING ERRCODE = '23514';
    END IF;
    IF EXISTS (SELECT 1 FROM public.pickup_stop s WHERE s.pickup_manifest_id = NEW.id AND s.state IN ('PENDING', 'ARRIVED') AND s.pickup_summary IS NULL) THEN
      RAISE EXCEPTION 'a stop reaches a rider with its summary, and none without it' USING ERRCODE = '23514';
    END IF;
  ELSIF coalesce(current_setting('melarc.authorization_key', true), '') = 'pickup.run.execute' THEN
    IF OLD.state <> 'DISPATCHED' OR NEW.state <> 'IN_PROGRESS' THEN
      RAISE EXCEPTION 'the start of a run moves a dispatched manifest to IN_PROGRESS and does nothing else' USING ERRCODE = '23514';
    END IF;
    IF (to_jsonb(NEW) - 'state' - 'started_at' - 'version') IS DISTINCT FROM (to_jsonb(OLD) - 'state' - 'started_at' - 'version') THEN
      RAISE EXCEPTION 'the start of a run changes its state and the moment of the start and nothing else' USING ERRCODE = '23514';
    END IF;
    IF NEW.started_at IS NULL OR NEW.assigned_rider_id IS DISTINCT FROM melarc.current_rider_id() THEN
      RAISE EXCEPTION 'a run is started, with its moment, by the rider it is assigned to' USING ERRCODE = '23514';
    END IF;
    -- The rider's own run shows the rider its stops, so this cannot miss one. The application refuses a start with nothing to work first, with
    -- its own answer; this is the hold for any other writer, as the dispatch has its own for a manifest with no stop to be worked.
    IF NOT EXISTS (SELECT 1 FROM public.pickup_stop s WHERE s.pickup_manifest_id = NEW.id AND s.state IN ('PENDING', 'ARRIVED')) THEN
      RAISE EXCEPTION 'a run with no stop still to be worked is not started' USING ERRCODE = '23514';
    END IF;
  ELSIF coalesce(current_setting('melarc.authorization_key', true), '') IN ('pickup.stop.skip', 'pickup.request.cancel', 'fleet.custody.initiate', 'fleet.custody.accept', 'pickup.failure.report') THEN
    -- The completion by the system (state-machines.md section 4): a run in progress, every stop terminal (above), none of them collected, no
    -- handover pending (above), and the state and its moment written and nothing else. A run with something collected is closed by the hub
    -- handover, whose own key is the next branch's (S1.31): these keys do not complete it.
    IF OLD.state <> 'IN_PROGRESS' OR NEW.state <> 'COMPLETED' THEN
      RAISE EXCEPTION 'the act that settles a run completes a run in progress and does nothing else to a manifest' USING ERRCODE = '23514';
    END IF;
    IF NEW.completed_at IS NULL
       OR (to_jsonb(NEW) - 'state' - 'completed_at' - 'closed_by_type' - 'closed_by_rider_id' - 'version')
          IS DISTINCT FROM (to_jsonb(OLD) - 'state' - 'completed_at' - 'closed_by_type' - 'closed_by_rider_id' - 'version') THEN
      RAISE EXCEPTION 'the completion of a run changes its state, the moment of completion and who closed it, and nothing else' USING ERRCODE = '23514';
    END IF;
    IF EXISTS (SELECT 1 FROM public.pickup_stop s WHERE s.pickup_manifest_id = NEW.id AND s.state IN ('COLLECTED', 'PARTIALLY_COLLECTED')) THEN
      RAISE EXCEPTION 'a run that collected something is completed by its hub handover and not by the system' USING ERRCODE = '23514';
    END IF;
    IF NEW.closed_by_type IS DISTINCT FROM 'SYSTEM' OR NEW.closed_by_rider_id IS NOT NULL THEN
      RAISE EXCEPTION 'a run that collected nothing is closed by the system' USING ERRCODE = '23514';
    END IF;
    -- A run whose custody was taken with parcels is not closed as empty by the system (D-CL2, OB-S1-59): it waits for an officer, who closes it in the hub's name with what became of them. The keys of
    -- this branch read the custody table (0067, 0072, 0177), so each sees an accepted handover of the run.
    IF melarc.run_custody_parcels_taken(NEW.id) THEN
      RAISE EXCEPTION 'a run whose custody was taken with parcels is closed by an officer in the hub''s name, and not as empty by the system' USING ERRCODE = '23514';
    END IF;
  ELSIF coalesce(current_setting('melarc.authorization_key', true), '') = 'hub.handover.submit' THEN
    -- The completion by the hub handover (S1.31; state-machines.md section 4): the custody holder's own act. A run in progress, every stop terminal (above) and no custody handover pending (above:
    -- this key is given the read of the custody table, so the writer sees what is pending, OB-S1-44), something collected, the rider the one who holds the run's parcels (the assigned rider,
    -- or whoever accepted a custody handover: melarc.run_custody_holder), and the state and its moment written and nothing else. The intakes it opens are judged at the end of the transaction.
    IF OLD.state <> 'IN_PROGRESS' OR NEW.state <> 'COMPLETED' THEN
      RAISE EXCEPTION 'the hub handover completes a run in progress and does nothing else to a manifest' USING ERRCODE = '23514';
    END IF;
    IF NEW.completed_at IS NULL
       OR (to_jsonb(NEW) - 'state' - 'completed_at' - 'closed_by_type' - 'closed_by_rider_id' - 'version')
          IS DISTINCT FROM (to_jsonb(OLD) - 'state' - 'completed_at' - 'closed_by_type' - 'closed_by_rider_id' - 'version') THEN
      RAISE EXCEPTION 'the completion of a run changes its state, the moment of completion and who closed it, and nothing else' USING ERRCODE = '23514';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM public.pickup_stop s WHERE s.pickup_manifest_id = NEW.id AND s.state IN ('COLLECTED', 'PARTIALLY_COLLECTED')) THEN
      RAISE EXCEPTION 'a run with nothing collected is completed by the system, and never by a hub handover' USING ERRCODE = '23514';
    END IF;
    IF melarc.run_custody_holder(NEW.id) IS DISTINCT FROM melarc.current_rider_id() THEN
      RAISE EXCEPTION 'a run is completed by the one who holds its parcels' USING ERRCODE = '23514';
    END IF;
    IF NEW.closed_by_type IS DISTINCT FROM 'RIDER' OR NEW.closed_by_rider_id IS DISTINCT FROM melarc.current_rider_id() THEN
      RAISE EXCEPTION 'a run closed by its hub handover names the rider who holds its parcels' USING ERRCODE = '23514';
    END IF;
  ELSIF coalesce(current_setting('melarc.authorization_key', true), '') = 'hub.handover.record' THEN
    -- The close in the hub's name (D-CL2): an officer's act on a run no rider can close. A run in progress, every stop terminal and no custody handover pending (above: the key reads the custody table),
    -- the officer acting named as its closer with the reason as it was given, and the state, its moment and the facts of the close written and nothing else. Something collected: the hub holds the
    -- parcels, and the intakes the office declares are judged at the end of the transaction. Nothing collected: a custody handover took parcels (else the system closes the run as empty), and the
    -- officer records what became of them.
    IF OLD.state <> 'IN_PROGRESS' OR NEW.state <> 'COMPLETED' THEN
      RAISE EXCEPTION 'the close in the hub''s name completes a run in progress and does nothing else to a manifest' USING ERRCODE = '23514';
    END IF;
    IF NEW.completed_at IS NULL
       OR (to_jsonb(NEW) - 'state' - 'completed_at' - 'closed_by_type' - 'closed_by_staff_id' - 'close_reason_snapshot' - 'close_outcome' - 'close_note' - 'version')
          IS DISTINCT FROM (to_jsonb(OLD) - 'state' - 'completed_at' - 'closed_by_type' - 'closed_by_staff_id' - 'close_reason_snapshot' - 'close_outcome' - 'close_note' - 'version') THEN
      RAISE EXCEPTION 'the close in the hub''s name changes the state, the moment of completion and the facts of the close, and nothing else' USING ERRCODE = '23514';
    END IF;
    IF NEW.closed_by_type IS DISTINCT FROM 'OFFICER' OR NEW.closed_by_staff_id IS DISTINCT FROM melarc.current_principal_id() OR NEW.close_reason_snapshot IS NULL THEN
      RAISE EXCEPTION 'a run closed in the hub''s name names the officer acting and the reason given' USING ERRCODE = '23514';
    END IF;
    IF EXISTS (SELECT 1 FROM public.pickup_stop s WHERE s.pickup_manifest_id = NEW.id AND s.state IN ('COLLECTED', 'PARTIALLY_COLLECTED')) THEN
      IF NOT melarc.run_custody_with_hub(NEW.id) THEN
        RAISE EXCEPTION 'a run that collected something is closed in the hub''s name only while the hub holds its parcels' USING ERRCODE = '23514';
      END IF;
      IF NEW.close_outcome IS NOT NULL THEN
        RAISE EXCEPTION 'a run whose parcels the office hands over is closed by its intakes, with no outcome' USING ERRCODE = '23514';
      END IF;
    ELSE
      IF NOT melarc.run_custody_parcels_taken(NEW.id) THEN
        RAISE EXCEPTION 'a run that collected nothing and whose custody took no parcels is completed by the system' USING ERRCODE = '23514';
      END IF;
      IF NEW.close_outcome IS NULL THEN
        RAISE EXCEPTION 'a run on which nothing was collected while custody took parcels is closed with what became of them' USING ERRCODE = '23514';
      END IF;
    END IF;
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
-- The guard of an intake as 0115 left it, with the office's declaration: who an intake names, and that the declarant is kept as the rest of the handover is.
CREATE OR REPLACE FUNCTION melarc.pickup_intake_guard() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  run_state text;
  run_completed_at timestamp with time zone;
  idle_minutes integer;
  act_key text := coalesce(pg_catalog.current_setting('melarc.authorization_key', true), '');
  facts record;
  count_moved boolean;
  routed_clean boolean;
  reversal boolean;
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.state <> 'AWAITING_COUNT' THEN
      RAISE EXCEPTION 'an intake is opened at AWAITING_COUNT, with nothing counted' USING ERRCODE = '23514';
    END IF;
    SELECT m.state, m.completed_at INTO run_state, run_completed_at
      FROM public.pickup_manifest AS m WHERE m.id = NEW.pickup_manifest_id AND m.responsible_hub_id = NEW.responsible_hub_id;
    IF NOT FOUND OR run_state IS DISTINCT FROM 'COMPLETED' OR run_completed_at IS NULL THEN
      RAISE EXCEPTION 'an intake is opened by the hub handover of a completed run' USING ERRCODE = '23514';
    END IF;
    -- The guard reads whether the request was collected, and never what it was collected at (MSC-DEC-194 part 3).
    IF NOT EXISTS (
      SELECT 1 FROM public.pickup_stop AS s
       WHERE s.pickup_manifest_id = NEW.pickup_manifest_id AND s.pickup_request_id = NEW.pickup_request_id AND s.state IN ('COLLECTED', 'PARTIALLY_COLLECTED')
    ) THEN
      RAISE EXCEPTION 'an intake is opened for a request that was collected on its run' USING ERRCODE = '23514';
    END IF;
    -- Who opens an intake (D-CL2): the custody holder of its run by the hub handover; or, where the hub holds the run's parcels, the officer acting under the key of the close in the hub's name, who
    -- declares it and names as the one who handed the parcels over the rider who gave them to the hub.
    IF NEW.declared_by_staff_id IS NULL THEN
      IF melarc.run_custody_holder(NEW.pickup_manifest_id) IS DISTINCT FROM NEW.handed_over_by THEN
        RAISE EXCEPTION 'an intake is opened in the name of the custody holder of its run' USING ERRCODE = '23514';
      END IF;
    ELSE
      IF act_key <> 'hub.handover.record' OR NEW.declared_by_staff_id IS DISTINCT FROM melarc.current_principal_id() THEN
        RAISE EXCEPTION 'an intake is declared in the hub''s name by the officer acting, under the key of that act' USING ERRCODE = '23514';
      END IF;
      IF NOT melarc.run_custody_with_hub(NEW.pickup_manifest_id) OR melarc.run_custody_hub_giver(NEW.pickup_manifest_id) IS DISTINCT FROM NEW.handed_over_by THEN
        RAISE EXCEPTION 'an intake declared in the hub''s name is of a run the hub holds, and names the rider who gave the parcels to the hub' USING ERRCODE = '23514';
      END IF;
    END IF;
    -- The receipt is the database's: the moment the handover completed the run, whatever the writer gave.
    NEW.handed_over_at := run_completed_at;
    -- The receiving mode is the stop's, whatever the writer gave (Run D): a stop whose count carries door photos is checked in against them, any other is counted blind.
    NEW.receiving_mode := CASE
      WHEN EXISTS (SELECT 1 FROM melarc.intake_door_photos(NEW.pickup_manifest_id, NEW.pickup_request_id)) THEN 'PHOTO_CHECK_IN'
      ELSE 'BLIND_COUNT'
    END;
    NEW.lock_opened_at := NULL;
    RETURN NEW;
  END IF;

  IF NEW.id IS DISTINCT FROM OLD.id
     OR NEW.code IS DISTINCT FROM OLD.code
     OR NEW.responsible_hub_id IS DISTINCT FROM OLD.responsible_hub_id
     OR NEW.pickup_request_id IS DISTINCT FROM OLD.pickup_request_id
     OR NEW.pickup_manifest_id IS DISTINCT FROM OLD.pickup_manifest_id
     OR NEW.handed_over_by IS DISTINCT FROM OLD.handed_over_by
     OR NEW.declared_by_staff_id IS DISTINCT FROM OLD.declared_by_staff_id
     OR NEW.handed_over_at IS DISTINCT FROM OLD.handed_over_at
     OR NEW.declaration_captured_at IS DISTINCT FROM OLD.declaration_captured_at
     OR NEW.rider_declared_count IS DISTINCT FROM OLD.rider_declared_count
     OR NEW.prefilled_count IS DISTINCT FROM OLD.prefilled_count
     OR NEW.receiving_mode IS DISTINCT FROM OLD.receiving_mode THEN
    RAISE EXCEPTION 'an intake keeps its identity, its run, its request, its hub, its handover, its declaration and its receiving mode' USING ERRCODE = '23514';
  END IF;

  -- A count, once made, keeps its receiver and its moment for ever. Its number, its difference and its variance change only before itemizing starts, and only by the acts that are for it (Run D): a found parcel
  -- or an extra of a photo intake (hub.intake.count, the case open), and a senior's correction of a photo intake or of a blind count (hub.osd.adjudicate, the case open or the intake cleared).
  count_moved := NEW.physical_count IS DISTINCT FROM OLD.physical_count
    OR NEW.count_variance IS DISTINCT FROM OLD.count_variance
    OR NEW.count_difference IS DISTINCT FROM OLD.count_difference;
  -- THE REVERSAL OF AN ARRIVAL (a senior officer, beside the record of the reversal made in this transaction) sends an intake back to reconciliation with the count recomputed, even from ITEMIZING: the one way a
  -- count moves once itemizing has started.
  reversal := act_key = 'hub.osd.adjudicate' AND NEW.state = 'RECONCILIATION_REQUIRED' AND OLD.state IN ('READY_FOR_ITEMIZATION', 'ITEMIZING', 'RECONCILIATION_REQUIRED')
    AND melarc.intake_reversed_here(NEW.id);
  IF OLD.physical_count IS NOT NULL
     AND (NEW.counted_at IS DISTINCT FROM OLD.counted_at OR NEW.counted_by IS DISTINCT FROM OLD.counted_by) THEN
    RAISE EXCEPTION 'a count, once made, is kept as it was' USING ERRCODE = '23514';
  END IF;
  IF OLD.physical_count IS NOT NULL AND count_moved AND NOT reversal THEN
    IF OLD.state NOT IN ('RECONCILIATION_REQUIRED', 'READY_FOR_ITEMIZATION')
       OR NEW.state NOT IN ('RECONCILIATION_REQUIRED', 'READY_FOR_ITEMIZATION')
       OR NOT (
         (OLD.receiving_mode = 'PHOTO_CHECK_IN' AND act_key IN ('hub.intake.count', 'hub.osd.adjudicate'))
         OR (OLD.receiving_mode = 'BLIND_COUNT' AND act_key = 'hub.osd.adjudicate')
       ) THEN
      RAISE EXCEPTION 'a count, once made, is kept as it was' USING ERRCODE = '23514';
    END IF;
  END IF;
  IF NEW.state IS DISTINCT FROM OLD.state
     AND NOT (
       (OLD.state = 'AWAITING_COUNT' AND NEW.state = 'COUNTED')
       OR (OLD.state = 'COUNTED' AND NEW.state IN ('READY_FOR_ITEMIZATION', 'RECONCILIATION_REQUIRED'))
       OR (OLD.state = 'RECONCILIATION_REQUIRED' AND NEW.state = 'READY_FOR_ITEMIZATION')
       OR (OLD.state = 'READY_FOR_ITEMIZATION' AND NEW.state = 'RECONCILIATION_REQUIRED')
       OR (OLD.state = 'READY_FOR_ITEMIZATION' AND NEW.state = 'ITEMIZING')
       OR (OLD.state = 'ITEMIZING' AND NEW.state = 'CLOSED')
       OR (OLD.state = 'ITEMIZING' AND NEW.state = 'RECONCILIATION_REQUIRED' AND reversal)
       OR (OLD.state = 'CLOSED' AND NEW.state = 'ITEMIZING')
     ) THEN
    RAISE EXCEPTION 'an intake moves from AWAITING_COUNT to COUNTED, from COUNTED to READY_FOR_ITEMIZATION or RECONCILIATION_REQUIRED, from RECONCILIATION_REQUIRED to READY_FOR_ITEMIZATION and back when a condition is found, then to ITEMIZING and CLOSED, and a closed one is reopened to ITEMIZING, and no other way' USING ERRCODE = '23514';
  END IF;

  -- The count (S1.33; state-machines.md section 7). The comparison is the database's, for every writer, and the moment of the first count is the database's, whatever the writer gave. A blind count's
  -- difference is the physical count minus the declaration; a photo intake's count is the number of its parcels that arrived and its difference is that number minus the number expected (the door photos).
  IF NEW.physical_count IS NOT NULL AND (OLD.physical_count IS NULL OR count_moved) THEN
    IF NEW.receiving_mode = 'PHOTO_CHECK_IN' THEN
      SELECT * INTO facts FROM melarc.intake_parcel_facts(NEW.id);
      IF NEW.physical_count IS DISTINCT FROM facts.arrived
         OR NEW.count_difference IS DISTINCT FROM NEW.physical_count - facts.expected
         OR NEW.count_variance IS DISTINCT FROM (
           CASE WHEN NEW.physical_count = facts.expected THEN 'MATCH'
                WHEN NEW.physical_count < facts.expected THEN 'SHORT'
                ELSE 'OVER' END) THEN
        RAISE EXCEPTION 'a photo intake is counted by its parcels: its count is the number that arrived, and its difference and its variance are that number against the number expected' USING ERRCODE = '23514';
      END IF;
    ELSIF NEW.count_difference IS DISTINCT FROM NEW.physical_count - OLD.rider_declared_count
       OR NEW.count_variance IS DISTINCT FROM (
         CASE WHEN NEW.physical_count = OLD.rider_declared_count THEN 'MATCH'
              WHEN NEW.physical_count < OLD.rider_declared_count THEN 'SHORT'
              ELSE 'OVER' END) THEN
      RAISE EXCEPTION 'a count is compared with the declaration by the database: its difference and its variance are that comparison' USING ERRCODE = '23514';
    END IF;
    IF OLD.physical_count IS NULL THEN
      NEW.counted_at := pg_catalog.clock_timestamp();
    END IF;
  END IF;

  -- The System's move out of COUNTED: a count with a variance, a zero declaration or a finding of condition goes to reconciliation and is not cleared for itemization; a clean one is cleared and is not sent to
  -- reconciliation. A photo intake is clean only if, besides, no parcel is missing and no extra stands.
  IF OLD.state = 'COUNTED' AND NEW.state IS DISTINCT FROM OLD.state THEN
    routed_clean := OLD.count_variance IS NOT DISTINCT FROM 'MATCH' AND OLD.rider_declared_count > 0 AND OLD.condition = 'OK';
    IF OLD.receiving_mode = 'PHOTO_CHECK_IN' THEN
      SELECT * INTO facts FROM melarc.intake_parcel_facts(NEW.id);
      routed_clean := routed_clean AND facts.missing = 0 AND facts.extras = 0;
    END IF;
    IF NOT routed_clean THEN
      IF NEW.state = 'READY_FOR_ITEMIZATION' THEN
        RAISE EXCEPTION 'a count with a variance, a zero declaration or a finding is not cleared for itemization' USING ERRCODE = '23514';
      END IF;
    ELSIF NEW.state = 'RECONCILIATION_REQUIRED' THEN
      RAISE EXCEPTION 'a clean count is not sent to reconciliation' USING ERRCODE = '23514';
    END IF;
  END IF;

  -- A count that changes after it was made (Run D): a senior's correction routes the intake again by the same rule, and a found parcel or an extra changes the count of an intake in reconciliation and
  -- leaves it there (a senior closes the case even when nothing is missing any more).
  IF OLD.physical_count IS NOT NULL AND count_moved THEN
    routed_clean := NEW.count_variance IS NOT DISTINCT FROM 'MATCH' AND NEW.rider_declared_count > 0 AND NEW.condition = 'OK';
    IF NEW.receiving_mode = 'PHOTO_CHECK_IN' THEN
      SELECT * INTO facts FROM melarc.intake_parcel_facts(NEW.id);
      routed_clean := routed_clean AND facts.missing = 0 AND facts.extras = 0;
    END IF;
    IF reversal THEN
      NULL;
    ELSIF act_key = 'hub.osd.adjudicate' THEN
      IF NEW.state IS DISTINCT FROM (CASE WHEN routed_clean THEN 'READY_FOR_ITEMIZATION' ELSE 'RECONCILIATION_REQUIRED' END) THEN
        RAISE EXCEPTION 'a correction routes the intake again: cleared for itemization when it is clean, in reconciliation when it is not' USING ERRCODE = '23514';
      END IF;
    ELSIF OLD.state <> 'RECONCILIATION_REQUIRED' OR NEW.state IS DISTINCT FROM OLD.state THEN
      RAISE EXCEPTION 'a parcel that is found, or an extra, changes the count of an intake in reconciliation and leaves it there' USING ERRCODE = '23514';
    END IF;
  END IF;

  -- The condition (S1.34; state-machines.md section 7). It is found after the count and before itemization starts, for every writer: an intake that is being itemized or is closed keeps the condition it has. A
  -- photo intake's parcel may have a condition found while the vendor's check-in is open (never to put it back to OK). An intake cleared for itemization goes back to reconciliation only with a condition that is
  -- not OK (the finding that sends it) or with a count that a correction changed.
  IF NEW.condition IS DISTINCT FROM OLD.condition THEN
    IF OLD.state IN ('READY_FOR_ITEMIZATION', 'RECONCILIATION_REQUIRED') THEN
      NULL;
    ELSIF OLD.state = 'AWAITING_COUNT' AND OLD.receiving_mode = 'PHOTO_CHECK_IN' AND NEW.condition <> 'OK' THEN
      NULL;
    ELSE
      RAISE EXCEPTION 'a condition is found after the count and before itemization starts' USING ERRCODE = '23514';
    END IF;
  END IF;
  IF OLD.state = 'READY_FOR_ITEMIZATION' AND NEW.state = 'RECONCILIATION_REQUIRED' AND NEW.condition = 'OK' AND NOT count_moved THEN
    RAISE EXCEPTION 'an intake cleared for itemization goes back to reconciliation for a condition that is not OK' USING ERRCODE = '23514';
  END IF;

  -- The receive lock (S1.32; state-machines.md section 7, "acquire receive lock"). A lock that is taken, kept or refreshed is for an intake that is waiting for its count, before and after the write.
  -- Another receiver takes a held lock over only after the idle time of the hub on the database's clock, and a hub that has none (or none that is usable) offers no takeover. The moment is the
  -- database's, whatever the writer gave. Clearing the lock (both columns null, which the check of the table keeps together) is not judged here: the count that follows, or an operator, may release it. Run D:
  -- the moment the CURRENT holder first took the lock (lock_opened_at) is given with the lock, kept through the holder's own refreshes, and never a writer's.
  IF NEW.active_receiver_id IS DISTINCT FROM OLD.active_receiver_id OR NEW.lock_acquired_at IS DISTINCT FROM OLD.lock_acquired_at THEN
    IF NEW.active_receiver_id IS NOT NULL THEN
      IF OLD.state <> 'AWAITING_COUNT' OR NEW.state <> 'AWAITING_COUNT' THEN
        RAISE EXCEPTION 'the receive lock is taken on an intake that is waiting for its count' USING ERRCODE = '23514';
      END IF;
      IF OLD.active_receiver_id IS NOT NULL AND NEW.active_receiver_id IS DISTINCT FROM OLD.active_receiver_id THEN
        idle_minutes := melarc.intake_lock_idle_ttl_minutes(NEW.responsible_hub_id);
        IF idle_minutes IS NULL OR OLD.lock_acquired_at > pg_catalog.clock_timestamp() - pg_catalog.make_interval(mins => idle_minutes) THEN
          RAISE EXCEPTION 'the receive lock of another receiver is taken over only after it has been idle for the time of the hub' USING ERRCODE = '23514';
        END IF;
      END IF;
      NEW.lock_acquired_at := pg_catalog.clock_timestamp();
      IF OLD.active_receiver_id IS NULL OR OLD.active_receiver_id IS DISTINCT FROM NEW.active_receiver_id THEN
        NEW.lock_opened_at := NEW.lock_acquired_at;
      ELSE
        NEW.lock_opened_at := coalesce(OLD.lock_opened_at, OLD.lock_acquired_at);
      END IF;
    ELSE
      NEW.lock_opened_at := NULL;
    END IF;
  ELSE
    NEW.lock_opened_at := OLD.lock_opened_at;
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
-- The key and the reasons reach a database the seed filled before them (a database not yet seeded gets them from the seed, tools/seed, which writes the same rows; this does nothing there, and nothing
-- when run again). The reasons of PICKUP_RUN_CLOSE are DRAFTED and shown to the Product Owner, whose words they are; all are MELARC's to answer for, and only OTHER asks for a note.
DO $close_in_the_hubs_name$
DECLARE
  previous_type text := coalesce(pg_catalog.current_setting('melarc.principal_type', true), '');
  previous_capability text := coalesce(pg_catalog.current_setting('melarc.task_capability', true), '');
  seeded_bundle record;
  merged jsonb;
  outcome jsonb;
BEGIN
  PERFORM melarc.lock_policy_keys(
    ARRAY[
      '5eed0001-0000-4000-8000-000000000001',
      '5eed0001-0000-4000-8000-000000000002',
      '5eed0001-0000-4000-8000-000000000003',
      '5eed0001-0000-4000-8000-000000000004',
      '5eed0001-0000-4000-8000-000000000005',
      '5eed0001-0000-4000-8000-000000000006'
    ]::uuid[],
    ARRAY[]::text[]
  );

  PERFORM pg_catalog.set_config('melarc.principal_type', 'SYSTEM', true);
  PERFORM pg_catalog.set_config('melarc.task_capability', 'seed', true);
  IF EXISTS (SELECT 1 FROM public.permission) THEN
    INSERT INTO public.permission (key, domain)
    SELECT 'hub.handover.record', 'hub'
     WHERE NOT EXISTS (SELECT 1 FROM public.permission WHERE key = 'hub.handover.record');
  END IF;
  IF EXISTS (SELECT 1 FROM public.reason_code) THEN
    INSERT INTO public.reason_code (
      code, domain, valid_checkpoints, label, requires_note, requires_photo, requires_contact_attempt, requires_approval,
      attribution, consumes_delivery_attempt, requires_ops_review, requires_escalation, active, permitted_operations
    )
    SELECT v.code, 'PICKUP_RUN_CLOSE', NULL::text[], v.label, v.requires_note, false, false, false, 'MELARC', false, false, false, true, NULL::text[]
      FROM (VALUES
        ('RIDER_VEHICLE_BREAKDOWN', 'Rider vehicle breakdown', false),
        ('RIDER_UNWELL_OR_INJURED', 'Rider unwell or injured', false),
        ('RIDER_UNREACHABLE', 'Rider unreachable', false),
        ('PARCELS_BROUGHT_TO_HUB_BY_STAFF', 'Parcels brought to hub by staff', false),
        ('CUSTODY_COUNT_WRONG', 'Custody count wrong', false),
        ('RUN_CLOSED_FOR_ANOTHER_REASON', 'Run closed for another reason', true)
      ) AS v(code, label, requires_note)
     WHERE NOT EXISTS (SELECT 1 FROM public.reason_code AS r WHERE r.code = v.code);
  END IF;

  PERFORM pg_catalog.set_config('melarc.task_capability', 'policy_change', true);
  FOR seeded_bundle IN
    SELECT b.id, b.audience FROM public.role_bundle AS b ORDER BY b.id
  LOOP
    WITH added(bundle_id, permission_key, hub_scope, ownership_scope, tier) AS (
      VALUES
        ('5eed0001-0000-4000-8000-000000000002'::uuid, 'hub.handover.record', 'own', 'any', 'S'),
        ('5eed0001-0000-4000-8000-000000000003'::uuid, 'hub.handover.record', 'all', 'any', 'P')
    ), content AS (
      SELECT g.permission_key, g.hub_scope, g.ownership_scope, g.tier
        FROM public.role_bundle_grant AS g
       WHERE g.bundle_id = seeded_bundle.id
      UNION ALL
      SELECT a.permission_key, a.hub_scope, a.ownership_scope, a.tier
        FROM added AS a
       WHERE a.bundle_id = seeded_bundle.id
         AND EXISTS (SELECT 1 FROM public.permission AS p WHERE p.key = a.permission_key)
         AND NOT EXISTS (
           SELECT 1 FROM public.role_bundle_grant AS held
            WHERE held.bundle_id = seeded_bundle.id AND held.permission_key = a.permission_key
         )
    )
    SELECT coalesce(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
             'permission_key', c.permission_key,
             'hub_scope', c.hub_scope,
             'ownership_scope', c.ownership_scope,
             'tier', c.tier)), '[]'::jsonb)
      INTO merged
      FROM content AS c;

    outcome := melarc.change_role_bundle(seeded_bundle.id, NULL, merged, 'release-slice-001#close-in-the-hubs-name');
    IF outcome->>'kind' NOT IN ('ADDITION', 'NONE') THEN
      RAISE EXCEPTION 'the grants of the close in the hub''s name only add: the primitive answered % for a bundle', outcome->>'kind'
        USING ERRCODE = '55000';
    END IF;
  END LOOP;

  PERFORM pg_catalog.set_config('melarc.principal_type', previous_type, true);
  PERFORM pg_catalog.set_config('melarc.task_capability', previous_capability, true);
END
$close_in_the_hubs_name$;
