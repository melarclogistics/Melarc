ALTER TABLE "reason_code" DROP CONSTRAINT "reason_code_domain_closed";--> statement-breakpoint
ALTER TABLE "delivery_run" ADD COLUMN "cancelled_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "delivery_run" ADD COLUMN "cancellation_snapshot" jsonb;--> statement-breakpoint
ALTER TABLE "reason_code" ADD CONSTRAINT "reason_code_domain_closed" CHECK ("reason_code"."domain" IN ('DELIVERY_FAILURE', 'RECIPIENT_CONTACT', 'PICKUP_STOP_SKIP', 'HANDOFF_FAILURE', 'PICKUP_CANCELLATION', 'PICKUP_FAILURE', 'PICKUP_SHORT_COUNT', 'PICKUP_CARRYOVER', 'PICKUP_OVER_COUNT', 'PICKUP_RUN_CLOSE', 'DELIVERY_STOP_REMOVAL', 'DELIVERY_RUN_CANCELLATION', 'SESSION_REVOCATION', 'STAFF_PROFILE_REJECTION', 'STAFF_MFA_RESET', 'CREDENTIAL_ADMINISTRATION', 'RIDER_DEVICE_REPLACEMENT', 'RIDER_DEVICE_REVOCATION', 'RIDER_PROFILE_REJECTION', 'BUNDLE_CHANGE', 'STAFF_MFA_ENROLMENT'));--> statement-breakpoint
ALTER TABLE "delivery_run" ADD CONSTRAINT "delivery_run_cancellation_facts" CHECK (("delivery_run"."state" = 'CANCELLED') = ("delivery_run"."cancelled_at" IS NOT NULL) AND ("delivery_run"."cancelled_at" IS NULL) = ("delivery_run"."cancellation_snapshot" IS NULL) AND ("delivery_run"."cancellation_snapshot" IS NULL OR jsonb_typeof("delivery_run"."cancellation_snapshot") = 'object'));
--> statement-breakpoint
-- SLICE-002, task C2 (the Product Owner's Batch 2 instruction of 14 December 2026; openapi.yaml `addDeliveryStops`, `removeDeliveryStop`,
-- `transferDeliveryStops`, `cancelDeliveryRun`, `reopenDeliveryRun`; state-machines.md sections 12 and 12.1, rows for the owner's signature, D-02-26;
-- features/dispatch/delivery-run-build.md `AC-SLICE-002-26` to `-28`, `-54`, `-58`). A draft gains and loses parcels, two drafts exchange them,
-- a draft is cancelled and the same run is reopened. Nothing is deleted: a parcel that leaves a run leaves its stop behind, skipped and released.
--
--   * One predicate (`melarc.plannable_orders`) says which orders a draft takes: creation, additions, transfers and reopening ask it.
--   * Every change locks the run (both runs of a transfer, in identifier order), then the orders in identifier order, then writes.
--   * A stop is skipped only with its release, on a draft, for a reason of the catalogue, a move to another draft of the hub or the run's
--     cancellation; the reason is written once. A draft is cancelled only when none of its stops holds a parcel; a cancelled run returns to a draft
--     with no release, on a day that has not passed.
--   * The words of the two new reason domains are the Product Owner's (D-02-42): none is seeded, so the removal and the cancellation refuse every
--     code until they are.
--
-- THE ORDERS A DRAFT TAKES, of those given: the hub's, commercially cleared, awaiting dispatch in their lane with a call not yet made or confirmed,
-- promised the date, held by nothing. A claim by another stop is the unique index's to refuse. The caller sets the planning capability.
CREATE FUNCTION melarc.plannable_orders(p_order_ids uuid[], p_hub uuid, p_date date) RETURNS uuid[]
LANGUAGE sql STABLE SET search_path = pg_catalog, pg_temp AS $$
  SELECT coalesce(pg_catalog.array_agg(r.order_id), ARRAY[]::uuid[])
    FROM melarc.delivery_order_rows(p_order_ids) AS r
   WHERE r.responsible_hub_id = p_hub
     AND r.commercial_state IN ('CREDIT_RESERVED', 'PREPAID', 'NO_VENDOR_CHARGE')
     AND ((r.lane = 'DOORSTEP' AND r.fulfilment_state IN ('AWAITING_RECIPIENT_CONFIRMATION', 'READY_FOR_DISPATCH') AND r.confirmation_state IN ('AWAITING_ATTEMPT', 'CONFIRMED'))
          OR (r.lane <> 'DOORSTEP' AND r.fulfilment_state = 'READY_FOR_DISPATCH'))
     AND r.committed_date = p_date
     AND NOT r.vendor_held AND NOT r.parcel_held
$$;
--> statement-breakpoint
ALTER FUNCTION melarc.plannable_orders(uuid[], uuid, date) OWNER TO melarc_owner;
--> statement-breakpoint
REVOKE ALL ON FUNCTION melarc.plannable_orders(uuid[], uuid, date) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION melarc.plannable_orders(uuid[], uuid, date) TO melarc_owner;
--> statement-breakpoint
-- THE OPENING OF A DRAFT, restated from its definition (0203): it asks the one predicate.
CREATE OR REPLACE FUNCTION melarc.create_delivery_run(
  p_run_id uuid,
  p_code text,
  p_hub uuid,
  p_service_date date,
  p_stop_ids uuid[],
  p_order_ids uuid[]
) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  previous_type text := coalesce(pg_catalog.current_setting('melarc.principal_type', true), '');
  previous_capability text := coalesce(pg_catalog.current_setting('melarc.task_capability', true), '');
  asked integer := pg_catalog.cardinality(p_order_ids);
  plannable integer;
