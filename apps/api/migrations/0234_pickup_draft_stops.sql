-- SLICE-002, task C3 (AC-SLICE-002-30, -31): A DRAFT PICKUP MANIFEST GAINS AND LOSES REQUESTS. Forward of 0233; nothing earlier is edited.
--
--   * A stop is added to a draft manifest alone (the insert policy of 0058 restated with that one condition), and a stop is taken off (STOP_REMOVED) from a draft alone: the database holds what the service
--     judges, for every writer.
--   * The guard of a request, restated from 0193: a request added to a draft that has a rider is committed to that rider under the planning key, proved by the stop this transaction added; every other rule is as it was.
ALTER POLICY "pickup_stop_insert" ON "pickup_stop" WITH CHECK (
  CASE melarc.principal_type()
    WHEN 'STAFF' THEN coalesce(current_setting('melarc.authorization_key', true), '') IN ('pickup.manifest.create') AND state = 'PENDING' AND released_at IS NULL AND (melarc.hub_scope_mode() = 'ALL' OR "pickup_stop"."responsible_hub_id" = ANY (melarc.authorized_hub_ids())) AND EXISTS (SELECT 1 FROM "pickup_manifest" AS m WHERE m.id = "pickup_stop"."pickup_manifest_id" AND m.state = 'DRAFT')
    ELSE false
  END
);
--> statement-breakpoint
CREATE FUNCTION melarc.pickup_stop_removal_guard() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp AS $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM public.pickup_manifest AS run WHERE run.id = NEW.pickup_manifest_id AND run.state = 'DRAFT') THEN
    RAISE EXCEPTION 'a stop is taken off a draft manifest alone' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
ALTER FUNCTION melarc.pickup_stop_removal_guard() OWNER TO melarc_owner;
--> statement-breakpoint
REVOKE ALL ON FUNCTION melarc.pickup_stop_removal_guard() FROM PUBLIC;
--> statement-breakpoint
CREATE TRIGGER "pickup_stop_removal_guard" BEFORE UPDATE ON "pickup_stop"
  FOR EACH ROW WHEN (NEW.state = 'SKIPPED' AND OLD.state <> 'SKIPPED' AND (NEW.skip_snapshot ->> 'reason_code') = 'STOP_REMOVED')
  EXECUTE FUNCTION melarc.pickup_stop_removal_guard();
