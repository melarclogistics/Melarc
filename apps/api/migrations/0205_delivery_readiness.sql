CREATE TABLE "motorcycle_allocation" (
	"id" uuid PRIMARY KEY NOT NULL,
	"registration" text NOT NULL,
	"rider_id" uuid NOT NULL,
	"responsible_hub_id" uuid NOT NULL,
	"allocated_on" date NOT NULL,
	"allocated_at" timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
	"allocated_by_actor_type" text NOT NULL,
	"allocated_by" uuid NOT NULL,
	"released_on" date,
	"released_at" timestamp with time zone,
	"released_by_actor_type" text,
	"released_by" uuid,
	"release_reason" text,
	CONSTRAINT "motorcycle_allocation_registration_grammar" CHECK ("motorcycle_allocation"."registration" ~ '^[A-Z0-9]{2,16}$'),
	CONSTRAINT "motorcycle_allocation_actor_closed" CHECK ("motorcycle_allocation"."allocated_by_actor_type" IN ('RIDER', 'STAFF') AND ("motorcycle_allocation"."released_by_actor_type" IS NULL OR "motorcycle_allocation"."released_by_actor_type" IN ('RIDER', 'STAFF'))),
	CONSTRAINT "motorcycle_allocation_release_whole" CHECK (("motorcycle_allocation"."released_at" IS NULL) = ("motorcycle_allocation"."released_on" IS NULL) AND ("motorcycle_allocation"."released_at" IS NULL) = ("motorcycle_allocation"."released_by_actor_type" IS NULL) AND ("motorcycle_allocation"."released_at" IS NULL) = ("motorcycle_allocation"."released_by" IS NULL) AND ("motorcycle_allocation"."released_at" IS NULL) = ("motorcycle_allocation"."release_reason" IS NULL)),
	CONSTRAINT "motorcycle_allocation_reason_closed" CHECK ("motorcycle_allocation"."release_reason" IS NULL OR "motorcycle_allocation"."release_reason" IN ('RETURNED', 'SUBSTITUTED'))
);
--> statement-breakpoint
CREATE TABLE "motorcycle_report" (
	"id" uuid PRIMARY KEY NOT NULL,
	"registration" text NOT NULL,
	"responsible_hub_id" uuid NOT NULL,
	"reference" text NOT NULL,
	"description" text NOT NULL,
	"reported_by_actor_type" text NOT NULL,
	"reported_by" uuid NOT NULL,
	"reported_at" timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
	"cleared_at" timestamp with time zone,
	"cleared_by" uuid,
	"clear_reason" text,
	"version" integer DEFAULT 1 NOT NULL,
	CONSTRAINT "motorcycle_report_registration_grammar" CHECK ("motorcycle_report"."registration" ~ '^[A-Z0-9]{2,16}$'),
	CONSTRAINT "motorcycle_report_reference_not_blank" CHECK (length(btrim("motorcycle_report"."reference")) > 0),
	CONSTRAINT "motorcycle_report_description_not_blank" CHECK (length(btrim("motorcycle_report"."description")) > 0),
	CONSTRAINT "motorcycle_report_actor_closed" CHECK ("motorcycle_report"."reported_by_actor_type" IN ('RIDER', 'STAFF')),
	CONSTRAINT "motorcycle_report_clear_whole" CHECK (("motorcycle_report"."cleared_at" IS NULL) = ("motorcycle_report"."cleared_by" IS NULL) AND ("motorcycle_report"."cleared_at" IS NULL) = ("motorcycle_report"."clear_reason" IS NULL) AND ("motorcycle_report"."clear_reason" IS NULL OR length(btrim("motorcycle_report"."clear_reason")) > 0))
);
--> statement-breakpoint
CREATE TABLE "rider_day_readiness" (
	"id" uuid PRIMARY KEY NOT NULL,
	"rider_id" uuid NOT NULL,
	"responsible_hub_id" uuid NOT NULL,
	"service_date" date NOT NULL,
	"status" text NOT NULL,
	"motorcycle_registration" text,
	"motorcycle_serviceable" boolean,
	"note" text,
	"recorded_by_actor_type" text NOT NULL,
	"recorded_by" uuid NOT NULL,
	"recorded_at" timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
	"version" integer DEFAULT 1 NOT NULL,
	CONSTRAINT "rider_day_readiness_status_closed" CHECK ("rider_day_readiness"."status" IN ('CHECKED_IN', 'NOT_AVAILABLE')),
	CONSTRAINT "rider_day_readiness_actor_closed" CHECK ("rider_day_readiness"."recorded_by_actor_type" IN ('RIDER', 'STAFF')),
	CONSTRAINT "rider_day_readiness_registration_grammar" CHECK ("rider_day_readiness"."motorcycle_registration" IS NULL OR "rider_day_readiness"."motorcycle_registration" ~ '^[A-Z0-9]{2,16}$'),
	CONSTRAINT "rider_day_readiness_check_of_a_bike" CHECK ("rider_day_readiness"."motorcycle_serviceable" IS NULL OR "rider_day_readiness"."motorcycle_registration" IS NOT NULL)
);
--> statement-breakpoint
ALTER TABLE "audit_event" DROP CONSTRAINT "audit_event_object_type_closed";--> statement-breakpoint
ALTER TABLE "motorcycle_allocation" ADD CONSTRAINT "motorcycle_allocation_rider_fkey" FOREIGN KEY ("rider_id") REFERENCES "public"."rider_identity"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "motorcycle_allocation" ADD CONSTRAINT "motorcycle_allocation_hub_fkey" FOREIGN KEY ("responsible_hub_id") REFERENCES "public"."hub"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "motorcycle_report" ADD CONSTRAINT "motorcycle_report_hub_fkey" FOREIGN KEY ("responsible_hub_id") REFERENCES "public"."hub"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "rider_day_readiness" ADD CONSTRAINT "rider_day_readiness_rider_fkey" FOREIGN KEY ("rider_id") REFERENCES "public"."rider_identity"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "rider_day_readiness" ADD CONSTRAINT "rider_day_readiness_hub_fkey" FOREIGN KEY ("responsible_hub_id") REFERENCES "public"."hub"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "motorcycle_allocation_one_rider_per_bike" ON "motorcycle_allocation" USING btree ("registration") WHERE "motorcycle_allocation"."released_at" IS NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "motorcycle_allocation_one_bike_per_rider" ON "motorcycle_allocation" USING btree ("rider_id") WHERE "motorcycle_allocation"."released_at" IS NULL;--> statement-breakpoint
CREATE INDEX "motorcycle_allocation_rider_idx" ON "motorcycle_allocation" USING btree ("rider_id","released_on");--> statement-breakpoint
CREATE INDEX "motorcycle_report_open_idx" ON "motorcycle_report" USING btree ("registration") WHERE "motorcycle_report"."cleared_at" IS NULL;--> statement-breakpoint
CREATE INDEX "motorcycle_report_hub_idx" ON "motorcycle_report" USING btree ("responsible_hub_id","reported_at");--> statement-breakpoint
CREATE UNIQUE INDEX "rider_day_readiness_rider_date_key" ON "rider_day_readiness" USING btree ("rider_id","service_date");--> statement-breakpoint
CREATE INDEX "rider_day_readiness_hub_idx" ON "rider_day_readiness" USING btree ("responsible_hub_id","service_date");--> statement-breakpoint
ALTER TABLE "audit_event" ADD CONSTRAINT "audit_event_object_type_closed" CHECK ("audit_event"."object_type" IN ('StaffIdentity', 'RiderIdentity', 'VendorAccount', 'VendorCredential', 'Session', 'MfaFactor', 'MfaChallenge', 'RiderSignInChallenge', 'SetupGrant', 'RecoveryRequest', 'RegisteredDevice', 'HUB', 'PickupRequest', 'AdHocSender', 'PickupManifest', 'PickupStop', 'CollectionRecord', 'CollectionHandshake', 'CollectionDispute', 'RunCustodyHandover', 'PickupIntake', 'Order', 'PayerCorrection', 'Evidence', 'RoleBundle', 'FixedPermissionPolicy', 'VendorOrganization', 'VendorPickupLocation', 'VendorAccountAllowance', 'VendorSuspension', 'VendorSuspensionHold', 'SecurityRiskHold', 'BundleChange', 'AdHocSenderBlock', 'DeliveryRun', 'DeliveryStop', 'MotorcycleReport'));
--> statement-breakpoint
-- SLICE-002, task C4: RELEASE, READINESS AND THE RIDER'S PLAN (features/dispatch/delivery-run-build.md; the owner's rounds R3 §3.1, §3.2 and §3.4·8,
-- R4 §4.4.1, R6 §6.1). Applied as melarc_migration_elevated, a member of melarc_owner (MIGRATION_AND_SEEDING.md section 5.1). Above: the check-in
-- of a rider for a day, the allocation of a shared motorcycle and the report that blocks one; the audit's object type of a report.
--
--   * One readiness verdict, every failure together (`melarc.rider_readiness_rows`), asked at release here and by the approval, receipt and start
--     of tasks D1 to D3: an ACTIVE rider, checked in that day, with an ACTIVE registered device and a motorcycle of the pool that carries no open
--     report and passed the day's manual check.
--   * The motorcycle is allocated, never owned: at most one live allocation for a bike and one for a rider, across days. A change of bike is a
--     substitution, made under `dispatch.motorcycle.substitute`; a rider takes the bike it names only while it holds none and gave none back today.
--   * A report blocks its bike at once, for everybody; only `dispatch.motorcycle.clear` clears it.
--   * The release is written once: the rider's calls begin (melarc.rider_holds_call, 0203). A rider changed on a released run must be ready.
--   * A rider reads its assigned draft through definer readers (the phone number only once released), and reorders its pending stops.