BEGIN
  IF melarc.principal_type() IS DISTINCT FROM 'STAFF'
     OR coalesce(pg_catalog.current_setting('melarc.authorization_key', true), '') <> 'dispatch.run.create'
     OR p_hub IS NULL
     OR NOT (melarc.hub_scope_mode() = 'ALL' OR p_hub = ANY (melarc.authorized_hub_ids())) THEN
    RAISE EXCEPTION 'a delivery run is opened by staff at a hub of the key that builds runs' USING ERRCODE = '42501';
  END IF;
  IF asked IS NULL OR asked < 1 OR asked > 64 OR pg_catalog.cardinality(p_stop_ids) IS DISTINCT FROM asked OR p_service_date IS NULL THEN
    RAISE EXCEPTION 'a run takes one to sixty-four orders on one date' USING ERRCODE = '23514', DETAIL = 'reason=VALIDATION_FAILED', HINT = 'rule=list';
  END IF;
  PERFORM pg_catalog.set_config('melarc.principal_type', 'SYSTEM', true);
  PERFORM pg_catalog.set_config('melarc.task_capability', 'delivery_plan', true);
  PERFORM 1 FROM public."order" AS o WHERE o.id = ANY (p_order_ids) ORDER BY o.id FOR NO KEY UPDATE;
  plannable := pg_catalog.cardinality(melarc.plannable_orders(p_order_ids, p_hub, p_service_date));
  PERFORM pg_catalog.set_config('melarc.principal_type', previous_type, true);
  PERFORM pg_catalog.set_config('melarc.task_capability', previous_capability, true);
  IF plannable IS DISTINCT FROM asked THEN
    RAISE EXCEPTION 'an order of the run is not one it may take' USING ERRCODE = '23514', DETAIL = 'reason=VALIDATION_FAILED', HINT = 'rule=not_plannable';
  END IF;
  INSERT INTO public.delivery_run (id, code, responsible_hub_id, service_date, created_by)
  VALUES (p_run_id, p_code, p_hub, p_service_date, melarc.current_principal_id())
  ON CONFLICT (code) DO NOTHING;
  IF NOT FOUND THEN
    RETURN false;
  END IF;
  INSERT INTO public.delivery_stop (id, delivery_run_id, order_id, responsible_hub_id, sequence, refined_location_note)
  SELECT listed.stop_id, p_run_id, listed.order_id, p_hub, listed.position,
         (SELECT c.refined_location_note FROM public.recipient_confirmation AS c WHERE c.order_id = listed.order_id)
    FROM ROWS FROM (pg_catalog.unnest(p_stop_ids), pg_catalog.unnest(p_order_ids)) WITH ORDINALITY AS listed(stop_id, order_id, position);
  RETURN true;
END
$$;
--> statement-breakpoint
ALTER FUNCTION melarc.create_delivery_run(uuid, text, uuid, date, uuid[], uuid[]) OWNER TO melarc_owner;
--> statement-breakpoint
REVOKE ALL ON FUNCTION melarc.create_delivery_run(uuid, text, uuid, date, uuid[], uuid[]) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION melarc.create_delivery_run(uuid, text, uuid, date, uuid[], uuid[]) TO melarc_api_runtime;
--> statement-breakpoint
-- Whether the hub's operating day of a date is over (D-02-38): NULL while the hub has not set the end of its day, so that a caller which may not
-- assume one stays closed on NULL and one that may rely on the calendar alone treats it as open. A value that is not a time still refuses.
CREATE FUNCTION melarc.operating_day_ended(p_hub uuid, p_service_date date) RETURNS boolean
LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  why text;
BEGIN
  RETURN pg_catalog.clock_timestamp() >= melarc.operating_day_closes_at(p_hub, p_service_date);
EXCEPTION WHEN check_violation THEN
  GET STACKED DIAGNOSTICS why = PG_EXCEPTION_DETAIL;
  IF why IS DISTINCT FROM 'reason=SETTING_MISSING' THEN
    RAISE;
  END IF;
  RETURN NULL;
END
$$;
--> statement-breakpoint
ALTER FUNCTION melarc.operating_day_ended(uuid, date) OWNER TO melarc_owner;
--> statement-breakpoint
REVOKE ALL ON FUNCTION melarc.operating_day_ended(uuid, date) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION melarc.operating_day_ended(uuid, date) TO melarc_owner;
--> statement-breakpoint
-- THE GUARD OF A RUN, restated from its definition (0203): as before, and two moves for every writer: a draft whose stops hold no parcel is
-- cancelled for a reason of the catalogue, and a cancelled run is reopened as a draft without its release, on a day that has not passed.
CREATE OR REPLACE FUNCTION melarc.delivery_run_guard() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  cancelling boolean := OLD.state = 'DRAFT' AND NEW.state = 'CANCELLED';
  reopening boolean := OLD.state = 'CANCELLED' AND NEW.state = 'DRAFT';
  reason_needs_note boolean;