--> statement-breakpoint
CREATE OR REPLACE FUNCTION melarc.pickup_request_guard() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  acting_key text := coalesce(current_setting('melarc.authorization_key', true), '');
BEGIN
  IF NEW.id IS DISTINCT FROM OLD.id
     OR NEW.code IS DISTINCT FROM OLD.code
     OR NEW.vendor_organization_id IS DISTINCT FROM OLD.vendor_organization_id
     OR NEW.ad_hoc_sender_id IS DISTINCT FROM OLD.ad_hoc_sender_id
     OR NEW.responsible_hub_id IS DISTINCT FROM OLD.responsible_hub_id
     OR NEW.pickup_intent IS DISTINCT FROM OLD.pickup_intent
     OR NEW.declared_package_count IS DISTINCT FROM OLD.declared_package_count
     OR NEW.replaces_request_id IS DISTINCT FROM OLD.replaces_request_id
     OR NEW.attempt_number IS DISTINCT FROM OLD.attempt_number
     OR NEW.created_by IS DISTINCT FROM OLD.created_by
     OR NEW.created_at IS DISTINCT FROM OLD.created_at THEN
    RAISE EXCEPTION 'a pickup request keeps its identity, its sender, its hub, its intent, its package count and its place in the chain' USING ERRCODE = '23514';
  END IF;
  IF OLD.escalated_at IS NOT NULL AND NEW.escalated_at IS DISTINCT FROM OLD.escalated_at THEN
    RAISE EXCEPTION 'an escalation is recorded once and is never taken back or moved' USING ERRCODE = '23514';
  END IF;
  -- S1.28 (0084; OB-S1-66): an escalation is a resolution of a FAILED request. The moment is recorded only for a confirmed request that has a stop that failed, whoever writes it: the officer
  -- of the Ops decision queue and the backstop alike. The stops are read as the invoker, through row-level security: the officer of the request's hub reads them under the key of the
  -- escalation, and the backstop reads the failed ones under its capability.
  IF OLD.escalated_at IS NULL AND NEW.escalated_at IS NOT NULL THEN
    IF OLD.state <> 'CONFIRMED' OR NEW.state <> 'CONFIRMED' THEN
      RAISE EXCEPTION 'only a confirmed request is escalated' USING ERRCODE = '23514', DETAIL = 'reason=STATE_CONFLICT';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM public.pickup_stop AS failed WHERE failed.pickup_request_id = NEW.id AND failed.state = 'FAILED') THEN
      RAISE EXCEPTION 'only a request whose stop failed is escalated' USING ERRCODE = '23514', DETAIL = 'reason=STATE_CONFLICT';
    END IF;
  END IF;
  IF NEW.state IS DISTINCT FROM OLD.state
     AND NOT (
       (OLD.state = 'PENDING' AND NEW.state IN ('CONFIRMED', 'CANCELLED'))
       OR (OLD.state = 'CONFIRMED' AND NEW.state = 'CANCELLED')
     ) THEN
    RAISE EXCEPTION 'a pickup request moves from PENDING to CONFIRMED or CANCELLED and from CONFIRMED to CANCELLED, and no other way' USING ERRCODE = '23514';
  END IF;
  IF OLD.state = 'CANCELLED' THEN
    IF NOT (
      OLD.cancellation_charge_outcome = 'APPLIED'
      AND NEW.cancellation_charge_outcome = 'WAIVED'
      AND NEW.cancellation_charge_waived_by IS NOT NULL
      AND (to_jsonb(NEW) - 'cancellation_charge_outcome' - 'cancellation_charge_waived_by' - 'cancellation_charge_waiver_note' - 'version')
          = (to_jsonb(OLD) - 'cancellation_charge_outcome' - 'cancellation_charge_waived_by' - 'cancellation_charge_waiver_note' - 'version')
    ) THEN
      RAISE EXCEPTION 'a cancelled pickup request is frozen but for the waiver of its applied charge' USING ERRCODE = '23514';
    END IF;
  END IF;
  IF NEW.rider_assigned IS DISTINCT FROM OLD.rider_assigned THEN
    IF acting_key = 'pickup.manifest.assign' THEN
      IF NOT (NEW.rider_assigned AND NOT OLD.rider_assigned) THEN
        RAISE EXCEPTION 'the assignment of a rider marks a request as having one and never takes the mark back' USING ERRCODE = '23514';
      END IF;
      IF NOT EXISTS (
        SELECT 1 FROM public.pickup_stop AS held
          JOIN public.pickup_manifest AS run ON run.id = held.pickup_manifest_id
         WHERE held.pickup_request_id = NEW.id AND held.released_at IS NULL AND run.assigned_rider_id IS NOT NULL
      ) THEN
        RAISE EXCEPTION 'a request is marked as having a rider only while a stop that has not released its claim holds it on a manifest that has one' USING ERRCODE = '23514';
      END IF;
    ELSIF acting_key = 'pickup.manifest.create' AND NEW.rider_assigned AND NOT OLD.rider_assigned AND EXISTS (
      SELECT 1 FROM public.pickup_stop AS added
        JOIN public.pickup_manifest AS run ON run.id = added.pickup_manifest_id
       WHERE added.pickup_request_id = NEW.id AND added.released_at IS NULL AND added.created_at = pg_catalog.transaction_timestamp()
         AND run.state = 'DRAFT' AND run.assigned_rider_id IS NOT NULL
    ) THEN
      -- C3 (0234): a request added to a draft manifest that has a rider is committed to that rider by the act that adds it (addPickupStops), proved by the stop of this transaction.
      NULL;
    ELSIF acting_key = 'pickup.manifest.create' THEN
      IF NOT (OLD.rider_assigned AND NOT NEW.rider_assigned) THEN
        RAISE EXCEPTION 'the cancellation of a manifest takes the mark of a rider from a request and never gives it' USING ERRCODE = '23514';
      END IF;
      IF EXISTS (
        SELECT 1 FROM public.pickup_stop AS held WHERE held.pickup_request_id = NEW.id AND held.released_at IS NULL
      ) OR NOT EXISTS (
        SELECT 1 FROM public.pickup_stop AS released WHERE released.pickup_request_id = NEW.id AND released.released_at IS NOT NULL
      ) THEN
        RAISE EXCEPTION 'the mark of a rider is taken from a request only when its claim has been released and no stop holds it any more' USING ERRCODE = '23514';
      END IF;
    ELSIF acting_key = 'pickup.stop.skip' THEN
      -- The return of a request to the pool (D-CL5): the mark goes with the claim that gave it, as when a manifest is cancelled, and only after the release of the claim of a stop skipped because the
      -- run was cut short, with no stop holding the request any more.
      IF NOT (OLD.rider_assigned AND NOT NEW.rider_assigned) THEN
        RAISE EXCEPTION 'the return of a request to the pool takes the mark of a rider from it and never gives it' USING ERRCODE = '23514';
      END IF;
      IF OLD.state <> 'CONFIRMED' OR NEW.state <> 'CONFIRMED' THEN
        RAISE EXCEPTION 'only a confirmed request is returned to the pool' USING ERRCODE = '23514', DETAIL = 'reason=STATE_CONFLICT', HINT = 'rule=request_not_confirmed';
      END IF;
      IF EXISTS (
        SELECT 1 FROM public.pickup_stop AS held WHERE held.pickup_request_id = NEW.id AND held.released_at IS NULL
      ) OR NOT EXISTS (
        SELECT 1 FROM public.pickup_stop AS released
         WHERE released.pickup_request_id = NEW.id AND released.released_at IS NOT NULL AND (released.skip_snapshot ->> 'reason_code') = 'RUN_CUT_SHORT'
      ) THEN
        RAISE EXCEPTION 'the mark of a rider is taken from a request returned to the pool only when the claim of its stop skipped because the run was cut short has been released and no stop holds it any more' USING ERRCODE = '23514';
      END IF;
    ELSIF acting_key <> '' THEN
      RAISE EXCEPTION 'only the assignment of a rider and the cancellation of a manifest change the mark of a rider on a request' USING ERRCODE = '23514';
    END IF;
  END IF;
  IF acting_key IN ('pickup.manifest.assign', 'pickup.manifest.create')
     AND (to_jsonb(NEW) - 'rider_assigned' - 'version') IS DISTINCT FROM (to_jsonb(OLD) - 'rider_assigned' - 'version') THEN
    RAISE EXCEPTION 'a planning act marks or unmarks a request as having a rider and changes nothing else' USING ERRCODE = '23514';
  END IF;
  -- The return of a request to the pool unmarks it and changes nothing else of it, for every statement under the key of the skip (D-CL5).
  IF acting_key = 'pickup.stop.skip'
     AND (to_jsonb(NEW) - 'rider_assigned' - 'version') IS DISTINCT FROM (to_jsonb(OLD) - 'rider_assigned' - 'version') THEN
    RAISE EXCEPTION 'the return of a request to the pool unmarks it as having a rider and changes nothing else' USING ERRCODE = '23514';
  END IF;
  -- The backstop (0084) sets the moment of an escalation and nothing else of a request, for every statement it can make.
  IF melarc.principal_type() = 'SYSTEM' AND melarc.task_capability() = 'pickup_backstop'
     AND (to_jsonb(NEW) - 'escalated_at' - 'version') IS DISTINCT FROM (to_jsonb(OLD) - 'escalated_at' - 'version') THEN
    RAISE EXCEPTION 'the backstop sets the moment of an escalation and changes nothing else of a request' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END
$$;