ALTER TABLE "rider_day_readiness" OWNER TO melarc_owner;
--> statement-breakpoint
ALTER TABLE "rider_day_readiness" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "rider_day_readiness" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "motorcycle_allocation" OWNER TO melarc_owner;
--> statement-breakpoint
ALTER TABLE "motorcycle_allocation" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "motorcycle_allocation" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "motorcycle_report" OWNER TO melarc_owner;
--> statement-breakpoint
ALTER TABLE "motorcycle_report" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "motorcycle_report" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
GRANT SELECT ON "rider_day_readiness" TO melarc_api_runtime;
--> statement-breakpoint
GRANT SELECT ON "motorcycle_allocation" TO melarc_api_runtime;
--> statement-breakpoint
GRANT SELECT ON "motorcycle_report" TO melarc_api_runtime;
--> statement-breakpoint
-- Staff by the hubs of the grant under a key of the dispatch domain; a rider its own check-ins and allocations and the reports it made. The
-- verdict reads them all, as the system and as the owner: a bike is shared, so a report of another hub still blocks it.
CREATE POLICY "rider_day_readiness_read" ON "rider_day_readiness" FOR SELECT USING (
  CASE melarc.principal_type()
    WHEN 'STAFF' THEN split_part(coalesce(current_setting('melarc.authorization_key', true), ''), '.', 1) IN ('dispatch') AND (melarc.hub_scope_mode() = 'ALL' OR "rider_day_readiness"."responsible_hub_id" = ANY (melarc.authorized_hub_ids()))
    WHEN 'RIDER' THEN split_part(coalesce(current_setting('melarc.authorization_key', true), ''), '.', 1) IN ('dispatch') AND "rider_day_readiness"."rider_id" = melarc.current_rider_id()
    WHEN 'SYSTEM' THEN melarc.task_capability() = 'rider_readiness' AND current_user = 'melarc_owner'
    ELSE false
  END
);
--> statement-breakpoint
CREATE POLICY "motorcycle_allocation_read" ON "motorcycle_allocation" FOR SELECT USING (
  CASE melarc.principal_type()
    WHEN 'STAFF' THEN split_part(coalesce(current_setting('melarc.authorization_key', true), ''), '.', 1) IN ('dispatch') AND (melarc.hub_scope_mode() = 'ALL' OR "motorcycle_allocation"."responsible_hub_id" = ANY (melarc.authorized_hub_ids()))
    WHEN 'RIDER' THEN split_part(coalesce(current_setting('melarc.authorization_key', true), ''), '.', 1) IN ('dispatch') AND "motorcycle_allocation"."rider_id" = melarc.current_rider_id()
    WHEN 'SYSTEM' THEN melarc.task_capability() = 'rider_readiness' AND current_user = 'melarc_owner'
    ELSE false
  END
);
--> statement-breakpoint
CREATE POLICY "motorcycle_report_read" ON "motorcycle_report" FOR SELECT USING (
  CASE melarc.principal_type()
    WHEN 'STAFF' THEN split_part(coalesce(current_setting('melarc.authorization_key', true), ''), '.', 1) IN ('dispatch') AND (melarc.hub_scope_mode() = 'ALL' OR "motorcycle_report"."responsible_hub_id" = ANY (melarc.authorized_hub_ids()))
    WHEN 'RIDER' THEN split_part(coalesce(current_setting('melarc.authorization_key', true), ''), '.', 1) IN ('dispatch') AND "motorcycle_report"."reported_by" = melarc.current_rider_id()
    WHEN 'SYSTEM' THEN melarc.task_capability() = 'rider_readiness' AND current_user = 'melarc_owner'
    ELSE false
  END
);
--> statement-breakpoint
CREATE POLICY "motorcycle_report_probe" ON "motorcycle_report" FOR SELECT USING (melarc.principal_type() = 'STAFF' AND id = melarc.scope_probe_id());
--> statement-breakpoint
-- The writes, from the owner's functions alone: staff under the key of the act in a hub of the grant, a rider for itself.
CREATE POLICY "rider_day_readiness_insert" ON "rider_day_readiness" FOR INSERT WITH CHECK (
  CASE melarc.principal_type()
    WHEN 'STAFF' THEN current_user = 'melarc_owner' AND coalesce(current_setting('melarc.authorization_key', true), '') IN ('dispatch.readiness.record', 'dispatch.motorcycle.substitute') AND (melarc.hub_scope_mode() = 'ALL' OR "rider_day_readiness"."responsible_hub_id" = ANY (melarc.authorized_hub_ids())) AND "rider_day_readiness"."recorded_by" = melarc.current_principal_id()
    WHEN 'RIDER' THEN current_user = 'melarc_owner' AND coalesce(current_setting('melarc.authorization_key', true), '') = 'dispatch.readiness.record' AND "rider_day_readiness"."rider_id" = melarc.current_rider_id() AND "rider_day_readiness"."recorded_by" = melarc.current_principal_id()
    ELSE false
  END
);
--> statement-breakpoint
CREATE POLICY "rider_day_readiness_update" ON "rider_day_readiness" FOR UPDATE USING (
  CASE melarc.principal_type()
    WHEN 'STAFF' THEN current_user = 'melarc_owner' AND coalesce(current_setting('melarc.authorization_key', true), '') IN ('dispatch.readiness.record', 'dispatch.motorcycle.substitute') AND (melarc.hub_scope_mode() = 'ALL' OR "rider_day_readiness"."responsible_hub_id" = ANY (melarc.authorized_hub_ids()))
    WHEN 'RIDER' THEN current_user = 'melarc_owner' AND coalesce(current_setting('melarc.authorization_key', true), '') = 'dispatch.readiness.record' AND "rider_day_readiness"."rider_id" = melarc.current_rider_id()
    ELSE false
  END
);
--> statement-breakpoint
CREATE POLICY "motorcycle_allocation_insert" ON "motorcycle_allocation" FOR INSERT WITH CHECK (
  CASE melarc.principal_type()
    WHEN 'STAFF' THEN current_user = 'melarc_owner' AND coalesce(current_setting('melarc.authorization_key', true), '') IN ('dispatch.readiness.record', 'dispatch.motorcycle.substitute') AND (melarc.hub_scope_mode() = 'ALL' OR "motorcycle_allocation"."responsible_hub_id" = ANY (melarc.authorized_hub_ids())) AND "motorcycle_allocation"."allocated_by" = melarc.current_principal_id()
    WHEN 'RIDER' THEN current_user = 'melarc_owner' AND coalesce(current_setting('melarc.authorization_key', true), '') = 'dispatch.readiness.record' AND "motorcycle_allocation"."rider_id" = melarc.current_rider_id() AND "motorcycle_allocation"."allocated_by" = melarc.current_principal_id()
    ELSE false
  END
);
--> statement-breakpoint
-- A bike is given back or substituted by staff alone: a rider has no update of an allocation.
CREATE POLICY "motorcycle_allocation_release" ON "motorcycle_allocation" FOR UPDATE USING (
  CASE melarc.principal_type()
    WHEN 'STAFF' THEN current_user = 'melarc_owner' AND coalesce(current_setting('melarc.authorization_key', true), '') IN ('dispatch.readiness.record', 'dispatch.motorcycle.substitute') AND (melarc.hub_scope_mode() = 'ALL' OR "motorcycle_allocation"."responsible_hub_id" = ANY (melarc.authorized_hub_ids()))
    ELSE false
  END
);
--> statement-breakpoint
CREATE POLICY "motorcycle_report_insert" ON "motorcycle_report" FOR INSERT WITH CHECK (
  CASE melarc.principal_type()
    WHEN 'STAFF' THEN current_user = 'melarc_owner' AND coalesce(current_setting('melarc.authorization_key', true), '') = 'dispatch.readiness.record' AND (melarc.hub_scope_mode() = 'ALL' OR "motorcycle_report"."responsible_hub_id" = ANY (melarc.authorized_hub_ids())) AND "motorcycle_report"."reported_by" = melarc.current_principal_id()
    WHEN 'RIDER' THEN current_user = 'melarc_owner' AND coalesce(current_setting('melarc.authorization_key', true), '') = 'dispatch.readiness.record' AND "motorcycle_report"."reported_by" = melarc.current_rider_id()
    ELSE false
  END
);
--> statement-breakpoint
CREATE POLICY "motorcycle_report_clear" ON "motorcycle_report" FOR UPDATE USING (
  CASE melarc.principal_type()
    WHEN 'STAFF' THEN current_user = 'melarc_owner' AND coalesce(current_setting('melarc.authorization_key', true), '') = 'dispatch.motorcycle.clear' AND (melarc.hub_scope_mode() = 'ALL' OR "motorcycle_report"."responsible_hub_id" = ANY (melarc.authorized_hub_ids()))
    ELSE false
  END
);
--> statement-breakpoint
CREATE POLICY "rider_identity_readiness_read" ON "rider_identity" FOR SELECT USING (
  CASE melarc.principal_type()
    WHEN 'SYSTEM' THEN melarc.task_capability() = 'rider_readiness' AND current_user = 'melarc_owner'
    ELSE false
  END
);
--> statement-breakpoint
CREATE POLICY "registered_device_readiness_read" ON "registered_device" FOR SELECT USING (
  CASE melarc.principal_type()
    WHEN 'SYSTEM' THEN melarc.task_capability() = 'rider_readiness' AND current_user = 'melarc_owner'
    ELSE false
  END
);
--> statement-breakpoint
-- History, for every writer: nothing is removed; an allocation is given back once; a report keeps what was said and is cleared once.
CREATE FUNCTION melarc.motorcycle_allocation_kept() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'a motorcycle allocation is never removed' USING ERRCODE = '23514';
  END IF;
  IF OLD.released_at IS NOT NULL
     OR (pg_catalog.to_jsonb(NEW) - ARRAY['released_on', 'released_at', 'released_by_actor_type', 'released_by', 'release_reason'])
        IS DISTINCT FROM (pg_catalog.to_jsonb(OLD) - ARRAY['released_on', 'released_at', 'released_by_actor_type', 'released_by', 'release_reason']) THEN
    RAISE EXCEPTION 'a motorcycle allocation is given back once and otherwise unchanged' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