BEGIN
  IF NEW.id IS DISTINCT FROM OLD.id
     OR NEW.code IS DISTINCT FROM OLD.code
     OR NEW.responsible_hub_id IS DISTINCT FROM OLD.responsible_hub_id
     OR NEW.service_date IS DISTINCT FROM OLD.service_date
     OR NEW.created_by IS DISTINCT FROM OLD.created_by
     OR NEW.created_at IS DISTINCT FROM OLD.created_at THEN
    RAISE EXCEPTION 'a delivery run keeps its identity, its hub and its service date' USING ERRCODE = '23514';
  END IF;
  IF NEW.state IS DISTINCT FROM OLD.state AND NOT (cancelling OR reopening) THEN
    RAISE EXCEPTION 'a delivery run does not change its state yet: each move arrives with the operation that makes it' USING ERRCODE = '23514';
  END IF;
  IF cancelling THEN
    IF NEW.assigned_rider_id IS DISTINCT FROM OLD.assigned_rider_id OR NEW.released_for_confirmation_at IS DISTINCT FROM OLD.released_for_confirmation_at THEN
      RAISE EXCEPTION 'a cancellation keeps the run as it was' USING ERRCODE = '23514';
    END IF;
    IF EXISTS (SELECT 1 FROM public.delivery_stop AS s WHERE s.delivery_run_id = NEW.id AND s.released_at IS NULL) THEN
      RAISE EXCEPTION 'a cancelled delivery run holds no parcel' USING ERRCODE = '23514';
    END IF;
    SELECT rc.requires_note INTO reason_needs_note FROM public.reason_code AS rc
     WHERE rc.domain = 'DELIVERY_RUN_CANCELLATION' AND rc.active AND rc.code = (NEW.cancellation_snapshot ->> 'reason_code');
    IF NOT FOUND THEN
      RAISE EXCEPTION 'a draft is cancelled for a reason of the catalogue' USING ERRCODE = '23514', DETAIL = 'reason=REASON_NOT_ACTIVE', HINT = 'rule=cancellation_reason';
    END IF;
    IF reason_needs_note AND pg_catalog.btrim(coalesce(NEW.cancellation_snapshot ->> 'note', '')) = '' THEN
      RAISE EXCEPTION 'the reason of the cancellation asks for a note' USING ERRCODE = '23514', DETAIL = 'reason=REASON_REQUIRED', HINT = 'rule=cancellation_reason';
    END IF;
  END IF;
  IF reopening THEN
    IF NEW.released_for_confirmation_at IS NOT NULL THEN
      RAISE EXCEPTION 'a reopened delivery run is released for its calls again' USING ERRCODE = '23514';
    END IF;
    IF NEW.assigned_rider_id IS NOT NULL AND NEW.assigned_rider_id IS DISTINCT FROM OLD.assigned_rider_id THEN
      RAISE EXCEPTION 'a reopened delivery run keeps its rider or has none' USING ERRCODE = '23514';
    END IF;
    IF NEW.service_date < (pg_catalog.transaction_timestamp() AT TIME ZONE 'Africa/Accra')::date THEN
      RAISE EXCEPTION 'a delivery run of a day that has passed is not reopened' USING ERRCODE = '23514', DETAIL = 'reason=SERVICE_DATE_NOT_PERMITTED', HINT = 'rule=past';
    END IF;
  END IF;
  IF OLD.state IN ('COMPLETED', 'CANCELLED') AND NOT reopening
     AND (pg_catalog.to_jsonb(NEW) - 'version') IS DISTINCT FROM (pg_catalog.to_jsonb(OLD) - 'version') THEN
    RAISE EXCEPTION 'a completed or cancelled delivery run is frozen' USING ERRCODE = '23514';
  END IF;
  IF OLD.state <> 'DRAFT' AND NOT reopening
     AND (NEW.assigned_rider_id IS DISTINCT FROM OLD.assigned_rider_id OR NEW.assigned_at IS DISTINCT FROM OLD.assigned_at) THEN
    RAISE EXCEPTION 'the rider of a delivery run is set while it is a draft' USING ERRCODE = '23514';
  END IF;
  IF OLD.released_for_confirmation_at IS NOT NULL AND NOT reopening
     AND (NEW.released_for_confirmation_at IS DISTINCT FROM OLD.released_for_confirmation_at
          OR NEW.released_for_confirmation_by IS DISTINCT FROM OLD.released_for_confirmation_by) THEN
    RAISE EXCEPTION 'the release of a delivery run is written once' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
ALTER FUNCTION melarc.delivery_run_guard() OWNER TO melarc_owner;
--> statement-breakpoint
REVOKE ALL ON FUNCTION melarc.delivery_run_guard() FROM PUBLIC;
--> statement-breakpoint
-- THE GUARD OF A STOP, restated from its definition (0205): as before, and one move for every writer: a pending stop of a draft is skipped with its
-- claim released in the same change, for a reason of the catalogue, a move to another draft of its hub, or its run's cancellation; the reason it was
-- skipped is written once.
CREATE OR REPLACE FUNCTION melarc.delivery_stop_guard() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  skip text := NEW.skip_snapshot ->> 'reason_code';
  reason_needs_note boolean;
BEGIN
  IF NEW.id IS DISTINCT FROM OLD.id
     OR NEW.delivery_run_id IS DISTINCT FROM OLD.delivery_run_id
     OR NEW.order_id IS DISTINCT FROM OLD.order_id
     OR NEW.responsible_hub_id IS DISTINCT FROM OLD.responsible_hub_id
     OR NEW.created_at IS DISTINCT FROM OLD.created_at THEN
    RAISE EXCEPTION 'a delivery stop keeps its run, its order and its hub' USING ERRCODE = '23514';
  END IF;
  IF NEW.state IS DISTINCT FROM OLD.state THEN
    IF NOT (OLD.state = 'PENDING' AND NEW.state = 'SKIPPED') THEN
      RAISE EXCEPTION 'a delivery stop does not change its state yet: each move arrives with the operation that makes it' USING ERRCODE = '23514';
    END IF;
    IF OLD.released_at IS NOT NULL OR NEW.released_at IS NULL THEN
      RAISE EXCEPTION 'a delivery stop taken off releases its claim in the same change' USING ERRCODE = '23514';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM public.delivery_run AS r WHERE r.id = NEW.delivery_run_id AND r.state = 'DRAFT') THEN
      RAISE EXCEPTION 'a delivery stop is taken off a draft run' USING ERRCODE = '23514';
    END IF;
    IF skip = 'STOP_REMOVED' AND NEW.skip_snapshot ->> 'moved_to_run_id' IS NOT NULL THEN
      IF NOT EXISTS (SELECT 1 FROM public.delivery_run AS r
                      WHERE r.id = (NEW.skip_snapshot ->> 'moved_to_run_id')::uuid AND r.id <> NEW.delivery_run_id
                        AND r.responsible_hub_id = NEW.responsible_hub_id AND r.state = 'DRAFT') THEN
        RAISE EXCEPTION 'a parcel moves to another draft of its hub' USING ERRCODE = '23514';
      END IF;
    ELSIF skip = 'STOP_REMOVED' THEN
      SELECT rc.requires_note INTO reason_needs_note FROM public.reason_code AS rc
       WHERE rc.domain = 'DELIVERY_STOP_REMOVAL' AND rc.active AND rc.code = (NEW.skip_snapshot -> 'removal' ->> 'reason_code');
      IF NOT FOUND THEN
        RAISE EXCEPTION 'a parcel is taken off for a reason of the catalogue' USING ERRCODE = '23514', DETAIL = 'reason=REASON_NOT_ACTIVE', HINT = 'rule=removal_reason';
      END IF;
      IF reason_needs_note AND pg_catalog.btrim(coalesce(NEW.skip_snapshot ->> 'note', '')) = '' THEN
        RAISE EXCEPTION 'the reason of the removal asks for a note' USING ERRCODE = '23514', DETAIL = 'reason=REASON_REQUIRED', HINT = 'rule=removal_reason';
      END IF;
    ELSIF skip IS DISTINCT FROM 'RUN_CANCELLED' THEN
      RAISE EXCEPTION 'a delivery stop is skipped for a removal, a move or its run''s cancellation' USING ERRCODE = '23514';
    END IF;
  ELSIF NEW.skip_snapshot IS DISTINCT FROM OLD.skip_snapshot THEN
    RAISE EXCEPTION 'the reason a delivery stop was skipped is written once' USING ERRCODE = '23514';
  END IF;
  IF OLD.released_at IS NOT NULL AND NEW.released_at IS DISTINCT FROM OLD.released_at THEN
    RAISE EXCEPTION 'the release of the claim of a delivery stop is never changed or cleared' USING ERRCODE = '23514';
  END IF;
  IF NEW.refined_location_note IS DISTINCT FROM OLD.refined_location_note
     AND NOT EXISTS (SELECT 1 FROM public.recipient_confirmation AS c
                      WHERE c.order_id = NEW.order_id AND c.refined_location_note IS NOT DISTINCT FROM NEW.refined_location_note) THEN
    RAISE EXCEPTION 'a delivery stop carries the landmark its order''s call captured' USING ERRCODE = '23514';
  END IF;
  IF NEW.sequence IS DISTINCT FROM OLD.sequence
     AND NOT EXISTS (SELECT 1 FROM public.delivery_run AS r
                      WHERE r.id = NEW.delivery_run_id
                        AND (r.state = 'DRAFT'
                             OR (r.state = 'DISPATCHED' AND coalesce(pg_catalog.current_setting('melarc.authorization_key', true), '') = 'dispatch.run.execute'))) THEN
    RAISE EXCEPTION 'the sequence of a delivery run is set while it is a draft' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
