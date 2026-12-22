CREATE TABLE "parcel_hold" (
	"id" uuid PRIMARY KEY NOT NULL,
	"order_id" uuid NOT NULL,
	"responsible_hub_id" uuid NOT NULL,
	"kind" text NOT NULL,
	"accountable_holder_type" text NOT NULL,
	"accountable_holder_id" uuid NOT NULL,
	"incident_reference" text NOT NULL,
	"recorded_by" uuid NOT NULL,
	"recorded_at" timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
	"escalated_at" timestamp with time zone,
	"released_at" timestamp with time zone,
	"released_by" uuid,
	"disposition" text,
	CONSTRAINT "parcel_hold_kind_closed" CHECK ("parcel_hold"."kind" IN ('MISSING', 'DAMAGED')),
	CONSTRAINT "parcel_hold_holder_type_closed" CHECK ("parcel_hold"."accountable_holder_type" IN ('RIDER', 'STAFF')),
	CONSTRAINT "parcel_hold_incident_not_blank" CHECK (length(btrim("parcel_hold"."incident_reference")) > 0),
	CONSTRAINT "parcel_hold_release_whole" CHECK (("parcel_hold"."released_at" IS NULL) = ("parcel_hold"."released_by" IS NULL) AND ("parcel_hold"."released_at" IS NULL) = ("parcel_hold"."disposition" IS NULL) AND ("parcel_hold"."disposition" IS NULL OR length(btrim("parcel_hold"."disposition")) > 0))
);
--> statement-breakpoint
ALTER TABLE "audit_event" DROP CONSTRAINT "audit_event_object_type_closed";--> statement-breakpoint
ALTER TABLE "delivery_run" ADD COLUMN "released_for_confirmation_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "delivery_run" ADD COLUMN "released_for_confirmation_by" uuid;--> statement-breakpoint
ALTER TABLE "parcel_hold" ADD CONSTRAINT "parcel_hold_order_fkey" FOREIGN KEY ("order_id","responsible_hub_id") REFERENCES "public"."order"("id","responsible_hub_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "parcel_hold_one_live" ON "parcel_hold" USING btree ("order_id") WHERE "parcel_hold"."released_at" IS NULL;--> statement-breakpoint
CREATE INDEX "parcel_hold_order_idx" ON "parcel_hold" USING btree ("order_id");--> statement-breakpoint
ALTER TABLE "audit_event" ADD CONSTRAINT "audit_event_object_type_closed" CHECK ("audit_event"."object_type" IN ('StaffIdentity', 'RiderIdentity', 'VendorAccount', 'VendorCredential', 'Session', 'MfaFactor', 'MfaChallenge', 'RiderSignInChallenge', 'SetupGrant', 'RecoveryRequest', 'RegisteredDevice', 'HUB', 'PickupRequest', 'AdHocSender', 'PickupManifest', 'PickupStop', 'CollectionRecord', 'CollectionHandshake', 'CollectionDispute', 'RunCustodyHandover', 'PickupIntake', 'Order', 'PayerCorrection', 'Evidence', 'RoleBundle', 'FixedPermissionPolicy', 'VendorOrganization', 'VendorPickupLocation', 'VendorAccountAllowance', 'VendorSuspension', 'VendorSuspensionHold', 'SecurityRiskHold', 'BundleChange', 'AdHocSenderBlock', 'DeliveryRun', 'DeliveryStop'));--> statement-breakpoint
ALTER TABLE "delivery_run" ADD CONSTRAINT "delivery_run_release_facts" CHECK (("delivery_run"."released_for_confirmation_at" IS NULL) = ("delivery_run"."released_for_confirmation_by" IS NULL) AND ("delivery_run"."released_for_confirmation_at" IS NULL OR "delivery_run"."assigned_rider_id" IS NOT NULL));
--> statement-breakpoint
-- SLICE-002, task C1: THE DRAFT RUN. The pool, its creation, its order and its rider (features/dispatch/delivery-run-build.md; openapi.yaml
-- `listReadyPool`, `createDeliveryRun`, `getDeliveryRun`, `listDeliveryRuns`, `setDeliveryStopOrder`, `assignDeliveryRider`; state-machines.md
-- sections 12 and 12.1; data-scope-registry.md `DeliveryRun`, `DeliveryStop`, `ParcelHold`). Applied as melarc_migration_elevated, a member of
-- melarc_owner (MIGRATION_AND_SEEDING.md section 5.1). Above: the minimum hold of a missing or damaged parcel, the release of a draft for calls
-- (written by task C4) and the two object types of the audit.
--
--   * The API's login holds no INSERT and no UPDATE on a dispatch table: every write is one of the functions below, which judge the caller as the
--     caller (the exact key, the hub of the grant) and write as the caller; the policies that admit the write name the owner, the key and the hub.
--   * The order is read, and locked in identifier order, as the system under `delivery_plan`, whose policies name the owner: the dispatch keys
--     never read the order, and no price of it comes back.
--   * The guards hold the machines for every writer: a run is born a draft with no rider; a stop is born pending on a draft; a stop's sequence
--     moves only on a draft; a release is written once.
--   * THE CALLS OF A DRAFT: a rider holds the call of a draft only once it is released. Until task C4 releases one, a draft the platform makes
--     shows its rider no call (its list, its detail, its submission and its replay all ask melarc.rider_holds_call).

ALTER TABLE "parcel_hold" OWNER TO melarc_owner;
--> statement-breakpoint
ALTER TABLE "parcel_hold" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "parcel_hold" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
CREATE POLICY "parcel_hold_delivery_plan_read" ON "parcel_hold" FOR SELECT USING (
  CASE melarc.principal_type()
    WHEN 'SYSTEM' THEN melarc.task_capability() = 'delivery_plan' AND current_user = 'melarc_owner'
    ELSE false
  END
);
--> statement-breakpoint
-- The record is history: nothing deletes it, its facts never change, and once released it is frozen. D2 is its first writer and brings its policy.
CREATE FUNCTION melarc.parcel_hold_kept() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'a parcel hold is never removed' USING ERRCODE = '23514';
  END IF;
  IF OLD.released_at IS NOT NULL AND pg_catalog.to_jsonb(NEW) IS DISTINCT FROM pg_catalog.to_jsonb(OLD) THEN
    RAISE EXCEPTION 'a released parcel hold is final' USING ERRCODE = '23514';
  END IF;
  IF NEW.id IS DISTINCT FROM OLD.id OR NEW.order_id IS DISTINCT FROM OLD.order_id OR NEW.responsible_hub_id IS DISTINCT FROM OLD.responsible_hub_id
     OR NEW.kind IS DISTINCT FROM OLD.kind OR NEW.incident_reference IS DISTINCT FROM OLD.incident_reference
     OR NEW.recorded_by IS DISTINCT FROM OLD.recorded_by OR NEW.recorded_at IS DISTINCT FROM OLD.recorded_at THEN
    RAISE EXCEPTION 'a parcel hold keeps what was recorded' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
ALTER FUNCTION melarc.parcel_hold_kept() OWNER TO melarc_owner;
--> statement-breakpoint
REVOKE ALL ON FUNCTION melarc.parcel_hold_kept() FROM PUBLIC;
--> statement-breakpoint
CREATE TRIGGER "parcel_hold_kept" BEFORE UPDATE OR DELETE ON "parcel_hold"
  FOR EACH ROW EXECUTE FUNCTION melarc.parcel_hold_kept();
--> statement-breakpoint
-- What the planning functions read, as the system and as the owner: the order and its terms, its promise, its call, what holds it, and whether a
-- stop claims it. The API's login asserting the label reaches no row.
CREATE POLICY "order_delivery_plan_read" ON "order" FOR SELECT USING (
  CASE melarc.principal_type()
    WHEN 'SYSTEM' THEN melarc.task_capability() = 'delivery_plan' AND current_user = 'melarc_owner'
    ELSE false
  END
);
--> statement-breakpoint
-- The lock of the orders a run takes (FOR NO KEY UPDATE asks the update policy): it admits the lock and no write, whose check is always false.
CREATE POLICY "order_delivery_plan_lock" ON "order" FOR UPDATE USING (
  CASE melarc.principal_type()
    WHEN 'SYSTEM' THEN melarc.task_capability() = 'delivery_plan' AND current_user = 'melarc_owner'
    ELSE false
  END
) WITH CHECK (
  CASE melarc.principal_type()
    WHEN 'SYSTEM' THEN melarc.task_capability() = 'delivery_plan' AND false
    ELSE false
  END
);
--> statement-breakpoint
CREATE POLICY "order_terms_change_delivery_plan_read" ON "order_terms_change" FOR SELECT USING (
  CASE melarc.principal_type()
    WHEN 'SYSTEM' THEN melarc.task_capability() = 'delivery_plan' AND current_user = 'melarc_owner'
    ELSE false
  END
);
--> statement-breakpoint
CREATE POLICY "delivery_commitment_delivery_plan_read" ON "delivery_commitment" FOR SELECT USING (
  CASE melarc.principal_type()
    WHEN 'SYSTEM' THEN melarc.task_capability() = 'delivery_plan' AND current_user = 'melarc_owner'
    ELSE false
  END
);
--> statement-breakpoint
CREATE POLICY "recipient_confirmation_delivery_plan_read" ON "recipient_confirmation" FOR SELECT USING (
  CASE melarc.principal_type()
    WHEN 'SYSTEM' THEN melarc.task_capability() = 'delivery_plan' AND current_user = 'melarc_owner'
    ELSE false
  END
);
--> statement-breakpoint
CREATE POLICY "vendor_suspension_hold_delivery_plan_read" ON "vendor_suspension_hold" FOR SELECT USING (
  CASE melarc.principal_type()
    WHEN 'SYSTEM' THEN melarc.task_capability() = 'delivery_plan' AND current_user = 'melarc_owner'
    ELSE false
  END
);
--> statement-breakpoint
CREATE POLICY "delivery_stop_delivery_plan_read" ON "delivery_stop" FOR SELECT USING (
  CASE melarc.principal_type()
    WHEN 'SYSTEM' THEN melarc.task_capability() = 'delivery_plan' AND current_user = 'melarc_owner'
    ELSE false
  END
);
--> statement-breakpoint
-- The rider's pickups of the day, which a run shows beside its load (R6.1): read by one function, which answers two counts and nothing else.
CREATE POLICY "pickup_manifest_delivery_plan_read" ON "pickup_manifest" FOR SELECT USING (
  CASE melarc.principal_type()
    WHEN 'SYSTEM' THEN melarc.task_capability() = 'delivery_plan' AND current_user = 'melarc_owner'
    ELSE false
  END
);
--> statement-breakpoint
CREATE POLICY "pickup_stop_delivery_plan_read" ON "pickup_stop" FOR SELECT USING (
  CASE melarc.principal_type()
    WHEN 'SYSTEM' THEN melarc.task_capability() = 'delivery_plan' AND current_user = 'melarc_owner'
    ELSE false
  END
);
--> statement-breakpoint
CREATE POLICY "pickup_request_delivery_plan_read" ON "pickup_request" FOR SELECT USING (
  CASE melarc.principal_type()
    WHEN 'SYSTEM' THEN melarc.task_capability() = 'delivery_plan' AND current_user = 'melarc_owner'
    ELSE false
  END
);
--> statement-breakpoint
-- The writes of a plan, as the caller, from the owner's functions alone: the exact key, a hub of the grant, and the maker the caller.
CREATE POLICY "delivery_run_plan_insert" ON "delivery_run" FOR INSERT WITH CHECK (
  CASE melarc.principal_type()
    WHEN 'STAFF' THEN current_user = 'melarc_owner' AND coalesce(current_setting('melarc.authorization_key', true), '') = 'dispatch.run.create' AND (melarc.hub_scope_mode() = 'ALL' OR "delivery_run"."responsible_hub_id" = ANY (melarc.authorized_hub_ids())) AND "delivery_run"."created_by" = melarc.current_principal_id()
    ELSE false
  END
);
--> statement-breakpoint
CREATE POLICY "delivery_stop_plan_insert" ON "delivery_stop" FOR INSERT WITH CHECK (
  CASE melarc.principal_type()
    WHEN 'STAFF' THEN current_user = 'melarc_owner' AND coalesce(current_setting('melarc.authorization_key', true), '') = 'dispatch.run.create' AND (melarc.hub_scope_mode() = 'ALL' OR "delivery_stop"."responsible_hub_id" = ANY (melarc.authorized_hub_ids()))
    ELSE false
  END
);
--> statement-breakpoint
CREATE POLICY "delivery_run_plan_update" ON "delivery_run" FOR UPDATE USING (
  CASE melarc.principal_type()
    WHEN 'STAFF' THEN current_user = 'melarc_owner' AND coalesce(current_setting('melarc.authorization_key', true), '') IN ('dispatch.run.sequence', 'dispatch.run.assign') AND (melarc.hub_scope_mode() = 'ALL' OR "delivery_run"."responsible_hub_id" = ANY (melarc.authorized_hub_ids()))
    ELSE false
  END
);
--> statement-breakpoint
CREATE POLICY "delivery_stop_plan_update" ON "delivery_stop" FOR UPDATE USING (
  CASE melarc.principal_type()
    WHEN 'STAFF' THEN current_user = 'melarc_owner' AND coalesce(current_setting('melarc.authorization_key', true), '') = 'dispatch.run.sequence' AND (melarc.hub_scope_mode() = 'ALL' OR "delivery_stop"."responsible_hub_id" = ANY (melarc.authorized_hub_ids()))
    ELSE false
  END
);
--> statement-breakpoint
-- The existence probe of a run (record-scope.ts `delivery_run`): a staff member's miss on another hub's run is told as such.
CREATE POLICY "delivery_run_probe" ON "delivery_run" FOR SELECT USING (melarc.principal_type() = 'STAFF' AND id = melarc.scope_probe_id());
--> statement-breakpoint
-- A run is born a draft with no rider and no moment, for every writer.
CREATE FUNCTION melarc.delivery_run_insert_guard() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp AS $$
BEGIN
  IF NEW.state IS DISTINCT FROM 'DRAFT' OR NEW.assigned_rider_id IS NOT NULL OR NEW.assigned_at IS NOT NULL
     OR NEW.dispatched_at IS NOT NULL OR NEW.started_at IS NOT NULL OR NEW.completed_at IS NOT NULL
     OR NEW.released_for_confirmation_at IS NOT NULL OR NEW.released_for_confirmation_by IS NOT NULL
     OR NEW.version IS DISTINCT FROM 1 THEN
    RAISE EXCEPTION 'a delivery run is opened as a draft with no rider' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
ALTER FUNCTION melarc.delivery_run_insert_guard() OWNER TO melarc_owner;
--> statement-breakpoint
REVOKE ALL ON FUNCTION melarc.delivery_run_insert_guard() FROM PUBLIC;
--> statement-breakpoint
CREATE TRIGGER "delivery_run_insert_guard" BEFORE INSERT ON "delivery_run"
  FOR EACH ROW EXECUTE FUNCTION melarc.delivery_run_insert_guard();
--> statement-breakpoint
-- A stop is born pending, on a draft run, with its place and its claim. Its hub is its run's and its order's by the composite keys.
CREATE FUNCTION melarc.delivery_stop_insert_guard() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp AS $$
BEGIN
  IF NEW.state IS DISTINCT FROM 'PENDING' OR NEW.released_at IS NOT NULL OR NEW.skip_snapshot IS NOT NULL OR NEW.version IS DISTINCT FROM 1 THEN
    RAISE EXCEPTION 'a delivery stop is made pending, with its claim' USING ERRCODE = '23514';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.delivery_run AS r
                  WHERE r.id = NEW.delivery_run_id AND r.state = 'DRAFT') THEN
    RAISE EXCEPTION 'a delivery stop is made on a draft run' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