ALTER FUNCTION melarc.motorcycle_allocation_kept() OWNER TO melarc_owner;
--> statement-breakpoint
REVOKE ALL ON FUNCTION melarc.motorcycle_allocation_kept() FROM PUBLIC;
--> statement-breakpoint
CREATE TRIGGER "motorcycle_allocation_kept" BEFORE UPDATE OR DELETE ON "motorcycle_allocation"
  FOR EACH ROW EXECUTE FUNCTION melarc.motorcycle_allocation_kept();
--> statement-breakpoint
CREATE FUNCTION melarc.motorcycle_report_kept() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'a motorcycle report is never removed' USING ERRCODE = '23514';
  END IF;
  IF OLD.cleared_at IS NOT NULL
     OR (pg_catalog.to_jsonb(NEW) - ARRAY['cleared_at', 'cleared_by', 'clear_reason', 'version'])
        IS DISTINCT FROM (pg_catalog.to_jsonb(OLD) - ARRAY['cleared_at', 'cleared_by', 'clear_reason', 'version']) THEN
    RAISE EXCEPTION 'a motorcycle report is cleared once and otherwise unchanged' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
ALTER FUNCTION melarc.motorcycle_report_kept() OWNER TO melarc_owner;
--> statement-breakpoint
REVOKE ALL ON FUNCTION melarc.motorcycle_report_kept() FROM PUBLIC;
--> statement-breakpoint
CREATE TRIGGER "motorcycle_report_kept" BEFORE UPDATE OR DELETE ON "motorcycle_report"
  FOR EACH ROW EXECUTE FUNCTION melarc.motorcycle_report_kept();