ALTER FUNCTION melarc.delivery_stop_guard() OWNER TO melarc_owner;
--> statement-breakpoint
REVOKE ALL ON FUNCTION melarc.delivery_stop_guard() FROM PUBLIC;
--> statement-breakpoint
-- The key that builds runs also changes them: it reopens and cancels a run and takes a parcel off one (0203 admitted the sequence and the rider).
ALTER POLICY "delivery_run_plan_update" ON "delivery_run" USING (
  CASE melarc.principal_type()
    WHEN 'STAFF' THEN current_user = 'melarc_owner' AND coalesce(current_setting('melarc.authorization_key', true), '') IN ('dispatch.run.sequence', 'dispatch.run.assign', 'dispatch.run.create') AND (melarc.hub_scope_mode() = 'ALL' OR "delivery_run"."responsible_hub_id" = ANY (melarc.authorized_hub_ids()))
    ELSE false
  END
);
--> statement-breakpoint
ALTER POLICY "delivery_stop_plan_update" ON "delivery_stop" USING (
  CASE melarc.principal_type()
    WHEN 'STAFF' THEN current_user = 'melarc_owner' AND coalesce(current_setting('melarc.authorization_key', true), '') IN ('dispatch.run.sequence', 'dispatch.run.create') AND (melarc.hub_scope_mode() = 'ALL' OR "delivery_stop"."responsible_hub_id" = ANY (melarc.authorized_hub_ids()))
    ELSE false
  END
);
--> statement-breakpoint
-- The lock every change of a run takes first, restated from 0203: the key that builds runs takes it too.
CREATE OR REPLACE FUNCTION melarc.lock_delivery_run(p_run uuid) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
BEGIN
  IF melarc.principal_type() IS DISTINCT FROM 'STAFF'
     OR coalesce(pg_catalog.current_setting('melarc.authorization_key', true), '') NOT IN ('dispatch.run.sequence', 'dispatch.run.assign', 'dispatch.run.create') THEN
    RAISE EXCEPTION 'a delivery run is locked by staff under the key of the change' USING ERRCODE = '42501';
  END IF;
  PERFORM 1 FROM public.delivery_run AS r
    WHERE r.id = p_run AND (melarc.hub_scope_mode() = 'ALL' OR r.responsible_hub_id = ANY (melarc.authorized_hub_ids()))
      FOR UPDATE;
  RETURN FOUND;
END
$$;
--> statement-breakpoint
ALTER FUNCTION melarc.lock_delivery_run(uuid) OWNER TO melarc_owner;
--> statement-breakpoint
REVOKE ALL ON FUNCTION melarc.lock_delivery_run(uuid) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION melarc.lock_delivery_run(uuid) TO melarc_api_runtime;
--> statement-breakpoint
-- THE ADDITION (openapi.yaml `addDeliveryStops`): orders judged as at creation, now, under their locks, appended after the last stop of a draft of
-- a day that has not passed; at most sixty-four of its stops hold a parcel.
CREATE FUNCTION melarc.add_delivery_stops(p_run uuid, p_stop_ids uuid[], p_order_ids uuid[]) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  previous_type text := coalesce(pg_catalog.current_setting('melarc.principal_type', true), '');
  previous_capability text := coalesce(pg_catalog.current_setting('melarc.task_capability', true), '');
  run public.delivery_run%ROWTYPE;
  asked integer := pg_catalog.cardinality(p_order_ids);
  holding integer;
  last_place integer;
  plannable uuid[];
