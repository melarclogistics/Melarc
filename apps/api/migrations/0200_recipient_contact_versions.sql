-- SLICE-002, task B4: a call is bound to the version of the facts it was made about, the three writers of those facts keep the confirmation and
-- the order in step, and no payer is corrected past dispatch (state-machines.md sections 9 and 11, the three system transitions the Product Owner
-- signed on 14 December 2026; the six answers of that day to the plan's section 9.3; D-02-26 and D-02-27). Applied as melarc_migration_elevated, a
-- member of melarc_owner (MIGRATION_AND_SEEDING.md section 5.1). The first statements are the generated part (drizzle-kit, from
-- src/dispatch/recipient-contact-version.schema.ts and recipient-contact-attempt.schema.ts); the rest is written by hand, the changed functions
-- restated from their latest definitions. The records made before this migration get their version in 0201.
CREATE TABLE "recipient_contact_version" (
	"id" uuid PRIMARY KEY NOT NULL,
	"order_id" uuid NOT NULL,
	"responsible_hub_id" uuid NOT NULL,
	"generation" integer NOT NULL,
	"official_phone" text,
	"destination" jsonb NOT NULL,
	"committed_date" date,
	"cause" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "recipient_contact_version_generation_positive" CHECK ("recipient_contact_version"."generation" >= 1),
	CONSTRAINT "recipient_contact_version_cause_closed" CHECK ("recipient_contact_version"."cause" IN ('OPENED', 'BACKFILL', 'RECIPIENT_CORRECTION', 'TERMS_CHANGE', 'PAYER_CORRECTION'))
);
--> statement-breakpoint
ALTER TABLE "recipient_contact_attempt" DROP CONSTRAINT "recipient_contact_attempt_location_change_facts";--> statement-breakpoint
ALTER TABLE "recipient_contact_attempt" ADD COLUMN "contact_version_id" uuid;--> statement-breakpoint
ALTER TABLE "recipient_contact_attempt" ADD COLUMN "superseded" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "recipient_contact_version" ADD CONSTRAINT "recipient_contact_version_order_fkey" FOREIGN KEY ("order_id","responsible_hub_id") REFERENCES "public"."order"("id","responsible_hub_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "recipient_contact_version" ADD CONSTRAINT "recipient_contact_version_confirmation_fkey" FOREIGN KEY ("order_id") REFERENCES "public"."recipient_confirmation"("order_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "recipient_contact_version" ADD CONSTRAINT "recipient_contact_version_hub_fkey" FOREIGN KEY ("responsible_hub_id") REFERENCES "public"."hub"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "recipient_contact_version_generation_key" ON "recipient_contact_version" USING btree ("order_id","generation");--> statement-breakpoint
CREATE UNIQUE INDEX "recipient_contact_version_id_order_key" ON "recipient_contact_version" USING btree ("id","order_id");--> statement-breakpoint
ALTER TABLE "recipient_contact_attempt" ADD CONSTRAINT "recipient_contact_attempt_contact_version_fkey" FOREIGN KEY ("contact_version_id","order_id") REFERENCES "public"."recipient_contact_version"("id","order_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "recipient_contact_attempt" ADD CONSTRAINT "recipient_contact_attempt_superseded_versioned" CHECK (NOT "recipient_contact_attempt"."superseded" OR "recipient_contact_attempt"."contact_version_id" IS NOT NULL);--> statement-breakpoint
ALTER TABLE "recipient_contact_attempt" ADD CONSTRAINT "recipient_contact_attempt_location_change_facts" CHECK ("recipient_contact_attempt"."pre_dispatch_outcome" IS NULL OR (("recipient_contact_attempt"."pre_dispatch_outcome" = 'address_correction' AND NOT "recipient_contact_attempt"."superseded") = ("recipient_contact_attempt"."location_change_request_id" IS NOT NULL)));
--> statement-breakpoint
-- THE VERSION OF THE FACTS A CALL IS MADE ABOUT (SLICE-002, task B4; the Product Owner's six answers of 14 December 2026 to the plan's section
-- 9.3): the application's login reads which version an order is at, never the number or the place it holds; nothing writes a row but the database.
ALTER TABLE "recipient_contact_version" OWNER TO melarc_owner;
--> statement-breakpoint
ALTER TABLE "recipient_contact_version" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "recipient_contact_version" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
GRANT SELECT ("id", "order_id", "responsible_hub_id", "generation", "cause", "created_at") ON "recipient_contact_version" TO melarc_api_runtime;
--> statement-breakpoint
-- Read as its confirmation is read (0172): staff by the hubs of the grant under a key of the dispatch domain, a rider who holds the call.
CREATE POLICY "recipient_contact_version_read" ON "recipient_contact_version" FOR SELECT USING (
  CASE melarc.principal_type()
    WHEN 'STAFF' THEN split_part(coalesce(current_setting('melarc.authorization_key', true), ''), '.', 1) IN ('dispatch') AND (melarc.hub_scope_mode() = 'ALL' OR "recipient_contact_version"."responsible_hub_id" = ANY (melarc.authorized_hub_ids()))
    WHEN 'RIDER' THEN split_part(coalesce(current_setting('melarc.authorization_key', true), ''), '.', 1) IN ('dispatch') AND melarc.rider_holds_call("recipient_contact_version"."order_id")
    ELSE false
  END
);
--> statement-breakpoint
-- WHAT THE RECONCILIATION READS AND MOVES (melarc.reconcile_recipient_confirmation and the trigger that opens the first version alone assert the
-- label): the order, its approved changes of terms and its commitment; its confirmation, the stop its landmark is on, and the versions.
CREATE POLICY "order_confirmation_reset_read" ON "order" FOR SELECT USING (
  CASE melarc.principal_type()
    WHEN 'SYSTEM' THEN melarc.task_capability() = 'confirmation_reset' AND current_user = 'melarc_owner'
    ELSE false
  END
);
--> statement-breakpoint
CREATE POLICY "order_confirmation_reset_update" ON "order" FOR UPDATE USING (
  CASE melarc.principal_type()
    WHEN 'SYSTEM' THEN melarc.task_capability() = 'confirmation_reset' AND current_user = 'melarc_owner'
    ELSE false
  END
) WITH CHECK (
  CASE melarc.principal_type()
    WHEN 'SYSTEM' THEN melarc.task_capability() = 'confirmation_reset' AND current_user = 'melarc_owner'
    ELSE false
  END
);
--> statement-breakpoint
CREATE POLICY "order_terms_change_confirmation_reset_read" ON "order_terms_change" FOR SELECT USING (
  CASE melarc.principal_type()
    WHEN 'SYSTEM' THEN melarc.task_capability() = 'confirmation_reset' AND current_user = 'melarc_owner'
    ELSE false
  END
);
--> statement-breakpoint
CREATE POLICY "delivery_commitment_confirmation_reset_read" ON "delivery_commitment" FOR SELECT USING (
  CASE melarc.principal_type()
    WHEN 'SYSTEM' THEN melarc.task_capability() = 'confirmation_reset' AND current_user = 'melarc_owner'
    ELSE false
  END
);
--> statement-breakpoint
CREATE POLICY "recipient_confirmation_confirmation_reset_read" ON "recipient_confirmation" FOR SELECT USING (
  CASE melarc.principal_type()
    WHEN 'SYSTEM' THEN melarc.task_capability() = 'confirmation_reset' AND current_user = 'melarc_owner'
    ELSE false
  END
);
--> statement-breakpoint
CREATE POLICY "recipient_confirmation_confirmation_reset_update" ON "recipient_confirmation" FOR UPDATE USING (
  CASE melarc.principal_type()
    WHEN 'SYSTEM' THEN melarc.task_capability() = 'confirmation_reset' AND current_user = 'melarc_owner'
    ELSE false
  END
) WITH CHECK (
  CASE melarc.principal_type()
    WHEN 'SYSTEM' THEN melarc.task_capability() = 'confirmation_reset' AND current_user = 'melarc_owner'
    ELSE false
  END
);
--> statement-breakpoint
CREATE POLICY "delivery_stop_confirmation_reset_read" ON "delivery_stop" FOR SELECT USING (
  CASE melarc.principal_type()
    WHEN 'SYSTEM' THEN melarc.task_capability() = 'confirmation_reset' AND current_user = 'melarc_owner'
    ELSE false
  END
);
--> statement-breakpoint
CREATE POLICY "delivery_stop_confirmation_reset_update" ON "delivery_stop" FOR UPDATE USING (
  CASE melarc.principal_type()
    WHEN 'SYSTEM' THEN melarc.task_capability() = 'confirmation_reset' AND current_user = 'melarc_owner'
    ELSE false
  END
) WITH CHECK (
  CASE melarc.principal_type()
    WHEN 'SYSTEM' THEN melarc.task_capability() = 'confirmation_reset' AND current_user = 'melarc_owner'
    ELSE false
  END
);
--> statement-breakpoint
CREATE POLICY "recipient_contact_version_confirmation_reset_read" ON "recipient_contact_version" FOR SELECT USING (
  CASE melarc.principal_type()
    WHEN 'SYSTEM' THEN melarc.task_capability() = 'confirmation_reset' AND current_user = 'melarc_owner'
    ELSE false
  END
);
--> statement-breakpoint
CREATE POLICY "recipient_contact_version_confirmation_reset_insert" ON "recipient_contact_version" FOR INSERT WITH CHECK (
  CASE melarc.principal_type()
    WHEN 'SYSTEM' THEN melarc.task_capability() = 'confirmation_reset' AND current_user = 'melarc_owner'
    ELSE false
  END
);
--> statement-breakpoint
CREATE FUNCTION melarc.recipient_contact_version_insert() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp AS $$
BEGIN
  -- The moment is the transaction's: the guards of the confirmation and of the order accept a reset only beside a version written in their own.
  NEW.created_at := pg_catalog.transaction_timestamp();
  RETURN NEW;
END
$$;
--> statement-breakpoint
ALTER FUNCTION melarc.recipient_contact_version_insert() OWNER TO melarc_owner;
--> statement-breakpoint
REVOKE ALL ON FUNCTION melarc.recipient_contact_version_insert() FROM PUBLIC;
--> statement-breakpoint
CREATE FUNCTION melarc.recipient_contact_version_kept() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp AS $$
BEGIN
  RAISE EXCEPTION 'a version of a recipient''s facts is kept as it was written, and is never changed or removed' USING ERRCODE = '23514';
END
$$;
--> statement-breakpoint
ALTER FUNCTION melarc.recipient_contact_version_kept() OWNER TO melarc_owner;
--> statement-breakpoint
REVOKE ALL ON FUNCTION melarc.recipient_contact_version_kept() FROM PUBLIC;
--> statement-breakpoint
CREATE TRIGGER "recipient_contact_version_insert" BEFORE INSERT ON "recipient_contact_version"
  FOR EACH ROW EXECUTE FUNCTION melarc.recipient_contact_version_insert();
--> statement-breakpoint
CREATE TRIGGER "recipient_contact_version_kept" BEFORE UPDATE OR DELETE ON "recipient_contact_version"
  FOR EACH ROW EXECUTE FUNCTION melarc.recipient_contact_version_kept();
--> statement-breakpoint
-- THE FACTS A CALL IS ABOUT: the number the call rings, the destination in force (an approved change of terms laid over the order's) and the
-- date of the commitment in force. Not a definer: it reads as whoever calls it, which is the database's own functions alone.
CREATE FUNCTION melarc.recipient_contact_facts(p_order uuid)
RETURNS TABLE (official_phone text, destination jsonb, committed_date date)
LANGUAGE sql STABLE SET search_path = pg_catalog, pg_temp AS $$
  SELECT o.recipient ->> 'phone',
         coalesce(melarc.order_terms_in_force(o.id) -> 'location', '{}'::jsonb),
         (SELECT d.committed_date FROM public.delivery_commitment AS d WHERE d.order_id = o.id AND d.superseded_at IS NULL ORDER BY d.sequence DESC LIMIT 1)
    FROM public."order" AS o
   WHERE o.id = p_order
$$;
--> statement-breakpoint
ALTER FUNCTION melarc.recipient_contact_facts(uuid) OWNER TO melarc_owner;
--> statement-breakpoint
REVOKE ALL ON FUNCTION melarc.recipient_contact_facts(uuid) FROM PUBLIC;
--> statement-breakpoint
-- THE FIRST VERSION, written with the confirmation: at the close of the intake and by any backfill that writes one. After the insert, so that a
-- close made again (ON CONFLICT DO NOTHING) writes no second.
CREATE FUNCTION melarc.recipient_contact_version_open() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  previous_type text := coalesce(pg_catalog.current_setting('melarc.principal_type', true), '');
  previous_capability text := coalesce(pg_catalog.current_setting('melarc.task_capability', true), '');
  written integer;
BEGIN
  PERFORM pg_catalog.set_config('melarc.principal_type', 'SYSTEM', true);
  PERFORM pg_catalog.set_config('melarc.task_capability', 'confirmation_reset', true);
  INSERT INTO public.recipient_contact_version (id, order_id, responsible_hub_id, generation, official_phone, destination, committed_date, cause)
  SELECT pg_catalog.uuidv7(), NEW.order_id, NEW.responsible_hub_id, 1, f.official_phone, f.destination, f.committed_date, 'OPENED'
    FROM melarc.recipient_contact_facts(NEW.order_id) AS f;
  GET DIAGNOSTICS written = ROW_COUNT;
  IF written <> 1 THEN
    RAISE EXCEPTION 'a recipient confirmation is opened with the version of its order''s facts, and none could be read' USING ERRCODE = '23514';
  END IF;
  PERFORM pg_catalog.set_config('melarc.principal_type', previous_type, true);
  PERFORM pg_catalog.set_config('melarc.task_capability', previous_capability, true);
  RETURN NULL;
END
$$;
--> statement-breakpoint
ALTER FUNCTION melarc.recipient_contact_version_open() OWNER TO melarc_owner;
--> statement-breakpoint
REVOKE ALL ON FUNCTION melarc.recipient_contact_version_open() FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION melarc.recipient_contact_version_open() TO melarc_owner;
--> statement-breakpoint
CREATE TRIGGER "recipient_contact_version_open" AFTER INSERT ON "recipient_confirmation"
  FOR EACH ROW EXECUTE FUNCTION melarc.recipient_contact_version_open();
--> statement-breakpoint
-- THE RECONCILIATION (state-machines.md sections 9 and 11; D-02-26, D-02-27): the last step of every writer of a recipient's facts or of the
-- payer, after its own update of the order, in its transaction, with the order it locked. Where the number, the destination or the date differs
-- from the order's version, the next version is written, a confirmed call returns to the checkpoint and a landmark of a former place is cleared;
-- then the order follows the confirmation: a ready order whose confirmation no longer stands returns to await it, and an order whose gate is
-- open and whose confirmation stands is cleared. A contact change is judged before the gate, so the two together never clear on the former call.
-- Nothing of a refusal, a hold or a dispute moves, and nothing of an order that is past dispatch.
CREATE FUNCTION melarc.reconcile_recipient_confirmation(p_order uuid, p_cause text)
RETURNS TABLE (final_version integer, confirmation_reset boolean, order_returned boolean, order_cleared boolean)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  previous_type text := coalesce(pg_catalog.current_setting('melarc.principal_type', true), '');
  previous_capability text := coalesce(pg_catalog.current_setting('melarc.task_capability', true), '');
  ord record;
  held public.recipient_confirmation%ROWTYPE;
  facts record;
  latest public.recipient_contact_version%ROWTYPE;
  place_moved boolean;
  now_state text;
  reset boolean := false;
  returned boolean := false;
  cleared boolean := false;
  version_after integer;
BEGIN
  IF p_cause IS NULL OR p_cause NOT IN ('BACKFILL', 'RECIPIENT_CORRECTION', 'TERMS_CHANGE', 'PAYER_CORRECTION') THEN
    RAISE EXCEPTION 'a reconciliation names the change that called it' USING ERRCODE = '22023';
  END IF;
  PERFORM pg_catalog.set_config('melarc.principal_type', 'SYSTEM', true);
  PERFORM pg_catalog.set_config('melarc.task_capability', 'confirmation_reset', true);
  -- The order first, then its confirmation: the order in which the writers and the call take them.
  PERFORM 1 FROM public."order" AS o WHERE o.id = p_order FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'there is no order to reconcile' USING ERRCODE = '42501';
  END IF;
  SELECT o.lane, o.fulfilment_state, o.commercial_state INTO ord FROM public."order" AS o WHERE o.id = p_order;
  SELECT c.* INTO held FROM public.recipient_confirmation AS c WHERE c.order_id = p_order FOR UPDATE;
  IF FOUND AND ord.fulfilment_state IN ('AWAITING_RECIPIENT_CONFIRMATION', 'READY_FOR_DISPATCH') THEN
    now_state := held.state;
    SELECT f.* INTO facts FROM melarc.recipient_contact_facts(p_order) AS f;
    SELECT v.* INTO latest FROM public.recipient_contact_version AS v WHERE v.order_id = p_order ORDER BY v.generation DESC LIMIT 1;
    IF latest.id IS NULL OR facts.official_phone IS DISTINCT FROM latest.official_phone OR facts.destination IS DISTINCT FROM latest.destination
       OR facts.committed_date IS DISTINCT FROM latest.committed_date THEN
      place_moved := latest.id IS NULL OR facts.destination IS DISTINCT FROM latest.destination;
      INSERT INTO public.recipient_contact_version (id, order_id, responsible_hub_id, generation, official_phone, destination, committed_date, cause)
      VALUES (pg_catalog.uuidv7(), p_order, held.responsible_hub_id, coalesce(latest.generation, 0) + 1, facts.official_phone, facts.destination, facts.committed_date, p_cause);
      reset := held.state = 'CONFIRMED';
      IF reset THEN
        now_state := 'AWAITING_ATTEMPT';
      END IF;
      IF reset OR (place_moved AND held.refined_location_note IS NOT NULL) THEN
        UPDATE public.recipient_confirmation
           SET state = now_state, refined_location_note = CASE WHEN place_moved THEN NULL ELSE refined_location_note END
         WHERE order_id = p_order;
      END IF;
      IF place_moved THEN
        UPDATE public.delivery_stop SET refined_location_note = NULL WHERE order_id = p_order AND released_at IS NULL AND refined_location_note IS NOT NULL;
      END IF;
    END IF;
    IF ord.fulfilment_state = 'READY_FOR_DISPATCH' AND now_state <> 'CONFIRMED' THEN
      UPDATE public."order" SET fulfilment_state = 'AWAITING_RECIPIENT_CONFIRMATION' WHERE id = p_order;
      returned := true;
    ELSIF ord.fulfilment_state = 'AWAITING_RECIPIENT_CONFIRMATION' AND ord.lane = 'DOORSTEP' AND now_state = 'CONFIRMED'
          AND ord.commercial_state IN ('CREDIT_RESERVED', 'PREPAID', 'NO_VENDOR_CHARGE') THEN
      UPDATE public."order" SET fulfilment_state = 'READY_FOR_DISPATCH' WHERE id = p_order;
      cleared := true;
    END IF;
  END IF;
  SELECT o.version INTO version_after FROM public."order" AS o WHERE o.id = p_order;
  PERFORM pg_catalog.set_config('melarc.principal_type', previous_type, true);
  PERFORM pg_catalog.set_config('melarc.task_capability', previous_capability, true);
  RETURN QUERY SELECT version_after, reset, returned, cleared;
END
$$;
--> statement-breakpoint
ALTER FUNCTION melarc.reconcile_recipient_confirmation(uuid, text) OWNER TO melarc_owner;
--> statement-breakpoint
REVOKE ALL ON FUNCTION melarc.reconcile_recipient_confirmation(uuid, text) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION melarc.reconcile_recipient_confirmation(uuid, text) TO melarc_owner;
--> statement-breakpoint
-- THE GUARD OF A CONFIRMATION, restated from 0194: as before for a call (a superseded call moves nothing), and the reset of task B4 (the
-- escalation, B2, arrives with its operation).
CREATE OR REPLACE FUNCTION melarc.recipient_confirmation_guard() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  latest public.recipient_contact_attempt%ROWTYPE;
  expected text;
BEGIN
  IF NEW.id IS DISTINCT FROM OLD.id
     OR NEW.order_id IS DISTINCT FROM OLD.order_id
     OR NEW.responsible_hub_id IS DISTINCT FROM OLD.responsible_hub_id
     OR NEW.created_at IS DISTINCT FROM OLD.created_at THEN
    RAISE EXCEPTION 'a recipient confirmation keeps its order and its hub' USING ERRCODE = '23514';
  END IF;
  IF NEW.escalated_at IS DISTINCT FROM OLD.escalated_at THEN
    RAISE EXCEPTION 'a recipient confirmation is not escalated yet: the escalation arrives with the operation that makes it' USING ERRCODE = '23514';
  END IF;
  IF NEW.state IS DISTINCT FROM OLD.state OR NEW.refined_location_note IS DISTINCT FROM OLD.refined_location_note THEN
    -- THE RESET (SLICE-002, task B4; state-machines.md section 11, CONFIRMED to AWAITING_ATTEMPT): only the reconciliation, beside the version of the
    -- changed facts written in this transaction, returns a confirmed call to the checkpoint and clears a landmark, and does nothing else.
    IF melarc.principal_type() IS NOT DISTINCT FROM 'SYSTEM' AND melarc.task_capability() IS NOT DISTINCT FROM 'confirmation_reset' THEN
      IF NOT EXISTS (SELECT 1 FROM public.recipient_contact_version AS v WHERE v.order_id = NEW.order_id AND v.created_at = pg_catalog.transaction_timestamp())
         OR (NEW.state IS DISTINCT FROM OLD.state AND (OLD.state <> 'CONFIRMED' OR NEW.state <> 'AWAITING_ATTEMPT'))
         OR (NEW.refined_location_note IS DISTINCT FROM OLD.refined_location_note AND NEW.refined_location_note IS NOT NULL) THEN
        RAISE EXCEPTION 'a recipient confirmation is reset only beside the version of its changed facts' USING ERRCODE = '23514';
      END IF;
      RETURN NEW;
    END IF;
    SELECT a.* INTO latest
      FROM public.recipient_contact_attempt AS a
     WHERE a.order_id = NEW.order_id AND a.checkpoint = 'PRE_DISPATCH'
     ORDER BY a.performed_at DESC, a.id DESC
     LIMIT 1;
    IF NOT FOUND OR NOT EXISTS (
      SELECT 1 FROM public.recipient_contact_attempt AS made
       WHERE made.id = latest.id AND made.xmin::text = (pg_catalog.pg_current_xact_id()::text::bigint % 4294967296)::text
    ) THEN
      RAISE EXCEPTION 'a recipient confirmation moves only with the call that moves it, recorded in the same transaction' USING ERRCODE = '23514';
    END IF;
    IF latest.superseded THEN
      RAISE EXCEPTION 'a superseded call moves nothing' USING ERRCODE = '23514';
    END IF;
    IF OLD.state NOT IN ('AWAITING_ATTEMPT', 'ATTEMPTED_NO_ANSWER') THEN
      RAISE EXCEPTION 'a call is recorded on a confirmation that awaits one: not once it is confirmed, nor while Ops decides' USING ERRCODE = '23514';
    END IF;
    expected := CASE latest.pre_dispatch_outcome
                  WHEN 'confirmed' THEN 'CONFIRMED'
                  WHEN 'reschedule' THEN 'DETAILS_CORRECTION_REQUIRED'
                  WHEN 'address_correction' THEN 'DETAILS_CORRECTION_REQUIRED'
                  ELSE CASE WHEN latest.reason_snapshot ->> 'reason_code' = 'RECIPIENT_DECLINED' THEN 'REFUSED' ELSE 'ATTEMPTED_NO_ANSWER' END
                END;
    IF NEW.state IS DISTINCT FROM expected THEN
      RAISE EXCEPTION 'a recipient confirmation takes the state its call gives' USING ERRCODE = '23514';
    END IF;
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
ALTER FUNCTION melarc.recipient_confirmation_guard() OWNER TO melarc_owner;
--> statement-breakpoint
REVOKE ALL ON FUNCTION melarc.recipient_confirmation_guard() FROM PUBLIC;
--> statement-breakpoint
-- THE ORDER GUARD, restated from 0194 (SLICE-002, task B4): the return of an order whose confirmation no longer stands, the payer refused past
-- dispatch, and the refusal of a paid or reserved price told by name. Nothing else of the guard changes.
CREATE OR REPLACE FUNCTION melarc.order_guard() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  intake public.pickup_intake%ROWTYPE;
  parcel public.intake_parcel%ROWTYPE;
  request public.pickup_request%ROWTYPE;
  first_origin jsonb;
  cited uuid[];
  stored integer;
  summed bigint;
  components jsonb;
  change public.order_terms_change%ROWTYPE;
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'an order is never removed' USING ERRCODE = '23514';
  END IF;

  IF TG_OP = 'INSERT' THEN
    SELECT * INTO intake FROM public.pickup_intake AS i WHERE i.id = NEW.pickup_intake_id;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'an order is made for an intake' USING ERRCODE = '23514';
    END IF;
    SELECT * INTO request FROM public.pickup_request AS r WHERE r.id = intake.pickup_request_id;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'an order is made for the request its intake was opened for' USING ERRCODE = '23514';
    END IF;
    -- The hub, the sender and the moment are the intake's, the request's and the database's, whatever the writer gave.
    NEW.responsible_hub_id := intake.responsible_hub_id;
    NEW.vendor_organization_id := request.vendor_organization_id;
    NEW.ad_hoc_sender_id := request.ad_hoc_sender_id;
    NEW.created_at := pg_catalog.clock_timestamp();
    NEW.version := 1;
    NEW.terms_changes := 0;
    IF NEW.commercial_state IS NOT NULL OR NEW.locked_price_minor IS NOT NULL OR NEW.locked_at IS NOT NULL OR NEW.payer_allocation IS NOT NULL THEN
      RAISE EXCEPTION 'an order is made unfrozen: its price is frozen by a later act of the database, when its parcel has arrived' USING ERRCODE = '23514';
    END IF;
    IF NEW.fulfilment_state <> 'AWAITING_RECIPIENT_CONFIRMATION' OR NEW.delivery_attempt_count <> 0 OR NEW.delivery_date_override IS NOT NULL THEN
      RAISE EXCEPTION 'an order begins at the beginning of its life' USING ERRCODE = '23514';
    END IF;

    -- The parcel and the intake. A checked-in intake's order is made for one of its parcels; a blind-count intake has none.
    IF intake.receiving_mode = 'PHOTO_CHECK_IN' THEN
      IF NEW.intake_parcel_id IS NULL THEN
        RAISE EXCEPTION 'an order of an intake that is checked in against door photos is made for one of its parcels' USING ERRCODE = '23514', DETAIL = 'reason=VALIDATION_FAILED', HINT = 'rule=parcel_required';
      END IF;
      SELECT * INTO parcel FROM public.intake_parcel AS p WHERE p.id = NEW.intake_parcel_id AND p.pickup_intake_id = NEW.pickup_intake_id;
      IF NOT FOUND THEN
        RAISE EXCEPTION 'an order is made for a parcel of its own intake' USING ERRCODE = '23514', DETAIL = 'reason=VALIDATION_FAILED', HINT = 'rule=unknown_parcel';
      END IF;
      IF parcel.state = 'VOID' THEN
        RAISE EXCEPTION 'a parcel taken back has no order' USING ERRCODE = '23514', DETAIL = 'reason=STATE_CONFLICT', HINT = 'rule=parcel_void';
      END IF;
      IF parcel.state = 'MISSING' THEN
        RAISE EXCEPTION 'a parcel that is missing is never priced or dispatched' USING ERRCODE = '23514', DETAIL = 'reason=STATE_CONFLICT', HINT = 'rule=parcel_missing';
      END IF;
      IF EXISTS (SELECT 1 FROM public."order" AS o WHERE o.intake_parcel_id = NEW.intake_parcel_id AND o.commercial_state IS DISTINCT FROM 'REVERSED') THEN
        RAISE EXCEPTION 'a parcel has one order' USING ERRCODE = '23514', DETAIL = 'reason=STATE_CONFLICT', HINT = 'rule=parcel_ordered';
      END IF;
      IF parcel.state = 'EXPECTED' AND intake.state <> 'AWAITING_COUNT' THEN
        RAISE EXCEPTION 'an order for a parcel that has not been checked in waits for it while the vendor''s check-in is open' USING ERRCODE = '23514', DETAIL = 'reason=STATE_CONFLICT', HINT = 'rule=check_in_finished';
      END IF;
      IF parcel.state = 'ARRIVED' AND intake.state NOT IN ('READY_FOR_ITEMIZATION', 'ITEMIZING') THEN
        RAISE EXCEPTION 'an order for a parcel that has arrived is made once the vendor''s check-in is finished and cleared' USING ERRCODE = '23514', DETAIL = 'reason=STATE_CONFLICT',
          HINT = CASE intake.state WHEN 'AWAITING_COUNT' THEN 'rule=check_in_open' WHEN 'RECONCILIATION_REQUIRED' THEN 'rule=reconciliation_open' ELSE 'rule=intake_not_ready' END;
      END IF;
    ELSE
      IF NEW.intake_parcel_id IS NOT NULL THEN
        RAISE EXCEPTION 'an intake that is counted blind has no parcel to make an order for' USING ERRCODE = '23514', DETAIL = 'reason=VALIDATION_FAILED', HINT = 'rule=parcel_not_allowed';
      END IF;
      IF intake.state NOT IN ('READY_FOR_ITEMIZATION', 'ITEMIZING') THEN
        RAISE EXCEPTION 'an order is made once the intake is counted and cleared for itemization' USING ERRCODE = '23514', DETAIL = 'reason=STATE_CONFLICT',
          HINT = CASE intake.state WHEN 'AWAITING_COUNT' THEN 'rule=intake_not_counted' WHEN 'RECONCILIATION_REQUIRED' THEN 'rule=reconciliation_open' ELSE 'rule=intake_not_ready' END;
      END IF;
    END IF;

    PERFORM melarc.order_content_check(NEW, intake.responsible_hub_id);

    -- The origin zone is the request's, resolved once: every order of an intake carries the same (AC-SLICE-001-57).
    SELECT o.origin_zone_snapshot INTO first_origin FROM public."order" AS o WHERE o.pickup_intake_id = NEW.pickup_intake_id ORDER BY o.created_at, o.id LIMIT 1;
    IF FOUND AND first_origin IS DISTINCT FROM NEW.origin_zone_snapshot THEN
      RAISE EXCEPTION 'the origin zone is the request''s, resolved once: every order of an intake carries the same' USING ERRCODE = '23514';
    END IF;

    RETURN NEW;
  END IF;

  -- A reversed order is history: it is kept as it was.
  IF OLD.commercial_state = 'REVERSED' THEN
    RAISE EXCEPTION 'a reversed order is history and is kept as it was' USING ERRCODE = '23514';
  END IF;
  -- THE TERMS OF A CONFIRMED ORDER MOVE BY AN APPROVED CHANGE (S1.39g; migration 0129): the counter of the approved changes rises by one, beside the approved change of this very transaction, on the version that was
  -- read, while the order has not been paid for, reserved or dispatched; with it, for a repricing, move the portions of the price in force and the commercial state the gate gives them, and nothing else of the order.
  -- The locked price, its components and every snapshot are never rewritten: what changed is a linked debit or credit, the row of the change.
  IF NEW.terms_changes IS DISTINCT FROM OLD.terms_changes THEN
    IF OLD.locked_at IS NULL OR NEW.terms_changes <> OLD.terms_changes + 1
       OR OLD.commercial_state IS NULL OR OLD.commercial_state NOT IN ('NO_VENDOR_CHARGE', 'PAYMENT_REQUIRED')
       OR OLD.fulfilment_state NOT IN ('AWAITING_RECIPIENT_CONFIRMATION', 'READY_FOR_DISPATCH') THEN
      RAISE EXCEPTION 'the terms of an order change by one approved change at a time, while it has not been paid for, reserved or dispatched' USING ERRCODE = '23514';
    END IF;
    IF (pg_catalog.to_jsonb(NEW) - 'version' - 'terms_changes' - 'payer_allocation' - 'commercial_state') IS DISTINCT FROM (pg_catalog.to_jsonb(OLD) - 'version' - 'terms_changes' - 'payer_allocation' - 'commercial_state') THEN
      RAISE EXCEPTION 'a change of terms moves the counter, the portions and the commercial state of the order and nothing else' USING ERRCODE = '23514';
    END IF;
    SELECT * INTO change FROM public.order_terms_change AS c
     WHERE c.order_id = NEW.id AND c.state = 'APPROVED' AND c.sequence = NEW.terms_changes AND c.decided_at = pg_catalog.transaction_timestamp() AND c.order_version = OLD.version;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'the terms of an order change only by a change that was approved in this transaction, on the version that was read' USING ERRCODE = '23514';
    END IF;
    IF NEW.payer_allocation IS DISTINCT FROM change.resulting_allocation OR NEW.commercial_state IS DISTINCT FROM change.resulting_commercial_state THEN
      RAISE EXCEPTION 'the order takes the portions and the commercial state its approved change wrote' USING ERRCODE = '23514';
    END IF;
    IF (NEW.payer_allocation ->> 'sender_minor') IS NULL OR (NEW.payer_allocation ->> 'sender_minor') !~ '^[0-9]+$'
       OR (NEW.payer_allocation ->> 'recipient_minor') IS NULL OR (NEW.payer_allocation ->> 'recipient_minor') !~ '^[0-9]+$'
       OR (NEW.payer_allocation ->> 'sender_minor')::bigint + (NEW.payer_allocation ->> 'recipient_minor')::bigint <> melarc.order_price_in_force(NEW.id) THEN
      RAISE EXCEPTION 'the portions add up to the price in force' USING ERRCODE = '23514';
    END IF;
    IF NEW.commercial_state IS DISTINCT FROM (CASE WHEN (NEW.payer_allocation ->> 'sender_minor')::bigint = 0 THEN 'NO_VENDOR_CHARGE' ELSE 'PAYMENT_REQUIRED' END) THEN
      RAISE EXCEPTION 'the commercial gate is re-run from the portions: zero is NO_VENDOR_CHARGE, above zero is PAYMENT_REQUIRED' USING ERRCODE = '23514';
    END IF;
    RETURN NEW;
  END IF;
  -- THE REVERSAL OF AN ARRIVAL: the order moves to REVERSED, once, while it is confirmed and has not been paid for, reserved or dispatched, beside the record of the reversal made in this transaction, and nothing else
  -- of it moves.
  IF NEW.commercial_state IS NOT DISTINCT FROM 'REVERSED' THEN
    IF OLD.locked_at IS NULL OR OLD.commercial_state NOT IN ('PRICED', 'NO_VENDOR_CHARGE', 'PAYMENT_REQUIRED') OR NOT melarc.order_reversed_here(NEW.id) THEN
      RAISE EXCEPTION 'an order is reversed only by the reversal of its arrival, while it is confirmed and has not been paid for, reserved or dispatched' USING ERRCODE = '23514';
    END IF;
    IF (pg_catalog.to_jsonb(NEW) - 'version' - 'commercial_state') IS DISTINCT FROM (pg_catalog.to_jsonb(OLD) - 'version' - 'commercial_state') THEN
      RAISE EXCEPTION 'a reversal changes the state of the order and nothing else' USING ERRCODE = '23514';
    END IF;
    RETURN NEW;
  END IF;
  -- THE CORRECTION OF THE RECIPIENT OF A CONFIRMED ORDER (Run F, D-S7-1; migration 0124): the name, the phone and an address that leaves the zone and the price as they are change while the order has not been paid for,
  -- reserved or dispatched, on the version that was read, beside the record of the correction made in this transaction, and nothing else of the order moves with it. NO ORDER IS PAID FOR, RESERVED OR DISPATCHED YET in this
  -- slice (an order is PRICED, NO_VENDOR_CHARGE or PAYMENT_REQUIRED, and awaits or is ready for dispatch, until a later task moves it): the states are named so that the task that adds one has to decide what a correction
  -- then is, and the guard refuses it until it has.
  IF OLD.locked_at IS NOT NULL AND NEW.recipient IS DISTINCT FROM OLD.recipient THEN
    IF (pg_catalog.to_jsonb(NEW) - 'version' - 'recipient') IS DISTINCT FROM (pg_catalog.to_jsonb(OLD) - 'version' - 'recipient') THEN
      RAISE EXCEPTION 'a correction of the recipient changes the recipient and nothing else' USING ERRCODE = '23514';
    END IF;
    IF OLD.commercial_state IS NULL OR OLD.commercial_state NOT IN ('PRICED', 'NO_VENDOR_CHARGE', 'PAYMENT_REQUIRED')
       OR OLD.fulfilment_state NOT IN ('AWAITING_RECIPIENT_CONFIRMATION', 'READY_FOR_DISPATCH')
       OR NOT melarc.order_recipient_corrected_here(NEW.id, OLD.version) THEN
      RAISE EXCEPTION 'the recipient of a confirmed order is corrected only while it has not been paid for, reserved or dispatched, on the version that was read, and with the record of the correction' USING ERRCODE = '23514';
    END IF;
    -- THE RECORD IS THE CORRECTION (Run G1, Part 1, item 6): the recipient the order takes is the one the record of this transaction says it became, and the one it leaves is the one that record says it was. A record of
    -- some other change, or of another recipient, beside the update proves nothing: it is a record of what was not done.
    IF NOT EXISTS (
      SELECT 1 FROM public.order_amendment AS a
       WHERE a.order_id = NEW.id AND a.kind = 'RECIPIENT_CORRECTION' AND a.order_version = OLD.version AND a.amended_at = pg_catalog.transaction_timestamp()
         AND a.before = pg_catalog.jsonb_build_object('recipient', OLD.recipient) AND a.after = pg_catalog.jsonb_build_object('recipient', NEW.recipient)
    ) THEN
      RAISE EXCEPTION 'a correction of the recipient moves it from what its record says it was to what its record says it became' USING ERRCODE = '23514';
    END IF;
    -- THE PLACE DOES NOT MOVE IN A CORRECTION: the name, the phone and the text of the address (with its landmark) are what a correction restates; the map link, the coordinates and every other member of the place
    -- the order holds stay as they were, and the zone snapshot never moved (nothing else of the order does, above). A change of where the order goes is a checker's request (S1.39g), not a correction.
    IF (NEW.recipient #- '{name}' #- '{phone}' #- '{phone_as_entered}' #- '{location,address}' #- '{location,landmark}') IS DISTINCT FROM (OLD.recipient #- '{name}' #- '{phone}' #- '{phone_as_entered}' #- '{location,address}' #- '{location,landmark}') THEN
      RAISE EXCEPTION 'a correction of the recipient changes the name, the phone and the text of the address and not the place the order holds' USING ERRCODE = '23514';
    END IF;
    RETURN NEW;
  END IF;
  -- THE AMENDMENT OF AN ORDER THAT IS NOT CONFIRMED: what the officer transcribed changes only while the price is not frozen, on the version that was read, beside the record of the amendment made in this
  -- transaction; nothing that is not transcribed moves with it, and the content rules are the ones of an order that is made.
  IF melarc.order_editable(NEW) IS DISTINCT FROM melarc.order_editable(OLD) THEN
    IF OLD.locked_at IS NOT NULL OR NEW.locked_at IS NOT NULL OR NEW.commercial_state IS NOT NULL OR NOT melarc.order_amended_here(NEW.id, OLD.version) THEN
      RAISE EXCEPTION 'an order is amended only while its price is not frozen, on the version that was read, and with the record of the amendment' USING ERRCODE = '23514';
    END IF;
    IF melarc.order_fixed(NEW) IS DISTINCT FROM melarc.order_fixed(OLD) THEN
      RAISE EXCEPTION 'an amendment changes what was transcribed and nothing else' USING ERRCODE = '23514';
    END IF;
    PERFORM melarc.order_content_check(NEW, OLD.responsible_hub_id);
    RETURN NEW;
  END IF;
  -- THE CLEARANCE FOR DISPATCH AND THE RETURN FROM IT (SLICE-002, tasks B1 and B4; state-machines.md section 9): a doorstep order moves from
  -- AWAITING_RECIPIENT_CONFIRMATION to READY_FOR_DISPATCH while its recipient's confirmation is CONFIRMED and it is commercially cleared
  -- (CREDIT_RESERVED, PREPAID or NO_VENDOR_CHARGE), and back only beside the version of the facts that changed, with a confirmation that no longer
  -- stands. Nothing else of it moves with either, and no other move of its fulfilment is made yet: each arrives with the operation that makes it.
  IF NEW.fulfilment_state IS DISTINCT FROM OLD.fulfilment_state THEN
    IF OLD.lane IS DISTINCT FROM 'DOORSTEP'
       OR NOT ((OLD.fulfilment_state = 'AWAITING_RECIPIENT_CONFIRMATION' AND NEW.fulfilment_state = 'READY_FOR_DISPATCH')
            OR (OLD.fulfilment_state = 'READY_FOR_DISPATCH' AND NEW.fulfilment_state = 'AWAITING_RECIPIENT_CONFIRMATION')) THEN
      RAISE EXCEPTION 'the fulfilment of an order moves by the act that moves it: a doorstep order is cleared for dispatch by its recipient''s confirmation, and no other move is made yet' USING ERRCODE = '23514';
    END IF;
    IF (pg_catalog.to_jsonb(NEW) - 'version' - 'fulfilment_state') IS DISTINCT FROM (pg_catalog.to_jsonb(OLD) - 'version' - 'fulfilment_state') THEN
      RAISE EXCEPTION 'the clearance for dispatch moves the fulfilment of the order and nothing else' USING ERRCODE = '23514';
    END IF;
    IF NEW.fulfilment_state = 'AWAITING_RECIPIENT_CONFIRMATION' THEN
      IF melarc.principal_type() IS DISTINCT FROM 'SYSTEM' OR melarc.task_capability() IS DISTINCT FROM 'confirmation_reset'
         OR NOT EXISTS (SELECT 1 FROM public.recipient_contact_version AS v WHERE v.order_id = NEW.id AND v.created_at = pg_catalog.transaction_timestamp())
         OR EXISTS (SELECT 1 FROM public.recipient_confirmation AS c WHERE c.order_id = NEW.id AND c.state = 'CONFIRMED') THEN
        RAISE EXCEPTION 'an order returns to await its recipient only when what the recipient confirmed changed' USING ERRCODE = '23514';
      END IF;
      RETURN NEW;
    END IF;
    IF OLD.commercial_state IS NULL OR OLD.commercial_state NOT IN ('CREDIT_RESERVED', 'PREPAID', 'NO_VENDOR_CHARGE') THEN
      RAISE EXCEPTION 'an order is cleared for dispatch once it is commercially cleared' USING ERRCODE = '23514', DETAIL = 'reason=ORDER_NOT_COMMERCIALLY_CLEARED';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM public.recipient_confirmation AS c WHERE c.order_id = NEW.id AND c.state = 'CONFIRMED') THEN
      RAISE EXCEPTION 'a doorstep order is cleared for dispatch once its recipient has confirmed' USING ERRCODE = '23514', DETAIL = 'reason=RECIPIENT_NOT_CONFIRMED';
    END IF;
    RETURN NEW;
  END IF;
  -- An update. So far an order takes one change: the freeze of its price. Nothing else about it is moved.
  IF (pg_catalog.to_jsonb(NEW) - 'version' - 'locked_price_minor' - 'locked_at' - 'payer_allocation' - 'commercial_state')
     IS DISTINCT FROM (pg_catalog.to_jsonb(OLD) - 'version' - 'locked_price_minor' - 'locked_at' - 'payer_allocation' - 'commercial_state') THEN
    RAISE EXCEPTION 'an order is kept as it was: the freeze of its price is the one change it takes so far' USING ERRCODE = '23514';
  END IF;
  IF OLD.locked_at IS NOT NULL THEN
    IF NEW.locked_price_minor IS DISTINCT FROM OLD.locked_price_minor OR NEW.locked_at IS DISTINCT FROM OLD.locked_at THEN
      RAISE EXCEPTION 'a locked price is never rewritten: a correction is a linked adjustment' USING ERRCODE = '23514';
    END IF;
    IF NEW.payer_allocation IS DISTINCT FROM OLD.payer_allocation THEN
      -- The portions of a locked price move only to what a payer correction decided in this very transaction wrote, for this order, with the commercial gate re-run from the new portions: the zero branch first.
      IF NOT EXISTS (
        SELECT 1 FROM public.payer_correction AS c
         WHERE c.order_id = NEW.id AND c.state = 'APPROVED' AND c.decided_at = pg_catalog.transaction_timestamp()
           AND c.resulting_allocation = NEW.payer_allocation AND c.resulting_commercial_state IS NOT DISTINCT FROM NEW.commercial_state
      ) THEN
        RAISE EXCEPTION 'the portions of a locked price change only by a payer correction that was approved' USING ERRCODE = '23514';
      END IF;
      IF OLD.commercial_state IS NULL OR OLD.commercial_state NOT IN ('NO_VENDOR_CHARGE', 'PAYMENT_REQUIRED') THEN
        RAISE EXCEPTION 'the portions of a price that has been paid for or reserved are not corrected here' USING ERRCODE = '23514', DETAIL = 'reason=STATE_CONFLICT', HINT = 'rule=order_progressed';
      END IF;
      -- THE PAYER DOES NOT MOVE ONCE THE ORDER IS PAST DISPATCH (SLICE-002, task B4; the Product Owner, 14 December 2026): the amount recorded at
      -- the receipt stands, whatever asked for the change.
      IF OLD.fulfilment_state NOT IN ('AWAITING_RECIPIENT_CONFIRMATION', 'READY_FOR_DISPATCH') THEN
        RAISE EXCEPTION 'the portions of an order that has been dispatched are not corrected' USING ERRCODE = '23514', DETAIL = 'reason=STATE_CONFLICT', HINT = 'rule=order_dispatched';
      END IF;
      IF (NEW.payer_allocation ->> 'sender_minor') IS NULL OR (NEW.payer_allocation ->> 'sender_minor') !~ '^[0-9]+$'
         OR (NEW.payer_allocation ->> 'recipient_minor') IS NULL OR (NEW.payer_allocation ->> 'recipient_minor') !~ '^[0-9]+$'
         OR (NEW.payer_allocation ->> 'sender_minor')::bigint + (NEW.payer_allocation ->> 'recipient_minor')::bigint <> melarc.order_price_in_force(NEW.id) THEN
        RAISE EXCEPTION 'the portions of the price in force add up to it' USING ERRCODE = '23514';
      END IF;
      IF NEW.commercial_state IS DISTINCT FROM (CASE WHEN (NEW.payer_allocation ->> 'sender_minor')::bigint = 0 THEN 'NO_VENDOR_CHARGE' ELSE 'PAYMENT_REQUIRED' END) THEN
        RAISE EXCEPTION 'the commercial gate is re-run from the new portions: zero is NO_VENDOR_CHARGE, above zero is PAYMENT_REQUIRED' USING ERRCODE = '23514';
      END IF;
    ELSIF NEW.commercial_state IS DISTINCT FROM OLD.commercial_state THEN
      -- The commercial gate: made once, from PRICED, by the resolved vendor portion alone (zero is tested first and reads nothing of the account), to one of the two outcomes D-12 leaves.
      IF OLD.commercial_state IS DISTINCT FROM 'PRICED' THEN
        RAISE EXCEPTION 'the commercial gate is run once, from PRICED' USING ERRCODE = '23514', DETAIL = 'reason=STATE_CONFLICT', HINT = 'rule=gate_already_run';
      END IF;
      IF (OLD.payer_allocation ->> 'sender_minor')::bigint = 0 THEN
        IF NEW.commercial_state IS DISTINCT FROM 'NO_VENDOR_CHARGE' THEN
          RAISE EXCEPTION 'a resolved vendor portion of zero is NO_VENDOR_CHARGE' USING ERRCODE = '23514';
        END IF;
      ELSIF NEW.commercial_state IS DISTINCT FROM 'PAYMENT_REQUIRED' THEN
        RAISE EXCEPTION 'a vendor portion above zero, with no allowance to reserve it against, is PAYMENT_REQUIRED' USING ERRCODE = '23514';
      END IF;
    END IF;
    RETURN NEW;
  END IF;
  IF NEW.locked_price_minor IS NULL THEN
    RETURN NEW;
  END IF;

  -- The freeze.
  SELECT * INTO intake FROM public.pickup_intake AS i WHERE i.id = OLD.pickup_intake_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'an order is frozen for an intake the officer''s hubs show' USING ERRCODE = '23514';
  END IF;
  IF OLD.intake_parcel_id IS NOT NULL THEN
    SELECT * INTO parcel FROM public.intake_parcel AS p WHERE p.id = OLD.intake_parcel_id;
    IF NOT FOUND OR parcel.state <> 'ARRIVED' THEN
      RAISE EXCEPTION 'an order is frozen once its parcel has arrived' USING ERRCODE = '23514', DETAIL = 'reason=STATE_CONFLICT', HINT = 'rule=parcel_not_arrived';
    END IF;
  END IF;
  IF intake.state = 'AWAITING_COUNT' THEN
    RAISE EXCEPTION 'an order is frozen once the vendor''s check-in is finished: a parcel tapped while it is open can still be taken back' USING ERRCODE = '23514', DETAIL = 'reason=STATE_CONFLICT', HINT = 'rule=check_in_open';
  END IF;
  IF NEW.commercial_state IS DISTINCT FROM 'PRICED' THEN
    RAISE EXCEPTION 'a frozen order enters its commercial machine at PRICED' USING ERRCODE = '23514';
  END IF;
  IF NEW.locked_price_minor IS DISTINCT FROM (OLD.price_components_snapshot ->> 'total_minor')::integer THEN
    RAISE EXCEPTION 'the locked price is the price that was calculated' USING ERRCODE = '23514';
  END IF;
  IF (NEW.payer_allocation ->> 'sender_minor') IS NULL OR (NEW.payer_allocation ->> 'sender_minor') !~ '^[0-9]+$'
     OR (NEW.payer_allocation ->> 'recipient_minor') IS NULL OR (NEW.payer_allocation ->> 'recipient_minor') !~ '^[0-9]+$'
     OR (NEW.payer_allocation ->> 'sender_minor')::bigint + (NEW.payer_allocation ->> 'recipient_minor')::bigint <> NEW.locked_price_minor THEN
    RAISE EXCEPTION 'the portions of the locked price add up to it' USING ERRCODE = '23514';
  END IF;
  NEW.locked_at := pg_catalog.clock_timestamp();
  RETURN NEW;
END
$$;
--> statement-breakpoint
ALTER FUNCTION melarc.order_guard() OWNER TO melarc_owner;
--> statement-breakpoint
REVOKE ALL ON FUNCTION melarc.order_guard() FROM PUBLIC;
--> statement-breakpoint
DROP FUNCTION melarc.record_recipient_call(uuid, text, text, text, text, jsonb);
--> statement-breakpoint
-- THE CALL, restated from 0194 (SLICE-002, task B4): it names the version of the facts it was made about, locks the order before its
-- confirmation, and records a call about former facts as superseded.
CREATE FUNCTION melarc.record_recipient_call(
  p_order uuid,
  p_outcome text,
  p_reason_code text,
  p_note text,
  p_refined_location_note text,
  p_requested_location jsonb,
  p_contact_version uuid
)
RETURNS TABLE (
  attempt_id uuid,
  previous_state text,
  confirmation_state text,
  order_state text,
  request_id uuid,
  number_dialled text,
  actor_type text,
  reason_label text,
  reason_attribution text,
  hub_id uuid,
  superseded boolean
)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  previous_type text := coalesce(pg_catalog.current_setting('melarc.principal_type', true), '');
  previous_capability text := coalesce(pg_catalog.current_setting('melarc.task_capability', true), '');
  caller text := melarc.principal_type();
  actor text;
  actor_id uuid;
  held public.recipient_confirmation%ROWTYPE;
  stop_id uuid;
  run_state text;
  reason public.reason_code%ROWTYPE;
  facts record;
  next_state text;
  landmark text := nullif(pg_catalog.btrim(coalesce(p_refined_location_note, '')), '');
  note_text text := nullif(pg_catalog.btrim(coalesce(p_note, '')), '');
  request uuid;
  attempt uuid := pg_catalog.gen_random_uuid();
  fulfilment text;
  made_about public.recipient_contact_version%ROWTYPE;
  stale boolean := false;
BEGIN
  -- Who may call: staff, or a rider, under the key of the call.
  IF coalesce(pg_catalog.current_setting('melarc.authorization_key', true), '') <> 'dispatch.recipient_confirmation.work'
     OR caller IS NULL OR caller NOT IN ('STAFF', 'RIDER') THEN
    RAISE EXCEPTION 'a recipient call is recorded by staff or by the rider who holds it, under the key of the call' USING ERRCODE = '42501';
  END IF;
  IF caller = 'STAFF' THEN
    actor := 'OPS';
    actor_id := melarc.current_principal_id();
  ELSE
    actor := 'RIDER';
    actor_id := melarc.current_rider_id();
  END IF;
  IF actor_id IS NULL OR p_order IS NULL THEN
    RAISE EXCEPTION 'a recipient call is recorded by a known caller, for one order' USING ERRCODE = '42501';
  END IF;

  -- What was said, before anything is read: one of the four outcomes; a reason exactly where the call failed; a place exactly where it was given.
  IF p_outcome IS NULL OR p_outcome NOT IN ('confirmed', 'reschedule', 'address_correction', 'unreachable') THEN
    RAISE EXCEPTION 'a call ends in one of its four outcomes' USING ERRCODE = '23514', DETAIL = 'reason=VALIDATION_FAILED', HINT = 'rule=outcome';
  END IF;
  IF p_outcome = 'unreachable' AND nullif(pg_catalog.btrim(coalesce(p_reason_code, '')), '') IS NULL THEN
    RAISE EXCEPTION 'a call that did not reach the recipient says why' USING ERRCODE = '23514', DETAIL = 'reason=REASON_REQUIRED', HINT = 'rule=reason_required';
  END IF;
  IF p_outcome <> 'unreachable' AND p_reason_code IS NOT NULL THEN
    RAISE EXCEPTION 'a call that reached the recipient carries no reason' USING ERRCODE = '23514', DETAIL = 'reason=VALIDATION_FAILED', HINT = 'rule=reason_not_carried';
  END IF;
  IF p_outcome = 'address_correction' AND (p_requested_location IS NULL OR pg_catalog.jsonb_typeof(p_requested_location) IS DISTINCT FROM 'object'
     OR nullif(pg_catalog.btrim(coalesce(p_requested_location ->> 'address', '')), '') IS NULL) THEN
    RAISE EXCEPTION 'an address correction gives the place the recipient asked for' USING ERRCODE = '23514', DETAIL = 'reason=VALIDATION_FAILED', HINT = 'rule=corrected_address_required';
  END IF;
  IF p_outcome <> 'address_correction' AND p_requested_location IS NOT NULL THEN
    RAISE EXCEPTION 'only an address correction gives a place' USING ERRCODE = '23514', DETAIL = 'reason=VALIDATION_FAILED', HINT = 'rule=corrected_address_not_carried';
  END IF;
  IF p_contact_version IS NULL THEN
    RAISE EXCEPTION 'a call names the version of the facts it was made about' USING ERRCODE = '23514', DETAIL = 'reason=VALIDATION_FAILED', HINT = 'rule=contact_version_required';
  END IF;

  -- As the caller: whether it has this call at all (the confirmation's policies hold the key, the hub and, for a rider, the call), asked before
  -- anything is locked.
  IF NOT EXISTS (SELECT 1 FROM public.recipient_confirmation AS c WHERE c.order_id = p_order) THEN
    RAISE EXCEPTION 'the caller has no call to make for this order' USING ERRCODE = '23514', DETAIL = 'reason=NOT_FOUND', HINT = 'rule=no_call';
  END IF;
  -- As the system: the order locked first, as every writer of its facts takes it (task B4), and then read, in a statement of its own, so that a
  -- change committed while the call waited is the one it sees.
  PERFORM pg_catalog.set_config('melarc.principal_type', 'SYSTEM', true);
  PERFORM pg_catalog.set_config('melarc.task_capability', 'recipient_call', true);
  PERFORM 1 FROM public."order" AS o WHERE o.id = p_order FOR UPDATE;
  SELECT o.lane, o.fulfilment_state, o.commercial_state, melarc.order_terms_in_force(o.id) -> 'location' AS place
    INTO facts
    FROM public."order" AS o WHERE o.id = p_order;
  PERFORM pg_catalog.set_config('melarc.principal_type', previous_type, true);
  PERFORM pg_catalog.set_config('melarc.task_capability', previous_capability, true);
  -- As the caller: the order's confirmation, locked.
  SELECT c.* INTO held FROM public.recipient_confirmation AS c WHERE c.order_id = p_order FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'the caller has no call to make for this order' USING ERRCODE = '23514', DETAIL = 'reason=NOT_FOUND', HINT = 'rule=no_call';
  END IF;
  -- The order's stop, if it is on a run: the checkpoint closes when the run leaves, and a rider calls only from a draft.
  SELECT s.id, r.state INTO stop_id, run_state
    FROM public.delivery_stop AS s
    JOIN public.delivery_run AS r ON r.id = s.delivery_run_id AND r.responsible_hub_id = s.responsible_hub_id
   WHERE s.order_id = p_order AND s.released_at IS NULL;
  IF FOUND AND run_state <> 'DRAFT' THEN
    RAISE EXCEPTION 'the call before dispatch closed when the run left: the next call is the next stop''s' USING ERRCODE = '23514', DETAIL = 'reason=STATE_CONFLICT', HINT = 'rule=checkpoint_closed';
  END IF;
  IF caller = 'RIDER' AND run_state IS DISTINCT FROM 'DRAFT' THEN
    RAISE EXCEPTION 'a rider calls from the calls of a draft assigned to it' USING ERRCODE = '23514', DETAIL = 'reason=NOT_FOUND', HINT = 'rule=no_call';
  END IF;
  -- THE VERSION the call was made about, one of this order's and no other's; the order is locked, so no newer one appears while this is judged. A
  -- call about former facts is recorded as what happened and moves nothing, whatever the record now awaits.
  SELECT v.* INTO made_about FROM public.recipient_contact_version AS v WHERE v.id = p_contact_version AND v.order_id = p_order;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'the facts the call names are not facts of this order' USING ERRCODE = '23514', DETAIL = 'reason=VALIDATION_FAILED', HINT = 'rule=contact_version_unknown';
  END IF;
  stale := EXISTS (SELECT 1 FROM public.recipient_contact_version AS w WHERE w.order_id = p_order AND w.generation > made_about.generation);
  IF NOT stale AND held.state = 'CONFIRMED' THEN
    RAISE EXCEPTION 'the recipient has confirmed: a confirmed call is not made again' USING ERRCODE = '23514', DETAIL = 'reason=STATE_CONFLICT', HINT = 'rule=already_confirmed';
  END IF;
  IF NOT stale AND held.state NOT IN ('AWAITING_ATTEMPT', 'ATTEMPTED_NO_ANSWER') THEN
    RAISE EXCEPTION 'the call awaits a decision of Ops' USING ERRCODE = '23514', DETAIL = 'reason=STATE_CONFLICT', HINT = 'rule=awaits_ops';
  END IF;

  -- The reason, as the caller reads the catalogue: an active RECIPIENT_CONTACT reason of this checkpoint, with the note it requires.
  IF p_outcome = 'unreachable' THEN
    SELECT c.* INTO reason FROM public.reason_code AS c WHERE c.code = p_reason_code AND c.domain = 'RECIPIENT_CONTACT' AND c.active;
    IF NOT FOUND OR NOT ('PRE_DISPATCH' = ANY (reason.valid_checkpoints)) THEN
      RAISE EXCEPTION 'the reason is not one of a call before dispatch' USING ERRCODE = '23514', DETAIL = 'reason=REASON_NOT_VALID_FOR_CHECKPOINT', HINT = 'rule=reason_checkpoint';
    END IF;
    IF reason.requires_note AND note_text IS NULL THEN
      RAISE EXCEPTION 'this reason needs a note in words' USING ERRCODE = '23514', DETAIL = 'reason=REASON_REQUIRED', HINT = 'rule=note_required';
    END IF;
  END IF;
  next_state := CASE p_outcome
                  WHEN 'confirmed' THEN 'CONFIRMED'
                  WHEN 'reschedule' THEN 'DETAILS_CORRECTION_REQUIRED'
                  WHEN 'address_correction' THEN 'DETAILS_CORRECTION_REQUIRED'
                  ELSE CASE WHEN reason.code = 'RECIPIENT_DECLINED' THEN 'REFUSED' ELSE 'ATTEMPTED_NO_ANSWER' END
                END;

  IF facts.lane IS DISTINCT FROM 'DOORSTEP' OR facts.commercial_state IS NOT DISTINCT FROM 'REVERSED'
     OR facts.fulfilment_state IS NULL
     OR NOT (facts.fulfilment_state = 'AWAITING_RECIPIENT_CONFIRMATION' OR (stale AND facts.fulfilment_state = 'READY_FOR_DISPATCH')) THEN
    RAISE EXCEPTION 'the order no longer awaits its recipient''s call' USING ERRCODE = '23514', DETAIL = 'reason=STATE_CONFLICT', HINT = 'rule=order_not_awaiting';
  END IF;

  -- A SUPERSEDED CALL (task B4): kept with the number that was rung and the version it was about; it corrects, confirms, captures and clears
  -- nothing, and the service answers it as the conflict it is once it is committed.
  IF stale THEN
    INSERT INTO public.recipient_contact_attempt (id, order_id, responsible_hub_id, checkpoint, delivery_stop_id, performed_by_actor_type, performed_by,
                                                  outcome, pre_dispatch_outcome, reason_snapshot, contact_number_used, note, contact_version_id, superseded)
    VALUES (attempt, p_order, held.responsible_hub_id, 'PRE_DISPATCH', NULL, actor, actor_id,
            CASE WHEN p_outcome = 'unreachable' THEN 'UNSUCCESSFUL' ELSE 'SUCCESSFUL' END, p_outcome,
            CASE WHEN p_outcome = 'unreachable'
                 THEN pg_catalog.jsonb_build_object('reason_code', reason.code, 'label', reason.label, 'attribution', reason.attribution) END,
            made_about.official_phone, note_text, made_about.id, true);
    RETURN QUERY SELECT attempt, held.state, held.state, facts.fulfilment_state, NULL::uuid, made_about.official_phone, actor, reason.label, reason.attribution, held.responsible_hub_id, true;
    RETURN;
  END IF;

  -- As the caller: the request an address correction makes, the attempt, the record, and the landmark on the order's stop.
  IF p_outcome = 'address_correction' THEN
    request := pg_catalog.gen_random_uuid();
    INSERT INTO public.location_change_request (id, order_id, responsible_hub_id, original_location, requested_location, requested_by,
                                                recorded_by_actor_type, recorded_by, note)
    VALUES (request, p_order, held.responsible_hub_id, facts.place, p_requested_location, 'RECIPIENT', actor, actor_id, note_text);
  END IF;
  INSERT INTO public.recipient_contact_attempt (id, order_id, responsible_hub_id, checkpoint, delivery_stop_id, performed_by_actor_type, performed_by,
                                                outcome, pre_dispatch_outcome, reason_snapshot, contact_number_used, note, location_change_request_id, contact_version_id)
  VALUES (attempt, p_order, held.responsible_hub_id, 'PRE_DISPATCH', NULL, actor, actor_id,
          CASE WHEN p_outcome = 'unreachable' THEN 'UNSUCCESSFUL' ELSE 'SUCCESSFUL' END, p_outcome,
          CASE WHEN p_outcome = 'unreachable'
               THEN pg_catalog.jsonb_build_object('reason_code', reason.code, 'label', reason.label, 'attribution', reason.attribution) END,
          made_about.official_phone, note_text, request, made_about.id);
  UPDATE public.recipient_confirmation
     SET state = next_state, refined_location_note = coalesce(landmark, refined_location_note)
   WHERE order_id = p_order;
  IF landmark IS NOT NULL AND stop_id IS NOT NULL THEN
    UPDATE public.delivery_stop SET refined_location_note = landmark WHERE id = stop_id;
  END IF;

  -- As the system: the order cleared for dispatch, where the call confirmed it and it is commercially cleared (state-machines.md section 9).
  fulfilment := facts.fulfilment_state;
  IF next_state = 'CONFIRMED' AND facts.commercial_state IN ('CREDIT_RESERVED', 'PREPAID', 'NO_VENDOR_CHARGE') THEN
    PERFORM pg_catalog.set_config('melarc.principal_type', 'SYSTEM', true);
    PERFORM pg_catalog.set_config('melarc.task_capability', 'recipient_call', true);
    UPDATE public."order" SET fulfilment_state = 'READY_FOR_DISPATCH' WHERE id = p_order;
    PERFORM pg_catalog.set_config('melarc.principal_type', previous_type, true);
    PERFORM pg_catalog.set_config('melarc.task_capability', previous_capability, true);
    fulfilment := 'READY_FOR_DISPATCH';
  END IF;

  RETURN QUERY SELECT attempt, held.state, next_state, fulfilment, request, made_about.official_phone, actor, reason.label, reason.attribution, held.responsible_hub_id, false;
END
$$;
--> statement-breakpoint
ALTER FUNCTION melarc.record_recipient_call(uuid, text, text, text, text, jsonb, uuid) OWNER TO melarc_owner;
--> statement-breakpoint
REVOKE ALL ON FUNCTION melarc.record_recipient_call(uuid, text, text, text, text, jsonb, uuid) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION melarc.record_recipient_call(uuid, text, text, text, text, jsonb, uuid) TO melarc_api_runtime;
--> statement-breakpoint
DROP FUNCTION melarc.correct_order_recipient(uuid, integer, uuid, text, jsonb);
--> statement-breakpoint
-- THE CORRECTION OF THE RECIPIENT, restated from 0124: the reconciliation is its last step.
CREATE FUNCTION melarc.correct_order_recipient(p_order uuid, p_version integer, p_amendment uuid, p_note text, p_recipient jsonb)
RETURNS TABLE (version integer, changed text[], confirmation_reset boolean, order_returned boolean, order_cleared boolean)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  ord public."order"%ROWTYPE;
  held public.pickup_intake%ROWTYPE;
  fields text[] := ARRAY[]::text[];
BEGIN
  IF melarc.principal_type() IS DISTINCT FROM 'STAFF'
     OR coalesce(pg_catalog.current_setting('melarc.authorization_key', true), '') <> 'hub.intake.itemize' THEN
    RAISE EXCEPTION 'the recipient of an order is corrected by the officer who holds the key to itemize, and by nobody else' USING ERRCODE = '42501';
  END IF;
  IF p_note IS NULL OR pg_catalog.btrim(p_note) = '' THEN
    RAISE EXCEPTION 'a correction says why' USING ERRCODE = '23514', DETAIL = 'reason=REASON_REQUIRED';
  END IF;
  IF p_recipient IS NULL OR pg_catalog.jsonb_typeof(p_recipient) IS DISTINCT FROM 'object' THEN
    RAISE EXCEPTION 'a correction restates the recipient' USING ERRCODE = '22023';
  END IF;
  SELECT i.* INTO held FROM public.pickup_intake AS i
   WHERE i.id = (SELECT o.pickup_intake_id FROM public."order" AS o WHERE o.id = p_order) FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'there is no such order in the officer''s hubs' USING ERRCODE = '42501';
  END IF;
  SELECT * INTO ord FROM public."order" AS o WHERE o.id = p_order FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'there is no such order in the officer''s hubs' USING ERRCODE = '42501';
  END IF;
  IF ord.version <> p_version THEN
    RAISE EXCEPTION 'the order has changed since it was read' USING ERRCODE = '23514', DETAIL = 'reason=STATE_CONFLICT', HINT = 'rule=stale';
  END IF;
  IF ord.locked_at IS NULL THEN
    RAISE EXCEPTION 'the recipient of an order that is not confirmed is amended with the order' USING ERRCODE = '23514', DETAIL = 'reason=STATE_CONFLICT', HINT = 'rule=order_not_confirmed';
  END IF;
  IF ord.commercial_state = 'REVERSED' THEN
    RAISE EXCEPTION 'an order whose arrival was taken back is history' USING ERRCODE = '23514', DETAIL = 'reason=STATE_CONFLICT', HINT = 'rule=order_reversed';
  END IF;
  -- Nothing has been paid for, reserved or dispatched yet, so no order is past a correction; the day one is, the rule names it.
  IF ord.commercial_state IS NULL OR ord.commercial_state NOT IN ('PRICED', 'NO_VENDOR_CHARGE', 'PAYMENT_REQUIRED') THEN
    RAISE EXCEPTION 'an order that has been paid for or reserved is not corrected here' USING ERRCODE = '23514', DETAIL = 'reason=STATE_CONFLICT', HINT = 'rule=order_progressed';
  END IF;
  IF ord.fulfilment_state NOT IN ('AWAITING_RECIPIENT_CONFIRMATION', 'READY_FOR_DISPATCH') THEN
    RAISE EXCEPTION 'an order that has been dispatched is not corrected here' USING ERRCODE = '23514', DETAIL = 'reason=STATE_CONFLICT', HINT = 'rule=order_dispatched';
  END IF;
  IF (ord.recipient ->> 'name') IS DISTINCT FROM (p_recipient ->> 'name') THEN fields := pg_catalog.array_append(fields, 'name'); END IF;
  IF (ord.recipient ->> 'phone') IS DISTINCT FROM (p_recipient ->> 'phone') THEN fields := pg_catalog.array_append(fields, 'phone'); END IF;
  IF (ord.recipient -> 'location') IS DISTINCT FROM (p_recipient -> 'location') THEN fields := pg_catalog.array_append(fields, 'address'); END IF;
  IF pg_catalog.cardinality(fields) = 0 THEN
    RAISE EXCEPTION 'a correction changes something' USING ERRCODE = '23514', DETAIL = 'reason=VALIDATION_FAILED', HINT = 'rule=no_change';
  END IF;
  INSERT INTO public.order_amendment (id, order_id, responsible_hub_id, amended_by, order_version, note, before, after, kind)
  VALUES (p_amendment, p_order, ord.responsible_hub_id, melarc.current_principal_id(), p_version, pg_catalog.btrim(p_note),
          pg_catalog.jsonb_build_object('recipient', ord.recipient), pg_catalog.jsonb_build_object('recipient', p_recipient), 'RECIPIENT_CORRECTION');
  UPDATE public."order" SET recipient = p_recipient WHERE id = p_order;
  -- THE CONFIRMATION AND THE ORDER FOLLOW (SLICE-002, task B4).
  RETURN QUERY SELECT r.final_version, fields, r.confirmation_reset, r.order_returned, r.order_cleared FROM melarc.reconcile_recipient_confirmation(p_order, 'RECIPIENT_CORRECTION') AS r;
END
$$;
--> statement-breakpoint
ALTER FUNCTION melarc.correct_order_recipient(uuid, integer, uuid, text, jsonb) OWNER TO melarc_owner;
--> statement-breakpoint
REVOKE ALL ON FUNCTION melarc.correct_order_recipient(uuid, integer, uuid, text, jsonb) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION melarc.correct_order_recipient(uuid, integer, uuid, text, jsonb) TO melarc_api_runtime;
--> statement-breakpoint
DROP FUNCTION melarc.decide_order_terms_change(uuid, text, integer, text, text, text);
--> statement-breakpoint
-- THE DECISION OF A CHANGE OF TERMS, restated from 0135: it answers what became of the order, and the reconciliation is its last step.
CREATE FUNCTION melarc.decide_order_terms_change(p_change uuid, p_decision text, p_version integer, p_reviewed text, p_note text, p_configuration text DEFAULT NULL)
RETURNS TABLE (final_version integer, confirmation_reset boolean, order_returned boolean, order_cleared boolean)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  written integer;
  chg public.order_terms_change%ROWTYPE;
  ord public."order"%ROWTYPE;
  new_sender integer;
  new_recipient integer;
BEGIN
  IF melarc.principal_type() IS DISTINCT FROM 'STAFF' THEN
    RAISE EXCEPTION 'a change of terms is decided by the officer who holds the key of the checker of its kind' USING ERRCODE = '42501';
  END IF;
  IF p_decision NOT IN ('APPROVE', 'REJECT') THEN
    RAISE EXCEPTION 'a change of terms is approved or rejected' USING ERRCODE = '22023';
  END IF;
  SELECT * INTO chg FROM public.order_terms_change AS c WHERE c.id = p_change FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'there is no such change in the officer''s hubs' USING ERRCODE = '42501';
  END IF;
  IF coalesce(pg_catalog.current_setting('melarc.authorization_key', true), '') <> (CASE chg.kind WHEN 'ROUTE_ONLY' THEN 'pricing.correction.approve' ELSE 'pricing.reprice.approve' END) THEN
    RAISE EXCEPTION 'a change of terms is decided by the officer who holds the key of the checker of its kind' USING ERRCODE = '42501';
  END IF;
  IF chg.version <> p_version THEN
    RAISE EXCEPTION 'the change has changed since it was read' USING ERRCODE = '23514', DETAIL = 'reason=STATE_CONFLICT', HINT = 'rule=stale';
  END IF;
  SELECT * INTO ord FROM public."order" AS o WHERE o.id = chg.order_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'there is no such order in the officer''s hubs' USING ERRCODE = '42501';
  END IF;
  IF p_decision = 'REJECT' THEN
    UPDATE public.order_terms_change SET state = 'REJECTED', decided_by = melarc.current_principal_id(), decided_at = pg_catalog.transaction_timestamp(), decision_note = p_note WHERE id = p_change;
    RETURN QUERY SELECT ord.version, false, false, false;
    RETURN;
  END IF;
  -- THE CONFIGURATION THE TERMS WERE CHECKED ON IS THE ONE IN FORCE WHEN THE APPROVAL HOLDS ITS LOCKS. The service compared the rates, the zones and the aliases it had read with the ones in force, and then waited for the change's lock and the order's:
  -- a rate or a zone that moved in that wait is told here, after both locks, on the instant of this statement, and nothing is written. A caller that gives no fingerprint (a second writer) is held by the digest of the terms alone.
  IF p_configuration IS NOT NULL AND p_configuration IS DISTINCT FROM melarc.hub_configuration_fingerprint(chg.responsible_hub_id, pg_catalog.clock_timestamp()) THEN
    RAISE EXCEPTION 'the rates or the zones changed while this was being decided: ask again, so that the new terms are reviewed' USING ERRCODE = '23514', DETAIL = 'reason=STATE_CONFLICT', HINT = 'rule=configuration_moved';
  END IF;
  IF p_reviewed IS DISTINCT FROM chg.terms_digest THEN
    RAISE EXCEPTION 'the terms that were reviewed are not the terms of the change' USING ERRCODE = '23514', DETAIL = 'reason=STATE_CONFLICT', HINT = 'rule=terms_not_reviewed';
  END IF;
  new_sender := (chg.proposed_terms #>> '{payer_allocation,sender_minor}')::integer;
  new_recipient := (chg.proposed_terms #>> '{payer_allocation,recipient_minor}')::integer;
  -- A required notice that cannot be recorded refuses the decision before anything is written: a recipient whose own portion would change must be one a text can go to.
  IF chg.kind = 'REPRICE' AND new_recipient IS DISTINCT FROM (ord.payer_allocation ->> 'recipient_minor')::integer THEN
    PERFORM melarc.require_recipient_number(ord);
  END IF;
  UPDATE public.order_terms_change
     SET state = 'APPROVED', decided_by = melarc.current_principal_id(), decided_at = pg_catalog.transaction_timestamp(), decision_note = p_note,
         sequence = ord.terms_changes + 1,
         resulting_allocation = CASE chg.kind WHEN 'ROUTE_ONLY' THEN ord.payer_allocation ELSE chg.proposed_terms -> 'payer_allocation' END,
         resulting_commercial_state = CASE chg.kind WHEN 'ROUTE_ONLY' THEN ord.commercial_state ELSE chg.proposed_terms ->> 'commercial_state' END
   WHERE id = p_change;
  IF chg.kind = 'ROUTE_ONLY' THEN
    UPDATE public."order" SET terms_changes = ord.terms_changes + 1 WHERE id = ord.id;
    RETURN QUERY SELECT * FROM melarc.reconcile_recipient_confirmation(ord.id, 'TERMS_CHANGE');
    RETURN;
  END IF;
  -- THE NOTICES: each payer whose OWN portion changes is told their own new amount, in this transaction, and a payer whose portion does not move is told nothing. The sender (a registered vendor or a walk-in) is told by
  -- the first envelope, the recipient by the second. The lane reads the order's code, the amount and (for the recipient) the number for that one send; the words are drafts the lane holds back until they are approved, so the
  -- change shows the notice as held and never as sent. A provider that is down never undoes a decision: the notice is retried by the lane and its outcome is told on the change.
  BEGIN
    IF new_sender IS DISTINCT FROM (ord.payer_allocation ->> 'sender_minor')::integer THEN
      INSERT INTO public.outbox (id, event_type, aggregate_type, aggregate_id, responsible_hub_id, vendor_organization_id, originating_principal_type, originating_principal_id, operation_id, correlation_id, payload)
      SELECT pg_catalog.uuidv7(), 'order.terms.repriced', 'PICKUP_REQUEST', r.id, ord.responsible_hub_id, r.vendor_organization_id, 'STAFF', melarc.current_principal_id(), 'decideOrderTermsChange',
             pg_catalog.current_setting('melarc.correlation_id', true),
             pg_catalog.jsonb_build_object('terms_change', chg.id, 'order', ord.id, 'order_code', ord.code, 'amount_minor', new_sender::text)
        FROM public.pickup_intake AS i JOIN public.pickup_request AS r ON r.id = i.pickup_request_id WHERE i.id = ord.pickup_intake_id;
      GET DIAGNOSTICS written = ROW_COUNT;
      IF written <> 1 THEN RAISE EXCEPTION 'a payer whose portion moved is told by one envelope, and none was written'; END IF;
    END IF;
    IF new_recipient IS DISTINCT FROM (ord.payer_allocation ->> 'recipient_minor')::integer THEN
      INSERT INTO public.outbox (id, event_type, aggregate_type, aggregate_id, responsible_hub_id, vendor_organization_id, originating_principal_type, originating_principal_id, operation_id, correlation_id, payload)
      SELECT pg_catalog.uuidv7(), 'order.terms.recipient_repriced', 'PICKUP_REQUEST', r.id, ord.responsible_hub_id, r.vendor_organization_id, 'STAFF', melarc.current_principal_id(), 'decideOrderTermsChange',
             pg_catalog.current_setting('melarc.correlation_id', true),
             pg_catalog.jsonb_build_object('terms_change', chg.id, 'order', ord.id, 'order_code', ord.code, 'amount_minor', new_recipient::text)
        FROM public.pickup_intake AS i JOIN public.pickup_request AS r ON r.id = i.pickup_request_id WHERE i.id = ord.pickup_intake_id;
      GET DIAGNOSTICS written = ROW_COUNT;
      IF written <> 1 THEN RAISE EXCEPTION 'a payer whose portion moved is told by one envelope, and none was written'; END IF;
    END IF;
  EXCEPTION WHEN OTHERS THEN
    RAISE EXCEPTION 'a notice that this decision needs could not be recorded, so nothing was changed' USING ERRCODE = '23514', DETAIL = 'reason=NOTIFICATION_FAILED', HINT = 'rule=notice_not_recorded';
  END;
  UPDATE public."order" SET terms_changes = ord.terms_changes + 1, payer_allocation = chg.proposed_terms -> 'payer_allocation', commercial_state = chg.proposed_terms ->> 'commercial_state' WHERE id = ord.id;
  -- THE CONFIRMATION AND THE ORDER FOLLOW (SLICE-002, task B4), once every change of this decision is made.
  RETURN QUERY SELECT * FROM melarc.reconcile_recipient_confirmation(ord.id, 'TERMS_CHANGE');
END
$$;
--> statement-breakpoint
ALTER FUNCTION melarc.decide_order_terms_change(uuid, text, integer, text, text, text) OWNER TO melarc_owner;
--> statement-breakpoint
REVOKE ALL ON FUNCTION melarc.decide_order_terms_change(uuid, text, integer, text, text, text) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION melarc.decide_order_terms_change(uuid, text, integer, text, text, text) TO melarc_api_runtime;
--> statement-breakpoint
DROP FUNCTION melarc.decide_payer_correction(uuid, text, integer);
--> statement-breakpoint
-- THE DECISION OF A PAYER CORRECTION, restated from 0134: refused past dispatch, and the reconciliation is its last step.
CREATE FUNCTION melarc.decide_payer_correction(p_correction uuid, p_decision text, p_version integer)
RETURNS TABLE (final_version integer, confirmation_reset boolean, order_returned boolean, order_cleared boolean)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  written integer;
  corr public.payer_correction%ROWTYPE;
  ord public."order"%ROWTYPE;
  sender integer;
  allocation jsonb;
  outcome text;
  price integer;
BEGIN
  IF melarc.principal_type() IS DISTINCT FROM 'STAFF'
     OR coalesce(pg_catalog.current_setting('melarc.authorization_key', true), '') <> 'pricing.correction.approve' THEN
    RAISE EXCEPTION 'a payer correction is decided by the officer who holds the key of the checker' USING ERRCODE = '42501';
  END IF;
  IF p_decision NOT IN ('APPROVE', 'REJECT') THEN
    RAISE EXCEPTION 'a payer correction is approved or rejected' USING ERRCODE = '22023';
  END IF;
  SELECT * INTO corr FROM public.payer_correction AS c WHERE c.id = p_correction FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'there is no such correction in the officer''s hubs' USING ERRCODE = '42501';
  END IF;
  IF corr.version <> p_version THEN
    RAISE EXCEPTION 'the correction has changed since it was read' USING ERRCODE = '23514', DETAIL = 'reason=STATE_CONFLICT', HINT = 'rule=stale';
  END IF;
  SELECT * INTO ord FROM public."order" AS o WHERE o.id = corr.order_id FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'there is no such order in the officer''s hubs' USING ERRCODE = '42501';
  END IF;
  -- NO DECISION ONCE THE ORDER IS PAST DISPATCH (SLICE-002, task B4): the amount recorded at the receipt stands.
  IF ord.fulfilment_state NOT IN ('AWAITING_RECIPIENT_CONFIRMATION', 'READY_FOR_DISPATCH') THEN
    RAISE EXCEPTION 'the payer of an order that has been dispatched is not corrected' USING ERRCODE = '23514', DETAIL = 'reason=STATE_CONFLICT', HINT = 'rule=order_dispatched';
  END IF;
  IF p_decision = 'REJECT' THEN
    UPDATE public.payer_correction SET state = 'REJECTED', decided_by = melarc.current_principal_id(), decided_at = pg_catalog.transaction_timestamp() WHERE id = p_correction;
    RETURN QUERY SELECT ord.version, false, false, false;
    RETURN;
  END IF;
  price := melarc.order_price_in_force(ord.id);
  sender := melarc.payer_portion(price, corr.proposed);
  IF sender IS NULL OR sender < 0 THEN
    RAISE EXCEPTION 'the proposed arrangement cannot be resolved into portions of the locked price' USING ERRCODE = '23514', DETAIL = 'reason=VALIDATION_FAILED', HINT = 'rule=unresolvable';
  END IF;
  allocation := pg_catalog.jsonb_build_object('payer_intent', corr.proposed ->> 'payer_intent', 'split_basis', corr.proposed ->> 'split_basis', 'sender_minor', sender, 'recipient_minor', price - sender);
  outcome := CASE WHEN sender = 0 THEN 'NO_VENDOR_CHARGE' ELSE 'PAYMENT_REQUIRED' END;
  -- A required notice that cannot be recorded refuses the decision before anything is written.
  IF (price - sender) IS DISTINCT FROM (ord.payer_allocation ->> 'recipient_minor')::integer THEN
    PERFORM melarc.require_recipient_number(ord);
  END IF;
  UPDATE public.payer_correction
     SET state = 'APPROVED', decided_by = melarc.current_principal_id(), decided_at = pg_catalog.transaction_timestamp(),
         resulting_allocation = allocation, resulting_commercial_state = outcome
   WHERE id = p_correction;
  -- THE NOTICES (Run K): each payer whose own portion changed is told their own new amount, in this transaction, by the lane, for that one send; a payer whose portion did not move is told nothing.
  BEGIN
    IF sender IS DISTINCT FROM (ord.payer_allocation ->> 'sender_minor')::integer THEN
      INSERT INTO public.outbox (id, event_type, aggregate_type, aggregate_id, responsible_hub_id, vendor_organization_id, originating_principal_type, originating_principal_id, operation_id, correlation_id, payload)
      SELECT pg_catalog.uuidv7(), 'order.payer.sender_changed', 'PICKUP_REQUEST', r.id, ord.responsible_hub_id, r.vendor_organization_id, 'STAFF', melarc.current_principal_id(), 'approvePayerCorrection',
             pg_catalog.current_setting('melarc.correlation_id', true),
             pg_catalog.jsonb_build_object('correction', corr.id, 'order', ord.id, 'order_code', ord.code, 'amount_minor', sender::text)
        FROM public.pickup_intake AS i JOIN public.pickup_request AS r ON r.id = i.pickup_request_id WHERE i.id = ord.pickup_intake_id;
      GET DIAGNOSTICS written = ROW_COUNT;
      IF written <> 1 THEN RAISE EXCEPTION 'a payer whose portion moved is told by one envelope, and none was written'; END IF;
    END IF;
    IF (price - sender) IS DISTINCT FROM (ord.payer_allocation ->> 'recipient_minor')::integer THEN
      INSERT INTO public.outbox (id, event_type, aggregate_type, aggregate_id, responsible_hub_id, vendor_organization_id, originating_principal_type, originating_principal_id, operation_id, correlation_id, payload)
      SELECT pg_catalog.uuidv7(), 'order.payer.recipient_changed', 'PICKUP_REQUEST', r.id, ord.responsible_hub_id, r.vendor_organization_id, 'STAFF', melarc.current_principal_id(), 'approvePayerCorrection',
             pg_catalog.current_setting('melarc.correlation_id', true),
             pg_catalog.jsonb_build_object('correction', corr.id, 'order', ord.id, 'order_code', ord.code, 'amount_minor', (price - sender)::text)
        FROM public.pickup_intake AS i JOIN public.pickup_request AS r ON r.id = i.pickup_request_id WHERE i.id = ord.pickup_intake_id;
      GET DIAGNOSTICS written = ROW_COUNT;
      IF written <> 1 THEN RAISE EXCEPTION 'a payer whose portion moved is told by one envelope, and none was written'; END IF;
    END IF;
  EXCEPTION WHEN OTHERS THEN
    RAISE EXCEPTION 'a notice that this decision needs could not be recorded, so nothing was changed' USING ERRCODE = '23514', DETAIL = 'reason=NOTIFICATION_FAILED', HINT = 'rule=notice_not_recorded';
  END;
  UPDATE public."order" SET payer_allocation = allocation, commercial_state = outcome WHERE id = ord.id;
  -- THE ORDER FOLLOWS ITS GATE (SLICE-002, task B4): the confirmed facts are the same, so only the clearance can move.
  RETURN QUERY SELECT * FROM melarc.reconcile_recipient_confirmation(ord.id, 'PAYER_CORRECTION');
END
$$;
--> statement-breakpoint
ALTER FUNCTION melarc.decide_payer_correction(uuid, text, integer) OWNER TO melarc_owner;
--> statement-breakpoint
REVOKE ALL ON FUNCTION melarc.decide_payer_correction(uuid, text, integer) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION melarc.decide_payer_correction(uuid, text, integer) TO melarc_api_runtime;
--> statement-breakpoint
-- THE REQUEST OF A PAYER CORRECTION, restated from 0113: refused past dispatch.
CREATE OR REPLACE FUNCTION melarc.request_payer_correction(p_id uuid, p_order uuid, p_proposed jsonb, p_note text, p_version integer) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  ord public."order"%ROWTYPE;
BEGIN
  IF melarc.principal_type() IS DISTINCT FROM 'STAFF'
     OR coalesce(pg_catalog.current_setting('melarc.authorization_key', true), '') <> 'pricing.correction.create' THEN
    RAISE EXCEPTION 'a payer correction is requested by the officer who holds the key of the maker' USING ERRCODE = '42501';
  END IF;
  SELECT * INTO ord FROM public."order" AS o WHERE o.id = p_order FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'there is no such order in the officer''s hubs' USING ERRCODE = '42501';
  END IF;
  IF ord.version <> p_version THEN
    RAISE EXCEPTION 'the order has changed since it was read' USING ERRCODE = '23514', DETAIL = 'reason=STATE_CONFLICT', HINT = 'rule=stale';
  END IF;
  -- NO REQUEST ONCE THE ORDER IS PAST DISPATCH (SLICE-002, task B4): the amount recorded at the receipt stands.
  IF ord.fulfilment_state NOT IN ('AWAITING_RECIPIENT_CONFIRMATION', 'READY_FOR_DISPATCH') THEN
    RAISE EXCEPTION 'the payer of an order that has been dispatched is not corrected' USING ERRCODE = '23514', DETAIL = 'reason=STATE_CONFLICT', HINT = 'rule=order_dispatched';
  END IF;
  INSERT INTO public.payer_correction (id, order_id, responsible_hub_id, requested_by, previous_allocation, proposed, note)
  VALUES (p_id, p_order, ord.responsible_hub_id, melarc.current_principal_id(), coalesce(ord.payer_allocation, '{}'::jsonb), p_proposed, p_note);
  RETURN p_id;
END
$$;
--> statement-breakpoint
ALTER FUNCTION melarc.request_payer_correction(uuid, uuid, jsonb, text, integer) OWNER TO melarc_owner;
--> statement-breakpoint
REVOKE ALL ON FUNCTION melarc.request_payer_correction(uuid, uuid, jsonb, text, integer) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION melarc.request_payer_correction(uuid, uuid, jsonb, text, integer) TO melarc_api_runtime;