--> statement-breakpoint
-- THE VERDICT, every failure together (for the functions below, which set the capability). Empty means ready.
CREATE FUNCTION melarc.rider_readiness_rows(p_rider uuid, p_date date) RETURNS text[]
LANGUAGE sql STABLE SET search_path = pg_catalog, pg_temp AS $$
  SELECT pg_catalog.array_remove(ARRAY[
           CASE WHEN NOT EXISTS (SELECT 1 FROM public.rider_identity AS i WHERE i.id = p_rider AND i.status = 'ACTIVE')
                THEN 'rider_not_active' END,
           CASE WHEN NOT EXISTS (SELECT 1 FROM public.rider_day_readiness AS c
                                  WHERE c.rider_id = p_rider AND c.service_date = p_date AND c.status = 'CHECKED_IN')
                THEN 'not_checked_in' END,
           CASE WHEN NOT EXISTS (SELECT 1 FROM public.registered_device AS d
                                  WHERE d.rider_identity_id = p_rider AND d.principal_type = 'RIDER' AND d.status = 'ACTIVE')
                THEN 'no_device' END,
           CASE WHEN bike.registration IS NULL THEN 'no_motorcycle' END,
           CASE WHEN EXISTS (SELECT 1 FROM public.motorcycle_report AS r WHERE r.registration = bike.registration AND r.cleared_at IS NULL)
                THEN 'motorcycle_reported' END,
           CASE WHEN bike.registration IS NOT NULL AND NOT EXISTS (
                  SELECT 1 FROM public.rider_day_readiness AS c
                   WHERE c.rider_id = p_rider AND c.service_date = p_date AND c.status = 'CHECKED_IN'
                     AND c.motorcycle_registration = bike.registration AND c.motorcycle_serviceable)
                THEN 'motorcycle_not_checked' END
         ]::text[], NULL)
    FROM (SELECT (SELECT a.registration FROM public.motorcycle_allocation AS a
                   WHERE a.rider_id = p_rider AND a.released_at IS NULL) AS registration) AS bike
$$;
--> statement-breakpoint
ALTER FUNCTION melarc.rider_readiness_rows(uuid, date) OWNER TO melarc_owner;
--> statement-breakpoint
REVOKE ALL ON FUNCTION melarc.rider_readiness_rows(uuid, date) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION melarc.rider_readiness_rows(uuid, date) TO melarc_owner;
--> statement-breakpoint
-- The hub of a rider the caller may act on: staff under a key of the dispatch domain for a rider of a hub of the grant; a rider for itself.
CREATE FUNCTION melarc.rider_in_reach(p_rider uuid) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  previous_type text := coalesce(pg_catalog.current_setting('melarc.principal_type', true), '');
  previous_capability text := coalesce(pg_catalog.current_setting('melarc.task_capability', true), '');
  caller text := melarc.principal_type();
  hub uuid;
BEGIN
  IF caller IS NULL OR caller NOT IN ('STAFF', 'RIDER')
     OR pg_catalog.split_part(coalesce(pg_catalog.current_setting('melarc.authorization_key', true), ''), '.', 1) <> 'dispatch' THEN
    RAISE EXCEPTION 'a rider''s readiness is reached by staff or by the rider, under a key of dispatch' USING ERRCODE = '42501';
  END IF;
  IF caller = 'RIDER' AND p_rider IS DISTINCT FROM melarc.current_rider_id() THEN
    RETURN NULL;
  END IF;
  PERFORM pg_catalog.set_config('melarc.principal_type', 'SYSTEM', true);
  PERFORM pg_catalog.set_config('melarc.task_capability', 'rider_readiness', true);
  SELECT i.primary_hub_id INTO hub FROM public.rider_identity AS i WHERE i.id = p_rider;
  PERFORM pg_catalog.set_config('melarc.principal_type', previous_type, true);
  PERFORM pg_catalog.set_config('melarc.task_capability', previous_capability, true);
  IF caller = 'STAFF' AND NOT (melarc.hub_scope_mode() = 'ALL' OR hub = ANY (melarc.authorized_hub_ids())) THEN
    RETURN NULL;
  END IF;
  RETURN hub;
END
$$;
--> statement-breakpoint
ALTER FUNCTION melarc.rider_in_reach(uuid) OWNER TO melarc_owner;
--> statement-breakpoint
REVOKE ALL ON FUNCTION melarc.rider_in_reach(uuid) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION melarc.rider_in_reach(uuid) TO melarc_owner;
--> statement-breakpoint
-- The verdict of a rider in reach; NULL where the rider is not.
CREATE FUNCTION melarc.rider_readiness_failures(p_rider uuid, p_date date) RETURNS text[]
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  previous_type text := coalesce(pg_catalog.current_setting('melarc.principal_type', true), '');
  previous_capability text := coalesce(pg_catalog.current_setting('melarc.task_capability', true), '');
  failures text[];
BEGIN
  IF melarc.rider_in_reach(p_rider) IS NULL THEN
    RETURN NULL;
  END IF;
  PERFORM pg_catalog.set_config('melarc.principal_type', 'SYSTEM', true);
  PERFORM pg_catalog.set_config('melarc.task_capability', 'rider_readiness', true);
  failures := melarc.rider_readiness_rows(p_rider, p_date);
  PERFORM pg_catalog.set_config('melarc.principal_type', previous_type, true);
  PERFORM pg_catalog.set_config('melarc.task_capability', previous_capability, true);
  RETURN failures;