BEGIN
  IF melarc.principal_type() IS DISTINCT FROM 'STAFF'
     OR coalesce(pg_catalog.current_setting('melarc.authorization_key', true), '') <> 'dispatch.run.create' THEN
    RAISE EXCEPTION 'parcels are added to a run by staff under the key that builds runs' USING ERRCODE = '42501';
  END IF;
  SELECT r.* INTO run FROM public.delivery_run AS r
   WHERE r.id = p_run AND (melarc.hub_scope_mode() = 'ALL' OR r.responsible_hub_id = ANY (melarc.authorized_hub_ids()))
     FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'no such delivery run' USING ERRCODE = '23514', DETAIL = 'reason=NOT_FOUND', HINT = 'rule=no_run';
  END IF;
  IF run.state <> 'DRAFT' THEN
    RAISE EXCEPTION 'parcels are added to a draft' USING ERRCODE = '23514', DETAIL = 'reason=STATE_CONFLICT', HINT = 'rule=not_draft';
  END IF;
  IF run.service_date < (pg_catalog.transaction_timestamp() AT TIME ZONE 'Africa/Accra')::date THEN
    RAISE EXCEPTION 'nothing is added to a day that has passed' USING ERRCODE = '23514', DETAIL = 'reason=SERVICE_DATE_NOT_PERMITTED', HINT = 'rule=past';
  END IF;
  SELECT pg_catalog.count(*) INTO holding FROM public.delivery_stop AS s WHERE s.delivery_run_id = p_run AND s.released_at IS NULL;
  IF asked IS NULL OR asked < 1 OR pg_catalog.cardinality(p_stop_ids) IS DISTINCT FROM asked OR holding + asked > 64 THEN
    RAISE EXCEPTION 'a run holds one to sixty-four parcels' USING ERRCODE = '23514', DETAIL = 'reason=VALIDATION_FAILED', HINT = 'rule=list';
  END IF;
  PERFORM pg_catalog.set_config('melarc.principal_type', 'SYSTEM', true);
  PERFORM pg_catalog.set_config('melarc.task_capability', 'delivery_plan', true);
  PERFORM 1 FROM public."order" AS o WHERE o.id = ANY (p_order_ids) ORDER BY o.id FOR NO KEY UPDATE;
  plannable := melarc.plannable_orders(p_order_ids, run.responsible_hub_id, run.service_date);
  PERFORM pg_catalog.set_config('melarc.principal_type', previous_type, true);
  PERFORM pg_catalog.set_config('melarc.task_capability', previous_capability, true);
  IF pg_catalog.cardinality(plannable) IS DISTINCT FROM asked THEN
    RAISE EXCEPTION 'an order of the list is not one the run may take' USING ERRCODE = '23514', DETAIL = 'reason=VALIDATION_FAILED', HINT = 'rule=not_plannable';
  END IF;
  SELECT coalesce(pg_catalog.max(s.sequence), 0) INTO last_place FROM public.delivery_stop AS s WHERE s.delivery_run_id = p_run;
  INSERT INTO public.delivery_stop (id, delivery_run_id, order_id, responsible_hub_id, sequence, refined_location_note)
  SELECT listed.stop_id, p_run, listed.order_id, run.responsible_hub_id, last_place + listed.position,
         (SELECT c.refined_location_note FROM public.recipient_confirmation AS c WHERE c.order_id = listed.order_id)
    FROM ROWS FROM (pg_catalog.unnest(p_stop_ids), pg_catalog.unnest(p_order_ids)) WITH ORDINALITY AS listed(stop_id, order_id, position);
END
$$;
--> statement-breakpoint
ALTER FUNCTION melarc.add_delivery_stops(uuid, uuid[], uuid[]) OWNER TO melarc_owner;
--> statement-breakpoint
REVOKE ALL ON FUNCTION melarc.add_delivery_stops(uuid, uuid[], uuid[]) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION melarc.add_delivery_stops(uuid, uuid[], uuid[]) TO melarc_api_runtime;
--> statement-breakpoint
-- THE REMOVAL (openapi.yaml `removeDeliveryStop`): pending stops of a draft, one, a visit or a selection, skipped with one reason of the catalogue
-- and released together. No order's state changes and no call is lost; the rider's calls of them end with the claim.
CREATE FUNCTION melarc.remove_delivery_stops(p_run uuid, p_stop_ids uuid[], p_removal jsonb, p_note text) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  previous_type text := coalesce(pg_catalog.current_setting('melarc.principal_type', true), '');
  previous_capability text := coalesce(pg_catalog.current_setting('melarc.task_capability', true), '');
  held text;
  asked integer := pg_catalog.cardinality(p_stop_ids);
  orders uuid[];
  instant timestamptz;
BEGIN
  IF melarc.principal_type() IS DISTINCT FROM 'STAFF'
     OR coalesce(pg_catalog.current_setting('melarc.authorization_key', true), '') <> 'dispatch.run.create' THEN
    RAISE EXCEPTION 'parcels are taken off a run by staff under the key that builds runs' USING ERRCODE = '42501';
  END IF;
  SELECT r.state INTO held FROM public.delivery_run AS r
   WHERE r.id = p_run AND (melarc.hub_scope_mode() = 'ALL' OR r.responsible_hub_id = ANY (melarc.authorized_hub_ids()))
     FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'no such delivery run' USING ERRCODE = '23514', DETAIL = 'reason=NOT_FOUND', HINT = 'rule=no_run';
  END IF;
  IF held <> 'DRAFT' THEN
    RAISE EXCEPTION 'parcels are taken off a draft' USING ERRCODE = '23514', DETAIL = 'reason=STATE_CONFLICT', HINT = 'rule=not_draft';
  END IF;
  SELECT pg_catalog.array_agg(s.order_id) INTO orders FROM public.delivery_stop AS s
   WHERE s.delivery_run_id = p_run AND s.id = ANY (p_stop_ids) AND s.state = 'PENDING' AND s.released_at IS NULL;
  IF asked IS NULL OR asked < 1 OR coalesce(pg_catalog.cardinality(orders), 0) IS DISTINCT FROM asked THEN
    RAISE EXCEPTION 'each stop named is a pending stop of the run, once' USING ERRCODE = '23514', DETAIL = 'reason=VALIDATION_FAILED', HINT = 'rule=not_on_run';
  END IF;
  PERFORM pg_catalog.set_config('melarc.principal_type', 'SYSTEM', true);
  PERFORM pg_catalog.set_config('melarc.task_capability', 'delivery_plan', true);
  PERFORM 1 FROM public."order" AS o WHERE o.id = ANY (orders) ORDER BY o.id FOR NO KEY UPDATE;
  PERFORM pg_catalog.set_config('melarc.principal_type', previous_type, true);
  PERFORM pg_catalog.set_config('melarc.task_capability', previous_capability, true);
  instant := pg_catalog.clock_timestamp();
  UPDATE public.delivery_stop
     SET state = 'SKIPPED', released_at = instant,
         skip_snapshot = pg_catalog.jsonb_build_object('reason_code', 'STOP_REMOVED', 'removal', p_removal, 'note', p_note,
                                                       'skipped_by', melarc.current_principal_id(), 'skipped_at', instant)
   WHERE delivery_run_id = p_run AND id = ANY (p_stop_ids);
