CREATE TABLE "pickup_intake_reopen" (
	"id" uuid PRIMARY KEY NOT NULL,
	"pickup_intake_id" uuid NOT NULL,
	"responsible_hub_id" uuid NOT NULL,
	"sequence" integer NOT NULL,
	"reopened_at" timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
	"reopened_by" uuid NOT NULL,
	"reason" text NOT NULL,
	"closed_at" timestamp with time zone NOT NULL,
	"closed_by" uuid NOT NULL,
	"parity_exception_id" uuid,
	"parity_exception_note" text,
	CONSTRAINT "pickup_intake_reopen_sequence_positive" CHECK ("pickup_intake_reopen"."sequence" >= 1),
	CONSTRAINT "pickup_intake_reopen_reason_not_blank" CHECK (length(btrim("pickup_intake_reopen"."reason")) > 0),
	CONSTRAINT "pickup_intake_reopen_parity_whole" CHECK (("pickup_intake_reopen"."parity_exception_id" IS NULL) = ("pickup_intake_reopen"."parity_exception_note" IS NULL))
);
--> statement-breakpoint
ALTER TABLE "pickup_intake" ADD COLUMN "reopen_count" integer DEFAULT 0 NOT NULL;--> statement-breakpoint
ALTER TABLE "pickup_intake_reopen" ADD CONSTRAINT "pickup_intake_reopen_intake_fkey" FOREIGN KEY ("pickup_intake_id","responsible_hub_id") REFERENCES "public"."pickup_intake"("id","responsible_hub_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "pickup_intake_reopen_sequence_key" ON "pickup_intake_reopen" USING btree ("pickup_intake_id","sequence");--> statement-breakpoint
ALTER TABLE "pickup_intake" ADD CONSTRAINT "pickup_intake_reopen_count_nonnegative" CHECK ("pickup_intake"."reopen_count" >= 0);

--> statement-breakpoint
-- THE HAND-WRITTEN PART. S1 STAGE 5, ITEM 2 (D-CL9, OB-S1-151; the Product Owner's decisions of 22 November, 5 December and 9 December 2026): A CLOSED INTAKE IS REOPENED BY SENIOR OPS AT ITS OWN HUB AND BY THE
-- PLATFORM ADMIN AT EVERY HUB, WITH A REASON IN WORDS; THE ORIGINAL CLOSE IS KEPT; THE VENDOR'S SUMMARY IS VERSIONED AND A REOPEN NEVER RESENDS THE FIRST NOTICE. Everything above is generated (drizzle-kit, from the
-- schemas): the record of a reopen and the intake's count of them. Applied as melarc_migration_elevated, a member of melarc_owner (MIGRATION_AND_SEEDING.md section 5.1). The key's grants are in 0192, a file of
-- its own that may run again (the grant migrations' rule).
--
--   1. THE RECORD. `pickup_intake_reopen` is appended and never changed or removed, for every writer (its guard). It holds the close that the reopen undoes, whole, because the intake's own close facts are written
--      once and are cleared by the reopen: the first close and every later one can be told afterwards.
--   2. THE OPERATION. `melarc.reopen_intake` is the one writer of a reopen. It judges the caller as the officer who holds the key, the reason in words (`REASON_REQUIRED`), that the intake is closed
--      (`STATE_CONFLICT`, rule `not_closed`) and that nothing downstream stands in the way, by the tests of the reversal of an arrival (0115): an order that has been paid for or reserved (`order_progressed`),
--      one that has been dispatched, that is on a delivery run that has been sent or later (`order_dispatched`: a recipient who has been called and has confirmed is not that: the Product Owner, 9 December
--      2026), and a payer correction waiting for a decision (`correction_open`). Then it appends the record and moves the intake to ITEMIZING with its close facts cleared and its count of reopens one higher.
--   3. THE GUARD OF THE CLOSE FACTS, restated from its last definition (0119): the facts of a close are still made once, with the move from ITEMIZING to CLOSED; and now cleared only by a reopen, which the guard
--      lets pass only to ITEMIZING, under the key, with the record of the reopen standing in the same transaction and holding the very facts the move clears. The count of reopens moves with a reopen and nothing else.
--   4. THE CLOSE, restated from its last definition (0173): a close that follows a reopen makes the intake's records as every close does (the call of each doorstep order, once: ON CONFLICT) and writes no second
--      `intake.completed` envelope, so that the sender or the vendor is not told again that the intake is complete (the Product Owner, 22 November 2026: a reopen never resends the first notice; whether a
--      correction deserves a notice of its own is a later decision).
--   5. THE SUMMARY, restated from its last definition (0129) with its version: the number of reopens and one. A reopened intake is not CLOSED, so the summary is not shown while it is reopened, as for any intake
--      that is not closed; the corrected one is shown, as version 2, after the new close. The function's answer gains a column, so it is dropped and made again.
--   6. THE POLICIES AND THE THREE READ FUNCTIONS OF THE KEY. The officer who reopens reads the intake as the officers who close it do (the intake, its parcels and findings, the run, and the names, the run codes and
--      the declaration of a counted intake, which are functions of the database that name the keys that may read them: restated from their last definition (0112) with the key added). The operation itself reads
--      and moves the intake, and reads the orders and the payer corrections, as the owner under the key.

CREATE OR REPLACE FUNCTION melarc.pickup_intake_reopen_guard() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp AS $$
BEGIN
  RAISE EXCEPTION 'the record of a reopen is appended and never changed or removed' USING ERRCODE = '23514';
END
$$;
--> statement-breakpoint
ALTER FUNCTION melarc.pickup_intake_reopen_guard() OWNER TO melarc_owner;
--> statement-breakpoint
REVOKE ALL ON FUNCTION melarc.pickup_intake_reopen_guard() FROM PUBLIC;
--> statement-breakpoint
ALTER TABLE "pickup_intake_reopen" OWNER TO melarc_owner;
--> statement-breakpoint
ALTER TABLE "pickup_intake_reopen" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "pickup_intake_reopen" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE TRIGGER "pickup_intake_reopen_guard" BEFORE UPDATE OR DELETE ON "pickup_intake_reopen"
  FOR EACH ROW EXECUTE FUNCTION melarc.pickup_intake_reopen_guard();
--> statement-breakpoint
CREATE POLICY "pickup_intake_reopen_select" ON "pickup_intake_reopen" FOR SELECT USING (
  CASE melarc.principal_type()
    WHEN 'STAFF' THEN coalesce(current_setting('melarc.authorization_key', true), '') = 'hub.intake.reopen'
      AND (melarc.hub_scope_mode() = 'ALL' OR "pickup_intake_reopen"."responsible_hub_id" = ANY (melarc.authorized_hub_ids()))
    ELSE false
  END
);
--> statement-breakpoint
CREATE POLICY "pickup_intake_reopen_insert" ON "pickup_intake_reopen" FOR INSERT WITH CHECK (
  CASE melarc.principal_type()
    WHEN 'STAFF' THEN current_user = 'melarc_owner' AND coalesce(current_setting('melarc.authorization_key', true), '') = 'hub.intake.reopen'
      AND "pickup_intake_reopen"."reopened_by" = melarc.current_principal_id()
      AND (melarc.hub_scope_mode() = 'ALL' OR "pickup_intake_reopen"."responsible_hub_id" = ANY (melarc.authorized_hub_ids()))
    ELSE false
  END
);
--> statement-breakpoint
GRANT SELECT ON "pickup_intake_reopen" TO melarc_api_runtime;
--> statement-breakpoint

-- WHAT THE OFFICER OF THE KEY READS, as the officers of the close read it.
CREATE POLICY "pickup_intake_reopen_read" ON "pickup_intake" FOR SELECT USING (
  CASE melarc.principal_type()
    WHEN 'STAFF' THEN coalesce(current_setting('melarc.authorization_key', true), '') = 'hub.intake.reopen'
      AND (melarc.hub_scope_mode() = 'ALL' OR "pickup_intake"."responsible_hub_id" = ANY (melarc.authorized_hub_ids()))
    ELSE false
  END
);
--> statement-breakpoint
CREATE POLICY "pickup_intake_reopen_lock" ON "pickup_intake" FOR UPDATE USING (
  CASE melarc.principal_type()
    WHEN 'STAFF' THEN coalesce(current_setting('melarc.authorization_key', true), '') = 'hub.intake.reopen'
      AND (melarc.hub_scope_mode() = 'ALL' OR "pickup_intake"."responsible_hub_id" = ANY (melarc.authorized_hub_ids()))
    ELSE false
  END
) WITH CHECK (
  CASE melarc.principal_type()
    WHEN 'STAFF' THEN false
    ELSE false
  END
);
--> statement-breakpoint
CREATE POLICY "pickup_intake_reopen_move" ON "pickup_intake" FOR UPDATE USING (
  CASE melarc.principal_type()
    WHEN 'STAFF' THEN current_user = 'melarc_owner' AND coalesce(current_setting('melarc.authorization_key', true), '') = 'hub.intake.reopen'
      AND (melarc.hub_scope_mode() = 'ALL' OR "pickup_intake"."responsible_hub_id" = ANY (melarc.authorized_hub_ids()))
    ELSE false
  END
) WITH CHECK (
  CASE melarc.principal_type()
    WHEN 'STAFF' THEN current_user = 'melarc_owner' AND coalesce(current_setting('melarc.authorization_key', true), '') = 'hub.intake.reopen'
      AND (melarc.hub_scope_mode() = 'ALL' OR "pickup_intake"."responsible_hub_id" = ANY (melarc.authorized_hub_ids()))
    ELSE false
  END
);
--> statement-breakpoint
CREATE POLICY "intake_parcel_reopen_read" ON "intake_parcel" FOR SELECT USING (
  CASE melarc.principal_type()
    WHEN 'STAFF' THEN coalesce(current_setting('melarc.authorization_key', true), '') = 'hub.intake.reopen'
      AND (melarc.hub_scope_mode() = 'ALL' OR "intake_parcel"."responsible_hub_id" = ANY (melarc.authorized_hub_ids()))
    ELSE false
  END
);
--> statement-breakpoint
CREATE POLICY "pickup_intake_finding_reopen_read" ON "pickup_intake_finding" FOR SELECT USING (
  CASE melarc.principal_type()
    WHEN 'STAFF' THEN coalesce(current_setting('melarc.authorization_key', true), '') = 'hub.intake.reopen'
      AND (melarc.hub_scope_mode() = 'ALL' OR "pickup_intake_finding"."responsible_hub_id" = ANY (melarc.authorized_hub_ids()))
    ELSE false
  END
);
--> statement-breakpoint
CREATE POLICY "pickup_manifest_reopen_read" ON "pickup_manifest" FOR SELECT USING (
  CASE melarc.principal_type()
    WHEN 'STAFF' THEN coalesce(current_setting('melarc.authorization_key', true), '') = 'hub.intake.reopen'
      AND (melarc.hub_scope_mode() = 'ALL' OR "pickup_manifest"."responsible_hub_id" = ANY (melarc.authorized_hub_ids()))
      AND melarc.run_has_intake("pickup_manifest"."id")
    ELSE false
  END
);
--> statement-breakpoint
CREATE POLICY "pickup_stop_reopen_read" ON "pickup_stop" FOR SELECT USING (
  CASE melarc.principal_type()
    WHEN 'STAFF' THEN current_user = 'melarc_owner' AND coalesce(current_setting('melarc.authorization_key', true), '') = 'hub.intake.reopen'
      AND (melarc.hub_scope_mode() = 'ALL' OR "pickup_stop"."responsible_hub_id" = ANY (melarc.authorized_hub_ids()))
    ELSE false
  END
);
--> statement-breakpoint
CREATE POLICY "collection_parcel_photo_reopen_read" ON "collection_parcel_photo" FOR SELECT USING (
  CASE melarc.principal_type()
    WHEN 'STAFF' THEN current_user = 'melarc_owner' AND coalesce(current_setting('melarc.authorization_key', true), '') = 'hub.intake.reopen'
      AND (melarc.hub_scope_mode() = 'ALL' OR "collection_parcel_photo"."responsible_hub_id" = ANY (melarc.authorized_hub_ids()))
    ELSE false
  END
);
--> statement-breakpoint
CREATE POLICY "order_reopen_read" ON "order" FOR SELECT USING (
  CASE melarc.principal_type()
    WHEN 'STAFF' THEN current_user = 'melarc_owner' AND coalesce(current_setting('melarc.authorization_key', true), '') = 'hub.intake.reopen'
      AND (melarc.hub_scope_mode() = 'ALL' OR "order"."responsible_hub_id" = ANY (melarc.authorized_hub_ids()))
    ELSE false
  END
);
--> statement-breakpoint
CREATE POLICY "payer_correction_reopen_read" ON "payer_correction" FOR SELECT USING (
  CASE melarc.principal_type()
    WHEN 'STAFF' THEN current_user = 'melarc_owner' AND coalesce(current_setting('melarc.authorization_key', true), '') = 'hub.intake.reopen'
      AND (melarc.hub_scope_mode() = 'ALL' OR "payer_correction"."responsible_hub_id" = ANY (melarc.authorized_hub_ids()))
    ELSE false
  END
);
--> statement-breakpoint

-- THE THREE READ FUNCTIONS THAT NAME THE KEYS OF THE READERS OF INTAKES, restated from their last definition (0112) with the key of the reopen added.
CREATE OR REPLACE FUNCTION melarc.receiving_names(p_intake_ids uuid[])
RETURNS TABLE (party text, party_id uuid, intake_id uuid, display_name text)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  previous_type text := coalesce(pg_catalog.current_setting('melarc.principal_type', true), '');
  previous_capability text := coalesce(pg_catalog.current_setting('melarc.task_capability', true), '');
  rider_ids uuid[];
  staff_ids uuid[];
BEGIN
  IF melarc.principal_type() IS DISTINCT FROM 'STAFF'
     OR coalesce(pg_catalog.current_setting('melarc.authorization_key', true), '') NOT IN ('hub.read', 'hub.intake.count', 'hub.osd.adjudicate', 'hub.intake.itemize', 'hub.intake.close', 'hub.intake.close_exception', 'hub.intake.reopen') THEN
    RAISE EXCEPTION 'the names of the receiving side are read by staff that read intakes, and by nobody else' USING ERRCODE = '42501';
  END IF;
  IF p_intake_ids IS NULL OR pg_catalog.cardinality(p_intake_ids) > 1000 THEN
    RAISE EXCEPTION 'the names are asked for at most a thousand intakes at a time' USING ERRCODE = '22023';
  END IF;
  -- As the caller: the vendors, from the stops' snapshots, and the ids of the riders and of the officers that appear on the intakes the caller may see.
  RETURN QUERY
    SELECT 'VENDOR'::text, NULL::uuid, i.id, s.pickup_summary ->> 'sender_display_name'
      FROM public.pickup_intake AS i
      JOIN public.pickup_stop AS s ON s.pickup_manifest_id = i.pickup_manifest_id AND s.pickup_request_id = i.pickup_request_id
     WHERE i.id = ANY (p_intake_ids) AND pg_catalog.btrim(coalesce(s.pickup_summary ->> 'sender_display_name', '')) <> ''
     ORDER BY i.id;
  SELECT coalesce(pg_catalog.array_agg(DISTINCT i.handed_over_by), ARRAY[]::uuid[]) INTO rider_ids
    FROM public.pickup_intake AS i WHERE i.id = ANY (p_intake_ids);
  SELECT coalesce(pg_catalog.array_agg(DISTINCT x.actor), ARRAY[]::uuid[]) INTO staff_ids FROM (
    SELECT i.counted_by AS actor FROM public.pickup_intake AS i WHERE i.id = ANY (p_intake_ids)
    UNION
    SELECT i.active_receiver_id FROM public.pickup_intake AS i WHERE i.id = ANY (p_intake_ids)
    UNION
    SELECT p.arrived_by FROM public.intake_parcel AS p WHERE p.pickup_intake_id = ANY (p_intake_ids)
    UNION
    SELECT f.recorded_by FROM public.pickup_intake_finding AS f WHERE f.pickup_intake_id = ANY (p_intake_ids)
  ) AS x WHERE x.actor IS NOT NULL;
  -- As the system, for the one statement of each kind that reads the names of those ids and no other column.
  PERFORM pg_catalog.set_config('melarc.principal_type', 'SYSTEM', true);
  PERFORM pg_catalog.set_config('melarc.task_capability', 'receiving_names', true);
  RETURN QUERY SELECT 'RIDER'::text, r.id, NULL::uuid, r.full_name FROM public.rider_identity AS r WHERE r.id = ANY (rider_ids) ORDER BY r.id;
  RETURN QUERY SELECT 'STAFF'::text, t.id, NULL::uuid, t.full_name FROM public.staff_identity AS t WHERE t.id = ANY (staff_ids) ORDER BY t.id;
  PERFORM pg_catalog.set_config('melarc.principal_type', previous_type, true);
  PERFORM pg_catalog.set_config('melarc.task_capability', previous_capability, true);
  RETURN;
END
$$;
--> statement-breakpoint
ALTER FUNCTION melarc.receiving_names(uuid[]) OWNER TO melarc_owner;
--> statement-breakpoint
REVOKE ALL ON FUNCTION melarc.receiving_names(uuid[]) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION melarc.receiving_names(uuid[]) TO melarc_api_runtime;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION melarc.receiving_run_codes(p_manifest_ids uuid[])
RETURNS TABLE (manifest_id uuid, run_code text, service_date date)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
BEGIN
  IF melarc.principal_type() IS DISTINCT FROM 'STAFF'
     OR coalesce(pg_catalog.current_setting('melarc.authorization_key', true), '') NOT IN ('hub.read', 'hub.intake.count', 'hub.osd.adjudicate', 'hub.intake.itemize', 'hub.intake.close', 'hub.intake.close_exception', 'hub.intake.reopen') THEN
    RAISE EXCEPTION 'the codes of runs are read by staff that read intakes, and by nobody else' USING ERRCODE = '42501';
  END IF;
  IF p_manifest_ids IS NULL OR pg_catalog.cardinality(p_manifest_ids) > 1000 THEN
    RAISE EXCEPTION 'the codes are asked for at most a thousand runs at a time' USING ERRCODE = '22023';
  END IF;
  RETURN QUERY SELECT m.id, m.code, m.service_date FROM public.pickup_manifest AS m WHERE m.id = ANY (p_manifest_ids) ORDER BY m.id;
END
$$;
--> statement-breakpoint
ALTER FUNCTION melarc.receiving_run_codes(uuid[]) OWNER TO melarc_owner;
--> statement-breakpoint
REVOKE ALL ON FUNCTION melarc.receiving_run_codes(uuid[]) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION melarc.receiving_run_codes(uuid[]) TO melarc_api_runtime;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION melarc.hub_intake_after_count(p_intake_ids uuid[]) RETURNS TABLE (intake_id uuid, rider_declared_count integer, parcel_photo_ids uuid[])
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
BEGIN
  IF melarc.principal_type() IS DISTINCT FROM 'STAFF'
     OR coalesce(pg_catalog.current_setting('melarc.authorization_key', true), '') NOT IN ('hub.read', 'hub.intake.count', 'hub.osd.adjudicate', 'hub.intake.itemize', 'hub.intake.close', 'hub.intake.close_exception', 'hub.intake.reopen') THEN
    RAISE EXCEPTION 'the declaration of a counted intake is read by staff that read intakes, and by nobody else' USING ERRCODE = '42501';
  END IF;
  RETURN QUERY
    SELECT i.id, i.rider_declared_count,
           coalesce(
             (SELECT pg_catalog.array_agg(p.evidence_id ORDER BY p.attached_at, p.evidence_id)
                FROM public.pickup_stop AS s
                JOIN public.collection_parcel_photo AS p ON p.pickup_stop_id = s.id
               WHERE s.pickup_manifest_id = i.pickup_manifest_id AND s.pickup_request_id = i.pickup_request_id),
             ARRAY[]::uuid[])
      FROM public.pickup_intake AS i
     WHERE i.id = ANY (p_intake_ids) AND ((i.state <> 'AWAITING_COUNT' AND i.physical_count IS NOT NULL) OR i.receiving_mode = 'PHOTO_CHECK_IN')
     ORDER BY i.id;
END
$$;
--> statement-breakpoint
ALTER FUNCTION melarc.hub_intake_after_count(uuid[]) OWNER TO melarc_owner;
--> statement-breakpoint
REVOKE ALL ON FUNCTION melarc.hub_intake_after_count(uuid[]) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION melarc.hub_intake_after_count(uuid[]) TO melarc_api_runtime;
--> statement-breakpoint
-- THE GUARD OF THE CLOSE FACTS, restated from its last definition (0119): the clearing of a close by a reopen, and the count of reopens.
CREATE OR REPLACE FUNCTION melarc.pickup_intake_close_guard() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  act_key text := coalesce(pg_catalog.current_setting('melarc.authorization_key', true), '');
  ordered integer;
  unpriced integer;
BEGIN
  -- THE COUNT OF REOPENS moves by one with a reopen of a closed intake, and with nothing else.
  IF NEW.reopen_count IS DISTINCT FROM OLD.reopen_count
     AND NOT (act_key = 'hub.intake.reopen' AND OLD.state = 'CLOSED' AND NEW.state = 'ITEMIZING' AND NEW.reopen_count = OLD.reopen_count + 1) THEN
    RAISE EXCEPTION 'the count of reopens moves by one with the reopen of a closed intake, and with nothing else' USING ERRCODE = '23514';
  END IF;
  -- THE REOPEN: the one way out of CLOSED. Only to ITEMIZING, only by the officer who holds the key of the reopen, with the facts of the close cleared and kept whole in the record of the reopen made in this
  -- transaction (its sequence the intake's new count, its facts the ones this move clears, its officer the one acting).
  IF OLD.state = 'CLOSED' AND NEW.state IS DISTINCT FROM 'CLOSED' THEN
    IF act_key <> 'hub.intake.reopen' OR NEW.state <> 'ITEMIZING' THEN
      RAISE EXCEPTION 'a closed intake is reopened to ITEMIZING by the officer who holds the key of the reopen, and in no other way' USING ERRCODE = '23514';
    END IF;
    IF NEW.closed_at IS NOT NULL OR NEW.closed_by IS NOT NULL OR NEW.parity_exception_id IS NOT NULL OR NEW.parity_exception_note IS NOT NULL THEN
      RAISE EXCEPTION 'a reopen clears the facts of the close' USING ERRCODE = '23514';
    END IF;
    IF NEW.reopen_count IS DISTINCT FROM OLD.reopen_count + 1 OR NOT EXISTS (
      SELECT 1 FROM public.pickup_intake_reopen AS r
       WHERE r.pickup_intake_id = NEW.id AND r.sequence = NEW.reopen_count AND r.reopened_by = melarc.current_principal_id()
         AND r.closed_at IS NOT DISTINCT FROM OLD.closed_at AND r.closed_by IS NOT DISTINCT FROM OLD.closed_by
         AND r.parity_exception_id IS NOT DISTINCT FROM OLD.parity_exception_id AND r.parity_exception_note IS NOT DISTINCT FROM OLD.parity_exception_note
    ) THEN
      RAISE EXCEPTION 'the close that a reopen undoes is kept whole in the record of the reopen' USING ERRCODE = '23514';
    END IF;
    RETURN NEW;
  END IF;
  IF NEW.closed_at IS NOT DISTINCT FROM OLD.closed_at AND NEW.closed_by IS NOT DISTINCT FROM OLD.closed_by
     AND NEW.parity_exception_id IS NOT DISTINCT FROM OLD.parity_exception_id AND NEW.parity_exception_note IS NOT DISTINCT FROM OLD.parity_exception_note
     AND NOT (NEW.state = 'CLOSED' AND OLD.state IS DISTINCT FROM 'CLOSED') THEN
    RETURN NEW;
  END IF;
  IF NOT (NEW.state = 'CLOSED' AND OLD.state = 'ITEMIZING') THEN
    RAISE EXCEPTION 'the facts of a close are made once, with the move from ITEMIZING to CLOSED, and never changed' USING ERRCODE = '23514';
  END IF;
  IF OLD.closed_at IS NOT NULL THEN
    RAISE EXCEPTION 'the facts of a close are made once and never changed' USING ERRCODE = '23514';
  END IF;
  IF act_key NOT IN ('hub.intake.close', 'hub.intake.close_exception') THEN
    RAISE EXCEPTION 'an intake is closed by the officer who holds the key of the close' USING ERRCODE = '23514';
  END IF;
  IF NEW.closed_at IS NULL OR NEW.closed_by IS NULL OR NEW.closed_by IS DISTINCT FROM melarc.current_principal_id() THEN
    RAISE EXCEPTION 'an intake is closed in the name of the officer who closes it' USING ERRCODE = '23514';
  END IF;
  NEW.closed_at := pg_catalog.clock_timestamp();
  SELECT pg_catalog.count(*)::integer, (pg_catalog.count(*) FILTER (WHERE o.locked_at IS NULL))::integer INTO ordered, unpriced
    FROM public."order" AS o
   WHERE o.pickup_intake_id = NEW.id AND o.commercial_state IS DISTINCT FROM 'REVERSED'
     AND (o.intake_parcel_id IS NULL OR EXISTS (SELECT 1 FROM public.intake_parcel AS p WHERE p.id = o.intake_parcel_id AND p.state = 'ARRIVED'));
  -- More orders than parcels received is never closed over: the exception is for parcels that are missing an order, not for orders that have no parcel.
  IF NEW.physical_count IS NOT NULL AND ordered > NEW.physical_count THEN
    RAISE EXCEPTION 'the orders are more than the parcels the hub received' USING ERRCODE = '23514', DETAIL = 'reason=STATE_CONFLICT', HINT = 'rule=orders_exceed_received';
  END IF;
  IF unpriced > 0 THEN
    RAISE EXCEPTION 'every order of an arrived parcel has its locked price before the intake is closed' USING ERRCODE = '23514', DETAIL = 'reason=ORDER_UNPRICED', HINT = 'rule=order_unpriced';
  END IF;
  IF ordered IS DISTINCT FROM NEW.physical_count THEN
    IF NEW.parity_exception_id IS NULL THEN
      RAISE EXCEPTION 'the orders must be as many as the parcels the hub received' USING ERRCODE = '23514', DETAIL = 'reason=PARITY_NOT_MET', HINT = 'rule=parity_not_met';
    END IF;
    IF act_key <> 'hub.intake.close_exception' THEN
      RAISE EXCEPTION 'closing without parity is the approved exception, and its key is not held' USING ERRCODE = '23514', DETAIL = 'reason=INSUFFICIENT_AUTHORITY', HINT = 'rule=close_exception_required';
    END IF;
    IF pg_catalog.btrim(coalesce(NEW.parity_exception_note, '')) = '' THEN
      RAISE EXCEPTION 'closing without parity needs a reason in words' USING ERRCODE = '23514', DETAIL = 'reason=REASON_REQUIRED', HINT = 'rule=exception_note_required';
    END IF;
  ELSIF NEW.parity_exception_id IS NOT NULL THEN
    RAISE EXCEPTION 'an exception is recorded only for an intake that has not got parity' USING ERRCODE = '23514', DETAIL = 'reason=VALIDATION_FAILED', HINT = 'rule=exception_not_needed';
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
-- THE CLOSE, restated from its last definition (0173): no second `intake.completed` for an intake that has been reopened.
CREATE OR REPLACE FUNCTION melarc.close_intake(p_intake uuid, p_exception_id uuid, p_exception_note text)
RETURNS TABLE (previous_state text)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  held public.pickup_intake%ROWTYPE;
BEGIN
  IF melarc.principal_type() IS DISTINCT FROM 'STAFF'
     OR coalesce(pg_catalog.current_setting('melarc.authorization_key', true), '') NOT IN ('hub.intake.close', 'hub.intake.close_exception') THEN
    RAISE EXCEPTION 'an intake is closed by the officer who holds the key of the close' USING ERRCODE = '42501';
  END IF;
  IF (p_exception_id IS NULL) <> (p_exception_note IS NULL) THEN
    RAISE EXCEPTION 'an exception is its identifier and its reason together' USING ERRCODE = '23514';
  END IF;
  SELECT * INTO held FROM public.pickup_intake AS i WHERE i.id = p_intake FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'there is no such intake in the officer''s hubs' USING ERRCODE = '42501';
  END IF;
  IF held.state NOT IN ('READY_FOR_ITEMIZATION', 'ITEMIZING') THEN
    RAISE EXCEPTION 'an intake is closed once it is cleared for itemizing' USING ERRCODE = '23514', DETAIL = 'reason=STATE_CONFLICT',
      HINT = CASE held.state
        WHEN 'AWAITING_COUNT' THEN CASE held.receiving_mode WHEN 'PHOTO_CHECK_IN' THEN 'rule=check_in_open' ELSE 'rule=intake_not_counted' END
        WHEN 'RECONCILIATION_REQUIRED' THEN 'rule=reconciliation_open'
        WHEN 'CLOSED' THEN 'rule=already_closed'
        ELSE 'rule=intake_not_ready' END;
  END IF;
  previous_state := held.state;
  IF held.state = 'READY_FOR_ITEMIZATION' THEN
    UPDATE public.pickup_intake SET state = 'ITEMIZING' WHERE id = p_intake;
  END IF;
  UPDATE public.pickup_intake
     SET state = 'CLOSED', closed_at = pg_catalog.clock_timestamp(), closed_by = melarc.current_principal_id(),
         parity_exception_id = p_exception_id, parity_exception_note = p_exception_note
   WHERE id = p_intake;
  -- THE INTAKE IS COMPLETED (OB-S1-143): the envelope that tells the vendor or the sender is written in the transaction of the close, from the request the intake was opened for, and never from what a caller
  -- says. The lane sends it, or holds it back, on its own: a provider that is down never reopens an intake, and a wording that is not approved is held back and not sent.
  -- The close that follows a reopen writes no second envelope (D-CL9: a reopen never resends the first notice); the first close of an intake writes it, as before.
  IF held.reopen_count = 0 THEN
    INSERT INTO public.outbox (id, event_type, aggregate_type, aggregate_id, responsible_hub_id, vendor_organization_id, originating_principal_type, originating_principal_id, operation_id, correlation_id, payload)
    SELECT pg_catalog.uuidv7(), 'intake.completed', 'PICKUP_REQUEST', held.pickup_request_id, held.responsible_hub_id, r.vendor_organization_id, 'STAFF', melarc.current_principal_id(), 'closeHubIntake',
           pg_catalog.current_setting('melarc.correlation_id', true), pg_catalog.jsonb_build_object('intake', held.id)
      FROM public.pickup_request AS r WHERE r.id = held.pickup_request_id;
  END IF;
  -- THE RECORD OF THE CALL (SLICE-002, task A2): one confirmation awaiting its first call for each doorstep order the close counts, by the close's
  -- own rule of what counts (0119), in the transaction of the close. A third-party order takes no call.
  INSERT INTO public.recipient_confirmation (id, order_id, responsible_hub_id)
  SELECT pg_catalog.uuidv7(), o.id, o.responsible_hub_id
    FROM public."order" AS o
   WHERE o.pickup_intake_id = held.id AND o.lane = 'DOORSTEP' AND o.commercial_state IS DISTINCT FROM 'REVERSED'
     AND (o.intake_parcel_id IS NULL OR EXISTS (SELECT 1 FROM public.intake_parcel AS p WHERE p.id = o.intake_parcel_id AND p.state = 'ARRIVED'))
  ON CONFLICT (order_id) DO NOTHING;
  RETURN NEXT;
END
$$;
--> statement-breakpoint
ALTER FUNCTION melarc.close_intake(uuid, uuid, text) OWNER TO melarc_owner;
--> statement-breakpoint
REVOKE ALL ON FUNCTION melarc.close_intake(uuid, uuid, text) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION melarc.close_intake(uuid, uuid, text) TO melarc_api_runtime;
--> statement-breakpoint
-- THE OPERATION OF THE REOPEN.
CREATE FUNCTION melarc.reopen_intake(p_intake uuid, p_note text)
RETURNS TABLE (reopen_sequence integer, closed_at_was timestamp with time zone, closed_by_was uuid, parity_exception_id_was uuid)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  held public.pickup_intake%ROWTYPE;
BEGIN
  IF melarc.principal_type() IS DISTINCT FROM 'STAFF'
     OR coalesce(pg_catalog.current_setting('melarc.authorization_key', true), '') <> 'hub.intake.reopen' THEN
    RAISE EXCEPTION 'a closed intake is reopened by the officer who holds the key of the reopen, and by nobody else' USING ERRCODE = '42501';
  END IF;
  IF p_note IS NULL OR pg_catalog.btrim(p_note) = '' THEN
    RAISE EXCEPTION 'a reopen says why' USING ERRCODE = '23514', DETAIL = 'reason=REASON_REQUIRED';
  END IF;
  SELECT * INTO held FROM public.pickup_intake AS i WHERE i.id = p_intake FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'there is no such intake in the officer''s hubs' USING ERRCODE = '42501';
  END IF;
  IF held.state <> 'CLOSED' OR held.closed_at IS NULL THEN
    RAISE EXCEPTION 'only a closed intake is reopened' USING ERRCODE = '23514', DETAIL = 'reason=STATE_CONFLICT', HINT = 'rule=not_closed';
  END IF;
  -- What stands downstream, by the tests of the reversal of an arrival (0115), over every order of the intake that is not reversed: money moved or exposure reserved, a delivery run sent (the order is assigned
  -- or past it: a recipient called and confirmed is READY_FOR_DISPATCH and does not stop a reopen), and a payer correction waiting for a decision.
  IF EXISTS (
    SELECT 1 FROM public."order" AS o
     WHERE o.pickup_intake_id = p_intake AND o.commercial_state IS NOT NULL AND o.commercial_state NOT IN ('REVERSED', 'PRICED', 'NO_VENDOR_CHARGE', 'PAYMENT_REQUIRED')
  ) THEN
    RAISE EXCEPTION 'an intake with an order that has been paid for or reserved is not reopened here' USING ERRCODE = '23514', DETAIL = 'reason=STATE_CONFLICT', HINT = 'rule=order_progressed';
  END IF;
  IF EXISTS (
    SELECT 1 FROM public."order" AS o
     WHERE o.pickup_intake_id = p_intake AND o.commercial_state IS DISTINCT FROM 'REVERSED'
       AND (o.fulfilment_state NOT IN ('AWAITING_RECIPIENT_CONFIRMATION', 'READY_FOR_DISPATCH') OR o.delivery_attempt_count > 0)
  ) THEN
    RAISE EXCEPTION 'an intake with an order that has been dispatched is not reopened here' USING ERRCODE = '23514', DETAIL = 'reason=STATE_CONFLICT', HINT = 'rule=order_dispatched';
  END IF;
  IF EXISTS (
    SELECT 1 FROM public.payer_correction AS c JOIN public."order" AS o ON o.id = c.order_id
     WHERE o.pickup_intake_id = p_intake AND c.state = 'REQUESTED'
  ) THEN
    RAISE EXCEPTION 'an intake with a payer correction waiting for a decision is not reopened' USING ERRCODE = '23514', DETAIL = 'reason=STATE_CONFLICT', HINT = 'rule=correction_open';
  END IF;
  INSERT INTO public.pickup_intake_reopen (id, pickup_intake_id, responsible_hub_id, sequence, reopened_by, reason, closed_at, closed_by, parity_exception_id, parity_exception_note)
  VALUES (pg_catalog.uuidv7(), held.id, held.responsible_hub_id, held.reopen_count + 1, melarc.current_principal_id(), pg_catalog.btrim(p_note), held.closed_at, held.closed_by,
          held.parity_exception_id, held.parity_exception_note);
  UPDATE public.pickup_intake
     SET state = 'ITEMIZING', closed_at = NULL, closed_by = NULL, parity_exception_id = NULL, parity_exception_note = NULL, reopen_count = held.reopen_count + 1
   WHERE id = held.id;
  reopen_sequence := held.reopen_count + 1;
  closed_at_was := held.closed_at;
  closed_by_was := held.closed_by;
  parity_exception_id_was := held.parity_exception_id;
  RETURN NEXT;
END
$$;
--> statement-breakpoint
ALTER FUNCTION melarc.reopen_intake(uuid, text) OWNER TO melarc_owner;
--> statement-breakpoint
REVOKE ALL ON FUNCTION melarc.reopen_intake(uuid, text) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION melarc.reopen_intake(uuid, text) TO melarc_api_runtime;
--> statement-breakpoint
-- THE SUMMARY OF A CLOSED INTAKE with its version.
DROP FUNCTION melarc.intake_summary(uuid);
--> statement-breakpoint
CREATE FUNCTION melarc.intake_summary(p_intake uuid)
RETURNS TABLE (intake_id uuid, pickup_request_id uuid, closed_at timestamp with time zone, version integer, orders jsonb)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  held public.pickup_intake%ROWTYPE;
BEGIN
  IF melarc.principal_type() NOT IN ('STAFF', 'VENDOR')
     OR coalesce(pg_catalog.current_setting('melarc.authorization_key', true), '') <> 'pickup.read' THEN
    RAISE EXCEPTION 'the summary is read by a vendor or by the staff of the hub' USING ERRCODE = '42501';
  END IF;
  SELECT * INTO held FROM public.pickup_intake AS i WHERE i.id = p_intake AND i.state = 'CLOSED' AND i.closed_at IS NOT NULL;
  IF NOT FOUND THEN
    RETURN;
  END IF;
  intake_id := held.id;
  pickup_request_id := held.pickup_request_id;
  closed_at := held.closed_at;
  version := held.reopen_count + 1;
  SELECT coalesce(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
           'id', o.id, 'code', o.code, 'recipient_name', o.recipient ->> 'name',
           'service_area', coalesce(melarc.order_terms_in_force(o.id) -> 'destination_zone_snapshot' ->> 'service_area', melarc.order_terms_in_force(o.id) -> 'destination_zone_snapshot' ->> 'scope'),
           'size_class', o.size_class, 'locked_price_minor', o.locked_price_minor, 'price_in_force_minor', melarc.order_price_in_force(o.id), 'commercial_state', o.commercial_state,
           'payer_allocation', o.payer_allocation)
         ORDER BY o.created_at, o.id), '[]'::jsonb)
    INTO orders
    FROM public."order" AS o
   WHERE o.pickup_intake_id = p_intake AND o.locked_at IS NOT NULL AND o.commercial_state IS DISTINCT FROM 'REVERSED'
     AND (o.intake_parcel_id IS NULL OR EXISTS (SELECT 1 FROM public.intake_parcel AS p WHERE p.id = o.intake_parcel_id AND p.state = 'ARRIVED'));
  RETURN NEXT;
END
$$;
--> statement-breakpoint
ALTER FUNCTION melarc.intake_summary(uuid) OWNER TO melarc_owner;
--> statement-breakpoint
REVOKE ALL ON FUNCTION melarc.intake_summary(uuid) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION melarc.intake_summary(uuid) TO melarc_api_runtime;