END
$$;
--> statement-breakpoint
ALTER FUNCTION melarc.rider_readiness_failures(uuid, date) OWNER TO melarc_owner;
--> statement-breakpoint
REVOKE ALL ON FUNCTION melarc.rider_readiness_failures(uuid, date) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION melarc.rider_readiness_failures(uuid, date) TO melarc_api_runtime;
--> statement-breakpoint
-- THE CHECK-IN AND THE BIKE OF THE DAY (openapi.yaml `recordRiderReadiness`). p_change: 'KEEP' the bike held, 'SET' the one named, 'RETURN' the
-- one held. A bike the rider did not hold before is a substitution where the rider holds another or gave one back today: it takes the
-- substitution key, and a rider never makes it. The check-in is for today (Africa/Accra) alone: a presence and an inspection cannot be recorded
-- for a day that has not come.
CREATE FUNCTION melarc.record_rider_readiness(
  p_id uuid,
  p_allocation_id uuid,
  p_rider uuid,
  p_date date,
  p_status text,
  p_change text,
  p_registration text,
  p_serviceable boolean,
  p_note text
)
RETURNS TABLE (hub_id uuid, registration text, previous_registration text, corrected boolean)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  previous_type text := coalesce(pg_catalog.current_setting('melarc.principal_type', true), '');
  previous_capability text := coalesce(pg_catalog.current_setting('melarc.task_capability', true), '');
  caller text := melarc.principal_type();
  key text := coalesce(pg_catalog.current_setting('melarc.authorization_key', true), '');
  today date := (pg_catalog.transaction_timestamp() AT TIME ZONE 'Africa/Accra')::date;
  hub uuid;
  held text;
  held_id uuid;
  gave_back boolean;
  blocked boolean;
  now_held text;
  existed boolean;
BEGIN
  IF NOT ((caller = 'STAFF' AND key IN ('dispatch.readiness.record', 'dispatch.motorcycle.substitute'))
          OR (caller = 'RIDER' AND key = 'dispatch.readiness.record' AND p_rider IS NOT DISTINCT FROM melarc.current_rider_id())) THEN
    RAISE EXCEPTION 'a rider''s check-in is recorded by staff of its hub or by the rider itself' USING ERRCODE = '42501';
  END IF;
  hub := melarc.rider_in_reach(p_rider);
  IF hub IS NULL THEN
    RAISE EXCEPTION 'no such rider' USING ERRCODE = '23514', DETAIL = 'reason=NOT_FOUND', HINT = 'rule=no_rider';
  END IF;
  IF p_date IS DISTINCT FROM today THEN
    RAISE EXCEPTION 'a check-in is of today' USING ERRCODE = '23514', DETAIL = 'reason=SERVICE_DATE_NOT_PERMITTED', HINT = 'rule=not_today';
  END IF;
  IF p_change IS NULL OR p_change NOT IN ('KEEP', 'SET', 'RETURN') OR (p_change = 'SET') IS DISTINCT FROM (p_registration IS NOT NULL) THEN
    RAISE EXCEPTION 'the bike is kept, named or given back' USING ERRCODE = '23514', DETAIL = 'reason=VALIDATION_FAILED', HINT = 'rule=motorcycle';
  END IF;

  PERFORM pg_catalog.set_config('melarc.principal_type', 'SYSTEM', true);
  PERFORM pg_catalog.set_config('melarc.task_capability', 'rider_readiness', true);
  SELECT a.id, a.registration INTO held_id, held FROM public.motorcycle_allocation AS a WHERE a.rider_id = p_rider AND a.released_at IS NULL;
  gave_back := EXISTS (SELECT 1 FROM public.motorcycle_allocation AS a
                        WHERE a.rider_id = p_rider AND a.released_on = today AND a.registration IS DISTINCT FROM p_registration);
  blocked := EXISTS (SELECT 1 FROM public.motorcycle_report AS r WHERE r.registration = p_registration AND r.cleared_at IS NULL);
  existed := EXISTS (SELECT 1 FROM public.rider_day_readiness AS c WHERE c.rider_id = p_rider AND c.service_date = p_date);
  PERFORM pg_catalog.set_config('melarc.principal_type', previous_type, true);
  PERFORM pg_catalog.set_config('melarc.task_capability', previous_capability, true);

  IF p_change = 'RETURN' THEN
    IF caller <> 'STAFF' THEN
      RAISE EXCEPTION 'a rider does not give its own motorcycle back' USING ERRCODE = '23514', DETAIL = 'reason=PERMISSION_DENIED', HINT = 'rule=return';
    END IF;
    IF held IS NULL THEN
      RAISE EXCEPTION 'the rider holds no motorcycle' USING ERRCODE = '23514', DETAIL = 'reason=STATE_CONFLICT', HINT = 'rule=no_motorcycle';
    END IF;
    UPDATE public.motorcycle_allocation
       SET released_on = today, released_at = pg_catalog.clock_timestamp(), released_by_actor_type = caller, released_by = melarc.current_principal_id(), release_reason = 'RETURNED'
     WHERE id = held_id;
  ELSIF p_change = 'SET' AND held IS DISTINCT FROM p_registration THEN
    IF (held IS NOT NULL OR gave_back) AND NOT (caller = 'STAFF' AND key = 'dispatch.motorcycle.substitute') THEN
      RAISE EXCEPTION 'a change of motorcycle is a substitution' USING ERRCODE = '23514',
        DETAIL = CASE WHEN caller = 'STAFF' THEN 'reason=INSUFFICIENT_AUTHORITY' ELSE 'reason=PERMISSION_DENIED' END, HINT = 'rule=substitution';
    END IF;
    IF blocked THEN
      RAISE EXCEPTION 'a reported motorcycle is not given out' USING ERRCODE = '23514', DETAIL = 'reason=NO_SERVICEABLE_MOTORCYCLE', HINT = 'rule=motorcycle_reported';
    END IF;
    IF held IS NOT NULL THEN
      UPDATE public.motorcycle_allocation
         SET released_on = today, released_at = pg_catalog.clock_timestamp(), released_by_actor_type = caller, released_by = melarc.current_principal_id(), release_reason = 'SUBSTITUTED'
       WHERE id = held_id;
    END IF;
    INSERT INTO public.motorcycle_allocation (id, registration, rider_id, responsible_hub_id, allocated_on, allocated_by_actor_type, allocated_by)
    VALUES (p_allocation_id, p_registration, p_rider, hub, today, caller, melarc.current_principal_id());
  END IF;

  now_held := CASE p_change WHEN 'SET' THEN p_registration WHEN 'RETURN' THEN NULL ELSE held END;
  INSERT INTO public.rider_day_readiness AS c (id, rider_id, responsible_hub_id, service_date, status, motorcycle_registration, motorcycle_serviceable, note,
                                               recorded_by_actor_type, recorded_by)
  VALUES (p_id, p_rider, hub, p_date, p_status, now_held, CASE WHEN now_held IS NULL THEN NULL ELSE p_serviceable END, p_note, caller, melarc.current_principal_id())
  ON CONFLICT (rider_id, service_date) DO UPDATE
    SET status = excluded.status,
        motorcycle_registration = excluded.motorcycle_registration,
        -- A check not repeated stands for the same bike; a new bike is unchecked until it is checked.
        motorcycle_serviceable = CASE WHEN excluded.motorcycle_serviceable IS NOT NULL THEN excluded.motorcycle_serviceable
                                      WHEN excluded.motorcycle_registration IS NOT DISTINCT FROM c.motorcycle_registration THEN c.motorcycle_serviceable END,
        note = excluded.note,
        recorded_by_actor_type = excluded.recorded_by_actor_type,
        recorded_by = excluded.recorded_by,
        recorded_at = pg_catalog.clock_timestamp(),
        version = c.version + 1;
  RETURN QUERY SELECT hub, now_held, held, existed;
