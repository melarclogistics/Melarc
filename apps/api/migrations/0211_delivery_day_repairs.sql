CREATE TABLE "recipient_dispute_resolution" (
	"attempt_id" uuid PRIMARY KEY NOT NULL,
	"order_id" uuid NOT NULL,
	"responsible_hub_id" uuid NOT NULL,
	"resolved_by" uuid NOT NULL,
	"resolved_at" timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
	"note" text NOT NULL,
	CONSTRAINT "recipient_dispute_resolution_note_not_blank" CHECK (length(btrim("recipient_dispute_resolution"."note")) > 0)
);
--> statement-breakpoint
CREATE TABLE "delivery_carry_restriction" (
	"id" uuid PRIMARY KEY NOT NULL,
	"order_id" uuid NOT NULL,
	"responsible_hub_id" uuid NOT NULL,
	"held_through" date NOT NULL,
	"source_run_id" uuid NOT NULL,
	"source_approval_id" uuid NOT NULL,
	"recorded_at" timestamp with time zone DEFAULT clock_timestamp() NOT NULL
);
--> statement-breakpoint
ALTER TABLE "recipient_call_claim" DROP CONSTRAINT "recipient_call_claim_end_reason_closed";--> statement-breakpoint
ALTER TABLE "recipient_dispute_resolution" ADD CONSTRAINT "recipient_dispute_resolution_attempt_fkey" FOREIGN KEY ("attempt_id") REFERENCES "public"."recipient_contact_attempt"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "recipient_dispute_resolution" ADD CONSTRAINT "recipient_dispute_resolution_order_fkey" FOREIGN KEY ("order_id","responsible_hub_id") REFERENCES "public"."order"("id","responsible_hub_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "delivery_carry_restriction" ADD CONSTRAINT "delivery_carry_restriction_order_fkey" FOREIGN KEY ("order_id","responsible_hub_id") REFERENCES "public"."order"("id","responsible_hub_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "delivery_carry_restriction" ADD CONSTRAINT "delivery_carry_restriction_approval_fkey" FOREIGN KEY ("source_approval_id") REFERENCES "public"."delivery_run_approval"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "delivery_carry_restriction" ADD CONSTRAINT "delivery_carry_restriction_run_fkey" FOREIGN KEY ("source_run_id") REFERENCES "public"."delivery_run"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "recipient_dispute_resolution_order_idx" ON "recipient_dispute_resolution" USING btree ("order_id");--> statement-breakpoint
CREATE UNIQUE INDEX "delivery_carry_restriction_order_run_key" ON "delivery_carry_restriction" USING btree ("order_id","source_run_id");--> statement-breakpoint
CREATE INDEX "delivery_carry_restriction_order_idx" ON "delivery_carry_restriction" USING btree ("order_id","held_through");--> statement-breakpoint
ALTER TABLE "recipient_call_claim" ADD CONSTRAINT "recipient_call_claim_end_reason_closed" CHECK ("recipient_call_claim"."ended_reason" IS NULL OR "recipient_call_claim"."ended_reason" IN ('CALLED', 'EXPIRED', 'TAKEN_OVER', 'RENEWED', 'REASSIGNED'));
--> statement-breakpoint
-- SLICE-002, the repair pass over B4, B6, C1, C2, C4 and D1 (the Product Owner's repair instruction of 15 December 2026 and the audit it rests on;
-- findings H1 to H7 and M1 to M6). Applied as melarc_migration_elevated, a member of melarc_owner (MIGRATION_AND_SEEDING.md section 5.1). Every
-- function below is restated from its last definition; no migration the earlier work wrote is edited.
--
--   * A dispute (a fee disputed, an order denied) holds its parcel from the call that recorded it until a recorded resolution names that call; a
--     later confirmation, a corrected number, a withdrawal or the removal of the stop resolves nothing. After the rider confirmed, a dispute or a
--     refusal is still recorded, and ends the approval; every other call stays closed.
--   * A path to carry a parcel needs its evidence in the order the rule gives: an officer's confirmation before the rider's miss; a third party's
--     offer from the rider's own call.
--   * The callback of a removal belongs to the rider of the latest removal that rested on a failed contact of that day, is judged again under the
--     locks, and ends with the parcel's next stop. A rider's calls on a draft end with its day: a draft of a day that has passed, or whose day the hub has ended, takes none.
--   * A parcel carried on a run that is cancelled takes no run of that day or an earlier one.
--   * One visit has one text in every reader, on one service date; a replaced rider's marker of a call ends with the replacement.
--   * An approval is of the facts the officer was shown (a review token), and a parcel blocked on other grounds is offered no carry.
--> statement-breakpoint
ALTER TABLE "recipient_dispute_resolution" OWNER TO melarc_owner;
--> statement-breakpoint
ALTER TABLE "recipient_dispute_resolution" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "recipient_dispute_resolution" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "delivery_carry_restriction" OWNER TO melarc_owner;
--> statement-breakpoint
ALTER TABLE "delivery_carry_restriction" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "delivery_carry_restriction" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
-- Read as the confirmation is read (staff of the hub under a key of dispatch, the rider who holds the call) and, as the system, by planning and by
-- the call. Nothing is written by the application: no insert policy exists, so only a migration or a fixture that bypasses the row-level security
-- can write a resolution, until the act that resolves a dispute is built and signed (task B9).
CREATE POLICY "recipient_dispute_resolution_read" ON "recipient_dispute_resolution" FOR SELECT USING (
  CASE melarc.principal_type()
    WHEN 'STAFF' THEN split_part(coalesce(current_setting('melarc.authorization_key', true), ''), '.', 1) IN ('dispatch') AND (melarc.hub_scope_mode() = 'ALL' OR "recipient_dispute_resolution"."responsible_hub_id" = ANY (melarc.authorized_hub_ids()))
    WHEN 'RIDER' THEN split_part(coalesce(current_setting('melarc.authorization_key', true), ''), '.', 1) IN ('dispatch') AND melarc.rider_holds_call("recipient_dispute_resolution"."order_id")
    WHEN 'SYSTEM' THEN melarc.task_capability() = 'delivery_plan' AND current_user = 'melarc_owner'
    ELSE false
  END
);
--> statement-breakpoint
CREATE POLICY "recipient_dispute_resolution_call_read" ON "recipient_dispute_resolution" FOR SELECT USING (
  CASE melarc.principal_type()
    WHEN 'SYSTEM' THEN melarc.task_capability() = 'recipient_call' AND current_user = 'melarc_owner'
    ELSE false
  END
);
--> statement-breakpoint
CREATE POLICY "delivery_carry_restriction_read" ON "delivery_carry_restriction" FOR SELECT USING (
  CASE melarc.principal_type()
    WHEN 'SYSTEM' THEN melarc.task_capability() = 'delivery_plan' AND current_user = 'melarc_owner'
    ELSE false
  END
);
--> statement-breakpoint
CREATE POLICY "delivery_carry_restriction_write" ON "delivery_carry_restriction" FOR INSERT WITH CHECK (
  CASE melarc.principal_type()
    WHEN 'SYSTEM' THEN melarc.task_capability() = 'delivery_plan' AND current_user = 'melarc_owner'
    ELSE false
  END
);
--> statement-breakpoint
-- The day an order is promised, read under the capability of the call: the scope of a visit (the audit's M5: a visit is of one service date). The
-- promised day alone is asked of it; no price comes with it.
CREATE POLICY "delivery_commitment_recipient_call_read" ON "delivery_commitment" FOR SELECT USING (
  CASE melarc.principal_type()
    WHEN 'SYSTEM' THEN melarc.task_capability() = 'recipient_call' AND current_user = 'melarc_owner'
    ELSE false
  END
);
--> statement-breakpoint
-- A resolution is of a dispute the order's own current call recorded, kept as written and never removed. A restriction is kept as written too.
CREATE FUNCTION melarc.recipient_dispute_resolution_guard() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp AS $$
BEGIN
  IF TG_OP <> 'INSERT' THEN
    RAISE EXCEPTION 'the resolution of a dispute is kept as it was written, and never removed' USING ERRCODE = '23514';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.recipient_contact_attempt AS a
                  WHERE a.id = NEW.attempt_id AND a.order_id = NEW.order_id AND a.responsible_hub_id = NEW.responsible_hub_id
                    AND a.checkpoint = 'PRE_DISPATCH' AND NOT a.superseded
                    AND a.reason_snapshot ->> 'reason_code' IN ('FEE_DISPUTED', 'ORDER_DENIED')) THEN
    RAISE EXCEPTION 'a resolution is of a dispute that the order''s own call recorded' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
ALTER FUNCTION melarc.recipient_dispute_resolution_guard() OWNER TO melarc_owner;
--> statement-breakpoint
REVOKE ALL ON FUNCTION melarc.recipient_dispute_resolution_guard() FROM PUBLIC;
--> statement-breakpoint
CREATE TRIGGER "recipient_dispute_resolution_guard" BEFORE INSERT OR UPDATE OR DELETE ON "recipient_dispute_resolution"
  FOR EACH ROW EXECUTE FUNCTION melarc.recipient_dispute_resolution_guard();
--> statement-breakpoint
CREATE FUNCTION melarc.delivery_carry_restriction_kept() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp AS $$
BEGIN
  RAISE EXCEPTION 'what a cancelled run holds a carried parcel for is kept as it was written' USING ERRCODE = '23514';
END
$$;
--> statement-breakpoint
ALTER FUNCTION melarc.delivery_carry_restriction_kept() OWNER TO melarc_owner;
--> statement-breakpoint
REVOKE ALL ON FUNCTION melarc.delivery_carry_restriction_kept() FROM PUBLIC;
--> statement-breakpoint
CREATE TRIGGER "delivery_carry_restriction_kept" BEFORE UPDATE OR DELETE ON "delivery_carry_restriction"
  FOR EACH ROW EXECUTE FUNCTION melarc.delivery_carry_restriction_kept();
--> statement-breakpoint
-- One text for a visit, whoever reads it (the audit's M5): trimmed, whitespace collapsed, lower case, as the pool's reader of a visit writes it.
CREATE FUNCTION melarc.visit_text(p_text text) RETURNS text
LANGUAGE sql IMMUTABLE SET search_path = pg_catalog, pg_temp AS $$
  SELECT pg_catalog.lower(pg_catalog.regexp_replace(pg_catalog.btrim(coalesce(p_text, '')), '\s+', ' ', 'g'))
$$;
--> statement-breakpoint
ALTER FUNCTION melarc.visit_text(text) OWNER TO melarc_owner;
--> statement-breakpoint
REVOKE ALL ON FUNCTION melarc.visit_text(text) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION melarc.visit_text(text) TO melarc_owner;
--> statement-breakpoint
-- THE DISPUTES THAT ARE OPEN (the audit's H1; R1 section 1.6): a call that recorded a fee disputed or an order denied, about any version of the
-- facts and on any day, which no recorded resolution names. Read as whoever calls it.
CREATE FUNCTION melarc.open_disputes(p_orders uuid[])
RETURNS TABLE (order_id uuid, reasons text[], attempt_ids uuid[])
LANGUAGE sql STABLE SET search_path = pg_catalog, pg_temp AS $$
  SELECT a.order_id,
         pg_catalog.array_agg(DISTINCT a.reason_snapshot ->> 'reason_code' ORDER BY a.reason_snapshot ->> 'reason_code'),
         pg_catalog.array_agg(a.id ORDER BY a.performed_at, a.id)
    FROM public.recipient_contact_attempt AS a
   WHERE a.order_id = ANY (p_orders) AND a.checkpoint = 'PRE_DISPATCH' AND NOT a.superseded
     AND a.reason_snapshot ->> 'reason_code' IN ('FEE_DISPUTED', 'ORDER_DENIED')
     AND NOT EXISTS (SELECT 1 FROM public.recipient_dispute_resolution AS r WHERE r.attempt_id = a.id)
   GROUP BY a.order_id
$$;
--> statement-breakpoint
ALTER FUNCTION melarc.open_disputes(uuid[]) OWNER TO melarc_owner;
--> statement-breakpoint
REVOKE ALL ON FUNCTION melarc.open_disputes(uuid[]) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION melarc.open_disputes(uuid[]) TO melarc_owner;
--> statement-breakpoint
-- WHETHER A SERVICE DAY IS STILL OPEN for a rider's calls (the audit's M2): it has not passed by the clock now, and a day that is today has not been ended by
-- the hub's end of its operating day. A day to come is open (its draft is planning work until then). A hub that has set no end is judged by the calendar
-- alone; an end that is not a time closes the day it is asked of (the rider is never told an error).
CREATE FUNCTION melarc.service_day_open(p_hub uuid, p_service_date date) RETURNS boolean
LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  today date := (pg_catalog.clock_timestamp() AT TIME ZONE 'Africa/Accra')::date;
  ended boolean;
BEGIN
  IF p_service_date IS NULL OR p_service_date < today THEN
    RETURN false;
  END IF;
  IF p_service_date > today THEN
    RETURN true;
  END IF;
  BEGIN
    ended := melarc.operating_day_ended(p_hub, p_service_date);
  EXCEPTION WHEN check_violation THEN
    RETURN false;
  END;
  RETURN NOT coalesce(ended, false);
END
$$;
--> statement-breakpoint
ALTER FUNCTION melarc.service_day_open(uuid, date) OWNER TO melarc_owner;
--> statement-breakpoint
REVOKE ALL ON FUNCTION melarc.service_day_open(uuid, date) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION melarc.service_day_open(uuid, date) TO melarc_owner;
--> statement-breakpoint
-- WHETHER A PARCEL WAS REALLY NOT REACHED that day (the audit's H6): its record awaits another call, the facts are the current ones, a call of that
-- day about them was unsuccessful for a reason of the customer's side, and no dispute is open. A call Melarc could not make, a refusal, a wrong
-- number or an earlier day's miss makes no failed contact. Read as whoever calls it.
CREATE FUNCTION melarc.failed_contact_evidence(p_order uuid, p_day date) RETURNS boolean
LANGUAGE sql STABLE SET search_path = pg_catalog, pg_temp AS $$
  SELECT EXISTS (
           SELECT 1
             FROM public.recipient_contact_attempt AS a
             JOIN public.recipient_confirmation AS c ON c.order_id = a.order_id AND c.state = 'ATTEMPTED_NO_ANSWER'
            WHERE a.order_id = p_order AND a.checkpoint = 'PRE_DISPATCH' AND NOT a.superseded
              AND a.contact_version_id = (SELECT v.id FROM public.recipient_contact_version AS v WHERE v.order_id = p_order ORDER BY v.generation DESC LIMIT 1)
              AND a.reason_snapshot ->> 'reason_code' IN ('NO_ANSWER', 'NOT_REACHABLE', 'WENT_TO_VOICEMAIL', 'PHONE_SWITCHED_OFF')
              AND (a.performed_at AT TIME ZONE 'Africa/Accra')::date = p_day)
     AND NOT EXISTS (SELECT 1 FROM melarc.open_disputes(ARRAY[p_order]))
$$;
--> statement-breakpoint
ALTER FUNCTION melarc.failed_contact_evidence(uuid, date) OWNER TO melarc_owner;
--> statement-breakpoint
REVOKE ALL ON FUNCTION melarc.failed_contact_evidence(uuid, date) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION melarc.failed_contact_evidence(uuid, date) TO melarc_owner;
--> statement-breakpoint
-- THE RUN A CALLBACK RESTORES INTO (the audit's H6; R1 section 1.2): the run of the LATEST release of the order's stops, when no stop holds the parcel
-- and that release was a removal for failed contact made while this rider was assigned, from a released draft the rider still holds, on its day,
-- while that day is open. An earlier removal, a transfer, a cancellation, a removal for any other reason or another rider's makes none. Read as the
-- system under the capability of the call, so that another rider's run is seen; NULL where there is none.
CREATE FUNCTION melarc.callback_run(p_order uuid, p_rider uuid) RETURNS uuid
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  previous_type text := coalesce(pg_catalog.current_setting('melarc.principal_type', true), '');
  previous_capability text := coalesce(pg_catalog.current_setting('melarc.task_capability', true), '');
  found uuid;
BEGIN
  IF p_order IS NULL OR p_rider IS NULL THEN
    RETURN NULL;
  END IF;
  PERFORM pg_catalog.set_config('melarc.principal_type', 'SYSTEM', true);
  PERFORM pg_catalog.set_config('melarc.task_capability', 'recipient_call', true);
  SELECT r.id INTO found
    FROM (SELECT s.delivery_run_id, s.responsible_hub_id, s.skip_snapshot, s.released_at FROM public.delivery_stop AS s
           WHERE s.order_id = p_order AND s.released_at IS NOT NULL
           ORDER BY s.released_at DESC, s.id DESC LIMIT 1) AS latest
    JOIN public.delivery_run AS r ON r.id = latest.delivery_run_id AND r.responsible_hub_id = latest.responsible_hub_id
   WHERE NOT EXISTS (SELECT 1 FROM public.delivery_stop AS live WHERE live.order_id = p_order AND live.released_at IS NULL)
     AND latest.skip_snapshot ->> 'reason_code' = 'STOP_REMOVED'
     AND coalesce((latest.skip_snapshot ->> 'failed_contact')::boolean, false)
     AND (latest.skip_snapshot ->> 'rider_id')::uuid = p_rider
     AND r.assigned_rider_id = p_rider AND r.state = 'DRAFT' AND r.released_for_confirmation_at IS NOT NULL
     AND melarc.service_day_open(r.responsible_hub_id, r.service_date)
     -- A run cancelled after the removal does not give it back when it is reopened and released again (the audit's H6).
     AND NOT EXISTS (SELECT 1 FROM public.delivery_stop AS c WHERE c.delivery_run_id = r.id AND c.skip_snapshot ->> 'reason_code' = 'RUN_CANCELLED' AND c.released_at > latest.released_at);
  PERFORM pg_catalog.set_config('melarc.principal_type', previous_type, true);
  PERFORM pg_catalog.set_config('melarc.task_capability', previous_capability, true);
  RETURN found;
END
$$;
--> statement-breakpoint
ALTER FUNCTION melarc.callback_run(uuid, uuid) OWNER TO melarc_owner;
--> statement-breakpoint
REVOKE ALL ON FUNCTION melarc.callback_run(uuid, uuid) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION melarc.callback_run(uuid, uuid) TO melarc_owner;
--> statement-breakpoint
-- Restated from 0208: the callback is the one the function above finds, for the rider now calling.
CREATE OR REPLACE FUNCTION melarc.rider_may_call_back(p_order uuid) RETURNS boolean
LANGUAGE sql STABLE SET search_path = pg_catalog, pg_temp AS $$
  SELECT melarc.callback_run(p_order, melarc.current_rider_id()) IS NOT NULL
$$;
--> statement-breakpoint
-- A rider holds the call of an order (restated from 0208): as before, and a draft's calls only while its day has not ended (the audit's M2).
CREATE OR REPLACE FUNCTION melarc.rider_holds_call(p_order uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
  SELECT melarc.principal_type() IS NOT DISTINCT FROM 'RIDER' AND (EXISTS (
    SELECT 1
      FROM public.delivery_stop AS s
      JOIN public.delivery_run AS r ON r.id = s.delivery_run_id AND r.responsible_hub_id = s.responsible_hub_id
     WHERE s.order_id = p_order AND s.released_at IS NULL
       AND r.assigned_rider_id = melarc.current_rider_id()
       AND (r.state IN ('DISPATCHED', 'IN_PROGRESS')
            OR (r.state = 'DRAFT' AND r.released_for_confirmation_at IS NOT NULL AND melarc.service_day_open(r.responsible_hub_id, r.service_date))))
    OR melarc.rider_may_call_back(p_order))
$$;
--> statement-breakpoint
-- Whether the day of an approval has ended (the audit's M2): derived on the read, the stored state is the earlier writer's. The staff's read asks it.
CREATE FUNCTION melarc.approval_is_expired(p_hub uuid, p_service_date date) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  ended boolean;
BEGIN
  IF melarc.principal_type() IS DISTINCT FROM 'STAFF'
     OR pg_catalog.split_part(coalesce(pg_catalog.current_setting('melarc.authorization_key', true), ''), '.', 1) <> 'dispatch' THEN
    RAISE EXCEPTION 'the day of an approval is read by staff under a key of dispatch' USING ERRCODE = '42501';
  END IF;
  IF p_service_date < (pg_catalog.clock_timestamp() AT TIME ZONE 'Africa/Accra')::date THEN
    RETURN true;
  END IF;
  BEGIN
    ended := melarc.operating_day_ended(p_hub, p_service_date);
  EXCEPTION WHEN check_violation THEN
    RETURN true;
  END;
  RETURN coalesce(ended, false);
END
$$;
--> statement-breakpoint
ALTER FUNCTION melarc.approval_is_expired(uuid, date) OWNER TO melarc_owner;
--> statement-breakpoint
REVOKE ALL ON FUNCTION melarc.approval_is_expired(uuid, date) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION melarc.approval_is_expired(uuid, date) TO melarc_api_runtime;
--> statement-breakpoint
-- THE FACTS A PARCEL NOT REACHED IS JUDGED ON, restated from 0208 (the audit's H1 and H3). A dispute is held from its own call until a recorded
-- resolution, whatever the version of the facts and whatever a later call said. The rider's duty stays the rider's: an officer's confirmation is
-- the advance arrangement only when the rider's miss comes after it, and a third party's offer is taken only from the rider's own call of the day.
-- Reads as whoever calls it.
CREATE OR REPLACE FUNCTION melarc.carry_facts_rows(p_orders uuid[], p_date date, p_attempts integer, p_gap_minutes integer)
RETURNS TABLE (
  order_id uuid,
  paths text[],
  qualifying_attempt_ids uuid[],
  holds text[],
  rider_confirmed boolean,
  ops_confirmed boolean
)
LANGUAGE sql STABLE SET search_path = pg_catalog, pg_temp AS $$
  WITH current_version AS (
    SELECT DISTINCT ON (v.order_id) v.order_id, v.id
      FROM public.recipient_contact_version AS v
     WHERE v.order_id = ANY (p_orders)
     ORDER BY v.order_id, v.generation DESC
  ),
  call AS (
    SELECT a.id, a.order_id, a.performed_at, a.performed_by_actor_type AS actor, a.pre_dispatch_outcome AS outcome,
           a.reason_snapshot ->> 'reason_code' AS reason,
           (a.performed_at AT TIME ZONE 'Africa/Accra')::date = p_date AS on_day
      FROM public.recipient_contact_attempt AS a
      JOIN current_version AS c ON c.order_id = a.order_id AND c.id = a.contact_version_id
     WHERE a.order_id = ANY (p_orders) AND a.checkpoint = 'PRE_DISPATCH' AND NOT a.superseded
  ),
  misses AS (
    SELECT call.* FROM call
     WHERE call.on_day AND call.outcome = 'unreachable' AND call.reason IN ('NO_ANSWER', 'NOT_REACHABLE', 'WENT_TO_VOICEMAIL')
  ),
  seen AS (
    SELECT call.order_id,
           pg_catalog.max(call.performed_at) FILTER (WHERE call.outcome = 'confirmed') AS confirmed_at,
           pg_catalog.bool_or(call.outcome <> 'unreachable') AS reached,
           pg_catalog.bool_or(call.actor = 'RIDER' AND call.outcome = 'confirmed' AND call.on_day) AS rider_confirmed,
           pg_catalog.bool_or(call.actor = 'OPS' AND call.outcome = 'confirmed') AS ops_confirmed,
           pg_catalog.min(call.performed_at) FILTER (WHERE call.actor = 'OPS' AND call.outcome = 'confirmed') AS first_ops_at,
           pg_catalog.array_agg(call.id ORDER BY call.performed_at, call.id) FILTER (WHERE call.actor = 'RIDER' AND call.on_day AND call.reason = 'THIRD_PARTY_ANSWERED') AS third_party
      FROM call
     GROUP BY call.order_id
  ),
  missed AS (
    SELECT m.order_id,
           pg_catalog.array_agg(m.id ORDER BY m.performed_at, m.id) AS ids,
           pg_catalog.max(m.performed_at) - pg_catalog.min(m.performed_at) AS spread,
           pg_catalog.array_agg(m.id ORDER BY m.performed_at, m.id) FILTER (WHERE m.actor = 'RIDER') AS rider_ids
      FROM misses AS m
     GROUP BY m.order_id
  ),
  after_ops AS (
    SELECT s.order_id,
           pg_catalog.array_agg(m.id ORDER BY m.performed_at, m.id) AS rider_ids,
           pg_catalog.max(m.performed_at) AS last_at
      FROM seen AS s
      JOIN misses AS m ON m.order_id = s.order_id AND m.actor = 'RIDER' AND m.performed_at > s.first_ops_at
     GROUP BY s.order_id
  ),
  ops_before AS (
    SELECT a.order_id, pg_catalog.array_agg(c.id ORDER BY c.performed_at, c.id) AS ids
      FROM after_ops AS a
      JOIN call AS c ON c.order_id = a.order_id AND c.actor = 'OPS' AND c.outcome = 'confirmed' AND c.performed_at < a.last_at
     GROUP BY a.order_id
  ),
  held AS (
    SELECT call.order_id, pg_catalog.array_agg(DISTINCT coalesce(call.reason, pg_catalog.upper(call.outcome))) AS holds
      FROM call
      LEFT JOIN seen ON seen.order_id = call.order_id
     WHERE (seen.confirmed_at IS NULL OR call.performed_at > seen.confirmed_at)
       AND (call.outcome IN ('reschedule', 'address_correction')
            OR call.reason IN ('NUMBER_INCORRECT', 'RECIPIENT_DECLINED')
            OR (call.reason = 'PHONE_SWITCHED_OFF' AND call.on_day))
     GROUP BY call.order_id
  ),
  judged AS (
    SELECT o.id AS order_id,
           coalesce(seen.rider_confirmed, false) AS rider_confirmed,
           coalesce(seen.ops_confirmed, false) AS ops_confirmed,
           ARRAY(SELECT DISTINCT h.h FROM pg_catalog.unnest(coalesce(held.holds, ARRAY[]::text[]) || coalesce(disputes.reasons, ARRAY[]::text[])) AS h(h) ORDER BY h.h) AS holds,
           coalesce(seen.reached, false) = false
             AND p_attempts IS NOT NULL AND p_gap_minutes IS NOT NULL
             AND pg_catalog.cardinality(coalesce(missed.ids, ARRAY[]::uuid[])) >= p_attempts
             AND missed.spread >= pg_catalog.make_interval(mins => p_gap_minutes)
             AND pg_catalog.cardinality(coalesce(missed.rider_ids, ARRAY[]::uuid[])) >= 1 AS nobody_reached,
           pg_catalog.cardinality(coalesce(after_ops.rider_ids, ARRAY[]::uuid[])) >= 1 AS reached_by_ops,
           pg_catalog.cardinality(coalesce(seen.third_party, ARRAY[]::uuid[])) >= 1 AS answered_by_another,
           missed.ids AS missed_ids, after_ops.rider_ids AS after_rider_ids, ops_before.ids AS ops_ids, seen.third_party
      FROM pg_catalog.unnest(p_orders) AS o(id)
      LEFT JOIN seen ON seen.order_id = o.id
      LEFT JOIN missed ON missed.order_id = o.id
      LEFT JOIN after_ops ON after_ops.order_id = o.id
      LEFT JOIN ops_before ON ops_before.order_id = o.id
      LEFT JOIN held ON held.order_id = o.id
      LEFT JOIN melarc.open_disputes(p_orders) AS disputes ON disputes.order_id = o.id
  )
  SELECT j.order_id,
         CASE WHEN j.rider_confirmed OR pg_catalog.cardinality(j.holds) > 0 THEN ARRAY[]::text[]
              ELSE pg_catalog.array_remove(ARRAY[CASE WHEN j.nobody_reached THEN 'NOBODY_REACHED' END,
                                                 CASE WHEN j.reached_by_ops THEN 'REACHED_BY_OPS' END,
                                                 CASE WHEN j.answered_by_another THEN 'THIRD_PARTY_ANSWERED' END], NULL) END,
         CASE WHEN j.rider_confirmed OR pg_catalog.cardinality(j.holds) > 0 THEN ARRAY[]::uuid[]
              ELSE ARRAY(SELECT DISTINCT x.id FROM pg_catalog.unnest(
                     coalesce(CASE WHEN j.nobody_reached THEN j.missed_ids END, ARRAY[]::uuid[])
                     || coalesce(CASE WHEN j.reached_by_ops THEN j.after_rider_ids || j.ops_ids END, ARRAY[]::uuid[])
                     || coalesce(CASE WHEN j.answered_by_another THEN j.third_party END, ARRAY[]::uuid[])) AS x(id) ORDER BY x.id) END,
         j.holds,
         j.rider_confirmed,
         j.ops_confirmed
    FROM judged AS j
$$;
--> statement-breakpoint
DROP FUNCTION melarc.delivery_order_rows(uuid[]);
--> statement-breakpoint
CREATE FUNCTION melarc.delivery_order_rows(p_ids uuid[])
RETURNS TABLE (
  order_id uuid,
  responsible_hub_id uuid,
  lane text,
  commercial_state text,
  fulfilment_state text,
  committed_date date,
  confirmation_state text,
  vendor_held boolean,
  parcel_held boolean,
  dispute_held boolean,
  held_through date,
  claim_run_id uuid,
  claim_stop_id uuid,
  created_at text,
  zone_id uuid,
  service_area text,
  locality text,
  change_reason_code text,
  commitment_sequence integer,
  off_day_premium boolean
)
LANGUAGE sql STABLE SET search_path = pg_catalog, pg_temp AS $$
  SELECT o.id,
         o.responsible_hub_id,
         o.lane,
         o.commercial_state,
         o.fulfilment_state,
         d.committed_date,
         c.state,
         EXISTS (SELECT 1 FROM public.vendor_suspension_hold AS h WHERE h.order_id = o.id AND h.state <> 'RESUMED'),
         EXISTS (SELECT 1 FROM public.parcel_hold AS p WHERE p.order_id = o.id AND p.released_at IS NULL),
         dsp.order_id IS NOT NULL,
         (SELECT pg_catalog.max(x.held_through) FROM public.delivery_carry_restriction AS x WHERE x.order_id = o.id),
         s.delivery_run_id,
         s.id,
         pg_catalog.to_char(o.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD HH24:MI:SS.US') || '+00',
         (zone.snapshot ->> 'zone_id')::uuid,
         zone.snapshot ->> 'service_area',
         zone.snapshot ->> 'alias',
         d.change_reason_code,
         coalesce(d.sequence, 1),
         coalesce(price.kept -> 'components', price.kept) @> '[{"kind": "CORRIDOR_OFF_DAY_FEE"}]'::jsonb
    FROM public."order" AS o
    CROSS JOIN LATERAL (SELECT melarc.order_terms_in_force(o.id) -> 'destination_zone_snapshot' AS snapshot) AS zone
    CROSS JOIN LATERAL (SELECT coalesce((SELECT nullif(t.proposed_terms -> 'price_components_snapshot', 'null'::jsonb)
                                           FROM public.order_terms_change AS t WHERE t.order_id = o.id AND t.state = 'APPROVED'
                                          ORDER BY t.sequence DESC LIMIT 1), o.price_components_snapshot) AS kept) AS price
    LEFT JOIN LATERAL (SELECT x.committed_date, x.change_reason_code, x.sequence FROM public.delivery_commitment AS x
                        WHERE x.order_id = o.id AND x.superseded_at IS NULL ORDER BY x.sequence DESC LIMIT 1) AS d ON true
    LEFT JOIN public.recipient_confirmation AS c ON c.order_id = o.id
    LEFT JOIN melarc.open_disputes(p_ids) AS dsp ON dsp.order_id = o.id
    LEFT JOIN public.delivery_stop AS s ON s.order_id = o.id AND s.released_at IS NULL
   WHERE o.id = ANY (p_ids)
$$;
--> statement-breakpoint
ALTER FUNCTION melarc.delivery_order_rows(uuid[]) OWNER TO melarc_owner;
--> statement-breakpoint
REVOKE ALL ON FUNCTION melarc.delivery_order_rows(uuid[]) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION melarc.delivery_order_rows(uuid[]) TO melarc_owner;
--> statement-breakpoint
-- WHAT KEEPS A PARCEL OUT OF A RUN, in one place (the audit's H1 and H4): a hold, an open dispute, or a cancelled run's restriction that still covers the day.
CREATE FUNCTION melarc.order_planning_held(p_vendor_held boolean, p_parcel_held boolean, p_dispute_held boolean, p_held_through date, p_date date) RETURNS boolean
LANGUAGE sql IMMUTABLE SET search_path = pg_catalog, pg_temp AS $$
  SELECT p_vendor_held OR p_parcel_held OR p_dispute_held OR (p_held_through IS NOT NULL AND p_date <= p_held_through)
$$;
--> statement-breakpoint
ALTER FUNCTION melarc.order_planning_held(boolean, boolean, boolean, date, date) OWNER TO melarc_owner;
--> statement-breakpoint
REVOKE ALL ON FUNCTION melarc.order_planning_held(boolean, boolean, boolean, date, date) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION melarc.order_planning_held(boolean, boolean, boolean, date, date) TO melarc_owner;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION melarc.ready_pool(p_service_date date, p_hub uuid)
RETURNS TABLE (
  order_id uuid,
  responsible_hub_id uuid,
  commercial_state text,
  confirmation_state text,
  created_at text,
  zone_id uuid,
  service_area text,
  locality text,
  change_reason_code text,
  commitment_sequence integer,
  off_day_premium boolean
)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  previous_type text := coalesce(pg_catalog.current_setting('melarc.principal_type', true), '');
  previous_capability text := coalesce(pg_catalog.current_setting('melarc.task_capability', true), '');
  ids uuid[];
BEGIN
  IF melarc.principal_type() IS DISTINCT FROM 'STAFF'
     OR coalesce(pg_catalog.current_setting('melarc.authorization_key', true), '') NOT IN ('dispatch.read', 'dispatch.run.create') THEN
    RAISE EXCEPTION 'the ready pool is read by staff under the key that reads or builds runs' USING ERRCODE = '42501';
  END IF;
  IF p_service_date IS NULL THEN
    RAISE EXCEPTION 'the pool is of one service date' USING ERRCODE = '23514', DETAIL = 'reason=VALIDATION_FAILED', HINT = 'rule=service_date';
  END IF;
  PERFORM pg_catalog.set_config('melarc.principal_type', 'SYSTEM', true);
  PERFORM pg_catalog.set_config('melarc.task_capability', 'delivery_plan', true);
  SELECT pg_catalog.array_agg(o.id) INTO ids
    FROM public."order" AS o
    JOIN public.delivery_commitment AS d ON d.order_id = o.id AND d.superseded_at IS NULL AND d.committed_date = p_service_date
    JOIN public.recipient_confirmation AS c ON c.order_id = o.id AND c.state IN ('AWAITING_ATTEMPT', 'CONFIRMED')
   WHERE o.lane = 'DOORSTEP'
     AND o.commercial_state IN ('CREDIT_RESERVED', 'PREPAID', 'NO_VENDOR_CHARGE')
     AND o.fulfilment_state IN ('AWAITING_RECIPIENT_CONFIRMATION', 'READY_FOR_DISPATCH')
     AND (melarc.hub_scope_mode() = 'ALL' OR o.responsible_hub_id = ANY (melarc.authorized_hub_ids()))
     AND (p_hub IS NULL OR o.responsible_hub_id = p_hub);
  RETURN QUERY
    SELECT r.order_id, r.responsible_hub_id, r.commercial_state, r.confirmation_state, r.created_at, r.zone_id, r.service_area, r.locality,
           r.change_reason_code, r.commitment_sequence, r.off_day_premium
      FROM melarc.delivery_order_rows(coalesce(ids, ARRAY[]::uuid[])) AS r
     WHERE NOT melarc.order_planning_held(r.vendor_held, r.parcel_held, r.dispute_held, r.held_through, p_service_date) AND r.claim_run_id IS NULL;
  PERFORM pg_catalog.set_config('melarc.principal_type', previous_type, true);
  PERFORM pg_catalog.set_config('melarc.task_capability', previous_capability, true);
  RETURN;
END
$$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION melarc.plannable_orders(p_order_ids uuid[], p_hub uuid, p_date date) RETURNS uuid[]
LANGUAGE sql STABLE SET search_path = pg_catalog, pg_temp AS $$
  SELECT coalesce(pg_catalog.array_agg(r.order_id), ARRAY[]::uuid[])
    FROM melarc.delivery_order_rows(p_order_ids) AS r
   WHERE r.responsible_hub_id = p_hub
     AND r.commercial_state IN ('CREDIT_RESERVED', 'PREPAID', 'NO_VENDOR_CHARGE')
     AND ((r.lane = 'DOORSTEP' AND r.fulfilment_state IN ('AWAITING_RECIPIENT_CONFIRMATION', 'READY_FOR_DISPATCH') AND r.confirmation_state IN ('AWAITING_ATTEMPT', 'CONFIRMED'))
          OR (r.lane <> 'DOORSTEP' AND r.fulfilment_state = 'READY_FOR_DISPATCH'))
     AND r.committed_date = p_date
     AND NOT melarc.order_planning_held(r.vendor_held, r.parcel_held, r.dispute_held, r.held_through, p_date)
$$;
--> statement-breakpoint
DROP FUNCTION melarc.lock_delivery_orders(uuid[]);
--> statement-breakpoint
CREATE FUNCTION melarc.lock_delivery_orders(p_order_ids uuid[])
RETURNS TABLE (
  order_id uuid,
  responsible_hub_id uuid,
  lane text,
  commercial_state text,
  fulfilment_state text,
  committed_date date,
  confirmation_state text,
  vendor_held boolean,
  parcel_held boolean,
  dispute_held boolean,
  held_through date,
  claim_run_id uuid,
  claim_stop_id uuid,
  zone_id uuid,
  service_area text,
  change_reason_code text,
  commitment_sequence integer,
  off_day_premium boolean
)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  previous_type text := coalesce(pg_catalog.current_setting('melarc.principal_type', true), '');
  previous_capability text := coalesce(pg_catalog.current_setting('melarc.task_capability', true), '');
  ids uuid[];
BEGIN
  IF melarc.principal_type() IS DISTINCT FROM 'STAFF'
     OR coalesce(pg_catalog.current_setting('melarc.authorization_key', true), '') <> 'dispatch.run.create' THEN
    RAISE EXCEPTION 'the orders of a run are taken by staff under the key that builds runs' USING ERRCODE = '42501';
  END IF;
  PERFORM pg_catalog.set_config('melarc.principal_type', 'SYSTEM', true);
  PERFORM pg_catalog.set_config('melarc.task_capability', 'delivery_plan', true);
  SELECT pg_catalog.array_agg(locked.id) INTO ids
    FROM (SELECT o.id FROM public."order" AS o
           WHERE o.id = ANY (p_order_ids)
             AND (melarc.hub_scope_mode() = 'ALL' OR o.responsible_hub_id = ANY (melarc.authorized_hub_ids()))
           ORDER BY o.id
             FOR NO KEY UPDATE) AS locked;
  -- A new statement, so that what a writer committed while this one waited for its lock is read.
  RETURN QUERY
    SELECT r.order_id, r.responsible_hub_id, r.lane, r.commercial_state, r.fulfilment_state, r.committed_date, r.confirmation_state, r.vendor_held,
           r.parcel_held, r.dispute_held, r.held_through, r.claim_run_id, r.claim_stop_id, r.zone_id, r.service_area, r.change_reason_code, r.commitment_sequence,
           r.off_day_premium
      FROM melarc.delivery_order_rows(coalesce(ids, ARRAY[]::uuid[])) AS r;
  PERFORM pg_catalog.set_config('melarc.principal_type', previous_type, true);
  PERFORM pg_catalog.set_config('melarc.task_capability', previous_capability, true);
  RETURN;
END
$$;
--> statement-breakpoint
ALTER FUNCTION melarc.lock_delivery_orders(uuid[]) OWNER TO melarc_owner;
--> statement-breakpoint
REVOKE ALL ON FUNCTION melarc.lock_delivery_orders(uuid[]) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION melarc.lock_delivery_orders(uuid[]) TO melarc_api_runtime;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION melarc.release_delivery_run(p_run uuid) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  previous_type text := coalesce(pg_catalog.current_setting('melarc.principal_type', true), '');
  previous_capability text := coalesce(pg_catalog.current_setting('melarc.task_capability', true), '');
  run public.delivery_run%ROWTYPE;
  orders uuid[];
  work integer;
  failures text[];
BEGIN
  IF melarc.principal_type() IS DISTINCT FROM 'STAFF'
     OR coalesce(pg_catalog.current_setting('melarc.authorization_key', true), '') <> 'dispatch.run.assign' THEN
    RAISE EXCEPTION 'a run is released by staff under the key that assigns its rider' USING ERRCODE = '42501';
  END IF;
  SELECT r.* INTO run FROM public.delivery_run AS r
   WHERE r.id = p_run AND (melarc.hub_scope_mode() = 'ALL' OR r.responsible_hub_id = ANY (melarc.authorized_hub_ids()))
     FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'no such delivery run' USING ERRCODE = '23514', DETAIL = 'reason=NOT_FOUND', HINT = 'rule=no_run';
  END IF;
  IF run.state <> 'DRAFT' THEN
    RAISE EXCEPTION 'only a draft is released' USING ERRCODE = '23514', DETAIL = 'reason=STATE_CONFLICT', HINT = 'rule=not_draft';
  END IF;
  IF run.assigned_rider_id IS NULL THEN
    RAISE EXCEPTION 'a run is released to its rider' USING ERRCODE = '23514', DETAIL = 'reason=STATE_CONFLICT', HINT = 'rule=no_rider';
  END IF;
  IF run.released_for_confirmation_at IS NOT NULL THEN
    RETURN false;
  END IF;
  IF run.service_date IS DISTINCT FROM (pg_catalog.transaction_timestamp() AT TIME ZONE 'Africa/Accra')::date THEN
    RAISE EXCEPTION 'a run is released on its day' USING ERRCODE = '23514', DETAIL = 'reason=STATE_CONFLICT', HINT = 'rule=not_service_day';
  END IF;
  SELECT pg_catalog.array_agg(s.order_id) INTO orders FROM public.delivery_stop AS s
   WHERE s.delivery_run_id = p_run AND s.state = 'PENDING' AND s.released_at IS NULL;
  PERFORM pg_catalog.set_config('melarc.principal_type', 'SYSTEM', true);
  PERFORM pg_catalog.set_config('melarc.task_capability', 'delivery_plan', true);
  SELECT pg_catalog.count(*) INTO work FROM melarc.delivery_order_rows(coalesce(orders, ARRAY[]::uuid[])) AS o
   WHERE o.commercial_state IN ('CREDIT_RESERVED', 'PREPAID', 'NO_VENDOR_CHARGE') AND o.committed_date = run.service_date
     AND o.lane = 'DOORSTEP' AND o.confirmation_state IN ('AWAITING_ATTEMPT', 'CONFIRMED')
     AND NOT melarc.order_planning_held(o.vendor_held, o.parcel_held, o.dispute_held, o.held_through, run.service_date);
  IF work = 0 THEN
    RAISE EXCEPTION 'the run has no parcel to call about' USING ERRCODE = '23514', DETAIL = 'reason=STATE_CONFLICT', HINT = 'rule=no_eligible_work';
  END IF;
  PERFORM pg_catalog.set_config('melarc.task_capability', 'rider_readiness', true);
  failures := melarc.rider_readiness_rows(run.assigned_rider_id, run.service_date);
  PERFORM pg_catalog.set_config('melarc.principal_type', previous_type, true);
  PERFORM pg_catalog.set_config('melarc.task_capability', previous_capability, true);
  IF pg_catalog.cardinality(failures) > 0 THEN
    RAISE EXCEPTION 'the rider is not ready' USING ERRCODE = '23514',
      DETAIL = CASE WHEN failures && ARRAY['rider_not_active', 'not_checked_in', 'no_device'] THEN 'reason=RIDER_UNAVAILABLE' ELSE 'reason=NO_SERVICEABLE_MOTORCYCLE' END,
      HINT = 'rule=rider_not_ready';
  END IF;
  UPDATE public.delivery_run SET released_for_confirmation_at = pg_catalog.clock_timestamp(), released_for_confirmation_by = melarc.current_principal_id()
   WHERE id = p_run;
  RETURN true;
END
$$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION melarc.visit_of(p_order uuid) RETURNS uuid[]
LANGUAGE sql STABLE SET search_path = pg_catalog, pg_temp AS $$
  WITH subject AS (
    SELECT o.id, o.responsible_hub_id, melarc.visit_text(o.recipient ->> 'name') AS name, pg_catalog.btrim(coalesce(o.recipient ->> 'phone', '')) AS phone,
           melarc.visit_text(t.place -> 'destination_zone_snapshot' ->> 'zone_name') AS zone,
           melarc.visit_text(t.place -> 'location' ->> 'address') AS address, melarc.visit_text(t.place -> 'location' ->> 'landmark') AS landmark,
           d.committed_date AS day
      FROM public."order" AS o
      CROSS JOIN LATERAL (SELECT melarc.order_terms_in_force(o.id) AS place) AS t
      LEFT JOIN LATERAL (SELECT x.committed_date FROM public.delivery_commitment AS x WHERE x.order_id = o.id AND x.superseded_at IS NULL ORDER BY x.sequence DESC LIMIT 1) AS d ON true
     WHERE o.id = p_order
  )
  SELECT coalesce(pg_catalog.array_agg(o.id ORDER BY o.id), ARRAY[]::uuid[])
    FROM subject AS s
    JOIN public."order" AS o ON o.responsible_hub_id = s.responsible_hub_id AND melarc.visit_text(o.recipient ->> 'name') = s.name
                              AND pg_catalog.btrim(coalesce(o.recipient ->> 'phone', '')) = s.phone
    JOIN public.recipient_confirmation AS c ON c.order_id = o.id AND c.state IN ('AWAITING_ATTEMPT', 'ATTEMPTED_NO_ANSWER', 'CONFIRMED')
    CROSS JOIN LATERAL (SELECT melarc.order_terms_in_force(o.id) AS place) AS t
    LEFT JOIN LATERAL (SELECT x.committed_date FROM public.delivery_commitment AS x WHERE x.order_id = o.id AND x.superseded_at IS NULL ORDER BY x.sequence DESC LIMIT 1) AS d2 ON true
   WHERE o.fulfilment_state IN ('AWAITING_RECIPIENT_CONFIRMATION', 'READY_FOR_DISPATCH')
     AND melarc.visit_text(t.place -> 'destination_zone_snapshot' ->> 'zone_name') = s.zone
     AND melarc.visit_text(t.place -> 'location' ->> 'address') = s.address
     AND melarc.visit_text(t.place -> 'location' ->> 'landmark') = s.landmark
     AND d2.committed_date IS NOT DISTINCT FROM s.day
$$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION melarc.rider_draft_stops(p_run uuid)
RETURNS TABLE (
  id uuid,
  order_id uuid,
  sequence integer,
  state text,
  refined_location_note text,
  skip_reason_code text,
  new_since_release boolean,
  confirmation_state text,
  order_code text,
  sender_name text,
  recipient_name text,
  recipient_phone text,
  destination jsonb,
  zone_name text,
  committed_date date,
  payer_intent text,
  recipient_minor bigint,
  size_class text,
  is_high_value boolean,
  is_serialized_goods boolean,
  parcel_photo_evidence_id uuid,
  visit_group integer
)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  previous_type text := coalesce(pg_catalog.current_setting('melarc.principal_type', true), '');
  previous_capability text := coalesce(pg_catalog.current_setting('melarc.task_capability', true), '');
  released timestamptz;
  calls jsonb;
  stops jsonb;
BEGIN
  SELECT d.released_for_confirmation_at INTO released FROM melarc.rider_draft_runs() AS d WHERE d.id = p_run;
  IF NOT FOUND THEN
    RETURN;
  END IF;
  SELECT pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
           'id', s.id, 'order_id', s.order_id, 'sequence', s.sequence, 'state', s.state, 'note', s.refined_location_note,
           'skip', s.skip_snapshot ->> 'reason_code', 'live', s.released_at IS NULL, 'new', released IS NOT NULL AND s.created_at > released))
    INTO stops FROM public.delivery_stop AS s WHERE s.delivery_run_id = p_run;
  -- As the caller: the calls the rider holds (those of a released run alone).
  SELECT pg_catalog.jsonb_object_agg(c.order_id::text, c.state) INTO calls
    FROM public.recipient_confirmation AS c
   WHERE c.order_id IN (SELECT (x.value ->> 'order_id')::uuid FROM pg_catalog.jsonb_array_elements(coalesce(stops, '[]'::jsonb)) AS x);
  PERFORM pg_catalog.set_config('melarc.principal_type', 'SYSTEM', true);
  PERFORM pg_catalog.set_config('melarc.task_capability', 'delivery_card', true);
  RETURN QUERY
    SELECT (x.value ->> 'id')::uuid, (x.value ->> 'order_id')::uuid, (x.value ->> 'sequence')::integer, x.value ->> 'state', x.value ->> 'note',
           x.value ->> 'skip', (x.value ->> 'new')::boolean, calls ->> (x.value ->> 'order_id'),
           o.code, coalesce(v.trading_name, v.legal_name, a.name), o.recipient ->> 'name',
           CASE WHEN released IS NOT NULL AND (x.value ->> 'live')::boolean THEN o.recipient ->> 'phone' END,
           terms.place -> 'location', terms.place -> 'destination_zone_snapshot' ->> 'zone_name', commitment.committed_date,
           o.payer_allocation ->> 'payer_intent', (o.payer_allocation ->> 'recipient_minor')::bigint, o.size_class, o.is_high_value,
           o.is_serialized_goods, coalesce(p.door_photo_evidence_id, p.hub_photo_evidence_id),
           -- The stops of one visit, as a number of this run alone: the number it is made of never leaves the database before the release.
           CASE WHEN o.id IS NOT NULL THEN pg_catalog.dense_rank() OVER (ORDER BY melarc.visit_text(o.recipient ->> 'name'), pg_catalog.btrim(coalesce(o.recipient ->> 'phone', '')),
                  melarc.visit_text(terms.place -> 'destination_zone_snapshot' ->> 'zone_name'), melarc.visit_text(terms.place -> 'location' ->> 'address'),
                  melarc.visit_text(terms.place -> 'location' ->> 'landmark'), o.id IS NULL)::integer END
      FROM pg_catalog.jsonb_array_elements(coalesce(stops, '[]'::jsonb)) AS x
      LEFT JOIN public."order" AS o ON o.id = (x.value ->> 'order_id')::uuid AND (x.value ->> 'live')::boolean
      LEFT JOIN LATERAL (SELECT melarc.order_terms_in_force(o.id) AS place) AS terms ON o.id IS NOT NULL
      LEFT JOIN LATERAL (SELECT k.committed_date FROM public.delivery_commitment AS k
                          WHERE k.order_id = o.id AND k.superseded_at IS NULL ORDER BY k.sequence DESC LIMIT 1) AS commitment ON true
      LEFT JOIN public.vendor_organization AS v ON v.id = o.vendor_organization_id
      LEFT JOIN public.ad_hoc_sender AS a ON a.id = o.ad_hoc_sender_id
      LEFT JOIN public.intake_parcel AS p ON p.id = o.intake_parcel_id
     ORDER BY (x.value ->> 'sequence')::integer;
  PERFORM pg_catalog.set_config('melarc.principal_type', previous_type, true);
  PERFORM pg_catalog.set_config('melarc.task_capability', previous_capability, true);
  RETURN;
END
$$;
--> statement-breakpoint
-- The marker of a call ends with the rider it marked (the audit's M5): when a run takes another rider, the former rider's live markers on the run's
-- parcels end as REASSIGNED. The orders are locked first, in identifier order, as every writer of a call takes them.
CREATE FUNCTION melarc.end_claims_of_replaced_rider() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  previous_type text := coalesce(pg_catalog.current_setting('melarc.principal_type', true), '');
  previous_capability text := coalesce(pg_catalog.current_setting('melarc.task_capability', true), '');
  held uuid[];
BEGIN
  PERFORM pg_catalog.set_config('melarc.principal_type', 'SYSTEM', true);
  PERFORM pg_catalog.set_config('melarc.task_capability', 'recipient_call', true);
  SELECT pg_catalog.array_agg(s.order_id) INTO held FROM public.delivery_stop AS s WHERE s.delivery_run_id = NEW.id AND s.released_at IS NULL;
  IF held IS NOT NULL THEN
    PERFORM pg_catalog.set_config('melarc.task_capability', 'delivery_plan', true);
    PERFORM 1 FROM public."order" AS o WHERE o.id = ANY (held) ORDER BY o.id FOR NO KEY UPDATE;
    PERFORM pg_catalog.set_config('melarc.task_capability', 'recipient_call', true);
    UPDATE public.recipient_call_claim
       SET ended_at = pg_catalog.clock_timestamp(), ended_reason = 'REASSIGNED'
     WHERE order_id = ANY (held) AND ended_at IS NULL AND claimed_by_actor_type = 'RIDER' AND claimed_by = OLD.assigned_rider_id;
  END IF;
  PERFORM pg_catalog.set_config('melarc.principal_type', previous_type, true);
  PERFORM pg_catalog.set_config('melarc.task_capability', previous_capability, true);
  RETURN NULL;
END
$$;
--> statement-breakpoint
ALTER FUNCTION melarc.end_claims_of_replaced_rider() OWNER TO melarc_owner;
--> statement-breakpoint
REVOKE ALL ON FUNCTION melarc.end_claims_of_replaced_rider() FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION melarc.end_claims_of_replaced_rider() TO melarc_owner;
--> statement-breakpoint
CREATE TRIGGER "delivery_run_replaced_rider_claims" AFTER UPDATE ON "delivery_run"
  FOR EACH ROW WHEN (OLD.assigned_rider_id IS NOT NULL AND OLD.assigned_rider_id IS DISTINCT FROM NEW.assigned_rider_id)
  EXECUTE FUNCTION melarc.end_claims_of_replaced_rider();
--> statement-breakpoint
-- THE CANCELLATION OF A RUN HOLDS ITS CARRIED PARCELS (the audit's H4; R3 section 3.7 decision 5): every parcel the cancellation released whose
-- latest approval of this run carried it (the approval may have ended before) takes no run of this run's day or an earlier one. No promise is
-- moved and nothing is deleted; a parcel the run no longer held keeps its holder's say.
CREATE FUNCTION melarc.restrict_carried_parcels() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  previous_type text := coalesce(pg_catalog.current_setting('melarc.principal_type', true), '');
  previous_capability text := coalesce(pg_catalog.current_setting('melarc.task_capability', true), '');
BEGIN
  PERFORM pg_catalog.set_config('melarc.principal_type', 'SYSTEM', true);
  PERFORM pg_catalog.set_config('melarc.task_capability', 'delivery_plan', true);
  INSERT INTO public.delivery_carry_restriction (id, order_id, responsible_hub_id, held_through, source_run_id, source_approval_id)
  SELECT pg_catalog.uuidv7(), s.order_id, s.responsible_hub_id, NEW.service_date, NEW.id, latest.approval_id
    FROM public.delivery_stop AS s
    JOIN LATERAL (SELECT p.approval_id, p.clearance
                    FROM public.delivery_run_approval_parcel AS p
                    JOIN public.delivery_run_approval AS a ON a.id = p.approval_id
                   WHERE a.delivery_run_id = NEW.id AND p.order_id = s.order_id
                   ORDER BY a.approved_at DESC, a.id DESC
                   LIMIT 1) AS latest ON latest.clearance = 'CARRIED'
   WHERE s.delivery_run_id = NEW.id AND s.skip_snapshot ->> 'reason_code' = 'RUN_CANCELLED' AND s.released_at = NEW.cancelled_at
  ON CONFLICT (order_id, source_run_id) DO NOTHING;
  PERFORM pg_catalog.set_config('melarc.principal_type', previous_type, true);
  PERFORM pg_catalog.set_config('melarc.task_capability', previous_capability, true);
  RETURN NULL;
END
$$;
--> statement-breakpoint
ALTER FUNCTION melarc.restrict_carried_parcels() OWNER TO melarc_owner;
--> statement-breakpoint
REVOKE ALL ON FUNCTION melarc.restrict_carried_parcels() FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION melarc.restrict_carried_parcels() TO melarc_owner;
--> statement-breakpoint
CREATE TRIGGER "delivery_run_cancel_restriction" AFTER UPDATE ON "delivery_run"
  FOR EACH ROW WHEN (OLD.state = 'DRAFT' AND NEW.state = 'CANCELLED')
  EXECUTE FUNCTION melarc.restrict_carried_parcels();
--> statement-breakpoint
CREATE OR REPLACE FUNCTION melarc.remove_delivery_stops(p_run uuid, p_stop_ids uuid[], p_removal jsonb, p_note text) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  previous_type text := coalesce(pg_catalog.current_setting('melarc.principal_type', true), '');
  previous_capability text := coalesce(pg_catalog.current_setting('melarc.task_capability', true), '');
  held text;
  rider uuid;
  failed boolean := coalesce((p_removal ->> 'requires_contact_attempt')::boolean, false);
  asked integer := pg_catalog.cardinality(p_stop_ids);
  orders uuid[];
  instant timestamptz;
  run_day date;
BEGIN
  IF melarc.principal_type() IS DISTINCT FROM 'STAFF'
     OR coalesce(pg_catalog.current_setting('melarc.authorization_key', true), '') <> 'dispatch.run.create' THEN
    RAISE EXCEPTION 'parcels are taken off a run by staff under the key that builds runs' USING ERRCODE = '42501';
  END IF;
  SELECT r.state, r.assigned_rider_id, r.service_date INTO held, rider, run_day FROM public.delivery_run AS r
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
  -- A reason that rests on a failed contact (the catalogue's `requires_contact_attempt`) takes only a parcel that was really not reached on the
  -- run's day (the audit's H6): see `failed_contact_evidence`. Such a parcel may come back when its rider reaches the recipient (task B6).
  IF failed AND EXISTS (
       SELECT 1 FROM pg_catalog.unnest(orders) AS o(id) WHERE NOT melarc.failed_contact_evidence(o.id, run_day)) THEN
    RAISE EXCEPTION 'a parcel is taken off for failed contact once a call failed' USING ERRCODE = '23514', DETAIL = 'reason=STATE_CONFLICT', HINT = 'rule=no_failed_contact';
  END IF;
  instant := pg_catalog.clock_timestamp();
  UPDATE public.delivery_stop
     SET state = 'SKIPPED', released_at = instant,
         skip_snapshot = pg_catalog.jsonb_build_object('reason_code', 'STOP_REMOVED', 'removal', p_removal - 'requires_contact_attempt', 'note', p_note,
                                                       'failed_contact', failed, 'rider_id', rider,
                                                       'skipped_by', melarc.current_principal_id(), 'skipped_at', instant)
   WHERE delivery_run_id = p_run AND id = ANY (p_stop_ids);
END
$$;
--> statement-breakpoint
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
    IF OLD.state NOT IN ('AWAITING_ATTEMPT', 'ATTEMPTED_NO_ANSWER', 'CONFIRMED') THEN
      RAISE EXCEPTION 'a call is recorded on a confirmation that awaits one: not once it is confirmed, nor while Ops decides' USING ERRCODE = '23514';
    END IF;
    -- The delivery-day call (task B6): a confirmed record moves only on its delivery day, until the rider has confirmed it that day.
    -- After the rider confirmed that day only what puts the delivery in doubt is recorded (the audit's H2): a fee disputed, an order denied or a
    -- refusal. Every other call stays closed. The day is the day the call is decided on (the clock now), not the day its transaction began.
    IF OLD.state = 'CONFIRMED' AND (
         NOT EXISTS (SELECT 1 FROM public.recipient_contact_version AS v
                      WHERE v.id = latest.contact_version_id AND v.committed_date = (pg_catalog.clock_timestamp() AT TIME ZONE 'Africa/Accra')::date)
         OR (EXISTS (
         SELECT 1 FROM public.recipient_contact_attempt AS a
          WHERE a.order_id = NEW.order_id AND a.id <> latest.id AND a.contact_version_id = latest.contact_version_id AND NOT a.superseded
            AND a.performed_by_actor_type = 'RIDER' AND a.pre_dispatch_outcome = 'confirmed'
            AND (a.performed_at AT TIME ZONE 'Africa/Accra')::date = (pg_catalog.clock_timestamp() AT TIME ZONE 'Africa/Accra')::date)
             AND NOT (latest.pre_dispatch_outcome = 'unreachable' AND latest.reason_snapshot ->> 'reason_code' IN ('FEE_DISPUTED', 'ORDER_DENIED', 'RECIPIENT_DECLINED')))) THEN
      RAISE EXCEPTION 'a call is recorded on a confirmation that awaits one: not once it is confirmed, nor while Ops decides' USING ERRCODE = '23514';
    END IF;
    expected := CASE latest.pre_dispatch_outcome
                  WHEN 'confirmed' THEN 'CONFIRMED'
                  WHEN 'reschedule' THEN 'DETAILS_CORRECTION_REQUIRED'
                  WHEN 'address_correction' THEN 'DETAILS_CORRECTION_REQUIRED'
                  ELSE CASE WHEN latest.reason_snapshot ->> 'reason_code' = 'RECIPIENT_DECLINED' THEN 'REFUSED' ELSE 'ATTEMPTED_NO_ANSWER' END
                END;
    IF OLD.state = 'CONFIRMED' AND latest.pre_dispatch_outcome = 'unreachable' AND latest.reason_snapshot ->> 'attribution' = 'MELARC' THEN
      expected := 'CONFIRMED';
    END IF;
    IF NEW.state IS DISTINCT FROM expected THEN
      RAISE EXCEPTION 'a recipient confirmation takes the state its call gives' USING ERRCODE = '23514';
    END IF;
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION melarc.record_recipient_call(
  p_order uuid,
  p_outcome text,
  p_reason_code text,
  p_note text,
  p_refined_location_note text,
  p_requested_location jsonb,
  p_contact_version uuid,
  p_requested_date date,
  p_window_start time,
  p_window_end time,
  p_window_strict boolean,
  p_conversation uuid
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
  superseded boolean,
  delivery_run uuid,
  takeover boolean,
  restored_stop_id uuid,
  restoration text,
  order_returned boolean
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
  today date := (pg_catalog.transaction_timestamp() AT TIME ZONE 'Africa/Accra')::date;
  run_id uuid;
  restore_run uuid;
  taken boolean := false;
  first_call record;
  visit uuid[];
  target record;
  outcome_of_restoration text;
  restored uuid;
  returned boolean := false;
  holding integer;
  run_open boolean;
  run_day date;
  run_hub uuid;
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
  -- A requested day and window belong to a reschedule; a window is whole and in order, and its strictness is said; no day that has passed.
  IF p_outcome <> 'reschedule' AND (p_requested_date IS NOT NULL OR p_window_start IS NOT NULL OR p_window_end IS NOT NULL OR p_window_strict IS NOT NULL) THEN
    RAISE EXCEPTION 'only a reschedule asks for a day or a window' USING ERRCODE = '23514', DETAIL = 'reason=VALIDATION_FAILED', HINT = 'rule=requested_not_carried';
  END IF;
  IF (p_window_start IS NULL) <> (p_window_end IS NULL) OR (p_window_start IS NULL) <> (p_window_strict IS NULL) OR p_window_start >= p_window_end THEN
    RAISE EXCEPTION 'a window has its start, its end after it, and whether it is strict' USING ERRCODE = '23514', DETAIL = 'reason=VALIDATION_FAILED', HINT = 'rule=window';
  END IF;
  IF p_requested_date < today THEN
    RAISE EXCEPTION 'a day asked for has not passed' USING ERRCODE = '23514', DETAIL = 'reason=VALIDATION_FAILED', HINT = 'rule=requested_date_past';
  END IF;
  IF p_contact_version IS NULL THEN
    RAISE EXCEPTION 'a call names the version of the facts it was made about' USING ERRCODE = '23514', DETAIL = 'reason=VALIDATION_FAILED', HINT = 'rule=contact_version_required';
  END IF;

  -- As the caller: whether it has this call at all (the confirmation's policies hold the key, the hub and, for a rider, the call), asked before
  -- anything is locked.
  IF NOT EXISTS (SELECT 1 FROM public.recipient_confirmation AS c WHERE c.order_id = p_order) THEN
    RAISE EXCEPTION 'the caller has no call to make for this order' USING ERRCODE = '23514', DETAIL = 'reason=NOT_FOUND', HINT = 'rule=no_call';
  END IF;
  -- THE CALLBACK (task B6): a rider whose parcel was taken off its draft for failed contact may restore it, so the run is locked first, as every
  -- change of a run takes it, before the order.
  IF caller = 'RIDER' THEN
    restore_run := melarc.callback_run(p_order, actor_id);
  END IF;
  -- As the system: the order locked first, as every writer of its facts takes it (task B4), and then read, in a statement of its own, so that a
  -- change committed while the call waited is the one it sees.
  PERFORM pg_catalog.set_config('melarc.principal_type', 'SYSTEM', true);
  PERFORM pg_catalog.set_config('melarc.task_capability', 'recipient_call', true);
  IF restore_run IS NOT NULL THEN
    PERFORM 1 FROM public.delivery_run AS r WHERE r.id = restore_run FOR UPDATE;
  END IF;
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
  -- What was true before the locks is judged again now that the run and the order are held (the audit's H6, M2). That the rider still holds the call
  -- at all is the locked read of the confirmation above (its policy asks `rider_holds_call`, the callback included). A callback whose run has changed
  -- while it waited (the parcel was taken off another draft of the rider's since) is told to read again: the run it locked is not the one it may
  -- restore into, and the run of the new removal cannot be locked now that the order is.
  IF caller = 'RIDER' AND restore_run IS NOT NULL AND NOT melarc.order_on_a_stop(p_order)
     AND melarc.callback_run(p_order, actor_id) IS DISTINCT FROM restore_run THEN
    RAISE EXCEPTION 'the callback changed while it waited for its run' USING ERRCODE = '23514', DETAIL = 'reason=STATE_CONFLICT', HINT = 'rule=callback_changed';
  END IF;
  today := (pg_catalog.clock_timestamp() AT TIME ZONE 'Africa/Accra')::date;
  -- The order's stop, if it is on a run: the checkpoint closes when the run leaves, and a rider calls only from a draft.
  SELECT s.id, r.state, r.id, r.service_date, r.responsible_hub_id INTO stop_id, run_state, run_id, run_day, run_hub
    FROM public.delivery_stop AS s
    JOIN public.delivery_run AS r ON r.id = s.delivery_run_id AND r.responsible_hub_id = s.responsible_hub_id
   WHERE s.order_id = p_order AND s.released_at IS NULL;
  IF FOUND AND run_state <> 'DRAFT' THEN
    RAISE EXCEPTION 'the call before dispatch closed when the run left: the next call is the next stop''s' USING ERRCODE = '23514', DETAIL = 'reason=STATE_CONFLICT', HINT = 'rule=checkpoint_closed';
  END IF;
  IF caller = 'RIDER' AND run_state = 'DRAFT' AND NOT melarc.service_day_open(run_hub, run_day) THEN
    RAISE EXCEPTION 'a rider calls on a draft only while its day has not ended' USING ERRCODE = '23514', DETAIL = 'reason=STATE_CONFLICT', HINT = 'rule=day_not_open';
  END IF;
  IF caller = 'RIDER' AND run_state IS DISTINCT FROM 'DRAFT' AND restore_run IS NULL THEN
    RAISE EXCEPTION 'a rider calls from the calls of a draft assigned to it' USING ERRCODE = '23514', DETAIL = 'reason=NOT_FOUND', HINT = 'rule=no_call';
  END IF;
  -- THE VERSION the call was made about, one of this order's and no other's; the order is locked, so no newer one appears while this is judged. A
  -- call about former facts is recorded as what happened and moves nothing, whatever the record now awaits.
  SELECT v.* INTO made_about FROM public.recipient_contact_version AS v WHERE v.id = p_contact_version AND v.order_id = p_order;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'the facts the call names are not facts of this order' USING ERRCODE = '23514', DETAIL = 'reason=VALIDATION_FAILED', HINT = 'rule=contact_version_unknown';
  END IF;
  stale := EXISTS (SELECT 1 FROM public.recipient_contact_version AS w WHERE w.order_id = p_order AND w.generation > made_about.generation);
  -- A confirmed record takes another call on its delivery day alone, until the rider has confirmed it that day (task B6; D-02-34): the delivery-day
  -- call is the rider's even after an officer's confirmation, and what an officer learns that day is recorded too.
  IF NOT stale AND held.state = 'CONFIRMED' AND (made_about.committed_date IS DISTINCT FROM today OR EXISTS (
       SELECT 1 FROM public.recipient_contact_attempt AS a
        WHERE a.order_id = p_order AND a.contact_version_id = made_about.id AND NOT a.superseded AND a.performed_by_actor_type = 'RIDER'
          AND a.pre_dispatch_outcome = 'confirmed' AND (a.performed_at AT TIME ZONE 'Africa/Accra')::date = today))
     -- After the rider confirmed that day only what puts the delivery in doubt is recorded (the audit's H2); every other call stays closed.
     AND NOT (made_about.committed_date IS NOT DISTINCT FROM today AND p_outcome = 'unreachable'
              AND p_reason_code IN ('FEE_DISPUTED', 'ORDER_DENIED', 'RECIPIENT_DECLINED')) THEN
    RAISE EXCEPTION 'the recipient has confirmed: a confirmed call is not made again' USING ERRCODE = '23514', DETAIL = 'reason=STATE_CONFLICT', HINT = 'rule=already_confirmed';
  END IF;
  IF NOT stale AND held.state NOT IN ('AWAITING_ATTEMPT', 'ATTEMPTED_NO_ANSWER', 'CONFIRMED') THEN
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
  -- ONE CONVERSATION, SEVERAL PARCELS (task B6): the same caller, and each parcel of the visit of the first; each recorded on its own.
  IF p_conversation IS NOT NULL THEN
    SELECT a.order_id, a.performed_by, a.performed_by_actor_type INTO first_call FROM public.recipient_contact_attempt AS a
     WHERE a.conversation_id = p_conversation ORDER BY a.performed_at, a.id LIMIT 1;
    IF FOUND AND (first_call.performed_by <> actor_id OR first_call.performed_by_actor_type <> actor) THEN
      RAISE EXCEPTION 'a conversation is one caller''s' USING ERRCODE = '23514', DETAIL = 'reason=VALIDATION_FAILED', HINT = 'rule=not_one_visit';
    END IF;
    IF FOUND AND first_call.order_id <> p_order THEN
      PERFORM pg_catalog.set_config('melarc.principal_type', 'SYSTEM', true);
      PERFORM pg_catalog.set_config('melarc.task_capability', 'recipient_call', true);
      visit := melarc.visit_of(first_call.order_id);
      PERFORM pg_catalog.set_config('melarc.principal_type', previous_type, true);
      PERFORM pg_catalog.set_config('melarc.task_capability', previous_capability, true);
      IF NOT p_order = ANY (visit) THEN
        RAISE EXCEPTION 'a conversation covers the parcels of one visit' USING ERRCODE = '23514', DETAIL = 'reason=VALIDATION_FAILED', HINT = 'rule=not_one_visit';
      END IF;
    END IF;
  END IF;
  next_state := CASE p_outcome
                  WHEN 'confirmed' THEN 'CONFIRMED'
                  WHEN 'reschedule' THEN 'DETAILS_CORRECTION_REQUIRED'
                  WHEN 'address_correction' THEN 'DETAILS_CORRECTION_REQUIRED'
                  ELSE CASE WHEN reason.code = 'RECIPIENT_DECLINED' THEN 'REFUSED' ELSE 'ATTEMPTED_NO_ANSWER' END
                END;
  -- A call Melarc could not make counts against no one: a confirmed record stays confirmed (R1 §1.2).
  IF held.state = 'CONFIRMED' AND p_outcome = 'unreachable' AND reason.attribution = 'MELARC' THEN
    next_state := 'CONFIRMED';
  END IF;

  IF facts.lane IS DISTINCT FROM 'DOORSTEP' OR facts.commercial_state IS NOT DISTINCT FROM 'REVERSED'
     OR facts.fulfilment_state IS NULL
     OR NOT (facts.fulfilment_state = 'AWAITING_RECIPIENT_CONFIRMATION' OR ((stale OR held.state = 'CONFIRMED') AND facts.fulfilment_state = 'READY_FOR_DISPATCH')) THEN
    RAISE EXCEPTION 'the order no longer awaits its recipient''s call' USING ERRCODE = '23514', DETAIL = 'reason=STATE_CONFLICT', HINT = 'rule=order_not_awaiting';
  END IF;

  -- A SUPERSEDED CALL (task B4): kept with the number that was rung and the version it was about; it corrects, confirms, captures and clears
  -- nothing, and the service answers it as the conflict it is once it is committed.
  IF stale THEN
    INSERT INTO public.recipient_contact_attempt (id, order_id, responsible_hub_id, checkpoint, delivery_stop_id, performed_by_actor_type, performed_by,
                                                  outcome, pre_dispatch_outcome, reason_snapshot, contact_number_used, note, contact_version_id, superseded,
                                                  delivery_run_id, conversation_id, requested_date, requested_window_start, requested_window_end, window_strict)
    VALUES (attempt, p_order, held.responsible_hub_id, 'PRE_DISPATCH', NULL, actor, actor_id,
            CASE WHEN p_outcome = 'unreachable' THEN 'UNSUCCESSFUL' ELSE 'SUCCESSFUL' END, p_outcome,
            CASE WHEN p_outcome = 'unreachable'
                 THEN pg_catalog.jsonb_build_object('reason_code', reason.code, 'label', reason.label, 'attribution', reason.attribution) END,
            made_about.official_phone, note_text, made_about.id, true,
            coalesce(run_id, restore_run), p_conversation, p_requested_date, p_window_start, p_window_end, p_window_strict);
    RETURN QUERY SELECT attempt, held.state, held.state, facts.fulfilment_state, NULL::uuid, made_about.official_phone, actor, reason.label, reason.attribution, held.responsible_hub_id, true,
                        coalesce(run_id, restore_run), false, NULL::uuid, NULL::text, false;
    RETURN;
  END IF;

  -- WHO TOOK THE CALL OVER, and whether a parcel taken off for failed contact comes back (task B6).
  PERFORM pg_catalog.set_config('melarc.principal_type', 'SYSTEM', true);
  PERFORM pg_catalog.set_config('melarc.task_capability', 'recipient_call', true);
  taken := EXISTS (SELECT 1 FROM public.recipient_call_claim AS k
                    WHERE k.order_id = p_order AND k.ended_at IS NULL AND k.expires_at > pg_catalog.clock_timestamp()
                      AND k.claimed_by = actor_id AND k.claimed_by_actor_type = actor AND k.takeover);
  IF restore_run IS NOT NULL AND p_outcome = 'confirmed' THEN
    -- The run is read under the call's own capability; the order's facts under planning's.
    run_open := EXISTS (SELECT 1 FROM public.delivery_run AS r WHERE r.id = restore_run AND r.state = 'DRAFT' AND r.service_date = today
                         AND melarc.service_day_open(r.responsible_hub_id, r.service_date));
    PERFORM pg_catalog.set_config('melarc.task_capability', 'delivery_plan', true);
    SELECT r.commercial_state, r.lane, r.committed_date, r.vendor_held, r.parcel_held, r.dispute_held, r.held_through, r.claim_run_id INTO target
      FROM melarc.delivery_order_rows(ARRAY[p_order]) AS r;
    SELECT pg_catalog.count(*) INTO holding FROM public.delivery_stop AS s WHERE s.delivery_run_id = restore_run AND s.released_at IS NULL;
    outcome_of_restoration := CASE
      WHEN NOT run_open THEN 'RUN_NOT_OPEN'
      WHEN holding >= 64 THEN 'RUN_FULL'
      WHEN target.claim_run_id IS NOT NULL THEN 'CLAIMED'
      WHEN melarc.order_planning_held(target.vendor_held, target.parcel_held, target.dispute_held, target.held_through, today) THEN 'HELD'
      WHEN target.lane <> 'DOORSTEP' OR target.commercial_state NOT IN ('CREDIT_RESERVED', 'PREPAID', 'NO_VENDOR_CHARGE')
           OR target.committed_date IS DISTINCT FROM today THEN 'NOT_ELIGIBLE'
      ELSE 'RESTORED' END;
  END IF;
  PERFORM pg_catalog.set_config('melarc.principal_type', previous_type, true);
  PERFORM pg_catalog.set_config('melarc.task_capability', previous_capability, true);

  -- As the caller: the request an address correction makes, the attempt, the record, and the landmark on the order's stop.
  IF p_outcome = 'address_correction' THEN
    request := pg_catalog.gen_random_uuid();
    INSERT INTO public.location_change_request (id, order_id, responsible_hub_id, original_location, requested_location, requested_by,
                                                recorded_by_actor_type, recorded_by, note)
    VALUES (request, p_order, held.responsible_hub_id, facts.place, p_requested_location, 'RECIPIENT', actor, actor_id, note_text);
  END IF;
  INSERT INTO public.recipient_contact_attempt (id, order_id, responsible_hub_id, checkpoint, delivery_stop_id, performed_by_actor_type, performed_by,
                                                outcome, pre_dispatch_outcome, reason_snapshot, contact_number_used, note, location_change_request_id, contact_version_id,
                                                delivery_run_id, takeover, conversation_id, requested_date, requested_window_start, requested_window_end, window_strict, restoration)
  VALUES (attempt, p_order, held.responsible_hub_id, 'PRE_DISPATCH', NULL, actor, actor_id,
          CASE WHEN p_outcome = 'unreachable' THEN 'UNSUCCESSFUL' ELSE 'SUCCESSFUL' END, p_outcome,
          CASE WHEN p_outcome = 'unreachable'
               THEN pg_catalog.jsonb_build_object('reason_code', reason.code, 'label', reason.label, 'attribution', reason.attribution) END,
          made_about.official_phone, note_text, request, made_about.id,
          coalesce(run_id, restore_run), taken, p_conversation, p_requested_date, p_window_start, p_window_end, p_window_strict, outcome_of_restoration);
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
  -- A delivery-day call that did not confirm what an officer had confirmed takes the order back to await its recipient (task B6).
  IF held.state = 'CONFIRMED' AND next_state <> 'CONFIRMED' AND facts.fulfilment_state = 'READY_FOR_DISPATCH' THEN
    PERFORM pg_catalog.set_config('melarc.principal_type', 'SYSTEM', true);
    PERFORM pg_catalog.set_config('melarc.task_capability', 'recipient_call', true);
    UPDATE public."order" SET fulfilment_state = 'AWAITING_RECIPIENT_CONFIRMATION' WHERE id = p_order;
    PERFORM pg_catalog.set_config('melarc.principal_type', previous_type, true);
    PERFORM pg_catalog.set_config('melarc.task_capability', previous_capability, true);
    fulfilment := 'AWAITING_RECIPIENT_CONFIRMATION';
    returned := true;
  END IF;

  -- The callback restores the parcel once, as a new stop after the last of its original draft; the earlier one stays as its history.
  PERFORM pg_catalog.set_config('melarc.principal_type', 'SYSTEM', true);
  PERFORM pg_catalog.set_config('melarc.task_capability', 'recipient_call', true);
  IF outcome_of_restoration = 'RESTORED' THEN
    restored := pg_catalog.gen_random_uuid();
    INSERT INTO public.delivery_stop (id, delivery_run_id, order_id, responsible_hub_id, sequence, refined_location_note)
    VALUES (restored, restore_run, p_order, held.responsible_hub_id,
            (SELECT coalesce(pg_catalog.max(s.sequence), 0) + 1 FROM public.delivery_stop AS s WHERE s.delivery_run_id = restore_run),
            coalesce(landmark, held.refined_location_note));
  END IF;
  -- The call is made: the caller's claim of it ends.
  UPDATE public.recipient_call_claim SET ended_at = pg_catalog.clock_timestamp(), ended_reason = 'CALLED'
   WHERE order_id = p_order AND ended_at IS NULL AND claimed_by = actor_id AND claimed_by_actor_type = actor;
  PERFORM pg_catalog.set_config('melarc.principal_type', previous_type, true);
  PERFORM pg_catalog.set_config('melarc.task_capability', previous_capability, true);

  RETURN QUERY SELECT attempt, held.state, next_state, fulfilment, request, made_about.official_phone, actor, reason.label, reason.attribution, held.responsible_hub_id, false,
                      coalesce(run_id, restore_run), taken, restored, outcome_of_restoration, returned;
END
$$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION melarc.set_delivery_stop_order(p_run uuid, p_stop_ids uuid[]) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  held text;
  places integer[];
BEGIN
  IF melarc.principal_type() IS DISTINCT FROM 'STAFF'
     OR coalesce(pg_catalog.current_setting('melarc.authorization_key', true), '') <> 'dispatch.run.sequence' THEN
    RAISE EXCEPTION 'the sequence of a run is set by staff under its key' USING ERRCODE = '42501';
  END IF;
  SELECT r.state INTO held FROM public.delivery_run AS r
   WHERE r.id = p_run AND (melarc.hub_scope_mode() = 'ALL' OR r.responsible_hub_id = ANY (melarc.authorized_hub_ids()))
     FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'no such delivery run' USING ERRCODE = '23514', DETAIL = 'reason=NOT_FOUND', HINT = 'rule=no_run';
  END IF;
  IF held <> 'DRAFT' THEN
    RAISE EXCEPTION 'only a draft run is sequenced' USING ERRCODE = '23514', DETAIL = 'reason=STATE_CONFLICT', HINT = 'rule=not_draft';
  END IF;
  -- Every stop of the run once, history at its place; or, where the run holds history, only its pending stops, which take the places they held in
  -- the new order (the audit's M1: a run of sixty-four parcels with a moved or removed one is more than sixty-four stops).
  IF (SELECT pg_catalog.array_agg(s.id ORDER BY s.id) FROM public.delivery_stop AS s WHERE s.delivery_run_id = p_run)
     IS NOT DISTINCT FROM (SELECT pg_catalog.array_agg(x.id ORDER BY x.id) FROM pg_catalog.unnest(p_stop_ids) AS x(id)) THEN
    UPDATE public.delivery_stop AS s SET sequence = placed.position
      FROM pg_catalog.unnest(p_stop_ids) WITH ORDINALITY AS placed(id, position)
     WHERE s.id = placed.id AND s.delivery_run_id = p_run;
  ELSIF (SELECT pg_catalog.array_agg(s.id ORDER BY s.id) FROM public.delivery_stop AS s WHERE s.delivery_run_id = p_run AND s.state = 'PENDING' AND s.released_at IS NULL)
     IS NOT DISTINCT FROM (SELECT pg_catalog.array_agg(x.id ORDER BY x.id) FROM pg_catalog.unnest(p_stop_ids) AS x(id)) THEN
    SELECT pg_catalog.array_agg(s.sequence ORDER BY s.sequence) INTO places FROM public.delivery_stop AS s WHERE s.delivery_run_id = p_run AND s.state = 'PENDING' AND s.released_at IS NULL;
    UPDATE public.delivery_stop AS s SET sequence = places[placed.position]
      FROM pg_catalog.unnest(p_stop_ids) WITH ORDINALITY AS placed(id, position)
     WHERE s.id = placed.id AND s.delivery_run_id = p_run;
  ELSE
    RAISE EXCEPTION 'the sequence names every stop of the run once, or every pending stop once' USING ERRCODE = '23514', DETAIL = 'reason=VALIDATION_FAILED', HINT = 'rule=incomplete';
  END IF;
END
$$;
--> statement-breakpoint
DROP FUNCTION melarc.load_parcel_facts(uuid, date);
--> statement-breakpoint
CREATE FUNCTION melarc.load_parcel_facts(p_run uuid, p_date date)
RETURNS TABLE (
  stop_id uuid, order_id uuid, place integer, lane text, commercial_state text, fulfilment_state text, committed_date date,
  confirmation_state text, contact_version_id uuid, recipient_minor bigint, payer_allocation jsonb, vendor_held boolean, parcel_held boolean,
  payer_pending boolean, terms_pending boolean, intake_open boolean, rider_confirmed boolean, ops_confirmed boolean, paths text[],
  qualifying_ids uuid[], holds text[], rider_confirm_ids uuid[], held_through date
)
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  orders uuid[];
  attempts integer;
  gap integer;
BEGIN
  SELECT pg_catalog.array_agg(s.order_id) INTO orders FROM public.delivery_stop AS s
   WHERE s.delivery_run_id = p_run AND s.state = 'PENDING' AND s.released_at IS NULL;
  IF orders IS NULL THEN
    RETURN;
  END IF;
  PERFORM pg_catalog.set_config('melarc.task_capability', 'configuration', true);
  attempts := melarc.company_count('delivery_carry_attempts_required');
  gap := melarc.company_count('delivery_carry_attempt_gap_minutes');
  PERFORM pg_catalog.set_config('melarc.task_capability', 'delivery_plan', true);
  RETURN QUERY
    SELECT s.id, s.order_id, s.sequence, f.lane, f.commercial_state, f.fulfilment_state, f.committed_date, f.confirmation_state, version.id,
           coalesce((o.payer_allocation ->> 'recipient_minor')::bigint, 0), coalesce(o.payer_allocation, '{}'::jsonb), f.vendor_held, f.parcel_held,
           EXISTS (SELECT 1 FROM public.payer_correction AS p WHERE p.order_id = s.order_id AND p.state = 'REQUESTED'),
           EXISTS (SELECT 1 FROM public.order_terms_change AS t WHERE t.order_id = s.order_id AND t.state = 'REQUESTED'),
           EXISTS (SELECT 1 FROM public.pickup_intake AS i WHERE i.id = o.pickup_intake_id AND i.state <> 'CLOSED'),
           coalesce(carry.rider_confirmed, false), coalesce(carry.ops_confirmed, false), coalesce(carry.paths, ARRAY[]::text[]),
           coalesce(carry.qualifying_attempt_ids, ARRAY[]::uuid[]), coalesce(carry.holds, ARRAY[]::text[]),
           ARRAY(SELECT a.id FROM public.recipient_contact_attempt AS a
                  WHERE a.order_id = s.order_id AND a.contact_version_id = version.id AND NOT a.superseded AND a.checkpoint = 'PRE_DISPATCH'
                    AND a.performed_by_actor_type = 'RIDER' AND a.pre_dispatch_outcome = 'confirmed'
                    AND (a.performed_at AT TIME ZONE 'Africa/Accra')::date = p_date
                  ORDER BY a.performed_at, a.id),
           f.held_through
      FROM public.delivery_stop AS s
      JOIN public."order" AS o ON o.id = s.order_id
      LEFT JOIN melarc.delivery_order_rows(orders) AS f ON f.order_id = s.order_id
      LEFT JOIN melarc.carry_facts_rows(orders, p_date, attempts, gap) AS carry ON carry.order_id = s.order_id
      LEFT JOIN LATERAL (SELECT v.id FROM public.recipient_contact_version AS v WHERE v.order_id = s.order_id ORDER BY v.generation DESC LIMIT 1) AS version ON true
     WHERE s.delivery_run_id = p_run AND s.state = 'PENDING' AND s.released_at IS NULL
     ORDER BY s.sequence, s.id;
END
$$;
--> statement-breakpoint
ALTER FUNCTION melarc.load_parcel_facts(uuid, date) OWNER TO melarc_owner;
--> statement-breakpoint
REVOKE ALL ON FUNCTION melarc.load_parcel_facts(uuid, date) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION melarc.load_parcel_facts(uuid, date) TO melarc_owner;
--> statement-breakpoint
-- WHAT THE OFFICER IS SHOWN (the audit's H5): a digest of the material facts of every parcel on the run (not its place), its rider and its day. The
-- approval compares it again under the locks, against the same facts it records. The caller sets the capability that reads them.
CREATE FUNCTION melarc.load_review_token(p_run uuid, p_date date, p_rider uuid) RETURNS text
LANGUAGE sql VOLATILE SET search_path = pg_catalog, pg_temp AS $$
  SELECT pg_catalog.md5(coalesce(pg_catalog.jsonb_agg(pg_catalog.to_jsonb(f) - 'place' ORDER BY f.order_id, f.stop_id)::text, '[]')
                        || '|' || coalesce(p_rider::text, '') || '|' || p_date::text)
    FROM melarc.load_parcel_facts(p_run, p_date) AS f
$$;
--> statement-breakpoint
ALTER FUNCTION melarc.load_review_token(uuid, date, uuid) OWNER TO melarc_owner;
--> statement-breakpoint
REVOKE ALL ON FUNCTION melarc.load_review_token(uuid, date, uuid) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION melarc.load_review_token(uuid, date, uuid) TO melarc_owner;
--> statement-breakpoint
-- The token of a draft as the staff of its hub read it, with the run (NULL for a run that is not a draft or is not theirs).
CREATE FUNCTION melarc.delivery_run_review(p_run uuid) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  previous_type text := coalesce(pg_catalog.current_setting('melarc.principal_type', true), '');
  previous_capability text := coalesce(pg_catalog.current_setting('melarc.task_capability', true), '');
  run public.delivery_run%ROWTYPE;
  token text;
BEGIN
  IF melarc.principal_type() IS DISTINCT FROM 'STAFF'
     OR pg_catalog.split_part(coalesce(pg_catalog.current_setting('melarc.authorization_key', true), ''), '.', 1) <> 'dispatch' THEN
    RAISE EXCEPTION 'the facts of a run are read by staff under a key of dispatch' USING ERRCODE = '42501';
  END IF;
  SELECT r.* INTO run FROM public.delivery_run AS r
   WHERE r.id = p_run AND r.state = 'DRAFT' AND (melarc.hub_scope_mode() = 'ALL' OR r.responsible_hub_id = ANY (melarc.authorized_hub_ids()));
  IF NOT FOUND THEN
    RETURN NULL;
  END IF;
  PERFORM pg_catalog.set_config('melarc.principal_type', 'SYSTEM', true);
  PERFORM pg_catalog.set_config('melarc.task_capability', 'delivery_plan', true);
  token := melarc.load_review_token(p_run, run.service_date, run.assigned_rider_id);
  PERFORM pg_catalog.set_config('melarc.principal_type', previous_type, true);
  PERFORM pg_catalog.set_config('melarc.task_capability', previous_capability, true);
  RETURN token;
END
$$;
--> statement-breakpoint
ALTER FUNCTION melarc.delivery_run_review(uuid) OWNER TO melarc_owner;
--> statement-breakpoint
REVOKE ALL ON FUNCTION melarc.delivery_run_review(uuid) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION melarc.delivery_run_review(uuid) TO melarc_api_runtime;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION melarc.load_violations(p_run uuid, p_kept jsonb)
RETURNS TABLE (stop_id uuid, order_id uuid, code text, rule text, carry_paths text[], kept_index integer)
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  run public.delivery_run%ROWTYPE;
  ended boolean;
  failures text[];
BEGIN
  SELECT r.* INTO run FROM public.delivery_run AS r WHERE r.id = p_run;
  IF NOT FOUND THEN
    RETURN;
  END IF;
  IF run.released_for_confirmation_at IS NULL THEN
    RETURN QUERY SELECT NULL::uuid, NULL::uuid, 'STATE_CONFLICT'::text, 'not_released'::text, ARRAY[]::text[], NULL::integer;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.delivery_stop AS s WHERE s.delivery_run_id = p_run AND s.state = 'PENDING' AND s.released_at IS NULL) THEN
    RETURN QUERY SELECT NULL::uuid, NULL::uuid, 'MANIFEST_EMPTY'::text, 'empty'::text, ARRAY[]::text[], NULL::integer;
  END IF;
  -- The end of the day closes the approval; while the hub has not set it, the approval stays closed (D-02-38).
  ended := melarc.operating_day_ended(run.responsible_hub_id, run.service_date);
  IF ended IS NULL THEN
    RETURN QUERY SELECT NULL::uuid, NULL::uuid, 'SETTING_MISSING'::text, 'operating_day_end'::text, ARRAY[]::text[], NULL::integer;
  ELSIF ended THEN
    RETURN QUERY SELECT NULL::uuid, NULL::uuid, 'SERVICE_DATE_NOT_PERMITTED'::text, 'day_closed'::text, ARRAY[]::text[], NULL::integer;
  END IF;
  IF run.assigned_rider_id IS NULL THEN
    RETURN QUERY SELECT NULL::uuid, NULL::uuid, 'RIDER_UNAVAILABLE'::text, 'no_rider'::text, ARRAY[]::text[], NULL::integer;
  ELSE
    PERFORM pg_catalog.set_config('melarc.task_capability', 'rider_readiness', true);
    failures := melarc.rider_readiness_rows(run.assigned_rider_id, run.service_date);
    PERFORM pg_catalog.set_config('melarc.task_capability', 'delivery_plan', true);
    RETURN QUERY
      SELECT NULL::uuid, NULL::uuid,
             CASE WHEN failure IN ('rider_not_active', 'not_checked_in', 'no_device') THEN 'RIDER_UNAVAILABLE' ELSE 'NO_SERVICEABLE_MOTORCYCLE' END,
             failure, ARRAY[]::text[], NULL::integer
        FROM pg_catalog.unnest(failures) AS failure;
  END IF;
  RETURN QUERY
    WITH kept AS (
      SELECT (k.value ->> 'stop_id')::uuid AS stop_id, (k.ordinality - 1)::integer AS place
        FROM pg_catalog.jsonb_array_elements(coalesce(p_kept, '[]'::jsonb)) WITH ORDINALITY AS k(value, ordinality)
    ),
    facts AS (SELECT f.* FROM melarc.load_parcel_facts(p_run, run.service_date) AS f)
    SELECT f.stop_id, f.order_id, v.code, v.rule, CASE WHEN v.code = 'DISPATCH_NOT_CLEARED' AND NOT judged.blocked THEN f.paths ELSE ARRAY[]::text[] END, k.place
      FROM facts AS f
      LEFT JOIN kept AS k ON k.stop_id = f.stop_id
      CROSS JOIN LATERAL (
        SELECT f.confirmation_state IS NOT DISTINCT FROM 'CONFIRMED' AND f.rider_confirmed AND pg_catalog.cardinality(f.holds) = 0 AS cleared,
               -- A parcel that something other than its call keeps off the load is offered no carry (the audit's M4; R6 6.3).
               coalesce(f.commercial_state IS NOT DISTINCT FROM 'REVERSED' OR f.commercial_state IS NULL OR f.commercial_state NOT IN ('CREDIT_RESERVED', 'PREPAID', 'NO_VENDOR_CHARGE')
                 OR f.committed_date IS DISTINCT FROM run.service_date
                 OR f.fulfilment_state IS NULL OR f.fulfilment_state NOT IN ('AWAITING_RECIPIENT_CONFIRMATION', 'READY_FOR_DISPATCH')
                 OR f.vendor_held OR f.parcel_held OR f.payer_pending OR f.terms_pending OR f.intake_open
                 OR (f.held_through IS NOT NULL AND run.service_date <= f.held_through), true) AS blocked
      ) AS judged
      CROSS JOIN LATERAL (VALUES
        ('STATE_CONFLICT', 'reversed', f.commercial_state IS NOT DISTINCT FROM 'REVERSED'),
        ('ORDER_NOT_COMMERCIALLY_CLEARED', 'not_commercially_cleared',
           f.commercial_state IS DISTINCT FROM 'REVERSED'
             AND (f.commercial_state IS NULL OR f.commercial_state NOT IN ('CREDIT_RESERVED', 'PREPAID', 'NO_VENDOR_CHARGE'))),
        ('STATE_CONFLICT', 'date_mismatch', f.committed_date IS DISTINCT FROM run.service_date),
        ('OUTBOUND_CHARGE_UNPAID', 'outbound_unpaid', f.lane IS DISTINCT FROM 'DOORSTEP'),
        ('STATE_CONFLICT', 'not_awaiting_dispatch',
           f.fulfilment_state IS NULL OR f.fulfilment_state NOT IN ('AWAITING_RECIPIENT_CONFIRMATION', 'READY_FOR_DISPATCH')),
        ('STATE_CONFLICT', 'vendor_held', f.vendor_held),
        ('STATE_CONFLICT', 'parcel_held', f.parcel_held),
        ('STATE_CONFLICT', 'held_to_next_day', f.held_through IS NOT NULL AND run.service_date <= f.held_through),
        ('STATE_CONFLICT', 'payer_change_pending', f.payer_pending),
        ('STATE_CONFLICT', 'terms_change_pending', f.terms_pending),
        ('STATE_CONFLICT', 'intake_open', f.intake_open),
        ('DISPATCH_NOT_CLEARED',
           CASE WHEN pg_catalog.cardinality(f.holds) > 0 OR f.confirmation_state IN ('DETAILS_CORRECTION_REQUIRED', 'REFUSED') THEN 'held_for_ops'
                WHEN f.confirmation_state = 'CONFIRMED' THEN 'rider_call_owed'
                WHEN f.confirmation_state = 'ATTEMPTED_NO_ANSWER' THEN 'unreached'
                ELSE 'not_called' END,
           f.lane IS NOT DISTINCT FROM 'DOORSTEP' AND NOT judged.cleared AND k.stop_id IS NULL),
        ('VALIDATION_FAILED', 'kept_not_eligible',
           k.stop_id IS NOT NULL AND (f.lane IS DISTINCT FROM 'DOORSTEP' OR judged.cleared OR pg_catalog.cardinality(f.paths) = 0))
      ) AS v(code, rule, applies)
     WHERE v.applies
     ORDER BY f.place, v.rule;
  RETURN QUERY
    SELECT (k.value ->> 'stop_id')::uuid, NULL::uuid, 'VALIDATION_FAILED'::text, 'kept_unknown_stop'::text, ARRAY[]::text[], (k.ordinality - 1)::integer
      FROM pg_catalog.jsonb_array_elements(coalesce(p_kept, '[]'::jsonb)) WITH ORDINALITY AS k(value, ordinality)
     WHERE NOT EXISTS (SELECT 1 FROM public.delivery_stop AS s
                        WHERE s.id = (k.value ->> 'stop_id')::uuid AND s.delivery_run_id = p_run AND s.state = 'PENDING' AND s.released_at IS NULL);
END
$$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION melarc.delivery_run_blockers(p_run uuid)
RETURNS TABLE (stop_id uuid, order_id uuid, code text, rule text, carry_paths text[])
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  previous_type text := coalesce(pg_catalog.current_setting('melarc.principal_type', true), '');
  previous_capability text := coalesce(pg_catalog.current_setting('melarc.task_capability', true), '');
BEGIN
  IF melarc.principal_type() IS DISTINCT FROM 'STAFF'
     OR pg_catalog.split_part(coalesce(pg_catalog.current_setting('melarc.authorization_key', true), ''), '.', 1) <> 'dispatch' THEN
    RAISE EXCEPTION 'the blockers of a run are read by staff under a key of dispatch' USING ERRCODE = '42501';
  END IF;
  -- As the caller: a draft of a hub of the grant.
  IF NOT EXISTS (SELECT 1 FROM public.delivery_run AS r
                  WHERE r.id = p_run AND r.state = 'DRAFT' AND (melarc.hub_scope_mode() = 'ALL' OR r.responsible_hub_id = ANY (melarc.authorized_hub_ids()))) THEN
    RETURN;
  END IF;
  PERFORM pg_catalog.set_config('melarc.principal_type', 'SYSTEM', true);
  PERFORM pg_catalog.set_config('melarc.task_capability', 'delivery_plan', true);
  -- While an approval stands, the run is judged with the parcels it carried (the audit's M4): what the officer chose is not asked again.
  RETURN QUERY
    SELECT x.stop_id, x.order_id, x.code, x.rule, x.carry_paths
      FROM melarc.load_violations(p_run, (SELECT coalesce(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object('stop_id', p.stop_id, 'reason', p.kept_reason) ORDER BY p.order_id), '[]'::jsonb)
                                             FROM public.delivery_run_approval AS a
                                             JOIN public.delivery_run_approval_parcel AS p ON p.approval_id = a.id AND p.clearance = 'CARRIED'
                                            WHERE a.delivery_run_id = p_run AND a.state = 'APPROVED')) AS x;
  PERFORM pg_catalog.set_config('melarc.principal_type', previous_type, true);
  PERFORM pg_catalog.set_config('melarc.task_capability', previous_capability, true);
END
$$;
--> statement-breakpoint
DROP FUNCTION melarc.approve_delivery_run_load(uuid, jsonb, uuid, uuid, uuid);
--> statement-breakpoint
CREATE FUNCTION melarc.approve_delivery_run_load(p_run uuid, p_kept jsonb, p_replaces uuid, p_approval uuid, p_attempt uuid, p_review text)
RETURNS TABLE (approved boolean, violations jsonb)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  previous_type text := coalesce(pg_catalog.current_setting('melarc.principal_type', true), '');
  previous_capability text := coalesce(pg_catalog.current_setting('melarc.task_capability', true), '');
  staff uuid := melarc.current_principal_id();
  run public.delivery_run%ROWTYPE;
  orders uuid[];
  live uuid;
  refused jsonb;
  judged jsonb;
BEGIN
  IF melarc.principal_type() IS DISTINCT FROM 'STAFF'
     OR coalesce(pg_catalog.current_setting('melarc.authorization_key', true), '') <> 'dispatch.run.dispatch' THEN
    RAISE EXCEPTION 'a load is approved by staff under the dispatch key' USING ERRCODE = '42501';
  END IF;
  SELECT r.* INTO run FROM public.delivery_run AS r
   WHERE r.id = p_run AND (melarc.hub_scope_mode() = 'ALL' OR r.responsible_hub_id = ANY (melarc.authorized_hub_ids()))
     FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'no such delivery run' USING ERRCODE = '23514', DETAIL = 'reason=NOT_FOUND', HINT = 'rule=no_run';
  END IF;
  IF run.state <> 'DRAFT' THEN
    RAISE EXCEPTION 'only a draft is approved' USING ERRCODE = '23514', DETAIL = 'reason=STATE_CONFLICT', HINT = 'rule=not_draft';
  END IF;
  PERFORM pg_catalog.set_config('melarc.principal_type', 'SYSTEM', true);
  PERFORM pg_catalog.set_config('melarc.task_capability', 'delivery_plan', true);
  SELECT pg_catalog.array_agg(s.order_id) INTO orders FROM public.delivery_stop AS s
   WHERE s.delivery_run_id = p_run AND s.state = 'PENDING' AND s.released_at IS NULL;
  PERFORM 1 FROM public."order" AS o WHERE o.id = ANY (coalesce(orders, ARRAY[]::uuid[])) ORDER BY o.id FOR NO KEY UPDATE;
  IF run.assigned_rider_id IS NOT NULL THEN
    PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('melarc.delivery_approval.rider:' || run.assigned_rider_id::text, 0));
  END IF;
  SELECT a.id INTO live FROM public.delivery_run_approval AS a WHERE a.delivery_run_id = p_run AND a.state = 'APPROVED';
  IF live IS DISTINCT FROM p_replaces THEN
    RAISE EXCEPTION 'the run''s approval is not the one the request replaces' USING ERRCODE = '23514', DETAIL = 'reason=STATE_CONFLICT', HINT = 'rule=approval_replaced';
  END IF;
  -- The facts the officer was shown are the facts the approval judges and records (the audit's H5): a change of any of them since, with the stops
  -- unchanged, makes the request obsolete. It is answered as a conflict and is no business refusal: nothing is recorded and nothing replaced.
  IF p_review IS DISTINCT FROM melarc.load_review_token(p_run, run.service_date, run.assigned_rider_id) THEN
    RAISE EXCEPTION 'the facts the approval was reviewed on have changed' USING ERRCODE = '23514', DETAIL = 'reason=STATE_CONFLICT', HINT = 'rule=facts_changed';
  END IF;
  SELECT coalesce(pg_catalog.jsonb_agg(pg_catalog.to_jsonb(x)), '[]'::jsonb) INTO refused FROM melarc.load_violations(p_run, p_kept) AS x;
  IF pg_catalog.jsonb_array_length(refused) > 0 THEN
    SELECT coalesce(pg_catalog.jsonb_agg(pg_catalog.to_jsonb(f) ORDER BY f.place), '[]'::jsonb) INTO judged
      FROM melarc.load_parcel_facts(p_run, run.service_date) AS f;
    INSERT INTO public.delivery_run_approval_attempt (id, delivery_run_id, responsible_hub_id, attempted_by, violations, facts)
    VALUES (p_attempt, p_run, run.responsible_hub_id, staff, refused, judged);
    PERFORM pg_catalog.set_config('melarc.principal_type', previous_type, true);
    PERFORM pg_catalog.set_config('melarc.task_capability', previous_capability, true);
    RETURN QUERY SELECT false, refused;
    RETURN;
  END IF;
  IF live IS NOT NULL THEN
    UPDATE public.delivery_run_approval
       SET state = 'SUPERSEDED', ended_at = pg_catalog.clock_timestamp(), ended_by = staff, ended_cause = 'REPLACED'
     WHERE id = live;
  END IF;
  INSERT INTO public.delivery_run_approval (id, delivery_run_id, responsible_hub_id, rider_id, service_date, approved_by, replaces_id)
  VALUES (p_approval, p_run, run.responsible_hub_id, run.assigned_rider_id, run.service_date, staff, live);
  INSERT INTO public.delivery_run_approval_parcel (approval_id, order_id, stop_id, responsible_hub_id, committed_date, contact_version_id,
                                                   commercial_state, recipient_minor, payer_allocation, confirmation_state, clearance,
                                                   kept_reason, kept_paths, evidence_attempt_ids)
  SELECT p_approval, f.order_id, f.stop_id, run.responsible_hub_id, f.committed_date, f.contact_version_id, f.commercial_state, f.recipient_minor,
         f.payer_allocation, f.confirmation_state, CASE WHEN k.stop_id IS NULL THEN 'RIDER_CONFIRMED' ELSE 'CARRIED' END, k.reason,
         CASE WHEN k.stop_id IS NULL THEN NULL ELSE f.paths END,
         CASE WHEN k.stop_id IS NULL THEN f.rider_confirm_ids ELSE f.qualifying_ids END
    FROM melarc.load_parcel_facts(p_run, run.service_date) AS f
    LEFT JOIN (SELECT (x.value ->> 'stop_id')::uuid AS stop_id, x.value ->> 'reason' AS reason
                 FROM pg_catalog.jsonb_array_elements(coalesce(p_kept, '[]'::jsonb)) AS x) AS k ON k.stop_id = f.stop_id;
  PERFORM pg_catalog.set_config('melarc.principal_type', previous_type, true);
  PERFORM pg_catalog.set_config('melarc.task_capability', previous_capability, true);
  RETURN QUERY SELECT true, '[]'::jsonb;
END
$$;
--> statement-breakpoint
ALTER FUNCTION melarc.approve_delivery_run_load(uuid, jsonb, uuid, uuid, uuid, text) OWNER TO melarc_owner;
--> statement-breakpoint
REVOKE ALL ON FUNCTION melarc.approve_delivery_run_load(uuid, jsonb, uuid, uuid, uuid, text) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION melarc.approve_delivery_run_load(uuid, jsonb, uuid, uuid, uuid, text) TO melarc_api_runtime;
--> statement-breakpoint
ALTER FUNCTION melarc.ready_pool(date, uuid) OWNER TO melarc_owner;
--> statement-breakpoint
REVOKE ALL ON FUNCTION melarc.ready_pool(date, uuid) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION melarc.ready_pool(date, uuid) TO melarc_api_runtime;
--> statement-breakpoint
ALTER FUNCTION melarc.release_delivery_run(uuid) OWNER TO melarc_owner;
--> statement-breakpoint
REVOKE ALL ON FUNCTION melarc.release_delivery_run(uuid) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION melarc.release_delivery_run(uuid) TO melarc_api_runtime;
--> statement-breakpoint
ALTER FUNCTION melarc.rider_draft_stops(uuid) OWNER TO melarc_owner;
--> statement-breakpoint
REVOKE ALL ON FUNCTION melarc.rider_draft_stops(uuid) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION melarc.rider_draft_stops(uuid) TO melarc_api_runtime;
--> statement-breakpoint
ALTER FUNCTION melarc.remove_delivery_stops(uuid, uuid[], jsonb, text) OWNER TO melarc_owner;
--> statement-breakpoint
REVOKE ALL ON FUNCTION melarc.remove_delivery_stops(uuid, uuid[], jsonb, text) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION melarc.remove_delivery_stops(uuid, uuid[], jsonb, text) TO melarc_api_runtime;
--> statement-breakpoint
ALTER FUNCTION melarc.record_recipient_call(uuid, text, text, text, text, jsonb, uuid, date, time, time, boolean, uuid) OWNER TO melarc_owner;
--> statement-breakpoint
REVOKE ALL ON FUNCTION melarc.record_recipient_call(uuid, text, text, text, text, jsonb, uuid, date, time, time, boolean, uuid) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION melarc.record_recipient_call(uuid, text, text, text, text, jsonb, uuid, date, time, time, boolean, uuid) TO melarc_api_runtime;
--> statement-breakpoint
ALTER FUNCTION melarc.set_delivery_stop_order(uuid, uuid[]) OWNER TO melarc_owner;
--> statement-breakpoint
REVOKE ALL ON FUNCTION melarc.set_delivery_stop_order(uuid, uuid[]) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION melarc.set_delivery_stop_order(uuid, uuid[]) TO melarc_api_runtime;
--> statement-breakpoint
ALTER FUNCTION melarc.delivery_run_blockers(uuid) OWNER TO melarc_owner;
--> statement-breakpoint
REVOKE ALL ON FUNCTION melarc.delivery_run_blockers(uuid) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION melarc.delivery_run_blockers(uuid) TO melarc_api_runtime;
--> statement-breakpoint
ALTER FUNCTION melarc.rider_holds_call(uuid) OWNER TO melarc_owner;
--> statement-breakpoint
REVOKE ALL ON FUNCTION melarc.rider_holds_call(uuid) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION melarc.rider_holds_call(uuid) TO melarc_api_runtime;
--> statement-breakpoint
ALTER FUNCTION melarc.recipient_confirmation_guard() OWNER TO melarc_owner;
--> statement-breakpoint
REVOKE ALL ON FUNCTION melarc.recipient_confirmation_guard() FROM PUBLIC;
