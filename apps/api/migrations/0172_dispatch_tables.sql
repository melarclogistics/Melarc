-- SLICE-002, task A2: the four tables of delivery dispatch (domain-model.md section 6.10; state-machines.md sections 9, 11, 12 and 12.1;
-- data-scope-registry.md `DeliveryRun`, `DeliveryStop`, `RecipientConfirmation`, `RecipientContactAttempt`; the Product Owner's rulings of
-- 6 December 2026). Applied as melarc_migration_elevated, a member of melarc_owner (MIGRATION_AND_SEEDING.md section 5.1). The CREATE TABLE
-- statements, the foreign keys and the indexes are the generated part (drizzle-kit, from src/dispatch/*.schema.ts); the rest is written by
-- hand and is in this migration so that no table exists for a moment without its owner, row-level security, policies, grants and triggers.
--
-- What this migration lets anyone do is READ, and nothing else: each write (a run built, a stop added or taken off, a call recorded, a move
-- of a state) arrives with the operation that makes it, in its own migration, with its grant, its policy and its branch of the guard (as the
-- pickup run did, migrations 0058 to 0066). Until then the guards refuse every move of a state, for every writer.
--
--   * delivery_run: a STAFF context reads the runs of the hubs of the grant under a key of the dispatch domain. A RIDER context reads a run
--     only while it is assigned to that rider and has been dispatched: a draft is never its rider's read (the rider sees the draft's CALLS,
--     below). A VENDOR context reads none: a run carries the parcels of many vendors.
--   * delivery_stop: as its run, through the run and never through the hub for a rider. The claim: one unreleased stop per order
--     (delivery_stop_order_claim, one order one path, section 35.7.5), released one-way; a stop names its run's hub and its order's hub.
--   * recipient_confirmation and recipient_contact_attempt: staff as above; a RIDER reads the confirmation, and the attempts, of an order on
--     an unreleased stop of a run assigned to it, a DRAFT included (the Product Owner's ruling A of 6 December 2026: the rider makes the first
--     call before the run leaves). The rider cannot read the draft itself, so the question is answered by melarc.rider_holds_call, a
--     SECURITY DEFINER function: the run's and the stop's policies admit the OWNER's own reading of a rider's draft, which only that function
--     does, and the runtime's reading never. A rider taken off the run, or whose stop is released, loses the call at once.
--   * The guards hold what no login may change whatever a policy admits: the identity of each record, the one-way release, no move of a state
--     yet, and an attempt that is never changed or removed and whose reason is the catalogue's. The database moves `version`.

CREATE TABLE "delivery_run" (
	"id" uuid PRIMARY KEY NOT NULL,
	"code" text NOT NULL,
	"responsible_hub_id" uuid NOT NULL,
	"service_date" date NOT NULL,
	"state" text DEFAULT 'DRAFT' NOT NULL,
	"assigned_rider_id" uuid,
	"assigned_at" timestamp with time zone,
	"dispatched_at" timestamp with time zone,
	"started_at" timestamp with time zone,
	"completed_at" timestamp with time zone,
	"version" integer DEFAULT 1 NOT NULL,
	"created_by" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "delivery_run_code_format" CHECK ("delivery_run"."code" ~ '^[A-Z]{3}-DR-[23456789ABCDEFGHJKMNPQRSTUVWXYZ]{6}$'),
	CONSTRAINT "delivery_run_state_closed" CHECK ("delivery_run"."state" IN ('DRAFT', 'DISPATCHED', 'IN_PROGRESS', 'COMPLETED', 'CANCELLED')),
	CONSTRAINT "delivery_run_assignment_pair" CHECK (("delivery_run"."assigned_rider_id" IS NULL) = ("delivery_run"."assigned_at" IS NULL)),
	CONSTRAINT "delivery_run_dispatch_facts" CHECK (("delivery_run"."state" IN ('DRAFT', 'CANCELLED') AND "delivery_run"."dispatched_at" IS NULL) OR ("delivery_run"."state" IN ('DISPATCHED', 'IN_PROGRESS', 'COMPLETED') AND "delivery_run"."dispatched_at" IS NOT NULL AND "delivery_run"."assigned_rider_id" IS NOT NULL)),
	CONSTRAINT "delivery_run_start_facts" CHECK (("delivery_run"."state" IN ('IN_PROGRESS', 'COMPLETED')) = ("delivery_run"."started_at" IS NOT NULL)),
	CONSTRAINT "delivery_run_completion_facts" CHECK (("delivery_run"."state" = 'COMPLETED') = ("delivery_run"."completed_at" IS NOT NULL))
);
--> statement-breakpoint
CREATE TABLE "delivery_stop" (
	"id" uuid PRIMARY KEY NOT NULL,
	"delivery_run_id" uuid NOT NULL,
	"order_id" uuid NOT NULL,
	"responsible_hub_id" uuid NOT NULL,
	"sequence" integer NOT NULL,
	"state" text DEFAULT 'PENDING' NOT NULL,
	"refined_location_note" text,
	"skip_snapshot" jsonb,
	"released_at" timestamp with time zone,
	"version" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "delivery_stop_sequence_positive" CHECK ("delivery_stop"."sequence" >= 1),
	CONSTRAINT "delivery_stop_state_closed" CHECK ("delivery_stop"."state" IN ('PENDING', 'ARRIVED', 'AWAITING_RECIPIENT', 'DELIVERED', 'FAILED', 'SKIPPED', 'HANDED_OVER')),
	CONSTRAINT "delivery_stop_skip_facts" CHECK (("delivery_stop"."state" = 'SKIPPED') = ("delivery_stop"."skip_snapshot" IS NOT NULL) AND ("delivery_stop"."skip_snapshot" IS NULL OR jsonb_typeof("delivery_stop"."skip_snapshot") = 'object'))
);
--> statement-breakpoint
CREATE TABLE "recipient_confirmation" (
	"id" uuid PRIMARY KEY NOT NULL,
	"order_id" uuid NOT NULL,
	"responsible_hub_id" uuid NOT NULL,
	"state" text DEFAULT 'AWAITING_ATTEMPT' NOT NULL,
	"refined_location_note" text,
	"escalated_at" timestamp with time zone,
	"version" integer DEFAULT 1 NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "recipient_confirmation_state_closed" CHECK ("recipient_confirmation"."state" IN ('AWAITING_ATTEMPT', 'ATTEMPTED_NO_ANSWER', 'CONFIRMED', 'DETAILS_CORRECTION_REQUIRED', 'REFUSED', 'ESCALATED', 'MAX_ATTEMPTS_REACHED')),
	CONSTRAINT "recipient_confirmation_escalation_facts" CHECK ("recipient_confirmation"."state" <> 'ESCALATED' OR "recipient_confirmation"."escalated_at" IS NOT NULL)
);
--> statement-breakpoint
CREATE TABLE "recipient_contact_attempt" (
	"id" uuid PRIMARY KEY NOT NULL,
	"order_id" uuid NOT NULL,
	"responsible_hub_id" uuid NOT NULL,
	"checkpoint" text NOT NULL,
	"delivery_stop_id" uuid,
	"performed_by_actor_type" text NOT NULL,
	"performed_by" uuid NOT NULL,
	"performed_at" timestamp with time zone DEFAULT now() NOT NULL,
	"outcome" text NOT NULL,
	"pre_dispatch_outcome" text,
	"reason_snapshot" jsonb,
	"contact_number_used" text,
	"note" text,
	CONSTRAINT "recipient_contact_attempt_checkpoint_closed" CHECK ("recipient_contact_attempt"."checkpoint" IN ('PRE_DISPATCH', 'NEXT_STOP', 'DOORSTEP')),
	CONSTRAINT "recipient_contact_attempt_actor_type_closed" CHECK ("recipient_contact_attempt"."performed_by_actor_type" IN ('RIDER', 'OPS')),
	CONSTRAINT "recipient_contact_attempt_outcome_closed" CHECK ("recipient_contact_attempt"."outcome" IN ('SUCCESSFUL', 'UNSUCCESSFUL')),
	CONSTRAINT "recipient_contact_attempt_pre_dispatch_outcome_closed" CHECK ("recipient_contact_attempt"."pre_dispatch_outcome" IS NULL OR "recipient_contact_attempt"."pre_dispatch_outcome" IN ('confirmed', 'reschedule', 'address_correction', 'unreachable')),
	CONSTRAINT "recipient_contact_attempt_pre_dispatch_outcome_facts" CHECK (("recipient_contact_attempt"."checkpoint" = 'PRE_DISPATCH') = ("recipient_contact_attempt"."pre_dispatch_outcome" IS NOT NULL)),
	CONSTRAINT "recipient_contact_attempt_outcome_agrees" CHECK ("recipient_contact_attempt"."pre_dispatch_outcome" IS NULL OR (("recipient_contact_attempt"."pre_dispatch_outcome" = 'unreachable') = ("recipient_contact_attempt"."outcome" = 'UNSUCCESSFUL'))),
	CONSTRAINT "recipient_contact_attempt_reason_facts" CHECK ("recipient_contact_attempt"."reason_snapshot" IS NULL OR ("recipient_contact_attempt"."outcome" = 'UNSUCCESSFUL' AND jsonb_typeof("recipient_contact_attempt"."reason_snapshot") = 'object')),
	CONSTRAINT "recipient_contact_attempt_reason_on_unreachable" CHECK ("recipient_contact_attempt"."pre_dispatch_outcome" IS DISTINCT FROM 'unreachable' OR "recipient_contact_attempt"."reason_snapshot" IS NOT NULL)
);
--> statement-breakpoint
-- The targets of the composite foreign keys below must exist before the keys do (the generator puts every index after every foreign key, so
-- these three are placed here by hand and are not created again below).
CREATE UNIQUE INDEX "delivery_run_id_hub_key" ON "delivery_run" USING btree ("id","responsible_hub_id");--> statement-breakpoint
CREATE UNIQUE INDEX "delivery_stop_id_hub_key" ON "delivery_stop" USING btree ("id","responsible_hub_id");--> statement-breakpoint
CREATE UNIQUE INDEX "recipient_confirmation_order_key" ON "recipient_confirmation" USING btree ("order_id");--> statement-breakpoint
ALTER TABLE "delivery_run" ADD CONSTRAINT "delivery_run_hub_fkey" FOREIGN KEY ("responsible_hub_id") REFERENCES "public"."hub"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "delivery_run" ADD CONSTRAINT "delivery_run_rider_fkey" FOREIGN KEY ("assigned_rider_id") REFERENCES "public"."rider_identity"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "delivery_stop" ADD CONSTRAINT "delivery_stop_run_fkey" FOREIGN KEY ("delivery_run_id","responsible_hub_id") REFERENCES "public"."delivery_run"("id","responsible_hub_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "delivery_stop" ADD CONSTRAINT "delivery_stop_order_fkey" FOREIGN KEY ("order_id","responsible_hub_id") REFERENCES "public"."order"("id","responsible_hub_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "delivery_stop" ADD CONSTRAINT "delivery_stop_hub_fkey" FOREIGN KEY ("responsible_hub_id") REFERENCES "public"."hub"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "recipient_confirmation" ADD CONSTRAINT "recipient_confirmation_order_fkey" FOREIGN KEY ("order_id","responsible_hub_id") REFERENCES "public"."order"("id","responsible_hub_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "recipient_confirmation" ADD CONSTRAINT "recipient_confirmation_hub_fkey" FOREIGN KEY ("responsible_hub_id") REFERENCES "public"."hub"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "recipient_contact_attempt" ADD CONSTRAINT "recipient_contact_attempt_order_fkey" FOREIGN KEY ("order_id","responsible_hub_id") REFERENCES "public"."order"("id","responsible_hub_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "recipient_contact_attempt" ADD CONSTRAINT "recipient_contact_attempt_confirmation_fkey" FOREIGN KEY ("order_id") REFERENCES "public"."recipient_confirmation"("order_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "recipient_contact_attempt" ADD CONSTRAINT "recipient_contact_attempt_stop_fkey" FOREIGN KEY ("delivery_stop_id","responsible_hub_id") REFERENCES "public"."delivery_stop"("id","responsible_hub_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "recipient_contact_attempt" ADD CONSTRAINT "recipient_contact_attempt_hub_fkey" FOREIGN KEY ("responsible_hub_id") REFERENCES "public"."hub"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "delivery_run_code_key" ON "delivery_run" USING btree ("code");--> statement-breakpoint
CREATE INDEX "delivery_run_hub_idx" ON "delivery_run" USING btree ("responsible_hub_id","state","service_date");--> statement-breakpoint
CREATE INDEX "delivery_run_rider_idx" ON "delivery_run" USING btree ("assigned_rider_id","state") WHERE "delivery_run"."assigned_rider_id" IS NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "delivery_stop_order_claim" ON "delivery_stop" USING btree ("order_id") WHERE "delivery_stop"."released_at" IS NULL;--> statement-breakpoint
CREATE INDEX "delivery_stop_run_idx" ON "delivery_stop" USING btree ("delivery_run_id","sequence");--> statement-breakpoint
CREATE INDEX "delivery_stop_order_idx" ON "delivery_stop" USING btree ("order_id");--> statement-breakpoint
CREATE INDEX "delivery_stop_hub_idx" ON "delivery_stop" USING btree ("responsible_hub_id","state");--> statement-breakpoint
CREATE INDEX "recipient_confirmation_hub_idx" ON "recipient_confirmation" USING btree ("responsible_hub_id","state");--> statement-breakpoint
CREATE INDEX "recipient_contact_attempt_order_idx" ON "recipient_contact_attempt" USING btree ("order_id","performed_at");--> statement-breakpoint
-- A unique INDEX cannot be deferred, so this one is a constraint added by hand: the stops of a run have distinct places, checked at the end of
-- the transaction, so that a complete reordering is one statement that may pass through two stops sharing a number.
ALTER TABLE "delivery_stop" ADD CONSTRAINT "delivery_stop_sequence_key" UNIQUE ("delivery_run_id", "sequence") DEFERRABLE INITIALLY DEFERRED;
--> statement-breakpoint
ALTER TABLE "delivery_run" OWNER TO melarc_owner;
--> statement-breakpoint
ALTER TABLE "delivery_stop" OWNER TO melarc_owner;
--> statement-breakpoint
ALTER TABLE "recipient_confirmation" OWNER TO melarc_owner;
--> statement-breakpoint
ALTER TABLE "recipient_contact_attempt" OWNER TO melarc_owner;
--> statement-breakpoint
ALTER TABLE "delivery_run" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "delivery_run" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "delivery_stop" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "delivery_stop" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "recipient_confirmation" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "recipient_confirmation" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "recipient_contact_attempt" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "recipient_contact_attempt" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
-- A run: staff by the hubs of the grant under a key of the dispatch domain; its rider once it is dispatched. The arm `current_user =
-- 'melarc_owner'` admits a rider's draft to the owner's own statements alone, which only melarc.rider_holds_call makes: the runtime's reading of
-- a draft is never admitted.
CREATE POLICY "delivery_run_read" ON "delivery_run" FOR SELECT USING (
  CASE melarc.principal_type()
    WHEN 'STAFF' THEN split_part(coalesce(current_setting('melarc.authorization_key', true), ''), '.', 1) IN ('dispatch') AND (melarc.hub_scope_mode() = 'ALL' OR "delivery_run"."responsible_hub_id" = ANY (melarc.authorized_hub_ids()))
    WHEN 'RIDER' THEN split_part(coalesce(current_setting('melarc.authorization_key', true), ''), '.', 1) IN ('dispatch') AND "delivery_run"."assigned_rider_id" = melarc.current_rider_id() AND ("delivery_run"."dispatched_at" IS NOT NULL OR current_user = 'melarc_owner')
    ELSE false
  END
);
--> statement-breakpoint
-- A stop: as its run, and for a rider through the run, never through the hub (the registry: a child row inherits the rider's assignment from
-- the run).
CREATE POLICY "delivery_stop_read" ON "delivery_stop" FOR SELECT USING (
  CASE melarc.principal_type()
    WHEN 'STAFF' THEN split_part(coalesce(current_setting('melarc.authorization_key', true), ''), '.', 1) IN ('dispatch') AND (melarc.hub_scope_mode() = 'ALL' OR "delivery_stop"."responsible_hub_id" = ANY (melarc.authorized_hub_ids()))
    WHEN 'RIDER' THEN split_part(coalesce(current_setting('melarc.authorization_key', true), ''), '.', 1) IN ('dispatch') AND EXISTS (SELECT 1 FROM "delivery_run" AS r WHERE r.id = "delivery_stop"."delivery_run_id" AND r.assigned_rider_id = melarc.current_rider_id() AND (r.dispatched_at IS NOT NULL OR current_user = 'melarc_owner'))
    ELSE false
  END
);
--> statement-breakpoint
-- Whether the current rider holds the call of an order: the order is on an unreleased stop of a run assigned to that rider and not ended, a
-- draft included (the Product Owner's ruling A of 6 December 2026). A definer, because the rider cannot read its own draft: it reads the run and
-- the stop as the owner, whose arm above admits the rider's own draft and nothing else. False for any principal but a rider.
CREATE FUNCTION melarc.rider_holds_call(p_order uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
  SELECT melarc.principal_type() IS NOT DISTINCT FROM 'RIDER' AND EXISTS (
    SELECT 1
      FROM public.delivery_stop AS s
      JOIN public.delivery_run AS r ON r.id = s.delivery_run_id AND r.responsible_hub_id = s.responsible_hub_id
     WHERE s.order_id = p_order AND s.released_at IS NULL
       AND r.assigned_rider_id = melarc.current_rider_id()
       AND r.state IN ('DRAFT', 'DISPATCHED', 'IN_PROGRESS'))
$$;
--> statement-breakpoint
ALTER FUNCTION melarc.rider_holds_call(uuid) OWNER TO melarc_owner;
--> statement-breakpoint
REVOKE ALL ON FUNCTION melarc.rider_holds_call(uuid) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION melarc.rider_holds_call(uuid) TO melarc_api_runtime;
--> statement-breakpoint
-- A confirmation, and the attempts of an order: staff by the hubs of the grant under a key of the dispatch domain; a rider who holds the call.
CREATE POLICY "recipient_confirmation_read" ON "recipient_confirmation" FOR SELECT USING (
  CASE melarc.principal_type()
    WHEN 'STAFF' THEN split_part(coalesce(current_setting('melarc.authorization_key', true), ''), '.', 1) IN ('dispatch') AND (melarc.hub_scope_mode() = 'ALL' OR "recipient_confirmation"."responsible_hub_id" = ANY (melarc.authorized_hub_ids()))
    WHEN 'RIDER' THEN split_part(coalesce(current_setting('melarc.authorization_key', true), ''), '.', 1) IN ('dispatch') AND melarc.rider_holds_call("recipient_confirmation"."order_id")
    ELSE false
  END
);
--> statement-breakpoint
CREATE POLICY "recipient_contact_attempt_read" ON "recipient_contact_attempt" FOR SELECT USING (
  CASE melarc.principal_type()
    WHEN 'STAFF' THEN split_part(coalesce(current_setting('melarc.authorization_key', true), ''), '.', 1) IN ('dispatch') AND (melarc.hub_scope_mode() = 'ALL' OR "recipient_contact_attempt"."responsible_hub_id" = ANY (melarc.authorized_hub_ids()))
    WHEN 'RIDER' THEN split_part(coalesce(current_setting('melarc.authorization_key', true), ''), '.', 1) IN ('dispatch') AND melarc.rider_holds_call("recipient_contact_attempt"."order_id")
    ELSE false
  END
);
--> statement-breakpoint
-- A rider reads the recipient-contact reasons under the key it records a call with: the attempt's guard (below) reads the catalogue as the writer reads
-- it, so the rider's call finds the reason the rider chose. The pattern of 0068 and 0072: one key, one domain, nothing else of the catalogue.
CREATE POLICY "reason_code_rider_recipient_contact_read" ON "reason_code" FOR SELECT USING (
  CASE melarc.principal_type()
    WHEN 'RIDER' THEN coalesce(current_setting('melarc.authorization_key', true), '') = 'dispatch.recipient_confirmation.work' AND domain = 'RECIPIENT_CONTACT'
    ELSE false
  END
);
--> statement-breakpoint
GRANT SELECT ON "delivery_run" TO melarc_api_runtime;
--> statement-breakpoint
GRANT SELECT ON "delivery_stop" TO melarc_api_runtime;
--> statement-breakpoint
GRANT SELECT ON "recipient_confirmation" TO melarc_api_runtime;
--> statement-breakpoint
GRANT SELECT ON "recipient_contact_attempt" TO melarc_api_runtime;
--> statement-breakpoint
-- The guard of a run: it keeps the identity of the run (id, code, hub, service date, creator and moment of creation), refuses every move of its
-- state until the operation that makes it is built (SLICE-002, C and D: each restates this guard with its own move), and freezes a completed or
-- cancelled run.
CREATE FUNCTION melarc.delivery_run_guard() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp AS $$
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
  RETURN NEW;
END
$$;
--> statement-breakpoint
ALTER FUNCTION melarc.delivery_run_guard() OWNER TO melarc_owner;
--> statement-breakpoint
REVOKE ALL ON FUNCTION melarc.delivery_run_guard() FROM PUBLIC;
--> statement-breakpoint
-- The guard of a stop: it keeps the stop's run, order and hub, refuses every move of its state until the operation that makes it is built
-- (SLICE-002 C, SLICE-003), and holds the release of the claim one-way: once set, never changed or cleared. The release is the one way an order
-- leaves the claim.
CREATE FUNCTION melarc.delivery_stop_guard() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp AS $$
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
  RETURN NEW;
END
$$;
--> statement-breakpoint
ALTER FUNCTION melarc.delivery_stop_guard() OWNER TO melarc_owner;
--> statement-breakpoint
REVOKE ALL ON FUNCTION melarc.delivery_stop_guard() FROM PUBLIC;
--> statement-breakpoint
-- The guard of a confirmation: it keeps the record's order and hub, and refuses every move of its state until the operation that makes it is
-- built (SLICE-002 B: the outcomes of a call, the reset when what it confirmed changes, an escalation and its exits).
CREATE FUNCTION melarc.recipient_confirmation_guard() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp AS $$
BEGIN
  IF NEW.id IS DISTINCT FROM OLD.id
     OR NEW.order_id IS DISTINCT FROM OLD.order_id
     OR NEW.responsible_hub_id IS DISTINCT FROM OLD.responsible_hub_id
     OR NEW.created_at IS DISTINCT FROM OLD.created_at THEN
    RAISE EXCEPTION 'a recipient confirmation keeps its order and its hub' USING ERRCODE = '23514';
  END IF;
  IF NEW.state IS DISTINCT FROM OLD.state THEN
    RAISE EXCEPTION 'a recipient confirmation does not change its state yet: each move arrives with the operation that makes it' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
ALTER FUNCTION melarc.recipient_confirmation_guard() OWNER TO melarc_owner;
--> statement-breakpoint
REVOKE ALL ON FUNCTION melarc.recipient_confirmation_guard() FROM PUBLIC;
--> statement-breakpoint
-- The version (the ETag source of a read of the record): the database moves it, whatever the update says, to the next one when anything about the
-- row changed and keeps it otherwise. Fired after the guard (triggers of one event run by name).
CREATE FUNCTION melarc.delivery_run_version() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp AS $$
BEGIN
  IF (pg_catalog.to_jsonb(NEW) - 'version') IS DISTINCT FROM (pg_catalog.to_jsonb(OLD) - 'version') THEN
    NEW.version := OLD.version + 1;
  ELSE
    NEW.version := OLD.version;
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
ALTER FUNCTION melarc.delivery_run_version() OWNER TO melarc_owner;
--> statement-breakpoint
REVOKE ALL ON FUNCTION melarc.delivery_run_version() FROM PUBLIC;
--> statement-breakpoint
CREATE FUNCTION melarc.delivery_stop_version() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp AS $$
BEGIN
  IF (pg_catalog.to_jsonb(NEW) - 'version') IS DISTINCT FROM (pg_catalog.to_jsonb(OLD) - 'version') THEN
    NEW.version := OLD.version + 1;
  ELSE
    NEW.version := OLD.version;
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
ALTER FUNCTION melarc.delivery_stop_version() OWNER TO melarc_owner;
--> statement-breakpoint
REVOKE ALL ON FUNCTION melarc.delivery_stop_version() FROM PUBLIC;
--> statement-breakpoint
CREATE FUNCTION melarc.recipient_confirmation_version() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp AS $$
BEGIN
  IF (pg_catalog.to_jsonb(NEW) - 'version') IS DISTINCT FROM (pg_catalog.to_jsonb(OLD) - 'version') THEN
    NEW.version := OLD.version + 1;
  ELSE
    NEW.version := OLD.version;
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
ALTER FUNCTION melarc.recipient_confirmation_version() OWNER TO melarc_owner;
--> statement-breakpoint
REVOKE ALL ON FUNCTION melarc.recipient_confirmation_version() FROM PUBLIC;
--> statement-breakpoint
-- An attempt as it is written, for every writer (MSC-DEC-409; openapi.yaml `ConfirmationAttempt`): its moment is the database's, and a reason is
-- an ACTIVE reason of the RECIPIENT_CONTACT catalogue whose checkpoints include the attempt's, recorded as the catalogue words it (code, label,
-- attribution, and nothing else), with the note the reason requires. Where a reason is carried, and where it is mandatory, the CHECK constraints
-- say. The catalogue is read as the writer reads it (a writer that cannot read the reason is refused as if it were not active).
CREATE FUNCTION melarc.recipient_contact_attempt_insert() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  reason public.reason_code%ROWTYPE;
BEGIN
  NEW.performed_at := pg_catalog.clock_timestamp();
  IF NEW.reason_snapshot IS NOT NULL THEN
    IF pg_catalog.jsonb_typeof(NEW.reason_snapshot) IS DISTINCT FROM 'object'
       OR (SELECT pg_catalog.array_agg(k ORDER BY k) FROM pg_catalog.jsonb_object_keys(NEW.reason_snapshot) AS k)
          IS DISTINCT FROM ARRAY['attribution', 'label', 'reason_code']::text[] THEN
      RAISE EXCEPTION 'the reason of a contact attempt is its code, its label and its attribution' USING ERRCODE = '23514', DETAIL = 'reason=VALIDATION_FAILED';
    END IF;
    SELECT * INTO reason FROM public.reason_code AS c
     WHERE c.code = NEW.reason_snapshot ->> 'reason_code' AND c.domain = 'RECIPIENT_CONTACT' AND c.active;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'the reason of a contact attempt is an active reason of the recipient-contact catalogue' USING ERRCODE = '23514', DETAIL = 'reason=REASON_NOT_ACTIVE';
    END IF;
    IF NOT (NEW.checkpoint = ANY (reason.valid_checkpoints)) THEN
      RAISE EXCEPTION 'the reason is not one of the checkpoint of the call' USING ERRCODE = '23514', DETAIL = 'reason=REASON_NOT_VALID_FOR_CHECKPOINT';
    END IF;
    IF NEW.reason_snapshot ->> 'label' IS DISTINCT FROM reason.label
       OR NEW.reason_snapshot ->> 'attribution' IS DISTINCT FROM reason.attribution THEN
      RAISE EXCEPTION 'the reason of a contact attempt is recorded as the catalogue words it' USING ERRCODE = '23514', DETAIL = 'reason=VALIDATION_FAILED';
    END IF;
    IF reason.requires_note AND pg_catalog.btrim(coalesce(NEW.note, '')) = '' THEN
      RAISE EXCEPTION 'this reason needs a note in words' USING ERRCODE = '23514', DETAIL = 'reason=REASON_REQUIRED';
    END IF;
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
ALTER FUNCTION melarc.recipient_contact_attempt_insert() OWNER TO melarc_owner;
--> statement-breakpoint
REVOKE ALL ON FUNCTION melarc.recipient_contact_attempt_insert() FROM PUBLIC;
--> statement-breakpoint
-- An attempt is a record of what happened (section 24.2: persisted, not kept in transient state): no writer changes or removes one.
CREATE FUNCTION melarc.recipient_contact_attempt_kept() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp AS $$
BEGIN
  RAISE EXCEPTION 'a recipient contact attempt is a record of what happened, and is never changed or removed' USING ERRCODE = '23514';
END
$$;
--> statement-breakpoint
ALTER FUNCTION melarc.recipient_contact_attempt_kept() OWNER TO melarc_owner;
--> statement-breakpoint
REVOKE ALL ON FUNCTION melarc.recipient_contact_attempt_kept() FROM PUBLIC;
--> statement-breakpoint
CREATE TRIGGER "delivery_run_guard" BEFORE UPDATE ON "delivery_run"
  FOR EACH ROW EXECUTE FUNCTION melarc.delivery_run_guard();
--> statement-breakpoint
CREATE TRIGGER "delivery_run_version" BEFORE UPDATE ON "delivery_run"
  FOR EACH ROW EXECUTE FUNCTION melarc.delivery_run_version();
--> statement-breakpoint
CREATE TRIGGER "delivery_stop_guard" BEFORE UPDATE ON "delivery_stop"
  FOR EACH ROW EXECUTE FUNCTION melarc.delivery_stop_guard();
--> statement-breakpoint
CREATE TRIGGER "delivery_stop_version" BEFORE UPDATE ON "delivery_stop"
  FOR EACH ROW EXECUTE FUNCTION melarc.delivery_stop_version();
--> statement-breakpoint
CREATE TRIGGER "recipient_confirmation_guard" BEFORE UPDATE ON "recipient_confirmation"
  FOR EACH ROW EXECUTE FUNCTION melarc.recipient_confirmation_guard();
--> statement-breakpoint
CREATE TRIGGER "recipient_confirmation_version" BEFORE UPDATE ON "recipient_confirmation"
  FOR EACH ROW EXECUTE FUNCTION melarc.recipient_confirmation_version();
--> statement-breakpoint
CREATE TRIGGER "recipient_contact_attempt_insert" BEFORE INSERT ON "recipient_contact_attempt"
  FOR EACH ROW EXECUTE FUNCTION melarc.recipient_contact_attempt_insert();
--> statement-breakpoint
CREATE TRIGGER "recipient_contact_attempt_kept" BEFORE UPDATE OR DELETE ON "recipient_contact_attempt"
  FOR EACH ROW EXECUTE FUNCTION melarc.recipient_contact_attempt_kept();