END
$$;
--> statement-breakpoint
ALTER FUNCTION melarc.record_rider_readiness(uuid, uuid, uuid, date, text, text, text, boolean, text) OWNER TO melarc_owner;
--> statement-breakpoint
REVOKE ALL ON FUNCTION melarc.record_rider_readiness(uuid, uuid, uuid, date, text, text, text, boolean, text) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION melarc.record_rider_readiness(uuid, uuid, uuid, date, text, text, text, boolean, text) TO melarc_api_runtime;
--> statement-breakpoint
-- A REPORT blocks the bike at once. A rider reports the bike it holds; staff report any, at the hub of the rider that holds it or at the one named.
CREATE FUNCTION melarc.report_motorcycle(p_id uuid, p_registration text, p_hub uuid, p_reference text, p_description text) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  previous_type text := coalesce(pg_catalog.current_setting('melarc.principal_type', true), '');
  previous_capability text := coalesce(pg_catalog.current_setting('melarc.task_capability', true), '');
  caller text := melarc.principal_type();
  holder uuid;
  holder_hub uuid;
  hub uuid;
BEGIN
  IF caller IS NULL OR caller NOT IN ('STAFF', 'RIDER')
     OR coalesce(pg_catalog.current_setting('melarc.authorization_key', true), '') <> 'dispatch.readiness.record' THEN
    RAISE EXCEPTION 'a motorcycle is reported by staff or by the rider who holds it' USING ERRCODE = '42501';
  END IF;
  PERFORM pg_catalog.set_config('melarc.principal_type', 'SYSTEM', true);
  PERFORM pg_catalog.set_config('melarc.task_capability', 'rider_readiness', true);
  SELECT a.rider_id, a.responsible_hub_id INTO holder, holder_hub FROM public.motorcycle_allocation AS a
   WHERE a.registration = p_registration AND a.released_at IS NULL;
  PERFORM pg_catalog.set_config('melarc.principal_type', previous_type, true);
  PERFORM pg_catalog.set_config('melarc.task_capability', previous_capability, true);
  IF caller = 'RIDER' THEN
    IF holder IS DISTINCT FROM melarc.current_rider_id() THEN
      RAISE EXCEPTION 'a rider reports the motorcycle it holds' USING ERRCODE = '23514', DETAIL = 'reason=NOT_FOUND', HINT = 'rule=not_your_motorcycle';
    END IF;
    hub := holder_hub;
  ELSE
    hub := coalesce(holder_hub, p_hub);
    IF hub IS NULL THEN
      RAISE EXCEPTION 'a motorcycle nobody holds is reported at a named hub' USING ERRCODE = '23514', DETAIL = 'reason=VALIDATION_FAILED', HINT = 'rule=hub_required';
    END IF;
    IF NOT (melarc.hub_scope_mode() = 'ALL' OR hub = ANY (melarc.authorized_hub_ids())) THEN
      RAISE EXCEPTION 'the motorcycle is of a hub outside the grant' USING ERRCODE = '23514', DETAIL = 'reason=HUB_SCOPE_VIOLATION', HINT = 'rule=hub';
    END IF;
  END IF;
  INSERT INTO public.motorcycle_report (id, registration, responsible_hub_id, reference, description, reported_by_actor_type, reported_by)
  VALUES (p_id, p_registration, hub, p_reference, p_description, caller, CASE WHEN caller = 'RIDER' THEN melarc.current_rider_id() ELSE melarc.current_principal_id() END);
  RETURN hub;
END
$$;
--> statement-breakpoint
ALTER FUNCTION melarc.report_motorcycle(uuid, text, uuid, text, text) OWNER TO melarc_owner;
--> statement-breakpoint
REVOKE ALL ON FUNCTION melarc.report_motorcycle(uuid, text, uuid, text, text) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION melarc.report_motorcycle(uuid, text, uuid, text, text) TO melarc_api_runtime;
--> statement-breakpoint
-- THE CLEARANCE: the one way a reported bike serves again, under its own key, with a reason, once, at the version the officer read.
CREATE FUNCTION melarc.clear_motorcycle_report(p_id uuid, p_version integer, p_reason text) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  held public.motorcycle_report%ROWTYPE;
BEGIN
  IF melarc.principal_type() IS DISTINCT FROM 'STAFF'
     OR coalesce(pg_catalog.current_setting('melarc.authorization_key', true), '') <> 'dispatch.motorcycle.clear' THEN
    RAISE EXCEPTION 'a motorcycle is cleared for service by staff under its own key' USING ERRCODE = '42501';
  END IF;
  SELECT r.* INTO held FROM public.motorcycle_report AS r
   WHERE r.id = p_id AND (melarc.hub_scope_mode() = 'ALL' OR r.responsible_hub_id = ANY (melarc.authorized_hub_ids()))
     FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'no such report' USING ERRCODE = '23514', DETAIL = 'reason=NOT_FOUND', HINT = 'rule=no_report';
  END IF;
  IF held.cleared_at IS NOT NULL THEN
    RAISE EXCEPTION 'the report is already cleared' USING ERRCODE = '23514', DETAIL = 'reason=STATE_CONFLICT', HINT = 'rule=already_cleared';
  END IF;
  IF held.version IS DISTINCT FROM p_version THEN
    RAISE EXCEPTION 'the report has changed' USING ERRCODE = '23514', DETAIL = 'reason=STATE_CONFLICT', HINT = 'rule=etag_mismatch';
  END IF;
  UPDATE public.motorcycle_report
     SET cleared_at = pg_catalog.clock_timestamp(), cleared_by = melarc.current_principal_id(), clear_reason = p_reason, version = held.version + 1
   WHERE id = p_id;
END
$$;
--> statement-breakpoint
ALTER FUNCTION melarc.clear_motorcycle_report(uuid, integer, text) OWNER TO melarc_owner;
--> statement-breakpoint
REVOKE ALL ON FUNCTION melarc.clear_motorcycle_report(uuid, integer, text) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION melarc.clear_motorcycle_report(uuid, integer, text) TO melarc_api_runtime;
--> statement-breakpoint
-- THE RELEASE FOR CALLS (openapi.yaml `releaseDeliveryRunForConfirmation`): a draft of today with a rider, work left to call and a ready rider.
-- Written once; FALSE where the run is already released.
CREATE FUNCTION melarc.release_delivery_run(p_run uuid) RETURNS boolean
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
     AND o.lane = 'DOORSTEP' AND o.confirmation_state IN ('AWAITING_ATTEMPT', 'CONFIRMED') AND NOT o.vendor_held AND NOT o.parcel_held;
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
ALTER FUNCTION melarc.release_delivery_run(uuid) OWNER TO melarc_owner;
--> statement-breakpoint
REVOKE ALL ON FUNCTION melarc.release_delivery_run(uuid) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION melarc.release_delivery_run(uuid) TO melarc_api_runtime;
--> statement-breakpoint
-- THE RIDER, restated from its definition (0203): as before, and on a released run the new rider must be ready, since its calls begin at once.
CREATE OR REPLACE FUNCTION melarc.assign_delivery_rider(p_run uuid, p_rider uuid) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  previous_type text := coalesce(pg_catalog.current_setting('melarc.principal_type', true), '');
  previous_capability text := coalesce(pg_catalog.current_setting('melarc.task_capability', true), '');
  held text;
  hub uuid;
  current_rider uuid;
  released timestamptz;
  day date;
  failures text[];
