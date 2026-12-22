CREATE TABLE "recipient_call_claim" (
	"id" uuid PRIMARY KEY NOT NULL,
	"order_id" uuid NOT NULL,
	"responsible_hub_id" uuid NOT NULL,
	"claimed_by_actor_type" text NOT NULL,
	"claimed_by" uuid NOT NULL,
	"claimed_at" timestamp with time zone NOT NULL,
	"expires_at" timestamp with time zone NOT NULL,
	"takeover" boolean DEFAULT false NOT NULL,
	"ended_at" timestamp with time zone,
	"ended_reason" text,
	CONSTRAINT "recipient_call_claim_actor_type_closed" CHECK ("recipient_call_claim"."claimed_by_actor_type" IN ('RIDER', 'OPS')),
	CONSTRAINT "recipient_call_claim_lasts" CHECK ("recipient_call_claim"."expires_at" > "recipient_call_claim"."claimed_at"),
	CONSTRAINT "recipient_call_claim_end_facts" CHECK (("recipient_call_claim"."ended_at" IS NULL) = ("recipient_call_claim"."ended_reason" IS NULL)),
	CONSTRAINT "recipient_call_claim_end_reason_closed" CHECK ("recipient_call_claim"."ended_reason" IS NULL OR "recipient_call_claim"."ended_reason" IN ('CALLED', 'EXPIRED', 'TAKEN_OVER', 'RENEWED'))
);
--> statement-breakpoint
ALTER TABLE "recipient_contact_attempt" ADD COLUMN "delivery_run_id" uuid;--> statement-breakpoint
ALTER TABLE "recipient_contact_attempt" ADD COLUMN "takeover" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "recipient_contact_attempt" ADD COLUMN "conversation_id" uuid;--> statement-breakpoint
ALTER TABLE "recipient_contact_attempt" ADD COLUMN "requested_date" date;--> statement-breakpoint
ALTER TABLE "recipient_contact_attempt" ADD COLUMN "requested_window_start" time;--> statement-breakpoint
ALTER TABLE "recipient_contact_attempt" ADD COLUMN "requested_window_end" time;--> statement-breakpoint
ALTER TABLE "recipient_contact_attempt" ADD COLUMN "window_strict" boolean;--> statement-breakpoint
ALTER TABLE "recipient_contact_attempt" ADD COLUMN "restoration" text;--> statement-breakpoint
ALTER TABLE "recipient_call_claim" ADD CONSTRAINT "recipient_call_claim_order_fkey" FOREIGN KEY ("order_id","responsible_hub_id") REFERENCES "public"."order"("id","responsible_hub_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "recipient_call_claim_live_key" ON "recipient_call_claim" USING btree ("order_id") WHERE "recipient_call_claim"."ended_at" IS NULL;--> statement-breakpoint
CREATE INDEX "recipient_call_claim_order_idx" ON "recipient_call_claim" USING btree ("order_id","claimed_at");--> statement-breakpoint
ALTER TABLE "recipient_contact_attempt" ADD CONSTRAINT "recipient_contact_attempt_run_fkey" FOREIGN KEY ("delivery_run_id","responsible_hub_id") REFERENCES "public"."delivery_run"("id","responsible_hub_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "recipient_contact_attempt_conversation_idx" ON "recipient_contact_attempt" USING btree ("conversation_id","performed_at") WHERE "recipient_contact_attempt"."conversation_id" IS NOT NULL;--> statement-breakpoint
ALTER TABLE "recipient_contact_attempt" ADD CONSTRAINT "recipient_contact_attempt_requested_facts" CHECK ("recipient_contact_attempt"."pre_dispatch_outcome" IS NOT DISTINCT FROM 'reschedule' OR ("recipient_contact_attempt"."requested_date" IS NULL AND "recipient_contact_attempt"."requested_window_start" IS NULL AND "recipient_contact_attempt"."requested_window_end" IS NULL AND "recipient_contact_attempt"."window_strict" IS NULL));--> statement-breakpoint
ALTER TABLE "recipient_contact_attempt" ADD CONSTRAINT "recipient_contact_attempt_window_whole" CHECK (("recipient_contact_attempt"."requested_window_start" IS NULL) = ("recipient_contact_attempt"."requested_window_end" IS NULL) AND ("recipient_contact_attempt"."requested_window_start" IS NULL) = ("recipient_contact_attempt"."window_strict" IS NULL) AND "recipient_contact_attempt"."requested_window_start" < "recipient_contact_attempt"."requested_window_end");--> statement-breakpoint
ALTER TABLE "recipient_contact_attempt" ADD CONSTRAINT "recipient_contact_attempt_restoration_closed" CHECK ("recipient_contact_attempt"."restoration" IS NULL OR "recipient_contact_attempt"."restoration" IN ('RESTORED', 'RUN_NOT_OPEN', 'RUN_FULL', 'CLAIMED', 'HELD', 'NOT_ELIGIBLE'));
--> statement-breakpoint
-- SLICE-002, task B6 (the Product Owner's Batch 3 instruction of 14 December 2026; R1 §§1.1, 1.2, R3 §§3.1 to 3.4, 3.7, R6.2; openapi.yaml
-- `recordConfirmationAttempt`, `claimRecipientCall` and the two confirmation reads; features/dispatch/recipient-confirmation.md). The rider's
-- delivery-day call, the facts a parcel not reached is judged on, who is calling, one conversation over a visit, and the callback that returns a
-- parcel taken off for failed contact. The state moves of the delivery-day call are rows proposed for the Product Owner's signature (D-02-26).
--> statement-breakpoint
ALTER TABLE "recipient_call_claim" OWNER TO melarc_owner;
--> statement-breakpoint
ALTER TABLE "recipient_call_claim" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "recipient_call_claim" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
GRANT SELECT ON "recipient_call_claim" TO melarc_api_runtime;
--> statement-breakpoint
-- Read as the confirmation is read; written by the database's own function alone, as the system under the call's capability.
CREATE POLICY "recipient_call_claim_read" ON "recipient_call_claim" FOR SELECT USING (
  CASE melarc.principal_type()
    WHEN 'STAFF' THEN split_part(coalesce(current_setting('melarc.authorization_key', true), ''), '.', 1) IN ('dispatch') AND (melarc.hub_scope_mode() = 'ALL' OR "recipient_call_claim"."responsible_hub_id" = ANY (melarc.authorized_hub_ids()))
    WHEN 'RIDER' THEN split_part(coalesce(current_setting('melarc.authorization_key', true), ''), '.', 1) IN ('dispatch') AND melarc.rider_holds_call("recipient_call_claim"."order_id")
    WHEN 'SYSTEM' THEN melarc.task_capability() = 'recipient_call' AND current_user = 'melarc_owner'
    ELSE false
  END
);
--> statement-breakpoint
CREATE POLICY "recipient_call_claim_insert" ON "recipient_call_claim" FOR INSERT WITH CHECK (
  CASE melarc.principal_type()
    WHEN 'SYSTEM' THEN melarc.task_capability() = 'recipient_call' AND current_user = 'melarc_owner'
    ELSE false
  END
);
--> statement-breakpoint
CREATE POLICY "recipient_call_claim_update" ON "recipient_call_claim" FOR UPDATE USING (
  CASE melarc.principal_type()
    WHEN 'SYSTEM' THEN melarc.task_capability() = 'recipient_call' AND current_user = 'melarc_owner'
    ELSE false
  END
);
--> statement-breakpoint
-- A claim keeps what it was: only its end and its new expiry move.
CREATE FUNCTION melarc.recipient_call_claim_kept() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp AS $$
BEGIN
  IF TG_OP = 'DELETE'
     OR (pg_catalog.to_jsonb(NEW) - 'ended_at' - 'ended_reason' - 'expires_at') IS DISTINCT FROM (pg_catalog.to_jsonb(OLD) - 'ended_at' - 'ended_reason' - 'expires_at')
     OR OLD.ended_at IS NOT NULL THEN
    RAISE EXCEPTION 'a claim of a call is never changed but by its end or its renewal, and never removed' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
ALTER FUNCTION melarc.recipient_call_claim_kept() OWNER TO melarc_owner;
--> statement-breakpoint
REVOKE ALL ON FUNCTION melarc.recipient_call_claim_kept() FROM PUBLIC;
--> statement-breakpoint
CREATE TRIGGER "recipient_call_claim_kept" BEFORE UPDATE OR DELETE ON "recipient_call_claim"
  FOR EACH ROW EXECUTE FUNCTION melarc.recipient_call_claim_kept();
--> statement-breakpoint
-- THE FACTS A PARCEL NOT REACHED IS JUDGED ON (R1 §1.2; features/dispatch/recipient-confirmation.md §5.1), for one service date, from the calls about
-- the current version of each order's facts alone, superseded calls counting for nothing. It reads as whoever calls it. A path is met by facts and
-- chosen by nobody here; a hold overrides every path; a call Melarc could not make counts against no one. With the numbers unset, no path is derived.
CREATE FUNCTION melarc.carry_facts_rows(p_orders uuid[], p_date date, p_attempts integer, p_gap_minutes integer)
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
  seen AS (
    SELECT call.order_id,
           pg_catalog.max(call.performed_at) FILTER (WHERE call.outcome = 'confirmed') AS confirmed_at,
           pg_catalog.bool_or(call.outcome <> 'unreachable') AS reached,
           pg_catalog.bool_or(call.actor = 'RIDER' AND call.outcome = 'confirmed' AND call.on_day) AS rider_confirmed,
           pg_catalog.bool_or(call.actor = 'OPS' AND call.outcome = 'confirmed') AS ops_confirmed,
           pg_catalog.array_agg(call.id ORDER BY call.performed_at, call.id)
             FILTER (WHERE call.on_day AND call.outcome = 'unreachable' AND call.reason IN ('NO_ANSWER', 'NOT_REACHABLE', 'WENT_TO_VOICEMAIL')) AS missed,
           pg_catalog.max(call.performed_at) FILTER (WHERE call.on_day AND call.outcome = 'unreachable' AND call.reason IN ('NO_ANSWER', 'NOT_REACHABLE', 'WENT_TO_VOICEMAIL'))
             - pg_catalog.min(call.performed_at) FILTER (WHERE call.on_day AND call.outcome = 'unreachable' AND call.reason IN ('NO_ANSWER', 'NOT_REACHABLE', 'WENT_TO_VOICEMAIL')) AS spread,
           pg_catalog.array_agg(call.id ORDER BY call.performed_at, call.id)
             FILTER (WHERE call.on_day AND call.actor = 'RIDER' AND call.outcome = 'unreachable' AND call.reason IN ('NO_ANSWER', 'NOT_REACHABLE', 'WENT_TO_VOICEMAIL')) AS rider_missed,
           pg_catalog.array_agg(call.id ORDER BY call.performed_at, call.id) FILTER (WHERE call.actor = 'OPS' AND call.outcome = 'confirmed') AS ops_reached,
           pg_catalog.array_agg(call.id ORDER BY call.performed_at, call.id) FILTER (WHERE call.on_day AND call.reason = 'THIRD_PARTY_ANSWERED') AS third_party
      FROM call
     GROUP BY call.order_id
  ),
  held AS (
    SELECT call.order_id, pg_catalog.array_agg(DISTINCT coalesce(call.reason, pg_catalog.upper(call.outcome))) AS holds
      FROM call
      LEFT JOIN seen ON seen.order_id = call.order_id
     WHERE (seen.confirmed_at IS NULL OR call.performed_at > seen.confirmed_at)
       AND (call.outcome IN ('reschedule', 'address_correction')
            OR call.reason IN ('NUMBER_INCORRECT', 'RECIPIENT_DECLINED', 'FEE_DISPUTED', 'ORDER_DENIED')
            OR (call.reason = 'PHONE_SWITCHED_OFF' AND call.on_day))
     GROUP BY call.order_id
  ),
  judged AS (
    SELECT o.id AS order_id,
           coalesce(seen.rider_confirmed, false) AS rider_confirmed,
           coalesce(seen.ops_confirmed, false) AS ops_confirmed,
           coalesce(held.holds, ARRAY[]::text[]) AS holds,
           coalesce(seen.reached, false) = false
             AND p_attempts IS NOT NULL AND p_gap_minutes IS NOT NULL
             AND pg_catalog.cardinality(coalesce(seen.missed, ARRAY[]::uuid[])) >= p_attempts
             AND seen.spread >= pg_catalog.make_interval(mins => p_gap_minutes)
             AND pg_catalog.cardinality(coalesce(seen.rider_missed, ARRAY[]::uuid[])) >= 1 AS nobody_reached,
           coalesce(seen.ops_confirmed, false) AND pg_catalog.cardinality(coalesce(seen.rider_missed, ARRAY[]::uuid[])) >= 1 AS reached_by_ops,
           pg_catalog.cardinality(coalesce(seen.third_party, ARRAY[]::uuid[])) >= 1 AS answered_by_another,
           seen.missed, seen.rider_missed, seen.ops_reached, seen.third_party
      FROM pg_catalog.unnest(p_orders) AS o(id)
      LEFT JOIN seen ON seen.order_id = o.id
      LEFT JOIN held ON held.order_id = o.id
  )
  SELECT j.order_id,
         CASE WHEN j.rider_confirmed OR pg_catalog.cardinality(j.holds) > 0 THEN ARRAY[]::text[]
              ELSE pg_catalog.array_remove(ARRAY[CASE WHEN j.nobody_reached THEN 'NOBODY_REACHED' END,
                                                 CASE WHEN j.reached_by_ops THEN 'REACHED_BY_OPS' END,
                                                 CASE WHEN j.answered_by_another THEN 'THIRD_PARTY_ANSWERED' END], NULL) END,
         CASE WHEN j.rider_confirmed OR pg_catalog.cardinality(j.holds) > 0 THEN ARRAY[]::uuid[]
              ELSE ARRAY(SELECT DISTINCT x.id FROM pg_catalog.unnest(
                     coalesce(CASE WHEN j.nobody_reached THEN j.missed END, ARRAY[]::uuid[])
                     || coalesce(CASE WHEN j.reached_by_ops THEN j.rider_missed || j.ops_reached END, ARRAY[]::uuid[])
                     || coalesce(CASE WHEN j.answered_by_another THEN j.third_party END, ARRAY[]::uuid[])) AS x(id) ORDER BY x.id) END,
         j.holds,
         j.rider_confirmed,
         j.ops_confirmed
    FROM judged AS j
$$;
--> statement-breakpoint
ALTER FUNCTION melarc.carry_facts_rows(uuid[], date, integer, integer) OWNER TO melarc_owner;
--> statement-breakpoint
REVOKE ALL ON FUNCTION melarc.carry_facts_rows(uuid[], date, integer, integer) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION melarc.carry_facts_rows(uuid[], date, integer, integer) TO melarc_owner;
--> statement-breakpoint
-- A business number of the company's settings as a whole positive number, or NULL while it is unset or unusable.
CREATE FUNCTION melarc.company_count(p_key text) RETURNS integer
LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  kept jsonb;
BEGIN
  SELECT s.value INTO kept FROM public.setting AS s WHERE s.key = p_key AND s.scope = 'COMPANY';
  IF kept IS NULL OR pg_catalog.jsonb_typeof(kept) <> 'number' OR (kept #>> '{}') !~ '^[0-9]{1,4}$' OR (kept #>> '{}')::integer < 1 THEN
    RETURN NULL;
  END IF;
  RETURN (kept #>> '{}')::integer;
END
$$;
--> statement-breakpoint
ALTER FUNCTION melarc.company_count(text) OWNER TO melarc_owner;
--> statement-breakpoint
REVOKE ALL ON FUNCTION melarc.company_count(text) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION melarc.company_count(text) TO melarc_owner;
--> statement-breakpoint
-- The same facts for the orders whose confirmation the caller reads (staff by hub under a key of dispatch, the rider who holds the call), with the
-- company's two numbers: the reads of a call and the load's approval ask it.
CREATE FUNCTION melarc.carry_facts(p_orders uuid[], p_date date)
RETURNS TABLE (
  order_id uuid,
  paths text[],
  qualifying_attempt_ids uuid[],
  holds text[],
  rider_confirmed boolean,
  ops_confirmed boolean
)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  previous_type text := coalesce(pg_catalog.current_setting('melarc.principal_type', true), '');
  previous_capability text := coalesce(pg_catalog.current_setting('melarc.task_capability', true), '');
  visible uuid[];
  attempts integer;
  gap integer;
BEGIN
  IF melarc.principal_type() IS DISTINCT FROM 'STAFF' AND melarc.principal_type() IS DISTINCT FROM 'RIDER' THEN
    RAISE EXCEPTION 'the facts of a call are read by staff or by the rider who holds it' USING ERRCODE = '42501';
  END IF;
  SELECT pg_catalog.array_agg(c.order_id) INTO visible FROM public.recipient_confirmation AS c WHERE c.order_id = ANY (coalesce(p_orders, ARRAY[]::uuid[]));
  IF visible IS NULL THEN
    RETURN;
  END IF;
  PERFORM pg_catalog.set_config('melarc.principal_type', 'SYSTEM', true);
  PERFORM pg_catalog.set_config('melarc.task_capability', 'configuration', true);
  attempts := melarc.company_count('delivery_carry_attempts_required');
  gap := melarc.company_count('delivery_carry_attempt_gap_minutes');
  PERFORM pg_catalog.set_config('melarc.principal_type', previous_type, true);
  PERFORM pg_catalog.set_config('melarc.task_capability', previous_capability, true);
  RETURN QUERY SELECT * FROM melarc.carry_facts_rows(visible, p_date, attempts, gap);
END
$$;
--> statement-breakpoint
ALTER FUNCTION melarc.carry_facts(uuid[], date) OWNER TO melarc_owner;
--> statement-breakpoint
REVOKE ALL ON FUNCTION melarc.carry_facts(uuid[], date) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION melarc.carry_facts(uuid[], date) TO melarc_api_runtime;
--> statement-breakpoint
-- WHETHER ANY STOP HOLDS THE PARCEL. A rider reads only its own runs' stops, so this is read as the system (under the call's capability, whose
-- policy names the owner): a parcel another rider's run took is held all the same.
CREATE FUNCTION melarc.order_on_a_stop(p_order uuid) RETURNS boolean
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  previous_type text := coalesce(pg_catalog.current_setting('melarc.principal_type', true), '');
  previous_capability text := coalesce(pg_catalog.current_setting('melarc.task_capability', true), '');
  held boolean;
BEGIN
  PERFORM pg_catalog.set_config('melarc.principal_type', 'SYSTEM', true);
  PERFORM pg_catalog.set_config('melarc.task_capability', 'recipient_call', true);
  held := EXISTS (SELECT 1 FROM public.delivery_stop AS s WHERE s.order_id = p_order AND s.released_at IS NULL);
  PERFORM pg_catalog.set_config('melarc.principal_type', previous_type, true);
  PERFORM pg_catalog.set_config('melarc.task_capability', previous_capability, true);
  RETURN held;
END
$$;
--> statement-breakpoint
ALTER FUNCTION melarc.order_on_a_stop(uuid) OWNER TO melarc_owner;
--> statement-breakpoint
REVOKE ALL ON FUNCTION melarc.order_on_a_stop(uuid) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION melarc.order_on_a_stop(uuid) TO melarc_owner;
--> statement-breakpoint
-- THE CALLBACK AFTER A REMOVAL (R1 §1.2): the rider who was assigned when a parcel was taken off a draft for failed contact keeps its call, that one
-- alone, while still assigned to that released draft on its day and while no stop holds the parcel.
CREATE FUNCTION melarc.rider_may_call_back(p_order uuid) RETURNS boolean
LANGUAGE sql STABLE SET search_path = pg_catalog, pg_temp AS $$
  SELECT EXISTS (
    SELECT 1
      FROM public.delivery_stop AS s
      JOIN public.delivery_run AS r ON r.id = s.delivery_run_id AND r.responsible_hub_id = s.responsible_hub_id
     WHERE s.order_id = p_order AND s.released_at IS NOT NULL AND s.state = 'SKIPPED'
       AND coalesce((s.skip_snapshot ->> 'failed_contact')::boolean, false)
       AND (s.skip_snapshot ->> 'rider_id')::uuid = melarc.current_rider_id()
       AND r.assigned_rider_id = melarc.current_rider_id() AND r.state = 'DRAFT' AND r.released_for_confirmation_at IS NOT NULL
       AND r.service_date = (pg_catalog.transaction_timestamp() AT TIME ZONE 'Africa/Accra')::date)
    AND NOT melarc.order_on_a_stop(p_order)
$$;
--> statement-breakpoint
ALTER FUNCTION melarc.rider_may_call_back(uuid) OWNER TO melarc_owner;
--> statement-breakpoint
REVOKE ALL ON FUNCTION melarc.rider_may_call_back(uuid) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION melarc.rider_may_call_back(uuid) TO melarc_owner;
--> statement-breakpoint
-- A rider holds the call of an order (restated from 0203): as before, and the callback of a parcel taken off its run for failed contact.
CREATE OR REPLACE FUNCTION melarc.rider_holds_call(p_order uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
  SELECT melarc.principal_type() IS NOT DISTINCT FROM 'RIDER' AND (EXISTS (
    SELECT 1
      FROM public.delivery_stop AS s
      JOIN public.delivery_run AS r ON r.id = s.delivery_run_id AND r.responsible_hub_id = s.responsible_hub_id
     WHERE s.order_id = p_order AND s.released_at IS NULL
       AND r.assigned_rider_id = melarc.current_rider_id()
       AND (r.state IN ('DISPATCHED', 'IN_PROGRESS') OR (r.state = 'DRAFT' AND r.released_for_confirmation_at IS NOT NULL)))
    OR melarc.rider_may_call_back(p_order))
$$;
--> statement-breakpoint
ALTER FUNCTION melarc.rider_holds_call(uuid) OWNER TO melarc_owner;
--> statement-breakpoint
REVOKE ALL ON FUNCTION melarc.rider_holds_call(uuid) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION melarc.rider_holds_call(uuid) TO melarc_api_runtime;
--> statement-breakpoint
-- THE ORDERS OF ONE VISIT (C1's derivation, in the database): the open calls of one hub for the same recipient name and number at the same place. A
-- shared number alone is never a visit. The caller sets the capability that reads them.
CREATE FUNCTION melarc.visit_of(p_order uuid) RETURNS uuid[]
LANGUAGE sql STABLE SET search_path = pg_catalog, pg_temp AS $$
  WITH subject AS (
    SELECT o.id, o.responsible_hub_id, pg_catalog.lower(o.recipient ->> 'name') AS name, o.recipient ->> 'phone' AS phone,
           pg_catalog.lower(t.place -> 'destination_zone_snapshot' ->> 'zone_name') AS zone,
           pg_catalog.lower(t.place -> 'location' ->> 'address') AS address, pg_catalog.lower(coalesce(t.place -> 'location' ->> 'landmark', '')) AS landmark
      FROM public."order" AS o
      CROSS JOIN LATERAL (SELECT melarc.order_terms_in_force(o.id) AS place) AS t
     WHERE o.id = p_order
  )
  SELECT coalesce(pg_catalog.array_agg(o.id ORDER BY o.id), ARRAY[]::uuid[])
    FROM subject AS s
    JOIN public."order" AS o ON o.responsible_hub_id = s.responsible_hub_id AND pg_catalog.lower(o.recipient ->> 'name') = s.name AND o.recipient ->> 'phone' = s.phone
    JOIN public.recipient_confirmation AS c ON c.order_id = o.id AND c.state IN ('AWAITING_ATTEMPT', 'ATTEMPTED_NO_ANSWER', 'CONFIRMED')
    CROSS JOIN LATERAL (SELECT melarc.order_terms_in_force(o.id) AS place) AS t
   WHERE o.fulfilment_state IN ('AWAITING_RECIPIENT_CONFIRMATION', 'READY_FOR_DISPATCH')
     AND pg_catalog.lower(t.place -> 'destination_zone_snapshot' ->> 'zone_name') IS NOT DISTINCT FROM s.zone
     AND pg_catalog.lower(t.place -> 'location' ->> 'address') IS NOT DISTINCT FROM s.address
     AND pg_catalog.lower(coalesce(t.place -> 'location' ->> 'landmark', '')) = s.landmark
$$;
--> statement-breakpoint
ALTER FUNCTION melarc.visit_of(uuid) OWNER TO melarc_owner;
--> statement-breakpoint
REVOKE ALL ON FUNCTION melarc.visit_of(uuid) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION melarc.visit_of(uuid) TO melarc_owner;
--> statement-breakpoint
-- WHO IS CALLING (`claimRecipientCall`): a short marker on every order of the visit the caller holds, so that two people do not ring one recipient.
-- Another's live claim refuses a claim unless an officer takes it over; the marker blocks no call, and confirms nothing.
CREATE FUNCTION melarc.claim_recipient_call(p_order uuid, p_takeover boolean, p_ttl_seconds integer)
RETURNS TABLE (order_ids uuid[], actor_type text, claimed_at timestamptz, expires_at timestamptz, takeover boolean, taken_from_type text, taken_from uuid)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  previous_type text := coalesce(pg_catalog.current_setting('melarc.principal_type', true), '');
  previous_capability text := coalesce(pg_catalog.current_setting('melarc.task_capability', true), '');
  caller text := melarc.principal_type();
  actor text;
  actor_id uuid;
  visit uuid[];
  held uuid[];
  instant timestamptz := pg_catalog.clock_timestamp();
  ends timestamptz;
  other record;
  from_type text;
  from_id uuid;
  marked boolean := coalesce(p_takeover, false);
BEGIN
  IF coalesce(pg_catalog.current_setting('melarc.authorization_key', true), '') <> 'dispatch.recipient_confirmation.work'
     OR caller IS NULL OR caller NOT IN ('STAFF', 'RIDER') THEN
    RAISE EXCEPTION 'a call is claimed by staff or by the rider who holds it, under the key of the call' USING ERRCODE = '42501';
  END IF;
  actor := CASE WHEN caller = 'STAFF' THEN 'OPS' ELSE 'RIDER' END;
  actor_id := CASE WHEN caller = 'STAFF' THEN melarc.current_principal_id() ELSE melarc.current_rider_id() END;
  IF marked AND caller <> 'STAFF' THEN
    RAISE EXCEPTION 'a call is taken over by an officer' USING ERRCODE = '23514', DETAIL = 'reason=VALIDATION_FAILED', HINT = 'rule=takeover_by_ops_only';
  END IF;
  IF p_ttl_seconds IS NULL OR p_ttl_seconds NOT BETWEEN 60 AND 3600 THEN
    RAISE EXCEPTION 'a claim lasts between one and sixty minutes' USING ERRCODE = '23514', DETAIL = 'reason=VALIDATION_FAILED', HINT = 'rule=duration';
  END IF;
  ends := instant + pg_catalog.make_interval(secs => p_ttl_seconds);
  IF NOT EXISTS (SELECT 1 FROM public.recipient_confirmation AS c WHERE c.order_id = p_order) THEN
    RAISE EXCEPTION 'the caller has no call to make for this order' USING ERRCODE = '23514', DETAIL = 'reason=NOT_FOUND', HINT = 'rule=no_call';
  END IF;
  PERFORM pg_catalog.set_config('melarc.principal_type', 'SYSTEM', true);
  PERFORM pg_catalog.set_config('melarc.task_capability', 'recipient_call', true);
  visit := melarc.visit_of(p_order);
  PERFORM pg_catalog.set_config('melarc.principal_type', previous_type, true);
  PERFORM pg_catalog.set_config('melarc.task_capability', previous_capability, true);
  -- As the caller: the orders of the visit it has the call of (the asked one always).
  SELECT pg_catalog.array_agg(c.order_id ORDER BY c.order_id) INTO held FROM public.recipient_confirmation AS c
   WHERE c.order_id = ANY (visit || p_order);
  PERFORM pg_catalog.set_config('melarc.principal_type', 'SYSTEM', true);
  PERFORM pg_catalog.set_config('melarc.task_capability', 'recipient_call', true);
  -- The orders locked in identifier order, as every writer of their calls takes them first.
  PERFORM 1 FROM public."order" AS o WHERE o.id = ANY (held) ORDER BY o.id FOR NO KEY UPDATE;
  FOR other IN
    SELECT k.* FROM public.recipient_call_claim AS k WHERE k.order_id = ANY (held) AND k.ended_at IS NULL ORDER BY k.order_id
  LOOP
    IF other.expires_at <= instant THEN
      UPDATE public.recipient_call_claim SET ended_at = instant, ended_reason = 'EXPIRED' WHERE id = other.id;
    ELSIF other.claimed_by <> actor_id OR other.claimed_by_actor_type <> actor THEN
      IF NOT marked THEN
        RAISE EXCEPTION 'someone is calling this recipient' USING ERRCODE = '23514', DETAIL = 'reason=STATE_CONFLICT', HINT = 'rule=claimed';
      END IF;
      from_type := other.claimed_by_actor_type;
      from_id := other.claimed_by;
      UPDATE public.recipient_call_claim SET ended_at = instant, ended_reason = 'TAKEN_OVER' WHERE id = other.id;
    ELSE
      marked := marked OR other.takeover;
      IF other.takeover = marked THEN
        UPDATE public.recipient_call_claim SET expires_at = ends WHERE id = other.id;
      ELSE
        UPDATE public.recipient_call_claim SET ended_at = instant, ended_reason = 'RENEWED' WHERE id = other.id;
      END IF;
    END IF;
  END LOOP;
  INSERT INTO public.recipient_call_claim (id, order_id, responsible_hub_id, claimed_by_actor_type, claimed_by, claimed_at, expires_at, takeover)
  SELECT pg_catalog.gen_random_uuid(), o.id, o.responsible_hub_id, actor, actor_id, instant, ends, marked
    FROM public."order" AS o
   WHERE o.id = ANY (held) AND NOT EXISTS (SELECT 1 FROM public.recipient_call_claim AS k WHERE k.order_id = o.id AND k.ended_at IS NULL);
  PERFORM pg_catalog.set_config('melarc.principal_type', previous_type, true);
  PERFORM pg_catalog.set_config('melarc.task_capability', previous_capability, true);
  RETURN QUERY SELECT held, actor, instant, ends, marked, from_type, from_id;
END
$$;
--> statement-breakpoint
ALTER FUNCTION melarc.claim_recipient_call(uuid, boolean, integer) OWNER TO melarc_owner;
--> statement-breakpoint
REVOKE ALL ON FUNCTION melarc.claim_recipient_call(uuid, boolean, integer) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION melarc.claim_recipient_call(uuid, boolean, integer) TO melarc_api_runtime;
--> statement-breakpoint
-- What the call reads and writes beyond the order, as the system under `recipient_call` and as the owner: the run it locks and the stops it restores a
-- parcel among (the callback), and the calls the order guard judges a return by.
CREATE POLICY "delivery_run_recipient_call_read" ON "delivery_run" FOR SELECT USING (
  CASE melarc.principal_type()
    WHEN 'SYSTEM' THEN melarc.task_capability() = 'recipient_call' AND current_user = 'melarc_owner'
    ELSE false
  END
);
--> statement-breakpoint
-- The lock of the run a callback restores into (FOR UPDATE asks the update policy): it admits the lock and no write, whose check is always false.
CREATE POLICY "delivery_run_recipient_call_lock" ON "delivery_run" FOR UPDATE USING (
  CASE melarc.principal_type()
    WHEN 'SYSTEM' THEN melarc.task_capability() = 'recipient_call' AND current_user = 'melarc_owner'
    ELSE false
  END
) WITH CHECK (
  CASE melarc.principal_type()
    WHEN 'SYSTEM' THEN melarc.task_capability() = 'recipient_call' AND false
    ELSE false
  END
);
--> statement-breakpoint
CREATE POLICY "delivery_stop_recipient_call_read" ON "delivery_stop" FOR SELECT USING (
  CASE melarc.principal_type()
    WHEN 'SYSTEM' THEN melarc.task_capability() = 'recipient_call' AND current_user = 'melarc_owner'
    ELSE false
  END
);
--> statement-breakpoint
CREATE POLICY "delivery_stop_recipient_call_restore" ON "delivery_stop" FOR INSERT WITH CHECK (
  CASE melarc.principal_type()
    WHEN 'SYSTEM' THEN melarc.task_capability() = 'recipient_call' AND current_user = 'melarc_owner'
    ELSE false
  END
);
--> statement-breakpoint
CREATE POLICY "recipient_contact_attempt_recipient_call_read" ON "recipient_contact_attempt" FOR SELECT USING (
  CASE melarc.principal_type()
    WHEN 'SYSTEM' THEN melarc.task_capability() = 'recipient_call' AND current_user = 'melarc_owner'
    ELSE false
  END
);
--> statement-breakpoint
-- The rider's event of its callback's restoration, in the rider's name, only beside the call that restored the parcel.
CREATE POLICY "audit_event_insert_rider_restore" ON "audit_event" FOR INSERT WITH CHECK (
  CASE melarc.principal_type()
    WHEN 'RIDER' THEN actor_type = 'RIDER' AND actor_id = melarc.current_principal_id() AND surface_context = 'RIDER_ANDROID'
      AND coalesce(current_setting('melarc.authorization_key', true), '') = 'dispatch.recipient_confirmation.work'
      AND event_code = 'dispatch.run.stop_restored' AND object_type = 'DeliveryRun' AND outcome = 'SUCCEEDED' AND enhanced = false
      AND note IS NULL AND before_after IS NULL AND device_context IS NULL AND actor_bundle IS NULL AND vendor_organization_id IS NULL AND approval_id IS NULL
      AND correlation_id = current_setting('melarc.correlation_id', true)
      AND EXISTS (
        SELECT 1 FROM recipient_contact_attempt AS a
         WHERE a.id::text = "audit_event"."related_ids" ->> 'recipient_contact_attempt_id'
           AND a.delivery_run_id = "audit_event"."object_id" AND a.responsible_hub_id = "audit_event"."responsible_hub_id"
           AND a.restoration = 'RESTORED' AND a.performed_by_actor_type = 'RIDER' AND a.performed_by = melarc.current_rider_id())
    ELSE false
  END
);
--> statement-breakpoint
-- THE REMOVAL, restated from 0207: whether it rests on a failed contact, and the rider then assigned, kept with the skip (task B6).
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
BEGIN
  IF melarc.principal_type() IS DISTINCT FROM 'STAFF'
     OR coalesce(pg_catalog.current_setting('melarc.authorization_key', true), '') <> 'dispatch.run.create' THEN
    RAISE EXCEPTION 'parcels are taken off a run by staff under the key that builds runs' USING ERRCODE = '42501';
  END IF;
  SELECT r.state, r.assigned_rider_id INTO held, rider FROM public.delivery_run AS r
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
  -- A reason that rests on a failed contact (the catalogue's `requires_contact_attempt`) takes only a parcel whose current facts were called
  -- about without success; such a parcel may come back when its rider reaches the recipient (task B6).
  IF failed AND EXISTS (
       SELECT 1 FROM pg_catalog.unnest(orders) AS o(id)
        WHERE NOT EXISTS (
          SELECT 1 FROM public.recipient_contact_attempt AS a
           WHERE a.order_id = o.id AND NOT a.superseded AND a.outcome = 'UNSUCCESSFUL'
             AND a.contact_version_id = (SELECT v.id FROM public.recipient_contact_version AS v WHERE v.order_id = o.id ORDER BY v.generation DESC LIMIT 1))) THEN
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
ALTER FUNCTION melarc.remove_delivery_stops(uuid, uuid[], jsonb, text) OWNER TO melarc_owner;
--> statement-breakpoint
REVOKE ALL ON FUNCTION melarc.remove_delivery_stops(uuid, uuid[], jsonb, text) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION melarc.remove_delivery_stops(uuid, uuid[], jsonb, text) TO melarc_api_runtime;
--> statement-breakpoint
-- The guard of a stop, restated from 0207: a failed-contact removal is marked only by a reason that rests on a contact attempt (task B6).
CREATE OR REPLACE FUNCTION melarc.delivery_stop_guard() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  skip text := NEW.skip_snapshot ->> 'reason_code';
  reason_needs_note boolean;
  reason_needs_contact boolean;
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
      SELECT rc.requires_note, rc.requires_contact_attempt INTO reason_needs_note, reason_needs_contact FROM public.reason_code AS rc
       WHERE rc.domain = 'DELIVERY_STOP_REMOVAL' AND rc.active AND rc.code = (NEW.skip_snapshot -> 'removal' ->> 'reason_code');
      IF NOT FOUND THEN
        RAISE EXCEPTION 'a parcel is taken off for a reason of the catalogue' USING ERRCODE = '23514', DETAIL = 'reason=REASON_NOT_ACTIVE', HINT = 'rule=removal_reason';
      END IF;
      IF reason_needs_note AND pg_catalog.btrim(coalesce(NEW.skip_snapshot ->> 'note', '')) = '' THEN
        RAISE EXCEPTION 'the reason of the removal asks for a note' USING ERRCODE = '23514', DETAIL = 'reason=REASON_REQUIRED', HINT = 'rule=removal_reason';
      END IF;
      -- Only a reason that rests on a failed contact gives the parcel its callback (task B6).
      IF coalesce((NEW.skip_snapshot ->> 'failed_contact')::boolean, false) AND NOT reason_needs_contact THEN
        RAISE EXCEPTION 'a parcel is taken off for failed contact by a reason that rests on it' USING ERRCODE = '23514';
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
-- The guard of a confirmation, restated from 0200: as before, and a confirmed record takes its delivery-day call (task B6).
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
    IF OLD.state = 'CONFIRMED' AND (
         NOT EXISTS (SELECT 1 FROM public.recipient_contact_version AS v
                      WHERE v.id = latest.contact_version_id AND v.committed_date = (pg_catalog.transaction_timestamp() AT TIME ZONE 'Africa/Accra')::date)
         OR EXISTS (
         SELECT 1 FROM public.recipient_contact_attempt AS a
          WHERE a.order_id = NEW.order_id AND a.id <> latest.id AND a.contact_version_id = latest.contact_version_id AND NOT a.superseded
            AND a.performed_by_actor_type = 'RIDER' AND a.pre_dispatch_outcome = 'confirmed'
            AND (a.performed_at AT TIME ZONE 'Africa/Accra')::date = (pg_catalog.transaction_timestamp() AT TIME ZONE 'Africa/Accra')::date)) THEN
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
ALTER FUNCTION melarc.recipient_confirmation_guard() OWNER TO melarc_owner;
--> statement-breakpoint
REVOKE ALL ON FUNCTION melarc.recipient_confirmation_guard() FROM PUBLIC;
--> statement-breakpoint
-- THE ORDER GUARD, restated from 0200: the return of a cleared order beside a delivery-day call that did not confirm it (task B6).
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
    IF NEW.fulfilment_state = 'AWAITING_RECIPIENT_CONFIRMATION' AND melarc.principal_type() IS NOT DISTINCT FROM 'SYSTEM'
       AND melarc.task_capability() IS NOT DISTINCT FROM 'recipient_call' THEN
      -- The delivery-day call that did not confirm (task B6): only beside that call, with a confirmation that no longer stands.
      IF NOT EXISTS (SELECT 1 FROM public.recipient_contact_attempt AS a
                      WHERE a.order_id = NEW.id AND a.pre_dispatch_outcome <> 'confirmed' AND NOT a.superseded
                        AND a.xmin::text = (pg_catalog.pg_current_xact_id()::text::bigint % 4294967296)::text)
         OR EXISTS (SELECT 1 FROM public.recipient_confirmation AS c WHERE c.order_id = NEW.id AND c.state = 'CONFIRMED') THEN
        RAISE EXCEPTION 'an order returns to await its recipient only when what the recipient confirmed changed' USING ERRCODE = '23514';
      END IF;
      RETURN NEW;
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
DROP FUNCTION melarc.record_recipient_call(uuid, text, text, text, text, jsonb, uuid);
--> statement-breakpoint
-- THE CALL, restated from 0200 (tasks B1, B4 and B6): the delivery-day call, what a reschedule asked for, one conversation over a visit, the
-- takeover, and the callback that brings a parcel taken off for failed contact back to its draft.
CREATE FUNCTION melarc.record_recipient_call(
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
  IF caller = 'RIDER' AND melarc.rider_may_call_back(p_order) THEN
    SELECT s.delivery_run_id INTO restore_run FROM public.delivery_stop AS s
     WHERE s.order_id = p_order AND s.released_at IS NOT NULL AND coalesce((s.skip_snapshot ->> 'failed_contact')::boolean, false)
     ORDER BY s.released_at DESC LIMIT 1;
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
  -- The order's stop, if it is on a run: the checkpoint closes when the run leaves, and a rider calls only from a draft.
  SELECT s.id, r.state, r.id INTO stop_id, run_state, run_id
    FROM public.delivery_stop AS s
    JOIN public.delivery_run AS r ON r.id = s.delivery_run_id AND r.responsible_hub_id = s.responsible_hub_id
   WHERE s.order_id = p_order AND s.released_at IS NULL;
  IF FOUND AND run_state <> 'DRAFT' THEN
    RAISE EXCEPTION 'the call before dispatch closed when the run left: the next call is the next stop''s' USING ERRCODE = '23514', DETAIL = 'reason=STATE_CONFLICT', HINT = 'rule=checkpoint_closed';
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
          AND a.pre_dispatch_outcome = 'confirmed' AND (a.performed_at AT TIME ZONE 'Africa/Accra')::date = today)) THEN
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
    run_open := EXISTS (SELECT 1 FROM public.delivery_run AS r WHERE r.id = restore_run AND r.state = 'DRAFT' AND r.service_date = today);
    PERFORM pg_catalog.set_config('melarc.task_capability', 'delivery_plan', true);
    SELECT r.commercial_state, r.lane, r.committed_date, r.vendor_held, r.parcel_held, r.claim_run_id INTO target
      FROM melarc.delivery_order_rows(ARRAY[p_order]) AS r;
    SELECT pg_catalog.count(*) INTO holding FROM public.delivery_stop AS s WHERE s.delivery_run_id = restore_run AND s.released_at IS NULL;
    outcome_of_restoration := CASE
      WHEN NOT run_open THEN 'RUN_NOT_OPEN'
      WHEN holding >= 64 THEN 'RUN_FULL'
      WHEN target.claim_run_id IS NOT NULL THEN 'CLAIMED'
      WHEN target.vendor_held OR target.parcel_held THEN 'HELD'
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
ALTER FUNCTION melarc.record_recipient_call(uuid, text, text, text, text, jsonb, uuid, date, time, time, boolean, uuid) OWNER TO melarc_owner;
--> statement-breakpoint
REVOKE ALL ON FUNCTION melarc.record_recipient_call(uuid, text, text, text, text, jsonb, uuid, date, time, time, boolean, uuid) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION melarc.record_recipient_call(uuid, text, text, text, text, jsonb, uuid, date, time, time, boolean, uuid) TO melarc_api_runtime;