END
$$;
--> statement-breakpoint
ALTER FUNCTION melarc.remove_delivery_stops(uuid, uuid[], jsonb, text) OWNER TO melarc_owner;
--> statement-breakpoint
REVOKE ALL ON FUNCTION melarc.remove_delivery_stops(uuid, uuid[], jsonb, text) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION melarc.remove_delivery_stops(uuid, uuid[], jsonb, text) TO melarc_api_runtime;
--> statement-breakpoint
-- THE TRANSFER (openapi.yaml `transferDeliveryStops`): pending parcels of one draft to another draft of the hub, both or neither. Both runs are locked
-- in identifier order, then the orders; the parcels leave the source (their stops skipped and released) and are judged as additions to the target.
CREATE FUNCTION melarc.transfer_delivery_stops(p_source uuid, p_target uuid, p_stop_ids uuid[], p_new_stop_ids uuid[]) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  previous_type text := coalesce(pg_catalog.current_setting('melarc.principal_type', true), '');
  previous_capability text := coalesce(pg_catalog.current_setting('melarc.task_capability', true), '');
  source public.delivery_run%ROWTYPE;
  target public.delivery_run%ROWTYPE;
  asked integer := pg_catalog.cardinality(p_stop_ids);
  orders uuid[];
  holding integer;
  last_place integer;
  plannable uuid[];
  instant timestamptz;
BEGIN
  IF melarc.principal_type() IS DISTINCT FROM 'STAFF'
     OR coalesce(pg_catalog.current_setting('melarc.authorization_key', true), '') <> 'dispatch.run.create' THEN
    RAISE EXCEPTION 'parcels are moved between runs by staff under the key that builds runs' USING ERRCODE = '42501';
  END IF;
  IF p_source IS NOT DISTINCT FROM p_target THEN
    RAISE EXCEPTION 'a transfer names two runs' USING ERRCODE = '23514', DETAIL = 'reason=VALIDATION_FAILED', HINT = 'rule=same_run';
  END IF;
  PERFORM 1 FROM public.delivery_run AS r
    WHERE r.id IN (p_source, p_target) AND (melarc.hub_scope_mode() = 'ALL' OR r.responsible_hub_id = ANY (melarc.authorized_hub_ids()))
    ORDER BY r.id
      FOR UPDATE;
  SELECT r.* INTO source FROM public.delivery_run AS r
   WHERE r.id = p_source AND (melarc.hub_scope_mode() = 'ALL' OR r.responsible_hub_id = ANY (melarc.authorized_hub_ids()));
  IF NOT FOUND THEN
    RAISE EXCEPTION 'no such delivery run' USING ERRCODE = '23514', DETAIL = 'reason=NOT_FOUND', HINT = 'rule=no_run';
  END IF;
  SELECT r.* INTO target FROM public.delivery_run AS r
   WHERE r.id = p_target AND (melarc.hub_scope_mode() = 'ALL' OR r.responsible_hub_id = ANY (melarc.authorized_hub_ids()));
  IF NOT FOUND THEN
    RAISE EXCEPTION 'no such delivery run to move to' USING ERRCODE = '23514', DETAIL = 'reason=VALIDATION_FAILED', HINT = 'rule=no_target';
  END IF;
  IF source.responsible_hub_id <> target.responsible_hub_id THEN
    RAISE EXCEPTION 'a parcel moves between drafts of one hub' USING ERRCODE = '23514', DETAIL = 'reason=VALIDATION_FAILED', HINT = 'rule=hub_mismatch';
  END IF;
  IF source.state <> 'DRAFT' OR target.state <> 'DRAFT' THEN
    RAISE EXCEPTION 'parcels move between drafts' USING ERRCODE = '23514', DETAIL = 'reason=STATE_CONFLICT', HINT = 'rule=not_draft';
  END IF;
  IF target.service_date < (pg_catalog.transaction_timestamp() AT TIME ZONE 'Africa/Accra')::date THEN
    RAISE EXCEPTION 'nothing is added to a day that has passed' USING ERRCODE = '23514', DETAIL = 'reason=SERVICE_DATE_NOT_PERMITTED', HINT = 'rule=past';
  END IF;
  SELECT pg_catalog.array_agg(s.order_id ORDER BY listed.position) INTO orders
    FROM pg_catalog.unnest(p_stop_ids) WITH ORDINALITY AS listed(id, position)
    JOIN public.delivery_stop AS s ON s.id = listed.id AND s.delivery_run_id = p_source AND s.state = 'PENDING' AND s.released_at IS NULL;
  IF asked IS NULL OR asked < 1 OR pg_catalog.cardinality(p_new_stop_ids) IS DISTINCT FROM asked
     OR coalesce(pg_catalog.cardinality(orders), 0) IS DISTINCT FROM asked
     OR (SELECT pg_catalog.count(DISTINCT x.id) FROM pg_catalog.unnest(p_stop_ids) AS x(id)) IS DISTINCT FROM asked::bigint THEN
    RAISE EXCEPTION 'each stop named is a pending stop of the run, once' USING ERRCODE = '23514', DETAIL = 'reason=VALIDATION_FAILED', HINT = 'rule=not_on_run';
  END IF;
  SELECT pg_catalog.count(*) INTO holding FROM public.delivery_stop AS s WHERE s.delivery_run_id = p_target AND s.released_at IS NULL;
  IF holding + asked > 64 THEN
    RAISE EXCEPTION 'a run holds one to sixty-four parcels' USING ERRCODE = '23514', DETAIL = 'reason=VALIDATION_FAILED', HINT = 'rule=list';
  END IF;
  PERFORM pg_catalog.set_config('melarc.principal_type', 'SYSTEM', true);
  PERFORM pg_catalog.set_config('melarc.task_capability', 'delivery_plan', true);
  PERFORM 1 FROM public."order" AS o WHERE o.id = ANY (orders) ORDER BY o.id FOR NO KEY UPDATE;
  plannable := melarc.plannable_orders(orders, target.responsible_hub_id, target.service_date);
  PERFORM pg_catalog.set_config('melarc.principal_type', previous_type, true);
  PERFORM pg_catalog.set_config('melarc.task_capability', previous_capability, true);
  IF pg_catalog.cardinality(plannable) IS DISTINCT FROM asked THEN
    RAISE EXCEPTION 'a parcel of the list is not one the other run may take' USING ERRCODE = '23514', DETAIL = 'reason=VALIDATION_FAILED', HINT = 'rule=not_plannable';
  END IF;
  instant := pg_catalog.clock_timestamp();
  UPDATE public.delivery_stop
     SET state = 'SKIPPED', released_at = instant,
         skip_snapshot = pg_catalog.jsonb_build_object('reason_code', 'STOP_REMOVED', 'moved_to_run_id', p_target,
                                                       'skipped_by', melarc.current_principal_id(), 'skipped_at', instant)
   WHERE delivery_run_id = p_source AND id = ANY (p_stop_ids);
  SELECT coalesce(pg_catalog.max(s.sequence), 0) INTO last_place FROM public.delivery_stop AS s WHERE s.delivery_run_id = p_target;
  INSERT INTO public.delivery_stop (id, delivery_run_id, order_id, responsible_hub_id, sequence, refined_location_note)
  SELECT listed.stop_id, p_target, listed.order_id, target.responsible_hub_id, last_place + listed.position,
         (SELECT c.refined_location_note FROM public.recipient_confirmation AS c WHERE c.order_id = listed.order_id)
    FROM ROWS FROM (pg_catalog.unnest(p_new_stop_ids), pg_catalog.unnest(orders)) WITH ORDINALITY AS listed(stop_id, order_id, position);