BEGIN
  IF melarc.principal_type() IS DISTINCT FROM 'STAFF'
     OR coalesce(pg_catalog.current_setting('melarc.authorization_key', true), '') <> 'dispatch.run.assign' THEN
    RAISE EXCEPTION 'a rider is assigned by staff under its key' USING ERRCODE = '42501';
  END IF;
  SELECT r.state, r.responsible_hub_id, r.assigned_rider_id, r.released_for_confirmation_at, r.service_date
    INTO held, hub, current_rider, released, day FROM public.delivery_run AS r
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
  IF released IS NOT NULL THEN
    PERFORM pg_catalog.set_config('melarc.principal_type', 'SYSTEM', true);
    PERFORM pg_catalog.set_config('melarc.task_capability', 'rider_readiness', true);
    failures := melarc.rider_readiness_rows(p_rider, day);
    PERFORM pg_catalog.set_config('melarc.principal_type', previous_type, true);
    PERFORM pg_catalog.set_config('melarc.task_capability', previous_capability, true);
    IF pg_catalog.cardinality(failures) > 0 THEN
      RAISE EXCEPTION 'the rider of a released run is ready' USING ERRCODE = '23514',
        DETAIL = CASE WHEN failures && ARRAY['rider_not_active', 'not_checked_in', 'no_device'] THEN 'reason=RIDER_UNAVAILABLE' ELSE 'reason=NO_SERVICEABLE_MOTORCYCLE' END,
        HINT = 'rule=rider_not_ready';
    END IF;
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
-- Whether the statement runs under the key of a rider's own work on a run. A function of its own, not a definer: the migration lint reads the word of
-- the key inside a definer's body as dynamic SQL, and the check is not loosened for it.
CREATE FUNCTION melarc.holds_run_work_key() RETURNS boolean LANGUAGE sql STABLE SET search_path = pg_catalog, pg_temp AS $$
  SELECT coalesce(pg_catalog.current_setting('melarc.authorization_key', true), '') = 'dispatch.run.execute'
$$;
--> statement-breakpoint
ALTER FUNCTION melarc.holds_run_work_key() OWNER TO melarc_owner;
--> statement-breakpoint
REVOKE ALL ON FUNCTION melarc.holds_run_work_key() FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION melarc.holds_run_work_key() TO melarc_owner;
--> statement-breakpoint
-- THE RIDER'S PLAN: the drafts assigned to the rider, which its own read of a run never shows (the owner's arm of the run's policy admits them).
CREATE FUNCTION melarc.rider_draft_runs()
RETURNS TABLE (
  id uuid,
  code text,
  responsible_hub_id uuid,
  service_date date,
  state text,
  assigned_rider_id uuid,
  assigned_at timestamptz,
  dispatched_at timestamptz,
  started_at timestamptz,
  released_for_confirmation_at timestamptz,
  version integer,
  created_at timestamptz
)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
BEGIN
  IF melarc.principal_type() IS DISTINCT FROM 'RIDER'
     OR NOT (coalesce(pg_catalog.current_setting('melarc.authorization_key', true), '') = 'dispatch.read' OR melarc.holds_run_work_key()) THEN
    RAISE EXCEPTION 'a rider reads its own plan' USING ERRCODE = '42501';
  END IF;
  RETURN QUERY
    SELECT r.id, r.code, r.responsible_hub_id, r.service_date, r.state, r.assigned_rider_id, r.assigned_at, r.dispatched_at, r.started_at,
           r.released_for_confirmation_at, r.version, r.created_at
      FROM public.delivery_run AS r
     WHERE r.assigned_rider_id = melarc.current_rider_id() AND r.state = 'DRAFT';
