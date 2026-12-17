CREATE TABLE "delivery_run_approval" (
	"id" uuid PRIMARY KEY NOT NULL,
	"delivery_run_id" uuid NOT NULL,
	"responsible_hub_id" uuid NOT NULL,
	"rider_id" uuid NOT NULL,
	"service_date" date NOT NULL,
	"approved_by" uuid NOT NULL,
	"approved_at" timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
	"replaces_id" uuid,
	"state" text DEFAULT 'APPROVED' NOT NULL,
	"ended_at" timestamp with time zone,
	"ended_by" uuid,
	"ended_cause" text,
	"end_note" text,
	CONSTRAINT "delivery_run_approval_state_closed" CHECK ("delivery_run_approval"."state" IN ('APPROVED', 'SUPERSEDED', 'WITHDRAWN')),
	CONSTRAINT "delivery_run_approval_cause_closed" CHECK ("delivery_run_approval"."ended_cause" IS NULL OR "delivery_run_approval"."ended_cause" IN ('OFFICER', 'REPLACED', 'STOPS_CHANGED', 'RIDER_CHANGED', 'RUN_CHANGED', 'RIDER_NOT_READY', 'CONTACT_CHANGED', 'CALL_RECORDED', 'CONFIRMATION_CHANGED', 'CHANGE_REQUESTED', 'ORDER_CHANGED', 'PARCEL_HELD', 'VENDOR_HELD', 'INTAKE_REOPENED')),
	CONSTRAINT "delivery_run_approval_end_facts" CHECK (("delivery_run_approval"."state" = 'APPROVED') = ("delivery_run_approval"."ended_at" IS NULL) AND ("delivery_run_approval"."ended_at" IS NULL) = ("delivery_run_approval"."ended_cause" IS NULL) AND coalesce("delivery_run_approval"."ended_cause" = 'OFFICER', false) = ("delivery_run_approval"."end_note" IS NOT NULL) AND ("delivery_run_approval"."ended_cause" IS DISTINCT FROM 'OFFICER' OR "delivery_run_approval"."ended_by" IS NOT NULL))
);
--> statement-breakpoint
CREATE TABLE "delivery_run_approval_attempt" (
	"id" uuid PRIMARY KEY NOT NULL,
	"delivery_run_id" uuid NOT NULL,
	"responsible_hub_id" uuid NOT NULL,
	"attempted_by" uuid NOT NULL,
	"attempted_at" timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
	"violations" jsonb NOT NULL,
	"facts" jsonb NOT NULL,
	CONSTRAINT "delivery_run_approval_attempt_shapes" CHECK (jsonb_typeof("delivery_run_approval_attempt"."violations") = 'array' AND jsonb_array_length("delivery_run_approval_attempt"."violations") >= 1 AND jsonb_typeof("delivery_run_approval_attempt"."facts") = 'array')
);
--> statement-breakpoint
CREATE TABLE "delivery_run_approval_parcel" (
	"approval_id" uuid NOT NULL,
	"order_id" uuid NOT NULL,
	"stop_id" uuid NOT NULL,
	"responsible_hub_id" uuid NOT NULL,
	"committed_date" date NOT NULL,
	"contact_version_id" uuid NOT NULL,
	"commercial_state" text NOT NULL,
	"recipient_minor" bigint NOT NULL,
	"payer_allocation" jsonb NOT NULL,
	"confirmation_state" text NOT NULL,
	"clearance" text NOT NULL,
	"kept_reason" text,
	"kept_paths" text[],
	"evidence_attempt_ids" uuid[] NOT NULL,
	CONSTRAINT "delivery_run_approval_parcel_pkey" PRIMARY KEY("approval_id","order_id"),
	CONSTRAINT "delivery_run_approval_parcel_clearance_closed" CHECK ("delivery_run_approval_parcel"."clearance" IN ('RIDER_CONFIRMED', 'CARRIED')),
	CONSTRAINT "delivery_run_approval_parcel_path_closed" CHECK ("delivery_run_approval_parcel"."kept_paths" IS NULL OR (cardinality("delivery_run_approval_parcel"."kept_paths") >= 1 AND "delivery_run_approval_parcel"."kept_paths" <@ ARRAY['NOBODY_REACHED', 'REACHED_BY_OPS', 'THIRD_PARTY_ANSWERED']::text[])),
	CONSTRAINT "delivery_run_approval_parcel_carry_facts" CHECK (("delivery_run_approval_parcel"."clearance" = 'CARRIED') = ("delivery_run_approval_parcel"."kept_reason" IS NOT NULL) AND ("delivery_run_approval_parcel"."kept_reason" IS NULL) = ("delivery_run_approval_parcel"."kept_paths" IS NULL) AND cardinality("delivery_run_approval_parcel"."evidence_attempt_ids") >= 1),
	CONSTRAINT "delivery_run_approval_parcel_amount" CHECK ("delivery_run_approval_parcel"."recipient_minor" >= 0)
);
--> statement-breakpoint
ALTER TABLE "delivery_run_approval" ADD CONSTRAINT "delivery_run_approval_run_fkey" FOREIGN KEY ("delivery_run_id","responsible_hub_id") REFERENCES "public"."delivery_run"("id","responsible_hub_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "delivery_run_approval" ADD CONSTRAINT "delivery_run_approval_replaces_fkey" FOREIGN KEY ("replaces_id") REFERENCES "public"."delivery_run_approval"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "delivery_run_approval_attempt" ADD CONSTRAINT "delivery_run_approval_attempt_run_fkey" FOREIGN KEY ("delivery_run_id","responsible_hub_id") REFERENCES "public"."delivery_run"("id","responsible_hub_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "delivery_run_approval_id_hub_key" ON "delivery_run_approval" USING btree ("id","responsible_hub_id");--> statement-breakpoint
ALTER TABLE "delivery_run_approval_parcel" ADD CONSTRAINT "delivery_run_approval_parcel_approval_fkey" FOREIGN KEY ("approval_id","responsible_hub_id") REFERENCES "public"."delivery_run_approval"("id","responsible_hub_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "delivery_run_approval_parcel" ADD CONSTRAINT "delivery_run_approval_parcel_order_fkey" FOREIGN KEY ("order_id","responsible_hub_id") REFERENCES "public"."order"("id","responsible_hub_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "delivery_run_approval_live_key" ON "delivery_run_approval" USING btree ("delivery_run_id") WHERE "delivery_run_approval"."state" = 'APPROVED';--> statement-breakpoint
CREATE INDEX "delivery_run_approval_run_idx" ON "delivery_run_approval" USING btree ("delivery_run_id","approved_at");--> statement-breakpoint
CREATE INDEX "delivery_run_approval_rider_idx" ON "delivery_run_approval" USING btree ("rider_id") WHERE "delivery_run_approval"."state" = 'APPROVED';--> statement-breakpoint
CREATE INDEX "delivery_run_approval_attempt_run_idx" ON "delivery_run_approval_attempt" USING btree ("delivery_run_id","attempted_at");
--> statement-breakpoint
-- SLICE-002, task D1 (the Product Owner's Batch 2 and 3 instruction of 15 December 2026; openapi.yaml `approveDeliveryRunLoad` and
-- `withdrawDeliveryRunApproval`; R4 sections 4.1 to 4.2.1 and R6 6.3; D-02-33, -35, -54; features/dispatch/delivery-run-build.md). Ops approves the
-- load: a record of the facts judged, one live at a time, which moves no state, sends nothing and starts no custody. Applied as
-- melarc_migration_elevated, a member of melarc_owner.
--
--   * One judgement (`melarc.load_violations`) answers both the blockers a run shows and the refusal an approval gives.
--   * An approval locks the run, then its orders in identifier order, then its rider's approvals (an advisory lock), judges, then writes. A refused
--     attempt is kept with every violation and the facts judged.
--   * Every writer of a judged fact ends the live approval, by trigger: stops, the run, calls, contact facts, the confirmation, payer and terms
--     requests, the order, parcel and vendor holds, the intake, the rider's readiness. A trigger takes the lock the approval takes first, so an
--     approval in flight is waited for and then seen.
--   * `dispatch.run.dispatch` is granted to no bundle: nothing here is usable until the receipt and the start are built and verified.
ALTER TABLE "delivery_run_approval" OWNER TO melarc_owner;
--> statement-breakpoint
ALTER TABLE "delivery_run_approval" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "delivery_run_approval" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "delivery_run_approval_parcel" OWNER TO melarc_owner;
--> statement-breakpoint
ALTER TABLE "delivery_run_approval_parcel" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "delivery_run_approval_parcel" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "delivery_run_approval_attempt" OWNER TO melarc_owner;
--> statement-breakpoint
ALTER TABLE "delivery_run_approval_attempt" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "delivery_run_approval_attempt" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
-- Staff of the hub read an approval and its parcels; nothing is written but by the functions below. The refused attempts are kept for audit and are
-- read by no login.
GRANT SELECT ON "delivery_run_approval" TO melarc_api_runtime;
--> statement-breakpoint
GRANT SELECT ON "delivery_run_approval_parcel" TO melarc_api_runtime;
--> statement-breakpoint
CREATE POLICY "delivery_run_approval_read" ON "delivery_run_approval" FOR SELECT USING (
  CASE melarc.principal_type()
    WHEN 'STAFF' THEN split_part(coalesce(current_setting('melarc.authorization_key', true), ''), '.', 1) IN ('dispatch') AND (melarc.hub_scope_mode() = 'ALL' OR "delivery_run_approval"."responsible_hub_id" = ANY (melarc.authorized_hub_ids()))
    WHEN 'SYSTEM' THEN melarc.task_capability() = 'delivery_plan' AND current_user = 'melarc_owner'
    ELSE false
  END
);
--> statement-breakpoint
CREATE POLICY "delivery_run_approval_write" ON "delivery_run_approval" FOR INSERT WITH CHECK (
  CASE melarc.principal_type()
    WHEN 'SYSTEM' THEN melarc.task_capability() = 'delivery_plan' AND current_user = 'melarc_owner'
    ELSE false
  END
);
--> statement-breakpoint
CREATE POLICY "delivery_run_approval_end" ON "delivery_run_approval" FOR UPDATE USING (
  CASE melarc.principal_type()
    WHEN 'SYSTEM' THEN melarc.task_capability() = 'delivery_plan' AND current_user = 'melarc_owner'
    ELSE false
  END
) WITH CHECK (
  CASE melarc.principal_type()
    WHEN 'SYSTEM' THEN melarc.task_capability() = 'delivery_plan' AND current_user = 'melarc_owner'
    ELSE false
  END
);
--> statement-breakpoint
CREATE POLICY "delivery_run_approval_parcel_read" ON "delivery_run_approval_parcel" FOR SELECT USING (
  CASE melarc.principal_type()
    WHEN 'STAFF' THEN split_part(coalesce(current_setting('melarc.authorization_key', true), ''), '.', 1) IN ('dispatch') AND (melarc.hub_scope_mode() = 'ALL' OR "delivery_run_approval_parcel"."responsible_hub_id" = ANY (melarc.authorized_hub_ids()))
    WHEN 'SYSTEM' THEN melarc.task_capability() = 'delivery_plan' AND current_user = 'melarc_owner'
    ELSE false
  END
);
--> statement-breakpoint
CREATE POLICY "delivery_run_approval_parcel_write" ON "delivery_run_approval_parcel" FOR INSERT WITH CHECK (
  CASE melarc.principal_type()
    WHEN 'SYSTEM' THEN melarc.task_capability() = 'delivery_plan' AND current_user = 'melarc_owner'
    ELSE false
  END
);
--> statement-breakpoint
CREATE POLICY "delivery_run_approval_attempt_write" ON "delivery_run_approval_attempt" FOR INSERT WITH CHECK (
  CASE melarc.principal_type()
    WHEN 'SYSTEM' THEN melarc.task_capability() = 'delivery_plan' AND current_user = 'melarc_owner'
    ELSE false
  END
);
--> statement-breakpoint
-- AN APPROVAL ENDS ONCE and keeps what it judged, for every writer: a live one is ended, an ended one is final, none is removed.
CREATE FUNCTION melarc.delivery_run_approval_guard() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'an approval is never removed' USING ERRCODE = '23514';
  END IF;
  IF OLD.state <> 'APPROVED' OR NEW.state = 'APPROVED'
     OR (pg_catalog.to_jsonb(NEW) - 'state' - 'ended_at' - 'ended_by' - 'ended_cause' - 'end_note')
          IS DISTINCT FROM (pg_catalog.to_jsonb(OLD) - 'state' - 'ended_at' - 'ended_by' - 'ended_cause' - 'end_note') THEN
    RAISE EXCEPTION 'an approval is ended once and keeps what it judged' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
ALTER FUNCTION melarc.delivery_run_approval_guard() OWNER TO melarc_owner;
--> statement-breakpoint
REVOKE ALL ON FUNCTION melarc.delivery_run_approval_guard() FROM PUBLIC;
--> statement-breakpoint
CREATE TRIGGER "delivery_run_approval_guard" BEFORE UPDATE OR DELETE ON "delivery_run_approval"
  FOR EACH ROW EXECUTE FUNCTION melarc.delivery_run_approval_guard();
--> statement-breakpoint
CREATE FUNCTION melarc.delivery_run_approval_kept() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp AS $$
BEGIN
  RAISE EXCEPTION 'what an approval judged is kept as written' USING ERRCODE = '23514';
END
$$;
--> statement-breakpoint
ALTER FUNCTION melarc.delivery_run_approval_kept() OWNER TO melarc_owner;
--> statement-breakpoint
REVOKE ALL ON FUNCTION melarc.delivery_run_approval_kept() FROM PUBLIC;
--> statement-breakpoint
CREATE TRIGGER "delivery_run_approval_parcel_kept" BEFORE UPDATE OR DELETE ON "delivery_run_approval_parcel"
  FOR EACH ROW EXECUTE FUNCTION melarc.delivery_run_approval_kept();
--> statement-breakpoint
CREATE TRIGGER "delivery_run_approval_attempt_kept" BEFORE UPDATE OR DELETE ON "delivery_run_approval_attempt"
  FOR EACH ROW EXECUTE FUNCTION melarc.delivery_run_approval_kept();
--> statement-breakpoint
-- WHAT THE JUDGEMENT READS, as the system and as the owner, beside what planning already reads (0203).
CREATE POLICY "payer_correction_delivery_plan_read" ON "payer_correction" FOR SELECT USING (
  CASE melarc.principal_type()
    WHEN 'SYSTEM' THEN melarc.task_capability() = 'delivery_plan' AND current_user = 'melarc_owner'
    ELSE false
  END
);
--> statement-breakpoint
CREATE POLICY "pickup_intake_delivery_plan_read" ON "pickup_intake" FOR SELECT USING (
  CASE melarc.principal_type()
    WHEN 'SYSTEM' THEN melarc.task_capability() = 'delivery_plan' AND current_user = 'melarc_owner'
    ELSE false
  END
);
--> statement-breakpoint
CREATE POLICY "recipient_contact_version_delivery_plan_read" ON "recipient_contact_version" FOR SELECT USING (
  CASE melarc.principal_type()
    WHEN 'SYSTEM' THEN melarc.task_capability() = 'delivery_plan' AND current_user = 'melarc_owner'
    ELSE false
  END
);
--> statement-breakpoint
CREATE POLICY "recipient_contact_attempt_delivery_plan_read" ON "recipient_contact_attempt" FOR SELECT USING (
  CASE melarc.principal_type()
    WHEN 'SYSTEM' THEN melarc.task_capability() = 'delivery_plan' AND current_user = 'melarc_owner'
    ELSE false
  END
);
--> statement-breakpoint
CREATE POLICY "delivery_run_delivery_plan_read" ON "delivery_run" FOR SELECT USING (
  CASE melarc.principal_type()
    WHEN 'SYSTEM' THEN melarc.task_capability() = 'delivery_plan' AND current_user = 'melarc_owner'
    ELSE false
  END
);
--> statement-breakpoint
-- THE LOCK OF AN APPROVAL (FOR UPDATE asks the update policy): the key that approves takes it, and writes no run.
CREATE POLICY "delivery_run_load_lock" ON "delivery_run" FOR UPDATE USING (
  CASE melarc.principal_type()
    WHEN 'STAFF' THEN current_user = 'melarc_owner' AND coalesce(current_setting('melarc.authorization_key', true), '') = 'dispatch.run.dispatch' AND (melarc.hub_scope_mode() = 'ALL' OR "delivery_run"."responsible_hub_id" = ANY (melarc.authorized_hub_ids()))
    ELSE false
  END
) WITH CHECK (
  CASE melarc.principal_type()
    WHEN 'STAFF' THEN false
    ELSE false
  END
);
--> statement-breakpoint
-- The lock every change of a run takes first, restated from 0207: approving and withdrawing take it too.
CREATE OR REPLACE FUNCTION melarc.lock_delivery_run(p_run uuid) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
BEGIN
  IF melarc.principal_type() IS DISTINCT FROM 'STAFF'
     OR coalesce(pg_catalog.current_setting('melarc.authorization_key', true), '')
          NOT IN ('dispatch.run.sequence', 'dispatch.run.assign', 'dispatch.run.create', 'dispatch.run.dispatch') THEN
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
-- The rider's pickups beside a run's load (restated from 0203): the key that approves reads the run too.
CREATE OR REPLACE FUNCTION melarc.rider_day_pickups(p_hub uuid, p_rider uuid, p_date date)
RETURNS TABLE (stop_count integer, declared_package_count integer)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  previous_type text := coalesce(pg_catalog.current_setting('melarc.principal_type', true), '');
  previous_capability text := coalesce(pg_catalog.current_setting('melarc.task_capability', true), '');
BEGIN
  IF melarc.principal_type() IS DISTINCT FROM 'STAFF'
     OR coalesce(pg_catalog.current_setting('melarc.authorization_key', true), '')
          NOT IN ('dispatch.read', 'dispatch.run.create', 'dispatch.run.sequence', 'dispatch.run.assign', 'dispatch.run.dispatch')
     OR NOT (melarc.hub_scope_mode() = 'ALL' OR p_hub = ANY (melarc.authorized_hub_ids())) THEN
    RAISE EXCEPTION 'the pickups of a rider are read by staff of the hub under a key of dispatch' USING ERRCODE = '42501';
  END IF;
  PERFORM pg_catalog.set_config('melarc.principal_type', 'SYSTEM', true);
  PERFORM pg_catalog.set_config('melarc.task_capability', 'delivery_plan', true);
  RETURN QUERY
    SELECT pg_catalog.count(*)::integer, coalesce(pg_catalog.sum(q.declared_package_count), 0)::integer
      FROM public.pickup_manifest AS m
      JOIN public.pickup_stop AS s ON s.pickup_manifest_id = m.id AND s.released_at IS NULL AND s.state IN ('PENDING', 'ARRIVED')
      JOIN public.pickup_request AS q ON q.id = s.pickup_request_id
     WHERE m.assigned_rider_id = p_rider AND m.service_date = p_date AND m.responsible_hub_id = p_hub
       AND m.state IN ('DRAFT', 'DISPATCHED', 'IN_PROGRESS');
  PERFORM pg_catalog.set_config('melarc.principal_type', previous_type, true);
  PERFORM pg_catalog.set_config('melarc.task_capability', previous_capability, true);
  RETURN;
END
$$;
--> statement-breakpoint
ALTER FUNCTION melarc.rider_day_pickups(uuid, uuid, date) OWNER TO melarc_owner;
--> statement-breakpoint
REVOKE ALL ON FUNCTION melarc.rider_day_pickups(uuid, uuid, date) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION melarc.rider_day_pickups(uuid, uuid, date) TO melarc_api_runtime;
--> statement-breakpoint
-- THE FACTS OF EACH PARCEL STILL ON A RUN, as they stand for one service date. Read by the judgement and the record of an approval, as the system
-- under `delivery_plan` (the caller sets it); the company's two carrying numbers are read under `configuration`.
CREATE FUNCTION melarc.load_parcel_facts(p_run uuid, p_date date)
RETURNS TABLE (
  stop_id uuid, order_id uuid, place integer, lane text, commercial_state text, fulfilment_state text, committed_date date,
  confirmation_state text, contact_version_id uuid, recipient_minor bigint, payer_allocation jsonb, vendor_held boolean, parcel_held boolean,
  payer_pending boolean, terms_pending boolean, intake_open boolean, rider_confirmed boolean, ops_confirmed boolean, paths text[],
  qualifying_ids uuid[], holds text[], rider_confirm_ids uuid[]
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
                  ORDER BY a.performed_at, a.id)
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
-- EVERY VIOLATION OF A RUN'S LOAD, judged together (R4 section 4.2 Q7): the run's, then each parcel's. `p_kept` names the parcels Ops carries with
-- its reason ([{stop_id, reason}]); a parcel is carried only on a path its facts meet, and a hold overrides every path. The caller sets
-- `delivery_plan`; nothing is written.
CREATE FUNCTION melarc.load_violations(p_run uuid, p_kept jsonb)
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
    SELECT f.stop_id, f.order_id, v.code, v.rule, CASE WHEN v.code = 'DISPATCH_NOT_CLEARED' THEN f.paths ELSE ARRAY[]::text[] END, k.place
      FROM facts AS f
      LEFT JOIN kept AS k ON k.stop_id = f.stop_id
      CROSS JOIN LATERAL (
        SELECT f.confirmation_state IS NOT DISTINCT FROM 'CONFIRMED' AND f.rider_confirmed AND pg_catalog.cardinality(f.holds) = 0 AS cleared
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
ALTER FUNCTION melarc.load_violations(uuid, jsonb) OWNER TO melarc_owner;
--> statement-breakpoint
REVOKE ALL ON FUNCTION melarc.load_violations(uuid, jsonb) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION melarc.load_violations(uuid, jsonb) TO melarc_owner;
--> statement-breakpoint
-- THE BLOCKERS OF A DRAFT, read without writing (R6 6.3): the same rows an approval would refuse with, before any carrying is chosen.
CREATE FUNCTION melarc.delivery_run_blockers(p_run uuid)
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
  RETURN QUERY SELECT x.stop_id, x.order_id, x.code, x.rule, x.carry_paths FROM melarc.load_violations(p_run, '[]'::jsonb) AS x;
  PERFORM pg_catalog.set_config('melarc.principal_type', previous_type, true);
  PERFORM pg_catalog.set_config('melarc.task_capability', previous_capability, true);
END
$$;
--> statement-breakpoint
ALTER FUNCTION melarc.delivery_run_blockers(uuid) OWNER TO melarc_owner;
--> statement-breakpoint
REVOKE ALL ON FUNCTION melarc.delivery_run_blockers(uuid) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION melarc.delivery_run_blockers(uuid) TO melarc_api_runtime;
--> statement-breakpoint
-- THE APPROVAL (openapi.yaml `approveDeliveryRunLoad`): staff of the hub under the dispatch key; the run locked, its orders in identifier order,
-- then its rider; the live approval named or none; every check before any write; a refused attempt kept and answered as refused.
CREATE FUNCTION melarc.approve_delivery_run_load(p_run uuid, p_kept jsonb, p_replaces uuid, p_approval uuid, p_attempt uuid)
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
ALTER FUNCTION melarc.approve_delivery_run_load(uuid, jsonb, uuid, uuid, uuid) OWNER TO melarc_owner;
--> statement-breakpoint
REVOKE ALL ON FUNCTION melarc.approve_delivery_run_load(uuid, jsonb, uuid, uuid, uuid) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION melarc.approve_delivery_run_load(uuid, jsonb, uuid, uuid, uuid) TO melarc_api_runtime;
--> statement-breakpoint
-- THE WITHDRAWAL (openapi.yaml `withdrawDeliveryRunApproval`): the live approval of a draft, with the officer's reason.
CREATE FUNCTION melarc.withdraw_load_approval(p_run uuid, p_note text) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  previous_type text := coalesce(pg_catalog.current_setting('melarc.principal_type', true), '');
  previous_capability text := coalesce(pg_catalog.current_setting('melarc.task_capability', true), '');
  staff uuid := melarc.current_principal_id();
  held text;
  ended uuid;
BEGIN
  IF melarc.principal_type() IS DISTINCT FROM 'STAFF'
     OR coalesce(pg_catalog.current_setting('melarc.authorization_key', true), '') <> 'dispatch.run.dispatch' THEN
    RAISE EXCEPTION 'an approval is withdrawn by staff under the dispatch key' USING ERRCODE = '42501';
  END IF;
  SELECT r.state INTO held FROM public.delivery_run AS r
   WHERE r.id = p_run AND (melarc.hub_scope_mode() = 'ALL' OR r.responsible_hub_id = ANY (melarc.authorized_hub_ids()))
     FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'no such delivery run' USING ERRCODE = '23514', DETAIL = 'reason=NOT_FOUND', HINT = 'rule=no_run';
  END IF;
  IF held <> 'DRAFT' THEN
    RAISE EXCEPTION 'an approval of a draft is withdrawn' USING ERRCODE = '23514', DETAIL = 'reason=STATE_CONFLICT', HINT = 'rule=not_draft';
  END IF;
  IF p_note IS NULL OR pg_catalog.btrim(p_note) = '' THEN
    RAISE EXCEPTION 'a withdrawal says why' USING ERRCODE = '23514', DETAIL = 'reason=REASON_REQUIRED', HINT = 'rule=note_required';
  END IF;
  PERFORM pg_catalog.set_config('melarc.principal_type', 'SYSTEM', true);
  PERFORM pg_catalog.set_config('melarc.task_capability', 'delivery_plan', true);
  UPDATE public.delivery_run_approval
     SET state = 'WITHDRAWN', ended_at = pg_catalog.clock_timestamp(), ended_by = staff, ended_cause = 'OFFICER', end_note = p_note
   WHERE delivery_run_id = p_run AND state = 'APPROVED'
  RETURNING id INTO ended;
  PERFORM pg_catalog.set_config('melarc.principal_type', previous_type, true);
  PERFORM pg_catalog.set_config('melarc.task_capability', previous_capability, true);
  IF ended IS NULL THEN
    RAISE EXCEPTION 'the run holds no live approval' USING ERRCODE = '23514', DETAIL = 'reason=STATE_CONFLICT', HINT = 'rule=no_approval';
  END IF;
  RETURN ended;
END
$$;
--> statement-breakpoint
ALTER FUNCTION melarc.withdraw_load_approval(uuid, text) OWNER TO melarc_owner;
--> statement-breakpoint
REVOKE ALL ON FUNCTION melarc.withdraw_load_approval(uuid, text) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION melarc.withdraw_load_approval(uuid, text) TO melarc_api_runtime;
--> statement-breakpoint
-- THE ENDING OF AN APPROVAL BY A CHANGE: whoever made the change is recorded as the actor of the withdrawal it caused.
CREATE POLICY "audit_event_insert_load_approval" ON "audit_event" FOR INSERT WITH CHECK (
  CASE melarc.principal_type()
    WHEN 'SYSTEM' THEN melarc.task_capability() = 'delivery_plan' AND current_user = 'melarc_owner'
      AND event_code = 'dispatch.run.approval_withdrawn' AND object_type = 'DeliveryRun' AND outcome = 'SUCCEEDED' AND enhanced = false
      AND note IS NULL AND reason_code IS NULL AND before_after IS NULL AND device_context IS NULL AND actor_bundle IS NULL AND vendor_organization_id IS NULL AND approval_id IS NULL
      AND EXISTS (SELECT 1 FROM "delivery_run_approval" AS a
                   WHERE a.id::text = "audit_event"."related_ids" ->> 'delivery_run_approval_id' AND a.delivery_run_id = "audit_event"."object_id"
                     AND a.responsible_hub_id = "audit_event"."responsible_hub_id" AND a.state = 'WITHDRAWN')
    ELSE false
  END
);
--> statement-breakpoint
CREATE FUNCTION melarc.end_load_approvals(p_runs uuid[], p_cause text) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  previous_type text := coalesce(pg_catalog.current_setting('melarc.principal_type', true), '');
  previous_capability text := coalesce(pg_catalog.current_setting('melarc.task_capability', true), '');
  actor_type text := CASE melarc.principal_type() WHEN 'STAFF' THEN 'STAFF' WHEN 'RIDER' THEN 'RIDER' WHEN 'VENDOR' THEN 'VENDOR_ACCOUNT' ELSE 'SYSTEM' END;
  actor uuid;
  correlation text := coalesce(nullif(pg_catalog.current_setting('melarc.correlation_id', true), ''), 'load-approval');
  ended record;
BEGIN
  IF p_runs IS NULL OR pg_catalog.cardinality(p_runs) = 0 THEN
    RETURN;
  END IF;
  IF actor_type <> 'SYSTEM' THEN
    actor := melarc.current_principal_id();
    IF actor IS NULL THEN
      actor_type := 'SYSTEM';
    END IF;
  END IF;
  PERFORM pg_catalog.set_config('melarc.principal_type', 'SYSTEM', true);
  PERFORM pg_catalog.set_config('melarc.task_capability', 'delivery_plan', true);
  FOR ended IN
    UPDATE public.delivery_run_approval SET state = 'WITHDRAWN', ended_at = pg_catalog.clock_timestamp(), ended_cause = p_cause
     WHERE delivery_run_id = ANY (p_runs) AND state = 'APPROVED'
    RETURNING id, delivery_run_id, responsible_hub_id
  LOOP
    INSERT INTO public.audit_event (id, event_code, occurred_at, actor_type, actor_id, surface_context, responsible_hub_id, object_type, object_id,
                                    correlation_id, previous_state, resulting_state, related_ids, detail, outcome, enhanced, serialisation_version)
    VALUES (pg_catalog.uuidv7(), 'dispatch.run.approval_withdrawn', pg_catalog.clock_timestamp(), actor_type, actor,
            CASE actor_type WHEN 'STAFF' THEN 'OPS_PORTAL' WHEN 'RIDER' THEN 'RIDER_ANDROID' WHEN 'VENDOR_ACCOUNT' THEN 'VENDOR_PWA' ELSE 'SYSTEM' END,
            ended.responsible_hub_id, 'DeliveryRun', ended.delivery_run_id, correlation, 'DRAFT', 'DRAFT',
            pg_catalog.jsonb_build_object('delivery_run_approval_id', ended.id::text), pg_catalog.jsonb_build_object('cause', p_cause), 'SUCCEEDED', false, 1);
  END LOOP;
  PERFORM pg_catalog.set_config('melarc.principal_type', previous_type, true);
  PERFORM pg_catalog.set_config('melarc.task_capability', previous_capability, true);
END
$$;
--> statement-breakpoint
ALTER FUNCTION melarc.end_load_approvals(uuid[], text) OWNER TO melarc_owner;
--> statement-breakpoint
REVOKE ALL ON FUNCTION melarc.end_load_approvals(uuid[], text) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION melarc.end_load_approvals(uuid[], text) TO melarc_owner;
--> statement-breakpoint
-- The approvals of the runs that hold these orders: the orders locked first, in identifier order, so that an approval in flight is waited for.
CREATE FUNCTION melarc.end_load_approvals_for_orders(p_orders uuid[], p_cause text) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  previous_type text := coalesce(pg_catalog.current_setting('melarc.principal_type', true), '');
  previous_capability text := coalesce(pg_catalog.current_setting('melarc.task_capability', true), '');
  claimed uuid[];
  runs uuid[];
BEGIN
  IF p_orders IS NULL OR pg_catalog.cardinality(p_orders) = 0 THEN
    RETURN;
  END IF;
  PERFORM pg_catalog.set_config('melarc.principal_type', 'SYSTEM', true);
  PERFORM pg_catalog.set_config('melarc.task_capability', 'delivery_plan', true);
  -- Only a parcel on a stop can be in an approval, so those alone are locked (a suspension holds every open order of its vendor). An approval in
  -- flight judges stops already committed, so none of its parcels is missed; the runs are read again after the lock.
  SELECT pg_catalog.array_agg(s.order_id) INTO claimed FROM public.delivery_stop AS s
   WHERE s.order_id = ANY (p_orders) AND s.released_at IS NULL;
  IF claimed IS NOT NULL THEN
    PERFORM 1 FROM public."order" AS o WHERE o.id = ANY (claimed) ORDER BY o.id FOR NO KEY UPDATE;
    SELECT pg_catalog.array_agg(DISTINCT s.delivery_run_id) INTO runs FROM public.delivery_stop AS s
     WHERE s.order_id = ANY (claimed) AND s.released_at IS NULL;
  END IF;
  PERFORM pg_catalog.set_config('melarc.principal_type', previous_type, true);
  PERFORM pg_catalog.set_config('melarc.task_capability', previous_capability, true);
  PERFORM melarc.end_load_approvals(runs, p_cause);
END
$$;
--> statement-breakpoint
ALTER FUNCTION melarc.end_load_approvals_for_orders(uuid[], text) OWNER TO melarc_owner;
--> statement-breakpoint
REVOKE ALL ON FUNCTION melarc.end_load_approvals_for_orders(uuid[], text) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION melarc.end_load_approvals_for_orders(uuid[], text) TO melarc_owner;
--> statement-breakpoint
-- A rider who is no longer ready for an approved run's day ends its approval. Judged when the transaction commits, so that the final state counts
-- (a substitution gives back one bike and takes another in one act).
CREATE FUNCTION melarc.recheck_load_approvals_for_rider(p_rider uuid) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  previous_type text := coalesce(pg_catalog.current_setting('melarc.principal_type', true), '');
  previous_capability text := coalesce(pg_catalog.current_setting('melarc.task_capability', true), '');
  approval record;
  runs uuid[] := ARRAY[]::uuid[];
BEGIN
  IF p_rider IS NULL THEN
    RETURN;
  END IF;
  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('melarc.delivery_approval.rider:' || p_rider::text, 0));
  PERFORM pg_catalog.set_config('melarc.principal_type', 'SYSTEM', true);
  PERFORM pg_catalog.set_config('melarc.task_capability', 'delivery_plan', true);
  FOR approval IN SELECT a.delivery_run_id, a.service_date FROM public.delivery_run_approval AS a WHERE a.rider_id = p_rider AND a.state = 'APPROVED' LOOP
    PERFORM pg_catalog.set_config('melarc.task_capability', 'rider_readiness', true);
    IF pg_catalog.cardinality(melarc.rider_readiness_rows(p_rider, approval.service_date)) > 0 THEN
      runs := runs || approval.delivery_run_id;
    END IF;
    PERFORM pg_catalog.set_config('melarc.task_capability', 'delivery_plan', true);
  END LOOP;
  PERFORM pg_catalog.set_config('melarc.principal_type', previous_type, true);
  PERFORM pg_catalog.set_config('melarc.task_capability', previous_capability, true);
  PERFORM melarc.end_load_approvals(runs, 'RIDER_NOT_READY');
END
$$;
--> statement-breakpoint
ALTER FUNCTION melarc.recheck_load_approvals_for_rider(uuid) OWNER TO melarc_owner;
--> statement-breakpoint
REVOKE ALL ON FUNCTION melarc.recheck_load_approvals_for_rider(uuid) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION melarc.recheck_load_approvals_for_rider(uuid) TO melarc_owner;
--> statement-breakpoint
-- THE WRITERS. A stop added, removed, transferred, restored or cancelled with its run (never a reorder).
CREATE FUNCTION melarc.load_approval_stops_added() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
BEGIN
  PERFORM melarc.end_load_approvals((SELECT pg_catalog.array_agg(DISTINCT added.delivery_run_id) FROM stops_added AS added), 'STOPS_CHANGED');
  RETURN NULL;
END
$$;
--> statement-breakpoint
CREATE FUNCTION melarc.load_approval_stops_changed() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
BEGIN
  PERFORM melarc.end_load_approvals(
    (SELECT pg_catalog.array_agg(DISTINCT moved.delivery_run_id)
       FROM stops_after AS moved
       JOIN stops_before AS was ON was.id = moved.id
      WHERE (was.state, was.released_at, was.delivery_run_id, was.order_id) IS DISTINCT FROM (moved.state, moved.released_at, moved.delivery_run_id, moved.order_id)),
    'STOPS_CHANGED');
  RETURN NULL;
END
$$;
--> statement-breakpoint
CREATE FUNCTION melarc.load_approval_run_changed() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
BEGIN
  PERFORM melarc.end_load_approvals(ARRAY[NEW.id],
    CASE WHEN OLD.assigned_rider_id IS DISTINCT FROM NEW.assigned_rider_id THEN 'RIDER_CHANGED' ELSE 'RUN_CHANGED' END);
  RETURN NULL;
END
$$;
--> statement-breakpoint
CREATE FUNCTION melarc.load_approval_call_recorded() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
BEGIN
  PERFORM melarc.end_load_approvals_for_orders(
    (SELECT pg_catalog.array_agg(DISTINCT added.order_id) FROM attempts_added AS added WHERE added.checkpoint = 'PRE_DISPATCH' AND NOT added.superseded),
    'CALL_RECORDED');
  RETURN NULL;
END
$$;
--> statement-breakpoint
CREATE FUNCTION melarc.load_approval_contact_changed() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
BEGIN
  PERFORM melarc.end_load_approvals_for_orders(
    (SELECT pg_catalog.array_agg(DISTINCT added.order_id) FROM versions_added AS added), 'CONTACT_CHANGED');
  RETURN NULL;
END
$$;
--> statement-breakpoint
CREATE FUNCTION melarc.load_approval_order_fact() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
BEGIN
  PERFORM melarc.end_load_approvals_for_orders(ARRAY[NEW.order_id], TG_ARGV[0]);
  RETURN NULL;
END
$$;
--> statement-breakpoint
CREATE FUNCTION melarc.load_approval_order_changed() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
BEGIN
  PERFORM melarc.end_load_approvals_for_orders(ARRAY[NEW.id], 'ORDER_CHANGED');
  RETURN NULL;
END
$$;
--> statement-breakpoint
CREATE FUNCTION melarc.load_approval_vendor_held() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
BEGIN
  PERFORM melarc.end_load_approvals_for_orders((SELECT pg_catalog.array_agg(DISTINCT added.order_id) FROM holds_added AS added), 'VENDOR_HELD');
  RETURN NULL;
END
$$;
--> statement-breakpoint
CREATE FUNCTION melarc.load_approval_intake_reopened() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  previous_type text := coalesce(pg_catalog.current_setting('melarc.principal_type', true), '');
  previous_capability text := coalesce(pg_catalog.current_setting('melarc.task_capability', true), '');
  orders uuid[];
BEGIN
  PERFORM pg_catalog.set_config('melarc.principal_type', 'SYSTEM', true);
  PERFORM pg_catalog.set_config('melarc.task_capability', 'delivery_plan', true);
  SELECT pg_catalog.array_agg(o.id) INTO orders FROM public."order" AS o WHERE o.pickup_intake_id = NEW.id;
  PERFORM pg_catalog.set_config('melarc.principal_type', previous_type, true);
  PERFORM pg_catalog.set_config('melarc.task_capability', previous_capability, true);
  PERFORM melarc.end_load_approvals_for_orders(orders, 'INTAKE_REOPENED');
  RETURN NULL;
END
$$;
--> statement-breakpoint
-- The readiness of a rider: its status, its check-in, its device, its motorcycle and a report of it.
CREATE FUNCTION melarc.load_approval_rider_fact() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  previous_type text := coalesce(pg_catalog.current_setting('melarc.principal_type', true), '');
  previous_capability text := coalesce(pg_catalog.current_setting('melarc.task_capability', true), '');
  rider uuid;
  riders uuid[];
BEGIN
  CASE TG_TABLE_NAME
    WHEN 'rider_identity' THEN riders := ARRAY[NEW.id];
    WHEN 'rider_day_readiness' THEN riders := ARRAY[NEW.rider_id];
    WHEN 'motorcycle_allocation' THEN riders := ARRAY[NEW.rider_id];
    WHEN 'registered_device' THEN
      IF NEW.principal_type <> 'RIDER' THEN
        RETURN NULL;
      END IF;
      riders := ARRAY[NEW.rider_identity_id];
    WHEN 'motorcycle_report' THEN
      PERFORM pg_catalog.set_config('melarc.principal_type', 'SYSTEM', true);
      PERFORM pg_catalog.set_config('melarc.task_capability', 'rider_readiness', true);
      SELECT pg_catalog.array_agg(a.rider_id ORDER BY a.rider_id) INTO riders FROM public.motorcycle_allocation AS a
       WHERE a.registration = NEW.registration AND a.released_at IS NULL;
      PERFORM pg_catalog.set_config('melarc.principal_type', previous_type, true);
      PERFORM pg_catalog.set_config('melarc.task_capability', previous_capability, true);
  END CASE;
  FOREACH rider IN ARRAY coalesce(riders, ARRAY[]::uuid[]) LOOP
    PERFORM melarc.recheck_load_approvals_for_rider(rider);
  END LOOP;
  RETURN NULL;
END
$$;
--> statement-breakpoint
ALTER FUNCTION melarc.load_approval_stops_added() OWNER TO melarc_owner;
--> statement-breakpoint
ALTER FUNCTION melarc.load_approval_stops_changed() OWNER TO melarc_owner;
--> statement-breakpoint
ALTER FUNCTION melarc.load_approval_run_changed() OWNER TO melarc_owner;
--> statement-breakpoint
ALTER FUNCTION melarc.load_approval_call_recorded() OWNER TO melarc_owner;
--> statement-breakpoint
ALTER FUNCTION melarc.load_approval_contact_changed() OWNER TO melarc_owner;
--> statement-breakpoint
ALTER FUNCTION melarc.load_approval_order_fact() OWNER TO melarc_owner;
--> statement-breakpoint
ALTER FUNCTION melarc.load_approval_order_changed() OWNER TO melarc_owner;
--> statement-breakpoint
ALTER FUNCTION melarc.load_approval_vendor_held() OWNER TO melarc_owner;
--> statement-breakpoint
ALTER FUNCTION melarc.load_approval_intake_reopened() OWNER TO melarc_owner;
--> statement-breakpoint
ALTER FUNCTION melarc.load_approval_rider_fact() OWNER TO melarc_owner;
--> statement-breakpoint
REVOKE ALL ON FUNCTION melarc.load_approval_stops_added() FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION melarc.load_approval_stops_added() TO melarc_owner;
--> statement-breakpoint
REVOKE ALL ON FUNCTION melarc.load_approval_stops_changed() FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION melarc.load_approval_stops_changed() TO melarc_owner;
--> statement-breakpoint
REVOKE ALL ON FUNCTION melarc.load_approval_run_changed() FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION melarc.load_approval_run_changed() TO melarc_owner;
--> statement-breakpoint
REVOKE ALL ON FUNCTION melarc.load_approval_call_recorded() FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION melarc.load_approval_call_recorded() TO melarc_owner;
--> statement-breakpoint
REVOKE ALL ON FUNCTION melarc.load_approval_contact_changed() FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION melarc.load_approval_contact_changed() TO melarc_owner;
--> statement-breakpoint
REVOKE ALL ON FUNCTION melarc.load_approval_order_fact() FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION melarc.load_approval_order_fact() TO melarc_owner;
--> statement-breakpoint
REVOKE ALL ON FUNCTION melarc.load_approval_order_changed() FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION melarc.load_approval_order_changed() TO melarc_owner;
--> statement-breakpoint
REVOKE ALL ON FUNCTION melarc.load_approval_vendor_held() FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION melarc.load_approval_vendor_held() TO melarc_owner;
--> statement-breakpoint
REVOKE ALL ON FUNCTION melarc.load_approval_intake_reopened() FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION melarc.load_approval_intake_reopened() TO melarc_owner;
--> statement-breakpoint
REVOKE ALL ON FUNCTION melarc.load_approval_rider_fact() FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION melarc.load_approval_rider_fact() TO melarc_owner;
--> statement-breakpoint
CREATE TRIGGER "delivery_stop_load_approval_added" AFTER INSERT ON "delivery_stop"
  REFERENCING NEW TABLE AS stops_added FOR EACH STATEMENT EXECUTE FUNCTION melarc.load_approval_stops_added();
--> statement-breakpoint
CREATE TRIGGER "delivery_stop_load_approval_changed" AFTER UPDATE ON "delivery_stop"
  REFERENCING OLD TABLE AS stops_before NEW TABLE AS stops_after FOR EACH STATEMENT EXECUTE FUNCTION melarc.load_approval_stops_changed();
--> statement-breakpoint
CREATE TRIGGER "delivery_run_load_approval" AFTER UPDATE ON "delivery_run"
  FOR EACH ROW WHEN (OLD.assigned_rider_id IS DISTINCT FROM NEW.assigned_rider_id OR OLD.state IS DISTINCT FROM NEW.state
    OR OLD.service_date IS DISTINCT FROM NEW.service_date) EXECUTE FUNCTION melarc.load_approval_run_changed();
--> statement-breakpoint
CREATE TRIGGER "recipient_contact_attempt_load_approval" AFTER INSERT ON "recipient_contact_attempt"
  REFERENCING NEW TABLE AS attempts_added FOR EACH STATEMENT EXECUTE FUNCTION melarc.load_approval_call_recorded();
--> statement-breakpoint
CREATE TRIGGER "recipient_contact_version_load_approval" AFTER INSERT ON "recipient_contact_version"
  REFERENCING NEW TABLE AS versions_added FOR EACH STATEMENT EXECUTE FUNCTION melarc.load_approval_contact_changed();
--> statement-breakpoint
CREATE TRIGGER "recipient_confirmation_load_approval" AFTER UPDATE ON "recipient_confirmation"
  FOR EACH ROW WHEN (OLD.state IS DISTINCT FROM NEW.state) EXECUTE FUNCTION melarc.load_approval_order_fact('CONFIRMATION_CHANGED');
--> statement-breakpoint
CREATE TRIGGER "payer_correction_load_approval" AFTER INSERT ON "payer_correction"
  FOR EACH ROW EXECUTE FUNCTION melarc.load_approval_order_fact('CHANGE_REQUESTED');
--> statement-breakpoint
CREATE TRIGGER "order_terms_change_load_approval" AFTER INSERT ON "order_terms_change"
  FOR EACH ROW EXECUTE FUNCTION melarc.load_approval_order_fact('CHANGE_REQUESTED');
--> statement-breakpoint
CREATE TRIGGER "parcel_hold_load_approval" AFTER INSERT ON "parcel_hold"
  FOR EACH ROW EXECUTE FUNCTION melarc.load_approval_order_fact('PARCEL_HELD');
--> statement-breakpoint
CREATE TRIGGER "order_load_approval" AFTER UPDATE ON "order"
  FOR EACH ROW WHEN (OLD.payer_allocation IS DISTINCT FROM NEW.payer_allocation OR OLD.commercial_state IS DISTINCT FROM NEW.commercial_state
    OR OLD.fulfilment_state IS DISTINCT FROM NEW.fulfilment_state OR OLD.lane IS DISTINCT FROM NEW.lane
    OR OLD.responsible_hub_id IS DISTINCT FROM NEW.responsible_hub_id) EXECUTE FUNCTION melarc.load_approval_order_changed();
--> statement-breakpoint
CREATE TRIGGER "vendor_suspension_hold_load_approval" AFTER INSERT ON "vendor_suspension_hold"
  REFERENCING NEW TABLE AS holds_added FOR EACH STATEMENT EXECUTE FUNCTION melarc.load_approval_vendor_held();
--> statement-breakpoint
CREATE TRIGGER "pickup_intake_load_approval" AFTER UPDATE ON "pickup_intake"
  FOR EACH ROW WHEN (OLD.state = 'CLOSED' AND NEW.state IS DISTINCT FROM 'CLOSED') EXECUTE FUNCTION melarc.load_approval_intake_reopened();
--> statement-breakpoint
CREATE CONSTRAINT TRIGGER "rider_identity_load_approval" AFTER UPDATE OF "status" ON "rider_identity"
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW WHEN (OLD.status IS DISTINCT FROM NEW.status) EXECUTE FUNCTION melarc.load_approval_rider_fact();
--> statement-breakpoint
CREATE CONSTRAINT TRIGGER "rider_day_readiness_load_approval" AFTER INSERT OR UPDATE ON "rider_day_readiness"
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION melarc.load_approval_rider_fact();
--> statement-breakpoint
CREATE CONSTRAINT TRIGGER "motorcycle_allocation_load_approval" AFTER INSERT OR UPDATE ON "motorcycle_allocation"
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION melarc.load_approval_rider_fact();
--> statement-breakpoint
CREATE CONSTRAINT TRIGGER "motorcycle_report_load_approval" AFTER INSERT ON "motorcycle_report"
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION melarc.load_approval_rider_fact();
--> statement-breakpoint
CREATE CONSTRAINT TRIGGER "registered_device_load_approval" AFTER INSERT OR UPDATE OF "status" ON "registered_device"
  DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION melarc.load_approval_rider_fact();