END
$$;
--> statement-breakpoint
ALTER FUNCTION melarc.transfer_delivery_stops(uuid, uuid, uuid[], uuid[]) OWNER TO melarc_owner;
--> statement-breakpoint
REVOKE ALL ON FUNCTION melarc.transfer_delivery_stops(uuid, uuid, uuid[], uuid[]) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION melarc.transfer_delivery_stops(uuid, uuid, uuid[], uuid[]) TO melarc_api_runtime;
--> statement-breakpoint
-- THE CANCELLATION (openapi.yaml `cancelDeliveryRun`): every parcel of the draft released, its stops skipped with the system's reason, and the run
-- CANCELLED with the reason of the catalogue. Every order keeps its state and is in the pool again whenever it is eligible.
CREATE FUNCTION melarc.cancel_delivery_run(p_run uuid, p_reason jsonb, p_note text) RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  previous_type text := coalesce(pg_catalog.current_setting('melarc.principal_type', true), '');
  previous_capability text := coalesce(pg_catalog.current_setting('melarc.task_capability', true), '');
  held text;
  orders uuid[];
  instant timestamptz;
  released integer;
BEGIN
  IF melarc.principal_type() IS DISTINCT FROM 'STAFF'
     OR coalesce(pg_catalog.current_setting('melarc.authorization_key', true), '') <> 'dispatch.run.create' THEN
    RAISE EXCEPTION 'a run is cancelled by staff under the key that builds runs' USING ERRCODE = '42501';
  END IF;
  SELECT r.state INTO held FROM public.delivery_run AS r
   WHERE r.id = p_run AND (melarc.hub_scope_mode() = 'ALL' OR r.responsible_hub_id = ANY (melarc.authorized_hub_ids()))
     FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'no such delivery run' USING ERRCODE = '23514', DETAIL = 'reason=NOT_FOUND', HINT = 'rule=no_run';
  END IF;
  IF held <> 'DRAFT' THEN
    RAISE EXCEPTION 'only a draft is cancelled' USING ERRCODE = '23514', DETAIL = 'reason=STATE_CONFLICT', HINT = 'rule=not_draft';
  END IF;
  SELECT pg_catalog.array_agg(s.order_id) INTO orders FROM public.delivery_stop AS s WHERE s.delivery_run_id = p_run AND s.released_at IS NULL;
  PERFORM pg_catalog.set_config('melarc.principal_type', 'SYSTEM', true);
  PERFORM pg_catalog.set_config('melarc.task_capability', 'delivery_plan', true);
  PERFORM 1 FROM public."order" AS o WHERE o.id = ANY (coalesce(orders, ARRAY[]::uuid[])) ORDER BY o.id FOR NO KEY UPDATE;
  PERFORM pg_catalog.set_config('melarc.principal_type', previous_type, true);
  PERFORM pg_catalog.set_config('melarc.task_capability', previous_capability, true);
  instant := pg_catalog.clock_timestamp();
  UPDATE public.delivery_stop
     SET state = 'SKIPPED', released_at = instant,
         skip_snapshot = pg_catalog.jsonb_build_object('reason_code', 'RUN_CANCELLED', 'skipped_by', melarc.current_principal_id(), 'skipped_at', instant)
   WHERE delivery_run_id = p_run AND state = 'PENDING' AND released_at IS NULL;
  GET DIAGNOSTICS released = ROW_COUNT;
  UPDATE public.delivery_run
     SET state = 'CANCELLED', cancelled_at = instant,
         cancellation_snapshot = p_reason || pg_catalog.jsonb_build_object('note', p_note, 'cancelled_by', melarc.current_principal_id())
   WHERE id = p_run;
  RETURN released;