END
$$;
--> statement-breakpoint
ALTER FUNCTION melarc.rider_draft_runs() OWNER TO melarc_owner;
--> statement-breakpoint
REVOKE ALL ON FUNCTION melarc.rider_draft_runs() FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION melarc.rider_draft_runs() TO melarc_api_runtime;
--> statement-breakpoint
-- The stops of one of those drafts with what the rider plans with: never the fee, and the recipient's number only once the run is released. A
-- stop taken off keeps its place and nothing else.
CREATE FUNCTION melarc.rider_draft_stops(p_run uuid)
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
           CASE WHEN o.id IS NOT NULL THEN pg_catalog.dense_rank() OVER (ORDER BY pg_catalog.lower(o.recipient ->> 'name'), o.recipient ->> 'phone',
                  pg_catalog.lower(terms.place -> 'destination_zone_snapshot' ->> 'zone_name'), pg_catalog.lower(terms.place -> 'location' ->> 'address'),
                  pg_catalog.lower(coalesce(terms.place -> 'location' ->> 'landmark', '')), o.id IS NULL)::integer END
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
ALTER FUNCTION melarc.rider_draft_stops(uuid) OWNER TO melarc_owner;
--> statement-breakpoint
REVOKE ALL ON FUNCTION melarc.rider_draft_stops(uuid) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION melarc.rider_draft_stops(uuid) TO melarc_api_runtime;
--> statement-breakpoint
-- Whether the current rider is the assigned rider of a run, for the audit of its own reorder of a draft it cannot read as itself.
CREATE FUNCTION melarc.rider_is_assigned_to_run(p_run uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
  SELECT melarc.principal_type() IS NOT DISTINCT FROM 'RIDER'
     AND EXISTS (SELECT 1 FROM public.delivery_run AS r WHERE r.id = p_run AND r.assigned_rider_id = melarc.current_rider_id())
$$;
--> statement-breakpoint
ALTER FUNCTION melarc.rider_is_assigned_to_run(uuid) OWNER TO melarc_owner;
--> statement-breakpoint
REVOKE ALL ON FUNCTION melarc.rider_is_assigned_to_run(uuid) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION melarc.rider_is_assigned_to_run(uuid) TO melarc_api_runtime;
--> statement-breakpoint
-- The rider's lock of its own run, and its update of the sequence of the run's stops: from the functions below alone.
CREATE POLICY "delivery_run_rider_lock" ON "delivery_run" FOR UPDATE USING (
  CASE melarc.principal_type()
    WHEN 'RIDER' THEN current_user = 'melarc_owner' AND coalesce(current_setting('melarc.authorization_key', true), '') = 'dispatch.run.execute' AND "delivery_run"."assigned_rider_id" = melarc.current_rider_id()
    ELSE false
  END
) WITH CHECK (
  CASE melarc.principal_type()
    WHEN 'RIDER' THEN false
    ELSE false
  END
);
--> statement-breakpoint
CREATE POLICY "delivery_stop_rider_reorder" ON "delivery_stop" FOR UPDATE USING (
  CASE melarc.principal_type()
    WHEN 'RIDER' THEN current_user = 'melarc_owner' AND coalesce(current_setting('melarc.authorization_key', true), '') = 'dispatch.run.execute' AND EXISTS (SELECT 1 FROM "delivery_run" AS r WHERE r.id = "delivery_stop"."delivery_run_id" AND r.assigned_rider_id = melarc.current_rider_id())
    ELSE false
  END
);
--> statement-breakpoint
CREATE FUNCTION melarc.lock_my_delivery_run(p_run uuid) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
BEGIN
  IF melarc.principal_type() IS DISTINCT FROM 'RIDER'
     OR NOT melarc.holds_run_work_key() THEN
    RAISE EXCEPTION 'a rider locks its own run under the key of its work' USING ERRCODE = '42501';
  END IF;
  PERFORM 1 FROM public.delivery_run AS r
    WHERE r.id = p_run AND r.assigned_rider_id = melarc.current_rider_id() AND r.state IN ('DRAFT', 'DISPATCHED')
      FOR UPDATE;
  RETURN FOUND;
END
$$;
--> statement-breakpoint
ALTER FUNCTION melarc.lock_my_delivery_run(uuid) OWNER TO melarc_owner;
--> statement-breakpoint
REVOKE ALL ON FUNCTION melarc.lock_my_delivery_run(uuid) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION melarc.lock_my_delivery_run(uuid) TO melarc_api_runtime;
--> statement-breakpoint
-- THE RIDER'S REORDER (openapi.yaml `reorderMyDeliveryStops`): every pending stop once; they take the same places in the new order, and a completed
-- or skipped stop keeps its number. No approval, assignment, price or custody is touched.
CREATE FUNCTION melarc.reorder_my_delivery_stops(p_run uuid, p_stop_ids uuid[]) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  places integer[];
BEGIN
  IF NOT melarc.lock_my_delivery_run(p_run) THEN
    RAISE EXCEPTION 'no such run of the rider''s before its departure' USING ERRCODE = '23514', DETAIL = 'reason=NOT_FOUND', HINT = 'rule=no_run';
  END IF;
  IF (SELECT pg_catalog.array_agg(s.id ORDER BY s.id) FROM public.delivery_stop AS s
       WHERE s.delivery_run_id = p_run AND s.state = 'PENDING' AND s.released_at IS NULL)
     IS DISTINCT FROM (SELECT pg_catalog.array_agg(x.id ORDER BY x.id) FROM pg_catalog.unnest(p_stop_ids) AS x(id)) THEN
    RAISE EXCEPTION 'the order names every pending stop once' USING ERRCODE = '23514', DETAIL = 'reason=VALIDATION_FAILED', HINT = 'rule=incomplete';
  END IF;
  SELECT pg_catalog.array_agg(s.sequence ORDER BY s.sequence) INTO places FROM public.delivery_stop AS s
   WHERE s.delivery_run_id = p_run AND s.state = 'PENDING' AND s.released_at IS NULL;
  UPDATE public.delivery_stop AS s SET sequence = places[placed.position]
    FROM pg_catalog.unnest(p_stop_ids) WITH ORDINALITY AS placed(id, position)
   WHERE s.id = placed.id AND s.delivery_run_id = p_run;
END
$$;
--> statement-breakpoint
ALTER FUNCTION melarc.reorder_my_delivery_stops(uuid, uuid[]) OWNER TO melarc_owner;
--> statement-breakpoint
REVOKE ALL ON FUNCTION melarc.reorder_my_delivery_stops(uuid, uuid[]) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION melarc.reorder_my_delivery_stops(uuid, uuid[]) TO melarc_api_runtime;
--> statement-breakpoint
-- THE GUARD OF A STOP, restated from its definition (0203): as before, and the sequence also moves on a dispatched run under the rider's own key
-- (its reorder before departure).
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
-- The rider's own events of C4: its check-in, its report and its reorder, in the rider's name, nothing else.
CREATE POLICY "audit_event_insert_rider_dispatch" ON "audit_event" FOR INSERT WITH CHECK (
  CASE melarc.principal_type()
    WHEN 'RIDER' THEN actor_type = 'RIDER' AND actor_id = melarc.current_principal_id() AND surface_context = 'RIDER_ANDROID'
      AND outcome = 'SUCCEEDED' AND enhanced = false
      AND note IS NULL AND before_after IS NULL AND device_context IS NULL AND actor_bundle IS NULL AND vendor_organization_id IS NULL AND approval_id IS NULL
      AND correlation_id = current_setting('melarc.correlation_id', true)
      AND (
        (coalesce(current_setting('melarc.authorization_key', true), '') = 'dispatch.readiness.record' AND event_code = 'dispatch.readiness.recorded'
          AND object_type = 'RiderIdentity' AND object_id = melarc.current_rider_id())
        OR (coalesce(current_setting('melarc.authorization_key', true), '') = 'dispatch.readiness.record' AND event_code = 'dispatch.motorcycle.reported'
          AND object_type = 'MotorcycleReport' AND EXISTS (SELECT 1 FROM "motorcycle_report" AS m WHERE m.id = "audit_event"."object_id" AND m.reported_by = melarc.current_rider_id()))
        OR (coalesce(current_setting('melarc.authorization_key', true), '') = 'dispatch.run.execute' AND event_code = 'dispatch.run.stops_reordered'
          AND object_type = 'DeliveryRun' AND melarc.rider_is_assigned_to_run("audit_event"."object_id"))
      )
    ELSE false
  END
);
--> statement-breakpoint
-- The rider's record as 0203 let staff read it, and two keys more: a check-in names a rider of the caller's hubs.
DROP POLICY "rider_identity_staff_read" ON "rider_identity";
--> statement-breakpoint
CREATE POLICY "rider_identity_staff_read" ON "rider_identity" FOR SELECT USING (
  CASE melarc.principal_type()
    WHEN 'STAFF' THEN current_setting('melarc.authorization_key', true) IN ('dispatch.read', 'staff.device.register', 'staff.device.reregister', 'staff.device.revoke', 'pickup.manifest.assign', 'pickup.manifest.dispatch', 'fleet.custody.initiate', 'dispatch.run.assign', 'dispatch.readiness.record', 'dispatch.motorcycle.substitute')
      AND (melarc.hub_scope_mode() = 'ALL' OR primary_hub_id = ANY (melarc.authorized_hub_ids()))
    ELSE false
  END
);