ALTER FUNCTION melarc.delivery_stop_insert_guard() OWNER TO melarc_owner;
--> statement-breakpoint
REVOKE ALL ON FUNCTION melarc.delivery_stop_insert_guard() FROM PUBLIC;
--> statement-breakpoint
CREATE TRIGGER "delivery_stop_insert_guard" BEFORE INSERT ON "delivery_stop"
  FOR EACH ROW EXECUTE FUNCTION melarc.delivery_stop_insert_guard();
--> statement-breakpoint
-- THE GUARD OF A RUN, restated from its definition (0172): the identity and the states as before, and now: the rider of a run is set or changed only
-- while it is a draft, and a release for calls is written once.
CREATE OR REPLACE FUNCTION melarc.delivery_run_guard() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp AS $$
BEGIN
  IF NEW.id IS DISTINCT FROM OLD.id
     OR NEW.code IS DISTINCT FROM OLD.code
     OR NEW.responsible_hub_id IS DISTINCT FROM OLD.responsible_hub_id
     OR NEW.service_date IS DISTINCT FROM OLD.service_date
     OR NEW.created_by IS DISTINCT FROM OLD.created_by
     OR NEW.created_at IS DISTINCT FROM OLD.created_at THEN
    RAISE EXCEPTION 'a delivery run keeps its identity, its hub and its service date' USING ERRCODE = '23514';
  END IF;
  IF NEW.state IS DISTINCT FROM OLD.state THEN
    RAISE EXCEPTION 'a delivery run does not change its state yet: each move arrives with the operation that makes it' USING ERRCODE = '23514';
  END IF;
  IF OLD.state IN ('COMPLETED', 'CANCELLED')
     AND (pg_catalog.to_jsonb(NEW) - 'version') IS DISTINCT FROM (pg_catalog.to_jsonb(OLD) - 'version') THEN
    RAISE EXCEPTION 'a completed or cancelled delivery run is frozen' USING ERRCODE = '23514';
  END IF;
  IF OLD.state <> 'DRAFT'
     AND (NEW.assigned_rider_id IS DISTINCT FROM OLD.assigned_rider_id OR NEW.assigned_at IS DISTINCT FROM OLD.assigned_at) THEN
    RAISE EXCEPTION 'the rider of a delivery run is set while it is a draft' USING ERRCODE = '23514';
  END IF;
  IF OLD.released_for_confirmation_at IS NOT NULL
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
-- THE GUARD OF A STOP, restated from its definition (0194): as before, and now the sequence moves only while its run is a draft.
CREATE OR REPLACE FUNCTION melarc.delivery_stop_guard() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp AS $$
BEGIN
  IF NEW.id IS DISTINCT FROM OLD.id
     OR NEW.delivery_run_id IS DISTINCT FROM OLD.delivery_run_id
     OR NEW.order_id IS DISTINCT FROM OLD.order_id
     OR NEW.responsible_hub_id IS DISTINCT FROM OLD.responsible_hub_id
     OR NEW.created_at IS DISTINCT FROM OLD.created_at THEN
    RAISE EXCEPTION 'a delivery stop keeps its run, its order and its hub' USING ERRCODE = '23514';
  END IF;
  IF NEW.state IS DISTINCT FROM OLD.state THEN
    RAISE EXCEPTION 'a delivery stop does not change its state yet: each move arrives with the operation that makes it' USING ERRCODE = '23514';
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
                      WHERE r.id = NEW.delivery_run_id AND r.state = 'DRAFT') THEN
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
-- A rider holds the call of an order (restated from 0172): as before, and a draft only once it is released for calls.
CREATE OR REPLACE FUNCTION melarc.rider_holds_call(p_order uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
  SELECT melarc.principal_type() IS NOT DISTINCT FROM 'RIDER' AND EXISTS (
    SELECT 1
      FROM public.delivery_stop AS s
      JOIN public.delivery_run AS r ON r.id = s.delivery_run_id AND r.responsible_hub_id = s.responsible_hub_id
     WHERE s.order_id = p_order AND s.released_at IS NULL
       AND r.assigned_rider_id = melarc.current_rider_id()
       AND (r.state IN ('DISPATCHED', 'IN_PROGRESS') OR (r.state = 'DRAFT' AND r.released_for_confirmation_at IS NOT NULL)))
$$;
--> statement-breakpoint
ALTER FUNCTION melarc.rider_holds_call(uuid) OWNER TO melarc_owner;
--> statement-breakpoint
REVOKE ALL ON FUNCTION melarc.rider_holds_call(uuid) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION melarc.rider_holds_call(uuid) TO melarc_api_runtime;
--> statement-breakpoint
-- THE FACTS OF ORDERS FOR PLANNING, for the two functions below, which set the capability: the order's hub, lane and states, its committed date, its
-- call, what holds it, the stop that claims it, and what the pool groups and ranks by. No price is returned.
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
-- THE READY POOL of a service date (openapi.yaml `listReadyPool`; D-02-18, D-02-38): the doorstep orders of the hubs of the grant, commercially
-- cleared, awaiting dispatch with their call not yet made or confirmed, promised that day, held by nothing and on no run.
CREATE FUNCTION melarc.ready_pool(p_service_date date, p_hub uuid)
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
     WHERE NOT r.vendor_held AND NOT r.parcel_held AND r.claim_run_id IS NULL;
  PERFORM pg_catalog.set_config('melarc.principal_type', previous_type, true);
  PERFORM pg_catalog.set_config('melarc.task_capability', previous_capability, true);
  RETURN;
END
$$;
--> statement-breakpoint
ALTER FUNCTION melarc.ready_pool(date, uuid) OWNER TO melarc_owner;
--> statement-breakpoint
REVOKE ALL ON FUNCTION melarc.ready_pool(date, uuid) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION melarc.ready_pool(date, uuid) TO melarc_api_runtime;
--> statement-breakpoint
-- THE ORDERS A RUN IS ABOUT TO TAKE, locked in identifier order and judged by the application (delivery-run-eligibility.ts). An order of a hub
-- outside the grant is not returned: it is told as one that does not exist.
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
           r.parcel_held, r.claim_run_id, r.claim_stop_id, r.zone_id, r.service_area, r.change_reason_code, r.commitment_sequence, r.off_day_premium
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
-- THE OPENING OF A DRAFT (openapi.yaml `createDeliveryRun`; state-machines.md section 12): the run and one pending stop for each order, in the order
-- listed, with the landmark each call captured. Every order is judged again here, under its lock. FALSE where the code is taken: the caller draws
-- another. A claim taken by another run is the unique index's to refuse.
CREATE FUNCTION melarc.create_delivery_run(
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
  SELECT pg_catalog.count(*) INTO plannable
    FROM melarc.delivery_order_rows(p_order_ids) AS r
   WHERE r.responsible_hub_id = p_hub
     AND r.commercial_state IN ('CREDIT_RESERVED', 'PREPAID', 'NO_VENDOR_CHARGE')
     AND ((r.lane = 'DOORSTEP' AND r.fulfilment_state IN ('AWAITING_RECIPIENT_CONFIRMATION', 'READY_FOR_DISPATCH') AND r.confirmation_state IN ('AWAITING_ATTEMPT', 'CONFIRMED'))
          OR (r.lane <> 'DOORSTEP' AND r.fulfilment_state = 'READY_FOR_DISPATCH'))
     AND r.committed_date = p_service_date
     AND NOT r.vendor_held AND NOT r.parcel_held;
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
-- The lock every change of a run takes first (the plan's section 3: the run, then the orders), so that its ETag is compared under it. FALSE where the
-- caller's grant shows no such run.
CREATE FUNCTION melarc.lock_delivery_run(p_run uuid) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
BEGIN
  IF melarc.principal_type() IS DISTINCT FROM 'STAFF'
     OR coalesce(pg_catalog.current_setting('melarc.authorization_key', true), '') NOT IN ('dispatch.run.sequence', 'dispatch.run.assign') THEN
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
-- THE SEQUENCE (openapi.yaml `setDeliveryStopOrder`): every stop of a draft, once, numbered as listed, in one statement (the unique place is
-- deferred). No state, no claim and no order is touched.
CREATE FUNCTION melarc.set_delivery_stop_order(p_run uuid, p_stop_ids uuid[]) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  held text;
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
  IF (SELECT pg_catalog.array_agg(s.id ORDER BY s.id) FROM public.delivery_stop AS s WHERE s.delivery_run_id = p_run)
     IS DISTINCT FROM (SELECT pg_catalog.array_agg(x.id ORDER BY x.id) FROM pg_catalog.unnest(p_stop_ids) AS x(id)) THEN
    RAISE EXCEPTION 'the sequence names every stop of the run once' USING ERRCODE = '23514', DETAIL = 'reason=VALIDATION_FAILED', HINT = 'rule=incomplete';
  END IF;
  UPDATE public.delivery_stop AS s SET sequence = placed.position
    FROM pg_catalog.unnest(p_stop_ids) WITH ORDINALITY AS placed(id, position)
   WHERE s.id = placed.id AND s.delivery_run_id = p_run;
END
$$;
--> statement-breakpoint
ALTER FUNCTION melarc.set_delivery_stop_order(uuid, uuid[]) OWNER TO melarc_owner;
--> statement-breakpoint
REVOKE ALL ON FUNCTION melarc.set_delivery_stop_order(uuid, uuid[]) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION melarc.set_delivery_stop_order(uuid, uuid[]) TO melarc_api_runtime;
--> statement-breakpoint
-- THE RIDER (openapi.yaml `assignDeliveryRider`): an ACTIVE rider of the run's hub, on a draft. FALSE where the run already has that rider: nothing
-- is written. A rider the caller cannot see, one that does not exist, one that is not active and one of another hub are one answer.
CREATE FUNCTION melarc.assign_delivery_rider(p_run uuid, p_rider uuid) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  held text;
  hub uuid;
  current_rider uuid;
BEGIN
  IF melarc.principal_type() IS DISTINCT FROM 'STAFF'
     OR coalesce(pg_catalog.current_setting('melarc.authorization_key', true), '') <> 'dispatch.run.assign' THEN
    RAISE EXCEPTION 'a rider is assigned by staff under its key' USING ERRCODE = '42501';
  END IF;
  SELECT r.state, r.responsible_hub_id, r.assigned_rider_id INTO held, hub, current_rider FROM public.delivery_run AS r
   WHERE r.id = p_run AND (melarc.hub_scope_mode() = 'ALL' OR r.responsible_hub_id = ANY (melarc.authorized_hub_ids()))
     FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'no such delivery run' USING ERRCODE = '23514', DETAIL = 'reason=NOT_FOUND', HINT = 'rule=no_run';
  END IF;
  IF held <> 'DRAFT' THEN
    RAISE EXCEPTION 'a rider is assigned to a draft' USING ERRCODE = '23514', DETAIL = 'reason=STATE_CONFLICT', HINT = 'rule=not_draft';
  END IF;
  IF current_rider IS NOT DISTINCT FROM p_rider THEN
    RETURN false;
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.rider_identity AS i WHERE i.id = p_rider AND i.status = 'ACTIVE' AND i.primary_hub_id = hub) THEN
    RAISE EXCEPTION 'the rider is not available for this run' USING ERRCODE = '23514', DETAIL = 'reason=RIDER_UNAVAILABLE', HINT = 'rule=rider_unavailable';
  END IF;
  UPDATE public.delivery_run SET assigned_rider_id = p_rider, assigned_at = pg_catalog.clock_timestamp() WHERE id = p_run;
  RETURN true;
END
$$;
--> statement-breakpoint
ALTER FUNCTION melarc.assign_delivery_rider(uuid, uuid) OWNER TO melarc_owner;
--> statement-breakpoint
REVOKE ALL ON FUNCTION melarc.assign_delivery_rider(uuid, uuid) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION melarc.assign_delivery_rider(uuid, uuid) TO melarc_api_runtime;
--> statement-breakpoint
-- The assigned rider's pickups of the run's date at the run's hub (R6.1: shown beside the load, never a rule): the stops still to be worked and the
-- parcels their requests declared. Two counts and nothing of a request.
CREATE FUNCTION melarc.rider_day_pickups(p_hub uuid, p_rider uuid, p_date date)
RETURNS TABLE (stop_count integer, declared_package_count integer)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  previous_type text := coalesce(pg_catalog.current_setting('melarc.principal_type', true), '');
  previous_capability text := coalesce(pg_catalog.current_setting('melarc.task_capability', true), '');
BEGIN
  IF melarc.principal_type() IS DISTINCT FROM 'STAFF'
     OR coalesce(pg_catalog.current_setting('melarc.authorization_key', true), '') NOT IN ('dispatch.read', 'dispatch.run.create', 'dispatch.run.sequence', 'dispatch.run.assign')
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
-- THE END OF THE OPERATING DAY (D-02-38; the plan's section C1 item 13): the instant of the hub's day on a service date, from the hub's setting
-- `delivery_operating_day_end` (HH:MM, Africa/Accra). **No default and no midnight**: unset, it refuses, so that whatever consumes it stays closed
-- until the Product Owner sets it. Approval, receipt and expiry (D1, D2, C5) are its consumers; none exists yet.
CREATE FUNCTION melarc.operating_day_closes_at(p_hub uuid, p_service_date date) RETURNS timestamptz
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  previous_type text := coalesce(pg_catalog.current_setting('melarc.principal_type', true), '');
  previous_capability text := coalesce(pg_catalog.current_setting('melarc.task_capability', true), '');
  kept jsonb;
BEGIN
  PERFORM pg_catalog.set_config('melarc.principal_type', 'SYSTEM', true);
  PERFORM pg_catalog.set_config('melarc.task_capability', 'configuration', true);
  SELECT h.value INTO kept FROM public.hub_setting AS h
   WHERE h.hub_id = p_hub AND h.setting_key = 'delivery_operating_day_end' AND h.scope_ref = '' AND h.effective_from <= pg_catalog.transaction_timestamp()
   ORDER BY h.effective_from DESC, h.version DESC LIMIT 1;
  PERFORM pg_catalog.set_config('melarc.principal_type', previous_type, true);
  PERFORM pg_catalog.set_config('melarc.task_capability', previous_capability, true);
  IF kept IS NULL THEN
    RAISE EXCEPTION 'the end of the operating day is not set for this hub' USING ERRCODE = '23514', DETAIL = 'reason=SETTING_MISSING', HINT = 'rule=operating_day_end';
  END IF;
  IF pg_catalog.jsonb_typeof(kept) <> 'string' OR (kept #>> '{}') !~ '^([01][0-9]|2[0-3]):[0-5][0-9]$' THEN
    RAISE EXCEPTION 'the end of the operating day is not a time of day' USING ERRCODE = '23514', DETAIL = 'reason=SETTING_INVALID', HINT = 'rule=operating_day_end';
  END IF;
  RETURN (p_service_date + (kept #>> '{}')::time) AT TIME ZONE 'Africa/Accra';
END
$$;
--> statement-breakpoint
ALTER FUNCTION melarc.operating_day_closes_at(uuid, date) OWNER TO melarc_owner;
--> statement-breakpoint
REVOKE ALL ON FUNCTION melarc.operating_day_closes_at(uuid, date) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION melarc.operating_day_closes_at(uuid, date) TO melarc_owner;
--> statement-breakpoint
-- The rider's record as 0067 let staff read it, and one key more: assigning a rider to a delivery run reads the rider's status and hub.
DROP POLICY "rider_identity_staff_read" ON "rider_identity";
--> statement-breakpoint
CREATE POLICY "rider_identity_staff_read" ON "rider_identity" FOR SELECT USING (
  CASE melarc.principal_type()
    WHEN 'STAFF' THEN current_setting('melarc.authorization_key', true) IN ('dispatch.read', 'staff.device.register', 'staff.device.reregister', 'staff.device.revoke', 'pickup.manifest.assign', 'pickup.manifest.dispatch', 'fleet.custody.initiate', 'dispatch.run.assign')
      AND (melarc.hub_scope_mode() = 'ALL' OR primary_hub_id = ANY (melarc.authorized_hub_ids()))
    ELSE false
  END
);

--> statement-breakpoint
-- THE CARD, restated from its definition (0194): the orders of the confirmations the caller reads, and now those of the stops it reads.
CREATE OR REPLACE FUNCTION melarc.delivery_cards(p_order_ids uuid[])
RETURNS TABLE (
  order_id uuid,
  order_code text,
  sender_name text,
  recipient_name text,
  recipient_phone text,
  destination jsonb,
  refined_location_note text,
  zone_name text,
  committed_date date,
  payer_intent text,
  recipient_minor bigint,
  size_class text,
  is_high_value boolean,
  is_serialized_goods boolean,
  parcel_photo_evidence_id uuid
)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  previous_type text := coalesce(pg_catalog.current_setting('melarc.principal_type', true), '');
  previous_capability text := coalesce(pg_catalog.current_setting('melarc.task_capability', true), '');
  visible uuid[];
  notes jsonb;
BEGIN
  IF melarc.principal_type() IS DISTINCT FROM 'STAFF' AND melarc.principal_type() IS DISTINCT FROM 'RIDER' THEN
    RAISE EXCEPTION 'a delivery card is read by staff or by the rider who holds the call' USING ERRCODE = '42501';
  END IF;
  -- As the caller: the confirmations it reads among those asked for (their policy holds the key, the hub and, for a rider, the call), with the
  -- landmark each call captured.
  SELECT pg_catalog.array_agg(c.order_id), pg_catalog.jsonb_object_agg(c.order_id::text, c.refined_location_note)
    INTO visible, notes
    FROM public.recipient_confirmation AS c
   WHERE c.order_id = ANY (coalesce(p_order_ids, ARRAY[]::uuid[]));
  -- And, as the caller, the orders of the stops it reads among those asked for (staff by the hubs of the grant; a rider of a dispatched run): an
  -- outbound order on a run has no call, and its card is the run's. A rider is shown a stop's card only once its run is dispatched: inside
  -- this function the owner's arm of the stop policy sees a rider's drafts, so the dispatched run is asked for here.
  SELECT pg_catalog.array_agg(DISTINCT seen.id) INTO visible
    FROM (SELECT pg_catalog.unnest(visible) AS id
           UNION ALL
          SELECT s.order_id FROM public.delivery_stop AS s
            JOIN public.delivery_run AS r ON r.id = s.delivery_run_id
           WHERE s.order_id = ANY (coalesce(p_order_ids, ARRAY[]::uuid[]))
             AND (melarc.principal_type() IS DISTINCT FROM 'RIDER' OR r.dispatched_at IS NOT NULL)) AS seen
   WHERE seen.id IS NOT NULL;
  IF visible IS NULL THEN
    RETURN;
  END IF;
  PERFORM pg_catalog.set_config('melarc.principal_type', 'SYSTEM', true);
  PERFORM pg_catalog.set_config('melarc.task_capability', 'delivery_card', true);
  RETURN QUERY
    SELECT o.id,
           o.code,
           coalesce(v.trading_name, v.legal_name, s.name),
           o.recipient ->> 'name',
           o.recipient ->> 'phone',
           terms.place -> 'location',
           notes ->> o.id::text,
           terms.place -> 'destination_zone_snapshot' ->> 'zone_name',
           commitment.committed_date,
           o.payer_allocation ->> 'payer_intent',
           (o.payer_allocation ->> 'recipient_minor')::bigint,
           o.size_class,
           o.is_high_value,
           o.is_serialized_goods,
           coalesce(p.door_photo_evidence_id, p.hub_photo_evidence_id)
      FROM public."order" AS o
      CROSS JOIN LATERAL (SELECT melarc.order_terms_in_force(o.id) AS place) AS terms
      LEFT JOIN LATERAL (SELECT d.committed_date FROM public.delivery_commitment AS d
                          WHERE d.order_id = o.id AND d.superseded_at IS NULL ORDER BY d.sequence DESC LIMIT 1) AS commitment ON true
      LEFT JOIN public.vendor_organization AS v ON v.id = o.vendor_organization_id
      LEFT JOIN public.ad_hoc_sender AS s ON s.id = o.ad_hoc_sender_id
      LEFT JOIN public.intake_parcel AS p ON p.id = o.intake_parcel_id
     WHERE o.id = ANY (visible)
     ORDER BY o.id;
  PERFORM pg_catalog.set_config('melarc.principal_type', previous_type, true);
  PERFORM pg_catalog.set_config('melarc.task_capability', previous_capability, true);
  RETURN;
END
$$;
--> statement-breakpoint
ALTER FUNCTION melarc.delivery_cards(uuid[]) OWNER TO melarc_owner;
--> statement-breakpoint
REVOKE ALL ON FUNCTION melarc.delivery_cards(uuid[]) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION melarc.delivery_cards(uuid[]) TO melarc_api_runtime;