END
$$;
--> statement-breakpoint
ALTER FUNCTION melarc.cancel_delivery_run(uuid, jsonb, text) OWNER TO melarc_owner;
--> statement-breakpoint
REVOKE ALL ON FUNCTION melarc.cancel_delivery_run(uuid, jsonb, text) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION melarc.cancel_delivery_run(uuid, jsonb, text) TO melarc_api_runtime;
--> statement-breakpoint
-- THE REOPEN (openapi.yaml `reopenDeliveryRun`): the same run back to a draft, on its own date that has not passed, its release gone, its rider
-- kept only while active at its hub. The orders given are the parcels its cancellation released that the run may take again, judged now; each gets a
-- new stop and the earlier ones stay as its history. TRUE where the rider was kept.
CREATE FUNCTION melarc.reopen_delivery_run(p_run uuid, p_stop_ids uuid[], p_order_ids uuid[]) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  previous_type text := coalesce(pg_catalog.current_setting('melarc.principal_type', true), '');
  previous_capability text := coalesce(pg_catalog.current_setting('melarc.task_capability', true), '');
  run public.delivery_run%ROWTYPE;
  asked integer := coalesce(pg_catalog.cardinality(p_order_ids), 0);
  offered integer;
  last_place integer;
  plannable uuid[];
  keep boolean := false;
BEGIN
  IF melarc.principal_type() IS DISTINCT FROM 'STAFF'
     OR coalesce(pg_catalog.current_setting('melarc.authorization_key', true), '') <> 'dispatch.run.create' THEN
    RAISE EXCEPTION 'a run is reopened by staff under the key that builds runs' USING ERRCODE = '42501';
  END IF;
  SELECT r.* INTO run FROM public.delivery_run AS r
   WHERE r.id = p_run AND (melarc.hub_scope_mode() = 'ALL' OR r.responsible_hub_id = ANY (melarc.authorized_hub_ids()))
     FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'no such delivery run' USING ERRCODE = '23514', DETAIL = 'reason=NOT_FOUND', HINT = 'rule=no_run';
  END IF;
  IF run.state <> 'CANCELLED' THEN
    RAISE EXCEPTION 'only a cancelled run is reopened' USING ERRCODE = '23514', DETAIL = 'reason=STATE_CONFLICT', HINT = 'rule=not_cancelled';
  END IF;
  IF run.service_date < (pg_catalog.transaction_timestamp() AT TIME ZONE 'Africa/Accra')::date THEN
    RAISE EXCEPTION 'a day that has passed is not revived' USING ERRCODE = '23514', DETAIL = 'reason=SERVICE_DATE_NOT_PERMITTED', HINT = 'rule=past';
  END IF;
  IF coalesce(melarc.operating_day_ended(run.responsible_hub_id, run.service_date), false) THEN
    RAISE EXCEPTION 'a day whose work has ended is not revived' USING ERRCODE = '23514', DETAIL = 'reason=SERVICE_DATE_NOT_PERMITTED', HINT = 'rule=day_closed';
  END IF;
  SELECT pg_catalog.count(*) INTO offered FROM public.delivery_stop AS s
   WHERE s.delivery_run_id = p_run AND s.released_at = run.cancelled_at AND s.skip_snapshot ->> 'reason_code' = 'RUN_CANCELLED'
     AND s.order_id = ANY (coalesce(p_order_ids, ARRAY[]::uuid[]));
  IF offered IS DISTINCT FROM asked OR coalesce(pg_catalog.cardinality(p_stop_ids), 0) IS DISTINCT FROM asked THEN
    RAISE EXCEPTION 'a reopen restores what its cancellation released' USING ERRCODE = '23514', DETAIL = 'reason=VALIDATION_FAILED', HINT = 'rule=not_restorable';
  END IF;
  PERFORM pg_catalog.set_config('melarc.principal_type', 'SYSTEM', true);
  PERFORM pg_catalog.set_config('melarc.task_capability', 'delivery_plan', true);
  PERFORM 1 FROM public."order" AS o WHERE o.id = ANY (coalesce(p_order_ids, ARRAY[]::uuid[])) ORDER BY o.id FOR NO KEY UPDATE;
  plannable := melarc.plannable_orders(coalesce(p_order_ids, ARRAY[]::uuid[]), run.responsible_hub_id, run.service_date);
  IF run.assigned_rider_id IS NOT NULL THEN
    PERFORM pg_catalog.set_config('melarc.task_capability', 'rider_readiness', true);
    keep := EXISTS (SELECT 1 FROM public.rider_identity AS i
                     WHERE i.id = run.assigned_rider_id AND i.status = 'ACTIVE' AND i.primary_hub_id = run.responsible_hub_id);
  END IF;
  PERFORM pg_catalog.set_config('melarc.principal_type', previous_type, true);
  PERFORM pg_catalog.set_config('melarc.task_capability', previous_capability, true);
  IF pg_catalog.cardinality(plannable) IS DISTINCT FROM asked THEN
    RAISE EXCEPTION 'a parcel of the list is not one the run may take again' USING ERRCODE = '23514', DETAIL = 'reason=VALIDATION_FAILED', HINT = 'rule=not_plannable';
  END IF;
  UPDATE public.delivery_run
     SET state = 'DRAFT', cancelled_at = NULL, cancellation_snapshot = NULL,
         released_for_confirmation_at = NULL, released_for_confirmation_by = NULL,
         assigned_rider_id = CASE WHEN keep THEN assigned_rider_id END, assigned_at = CASE WHEN keep THEN assigned_at END
   WHERE id = p_run;
  SELECT coalesce(pg_catalog.max(s.sequence), 0) INTO last_place FROM public.delivery_stop AS s WHERE s.delivery_run_id = p_run;
  INSERT INTO public.delivery_stop (id, delivery_run_id, order_id, responsible_hub_id, sequence, refined_location_note)
  SELECT listed.stop_id, p_run, listed.order_id, run.responsible_hub_id, last_place + listed.position,
         (SELECT c.refined_location_note FROM public.recipient_confirmation AS c WHERE c.order_id = listed.order_id)
    FROM ROWS FROM (pg_catalog.unnest(p_stop_ids), pg_catalog.unnest(p_order_ids)) WITH ORDINALITY AS listed(stop_id, order_id, position);
  RETURN keep;
END
$$;
--> statement-breakpoint
ALTER FUNCTION melarc.reopen_delivery_run(uuid, uuid[], uuid[]) OWNER TO melarc_owner;
--> statement-breakpoint
REVOKE ALL ON FUNCTION melarc.reopen_delivery_run(uuid, uuid[], uuid[]) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION melarc.reopen_delivery_run(uuid, uuid[], uuid[]) TO melarc_api_runtime;
