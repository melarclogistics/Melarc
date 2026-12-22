CREATE TABLE "delivery_run_receipt" (
	"id" uuid PRIMARY KEY NOT NULL,
	"delivery_run_id" uuid NOT NULL,
	"responsible_hub_id" uuid NOT NULL,
	"approval_id" uuid NOT NULL,
	"rider_id" uuid NOT NULL,
	"method" text NOT NULL,
	"recorded_by_type" text NOT NULL,
	"recorded_by" uuid NOT NULL,
	"confirmation_method" text,
	"assisted_reason" text,
	"review_token" text NOT NULL,
	"parcel_count" integer NOT NULL,
	"received_at" timestamp with time zone DEFAULT now() NOT NULL,
	"state" text DEFAULT 'ACTIVE' NOT NULL,
	"recalled_at" timestamp with time zone,
	CONSTRAINT "delivery_run_receipt_method_closed" CHECK ("delivery_run_receipt"."method" IN ('RIDER', 'OPS_ASSISTED')),
	CONSTRAINT "delivery_run_receipt_state_closed" CHECK ("delivery_run_receipt"."state" IN ('ACTIVE', 'RECALLED')),
	CONSTRAINT "delivery_run_receipt_recorder_facts" CHECK (("delivery_run_receipt"."method" = 'RIDER') = ("delivery_run_receipt"."recorded_by_type" = 'RIDER') AND "delivery_run_receipt"."recorded_by_type" IN ('RIDER', 'STAFF')),
	CONSTRAINT "delivery_run_receipt_assisted_facts" CHECK (("delivery_run_receipt"."method" = 'OPS_ASSISTED') = ("delivery_run_receipt"."confirmation_method" IS NOT NULL) AND ("delivery_run_receipt"."confirmation_method" IS NULL) = ("delivery_run_receipt"."assisted_reason" IS NULL) AND ("delivery_run_receipt"."confirmation_method" IS NULL OR "delivery_run_receipt"."confirmation_method" IN ('IN_PERSON', 'PHONE_CALL')) AND ("delivery_run_receipt"."assisted_reason" IS NULL OR "delivery_run_receipt"."assisted_reason" IN ('CONNECTIVITY_LOSS', 'TEMPORARY_TECHNICAL_PROBLEM'))),
	CONSTRAINT "delivery_run_receipt_parcels" CHECK ("delivery_run_receipt"."parcel_count" >= 1),
	CONSTRAINT "delivery_run_receipt_recall_facts" CHECK (("delivery_run_receipt"."state" = 'RECALLED') = ("delivery_run_receipt"."recalled_at" IS NOT NULL))
);
--> statement-breakpoint
CREATE TABLE "delivery_run_receipt_parcel" (
	"receipt_id" uuid NOT NULL,
	"order_id" uuid NOT NULL,
	"stop_id" uuid NOT NULL,
	"responsible_hub_id" uuid NOT NULL,
	"previous_fulfilment_state" text NOT NULL,
	"conditional" boolean NOT NULL,
	"recipient_minor" integer NOT NULL,
	"payer_allocation" jsonb NOT NULL,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"restored_at" timestamp with time zone,
	"restored_to" text,
	"not_recovered_at" timestamp with time zone,
	"departed_at" timestamp with time zone,
	CONSTRAINT "delivery_run_receipt_parcel_pkey" PRIMARY KEY("receipt_id","order_id"),
	CONSTRAINT "delivery_run_receipt_parcel_previous_closed" CHECK ("delivery_run_receipt_parcel"."previous_fulfilment_state" IN ('READY_FOR_DISPATCH', 'AWAITING_RECIPIENT_CONFIRMATION')),
	CONSTRAINT "delivery_run_receipt_parcel_restored_closed" CHECK (("delivery_run_receipt_parcel"."restored_at" IS NULL) = ("delivery_run_receipt_parcel"."restored_to" IS NULL) AND ("delivery_run_receipt_parcel"."restored_to" IS NULL OR "delivery_run_receipt_parcel"."restored_to" IN ('READY_FOR_DISPATCH', 'AWAITING_RECIPIENT_CONFIRMATION'))),
	CONSTRAINT "delivery_run_receipt_parcel_one_outcome" CHECK (num_nonnulls("delivery_run_receipt_parcel"."restored_at", "delivery_run_receipt_parcel"."not_recovered_at", "delivery_run_receipt_parcel"."departed_at") <= 1),
	CONSTRAINT "delivery_run_receipt_parcel_amount" CHECK ("delivery_run_receipt_parcel"."recipient_minor" >= 0)
);
--> statement-breakpoint
CREATE TABLE "rider_cash_custody" (
	"id" uuid PRIMARY KEY NOT NULL,
	"order_id" uuid NOT NULL,
	"responsible_hub_id" uuid NOT NULL,
	"rider_id" uuid NOT NULL,
	"delivery_run_id" uuid NOT NULL,
	"receipt_id" uuid NOT NULL,
	"expected_minor" integer NOT NULL,
	"payer_allocation" jsonb NOT NULL,
	"conditional" boolean DEFAULT false NOT NULL,
	"state" text DEFAULT 'EXPECTED' NOT NULL,
	"collected_minor" integer,
	"cash_receipt_ids" uuid[] DEFAULT '{}'::uuid[] NOT NULL,
	"cash_handover_id" uuid,
	"collected_at" timestamp with time zone,
	"resolution_reason_code" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	"resolved_at" timestamp with time zone,
	CONSTRAINT "rider_cash_custody_state_closed" CHECK ("rider_cash_custody"."state" IN ('EXPECTED', 'COLLECTED_BY_RIDER', 'HANDED_TO_HUB', 'RECONCILED', 'EXCEPTION_OPEN', 'RESOLVED')),
	CONSTRAINT "rider_cash_custody_amount" CHECK ("rider_cash_custody"."expected_minor" > 0),
	CONSTRAINT "rider_cash_custody_resolution_facts" CHECK (("rider_cash_custody"."state" = 'RESOLVED') = ("rider_cash_custody"."resolution_reason_code" IS NOT NULL) AND ("rider_cash_custody"."resolution_reason_code" IS NULL OR "rider_cash_custody"."resolution_reason_code" IN ('RECALLED', 'PAID_NOT_BY_CASH', 'UNDELIVERED_RETURNED')))
);
--> statement-breakpoint
ALTER TABLE "delivery_run_approval" DROP CONSTRAINT "delivery_run_approval_state_closed";--> statement-breakpoint
ALTER TABLE "delivery_run_approval" DROP CONSTRAINT "delivery_run_approval_cause_closed";--> statement-breakpoint
ALTER TABLE "delivery_run_receipt" ADD CONSTRAINT "delivery_run_receipt_run_fkey" FOREIGN KEY ("delivery_run_id","responsible_hub_id") REFERENCES "public"."delivery_run"("id","responsible_hub_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "delivery_run_receipt" ADD CONSTRAINT "delivery_run_receipt_approval_fkey" FOREIGN KEY ("approval_id","responsible_hub_id") REFERENCES "public"."delivery_run_approval"("id","responsible_hub_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "delivery_run_receipt_id_hub_key" ON "delivery_run_receipt" USING btree ("id","responsible_hub_id");--> statement-breakpoint
ALTER TABLE "delivery_run_receipt_parcel" ADD CONSTRAINT "delivery_run_receipt_parcel_receipt_fkey" FOREIGN KEY ("receipt_id","responsible_hub_id") REFERENCES "public"."delivery_run_receipt"("id","responsible_hub_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "delivery_run_receipt_parcel" ADD CONSTRAINT "delivery_run_receipt_parcel_order_fkey" FOREIGN KEY ("order_id","responsible_hub_id") REFERENCES "public"."order"("id","responsible_hub_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "delivery_run_receipt_parcel" ADD CONSTRAINT "delivery_run_receipt_parcel_stop_fkey" FOREIGN KEY ("stop_id") REFERENCES "public"."delivery_stop"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "rider_cash_custody" ADD CONSTRAINT "rider_cash_custody_order_fkey" FOREIGN KEY ("order_id","responsible_hub_id") REFERENCES "public"."order"("id","responsible_hub_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "rider_cash_custody" ADD CONSTRAINT "rider_cash_custody_run_fkey" FOREIGN KEY ("delivery_run_id","responsible_hub_id") REFERENCES "public"."delivery_run"("id","responsible_hub_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "rider_cash_custody" ADD CONSTRAINT "rider_cash_custody_receipt_fkey" FOREIGN KEY ("receipt_id","responsible_hub_id") REFERENCES "public"."delivery_run_receipt"("id","responsible_hub_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "delivery_run_receipt_approval_key" ON "delivery_run_receipt" USING btree ("approval_id");--> statement-breakpoint
CREATE UNIQUE INDEX "delivery_run_receipt_active_key" ON "delivery_run_receipt" USING btree ("delivery_run_id") WHERE "delivery_run_receipt"."state" = 'ACTIVE';--> statement-breakpoint
CREATE INDEX "delivery_run_receipt_run_idx" ON "delivery_run_receipt" USING btree ("delivery_run_id","received_at");--> statement-breakpoint
CREATE INDEX "delivery_run_receipt_parcel_order_idx" ON "delivery_run_receipt_parcel" USING btree ("order_id");--> statement-breakpoint
CREATE UNIQUE INDEX "rider_cash_custody_live_key" ON "rider_cash_custody" USING btree ("order_id") WHERE "rider_cash_custody"."state" IN ('EXPECTED', 'COLLECTED_BY_RIDER', 'HANDED_TO_HUB', 'EXCEPTION_OPEN');--> statement-breakpoint
CREATE UNIQUE INDEX "rider_cash_custody_issue_key" ON "rider_cash_custody" USING btree ("receipt_id","order_id");--> statement-breakpoint
CREATE INDEX "rider_cash_custody_rider_idx" ON "rider_cash_custody" USING btree ("rider_id","state");--> statement-breakpoint
ALTER TABLE "delivery_run_approval" ADD CONSTRAINT "delivery_run_approval_state_closed" CHECK ("delivery_run_approval"."state" IN ('APPROVED', 'SUPERSEDED', 'WITHDRAWN', 'RECEIVED'));--> statement-breakpoint
ALTER TABLE "delivery_run_approval" ADD CONSTRAINT "delivery_run_approval_cause_closed" CHECK ("delivery_run_approval"."ended_cause" IS NULL OR "delivery_run_approval"."ended_cause" IN ('OFFICER', 'REPLACED', 'STOPS_CHANGED', 'RIDER_CHANGED', 'RUN_CHANGED', 'RIDER_NOT_READY', 'CONTACT_CHANGED', 'CALL_RECORDED', 'CONFIRMATION_CHANGED', 'CHANGE_REQUESTED', 'ORDER_CHANGED', 'PARCEL_HELD', 'VENDOR_HELD', 'INTAKE_REOPENED', 'RECEIVED', 'DAY_ENDED', 'FACTS_CHANGED'));
--> statement-breakpoint
-- SLICE-002, task D2, part 1 (the Product Owner's Batch 4 instruction of 15 December 2026; openapi.yaml `acknowledgeDeliveryRunLoad` and
-- `recordDeliveryRunLoadReceipt`; R3 section 3.2, R4 sections 4.1 to 4.3.1; decisions D-02-33 and D-02-43): the receipt of an approved load, which is the
-- commit. The rider acknowledges the exact list Ops approved, or an officer records the rider's own direct word for a connectivity loss or a temporary
-- technical problem; **in one transaction** the approval is consumed, the receipt and its parcels are written, the run is dispatched, its orders are
-- assigned and the amount each recipient owes at the door is recorded as an expectation (no cash changes hands). The tables above are generated; the
-- rest is written by hand, in this migration, so that no table exists for a moment without its owner, row-level security, policies, grants and guards.
--> statement-breakpoint
ALTER TABLE "delivery_run_receipt" OWNER TO melarc_owner;
--> statement-breakpoint
ALTER TABLE "delivery_run_receipt" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "delivery_run_receipt" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "delivery_run_receipt_parcel" OWNER TO melarc_owner;
--> statement-breakpoint
ALTER TABLE "delivery_run_receipt_parcel" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "delivery_run_receipt_parcel" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "rider_cash_custody" OWNER TO melarc_owner;
--> statement-breakpoint
ALTER TABLE "rider_cash_custody" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "rider_cash_custody" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
GRANT SELECT ON "delivery_run_receipt" TO melarc_api_runtime;
--> statement-breakpoint
GRANT SELECT ON "delivery_run_receipt_parcel" TO melarc_api_runtime;
--> statement-breakpoint
GRANT SELECT ON "rider_cash_custody" TO melarc_api_runtime;
--> statement-breakpoint
-- A receipt is read by the staff of its hub under a key of the dispatch domain, and by the rider it names while that rider still holds the run (a rider
-- the run was taken from, and another hub's staff, read nothing). It is written by the database's own function alone, as the system under the plan's capability.
CREATE POLICY "delivery_run_receipt_read" ON "delivery_run_receipt" FOR SELECT USING (
  CASE melarc.principal_type()
    WHEN 'STAFF' THEN split_part(coalesce(current_setting('melarc.authorization_key', true), ''), '.', 1) IN ('dispatch') AND (melarc.hub_scope_mode() = 'ALL' OR "delivery_run_receipt"."responsible_hub_id" = ANY (melarc.authorized_hub_ids()))
    WHEN 'RIDER' THEN coalesce(current_setting('melarc.authorization_key', true), '') IN ('dispatch.run.execute', 'dispatch.read') AND "delivery_run_receipt"."rider_id" = melarc.current_rider_id() AND melarc.rider_is_assigned_to_run("delivery_run_receipt"."delivery_run_id")
    WHEN 'SYSTEM' THEN melarc.task_capability() = 'delivery_plan' AND current_user = 'melarc_owner'
    ELSE false
  END
);
--> statement-breakpoint
CREATE POLICY "delivery_run_receipt_write" ON "delivery_run_receipt" FOR INSERT WITH CHECK (
  CASE melarc.principal_type()
    WHEN 'SYSTEM' THEN melarc.task_capability() = 'delivery_plan' AND current_user = 'melarc_owner'
    ELSE false
  END
);
--> statement-breakpoint
CREATE POLICY "delivery_run_receipt_mark" ON "delivery_run_receipt" FOR UPDATE USING (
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
-- The parcels of a receipt and the amounts expected hold the payer split, which holds the delivery fee: the staff of the hub read them and the rider never does.
CREATE POLICY "delivery_run_receipt_parcel_read" ON "delivery_run_receipt_parcel" FOR SELECT USING (
  CASE melarc.principal_type()
    WHEN 'STAFF' THEN split_part(coalesce(current_setting('melarc.authorization_key', true), ''), '.', 1) IN ('dispatch') AND (melarc.hub_scope_mode() = 'ALL' OR "delivery_run_receipt_parcel"."responsible_hub_id" = ANY (melarc.authorized_hub_ids()))
    WHEN 'SYSTEM' THEN melarc.task_capability() = 'delivery_plan' AND current_user = 'melarc_owner'
    ELSE false
  END
);
--> statement-breakpoint
CREATE POLICY "delivery_run_receipt_parcel_write" ON "delivery_run_receipt_parcel" FOR INSERT WITH CHECK (
  CASE melarc.principal_type()
    WHEN 'SYSTEM' THEN melarc.task_capability() = 'delivery_plan' AND current_user = 'melarc_owner'
    ELSE false
  END
);
--> statement-breakpoint
CREATE POLICY "delivery_run_receipt_parcel_mark" ON "delivery_run_receipt_parcel" FOR UPDATE USING (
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
CREATE POLICY "rider_cash_custody_read" ON "rider_cash_custody" FOR SELECT USING (
  CASE melarc.principal_type()
    WHEN 'STAFF' THEN split_part(coalesce(current_setting('melarc.authorization_key', true), ''), '.', 1) IN ('dispatch') AND (melarc.hub_scope_mode() = 'ALL' OR "rider_cash_custody"."responsible_hub_id" = ANY (melarc.authorized_hub_ids()))
    WHEN 'SYSTEM' THEN melarc.task_capability() = 'delivery_plan' AND current_user = 'melarc_owner'
    ELSE false
  END
);
--> statement-breakpoint
CREATE POLICY "rider_cash_custody_write" ON "rider_cash_custody" FOR INSERT WITH CHECK (
  CASE melarc.principal_type()
    WHEN 'SYSTEM' THEN melarc.task_capability() = 'delivery_plan' AND current_user = 'melarc_owner'
    ELSE false
  END
);
--> statement-breakpoint
CREATE POLICY "rider_cash_custody_resolve" ON "rider_cash_custody" FOR UPDATE USING (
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
-- What the receipt writes of the run and of its orders, as the system under the plan's capability: the lock policies of 0203 admit the lock and no write, and
-- the guards below admit the moves and no other change, each only beside the row that proves it.
CREATE POLICY "delivery_run_receipt_move" ON "delivery_run" FOR UPDATE USING (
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
CREATE POLICY "order_receipt_move" ON "order" FOR UPDATE USING (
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
-- THE GUARD OF A RECEIPT: written once; the only change it takes is the mark of a recall (task D2, part 2), with its moment.
CREATE FUNCTION melarc.delivery_run_receipt_guard() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'a receipt is never removed' USING ERRCODE = '23514';
  END IF;
  IF OLD.state <> 'ACTIVE' OR NEW.state <> 'RECALLED'
     OR (pg_catalog.to_jsonb(NEW) - 'state' - 'recalled_at') IS DISTINCT FROM (pg_catalog.to_jsonb(OLD) - 'state' - 'recalled_at') THEN
    RAISE EXCEPTION 'a receipt is kept as written: a recall marks it and nothing else changes' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
ALTER FUNCTION melarc.delivery_run_receipt_guard() OWNER TO melarc_owner;
--> statement-breakpoint
REVOKE ALL ON FUNCTION melarc.delivery_run_receipt_guard() FROM PUBLIC;
--> statement-breakpoint
CREATE TRIGGER "delivery_run_receipt_guard" BEFORE UPDATE OR DELETE ON "delivery_run_receipt"
  FOR EACH ROW EXECUTE FUNCTION melarc.delivery_run_receipt_guard();
--> statement-breakpoint
-- THE GUARD OF A RECEIPT'S PARCEL: what the receipt recorded of the parcel is never changed (the amount and the split are a snapshot); the three moves
-- that follow it (a recall's restoration, a parcel not recovered, the departure) are written once each.
CREATE FUNCTION melarc.delivery_run_receipt_parcel_guard() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'what a receipt recorded of a parcel is never removed' USING ERRCODE = '23514';
  END IF;
  IF (pg_catalog.to_jsonb(NEW) - 'restored_at' - 'restored_to' - 'not_recovered_at' - 'departed_at')
       IS DISTINCT FROM (pg_catalog.to_jsonb(OLD) - 'restored_at' - 'restored_to' - 'not_recovered_at' - 'departed_at')
     OR (OLD.restored_at IS NOT NULL AND (NEW.restored_at IS DISTINCT FROM OLD.restored_at OR NEW.restored_to IS DISTINCT FROM OLD.restored_to))
     OR (OLD.not_recovered_at IS NOT NULL AND NEW.not_recovered_at IS DISTINCT FROM OLD.not_recovered_at)
     OR (OLD.departed_at IS NOT NULL AND NEW.departed_at IS DISTINCT FROM OLD.departed_at) THEN
    RAISE EXCEPTION 'what a receipt recorded of a parcel is kept as written: each move after it is written once' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
ALTER FUNCTION melarc.delivery_run_receipt_parcel_guard() OWNER TO melarc_owner;
--> statement-breakpoint
REVOKE ALL ON FUNCTION melarc.delivery_run_receipt_parcel_guard() FROM PUBLIC;
--> statement-breakpoint
CREATE TRIGGER "delivery_run_receipt_parcel_guard" BEFORE UPDATE OR DELETE ON "delivery_run_receipt_parcel"
  FOR EACH ROW EXECUTE FUNCTION melarc.delivery_run_receipt_parcel_guard();
--> statement-breakpoint
-- THE GUARD OF AN EXPECTATION (decision D-02-43; state-machines.md section 16.3, proposed): created, and in this slice resolved once, by a recall that
-- verified the parcel back (`EXPECTED -> RESOLVED`, `RECALLED`). **Its amount is a snapshot and is never changed, by any writer.** The collection and the
-- other states are the next slices' and arrive with their operations.
CREATE FUNCTION melarc.rider_cash_custody_guard() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'an expectation of cash is never removed' USING ERRCODE = '23514';
  END IF;
  IF OLD.state <> 'EXPECTED' OR NEW.state <> 'RESOLVED' OR NEW.resolution_reason_code IS DISTINCT FROM 'RECALLED'
     OR (pg_catalog.to_jsonb(NEW) - 'state' - 'resolution_reason_code' - 'resolved_at') IS DISTINCT FROM (pg_catalog.to_jsonb(OLD) - 'state' - 'resolution_reason_code' - 'resolved_at') THEN
    RAISE EXCEPTION 'an expectation of cash keeps its amount and is resolved by a recall alone, for now' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
ALTER FUNCTION melarc.rider_cash_custody_guard() OWNER TO melarc_owner;
--> statement-breakpoint
REVOKE ALL ON FUNCTION melarc.rider_cash_custody_guard() FROM PUBLIC;
--> statement-breakpoint
CREATE TRIGGER "rider_cash_custody_guard" BEFORE UPDATE OR DELETE ON "rider_cash_custody"
  FOR EACH ROW EXECUTE FUNCTION melarc.rider_cash_custody_guard();
--> statement-breakpoint
-- THE GUARD OF A RUN, restated from its last definition (0207): as before, and the receipt's move, `DRAFT -> DISPATCHED`, for every writer.
CREATE OR REPLACE FUNCTION melarc.delivery_run_guard() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  cancelling boolean := OLD.state = 'DRAFT' AND NEW.state = 'CANCELLED';
  reopening boolean := OLD.state = 'CANCELLED' AND NEW.state = 'DRAFT';
  dispatching boolean := OLD.state = 'DRAFT' AND NEW.state = 'DISPATCHED';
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
  IF NEW.state IS DISTINCT FROM OLD.state AND NOT (cancelling OR reopening OR dispatching) THEN
    RAISE EXCEPTION 'a delivery run does not change its state yet: each move arrives with the operation that makes it' USING ERRCODE = '23514';
  END IF;
  -- THE RECEIPT (task D2): a draft becomes dispatched by the receipt of its approved load and by nothing else, as the system under the plan's capability,
  -- beside the active receipt this transaction wrote for the run's rider, and nothing of the run changes with it but its dispatch time.
  IF dispatching THEN
    IF melarc.principal_type() IS DISTINCT FROM 'SYSTEM' OR melarc.task_capability() IS DISTINCT FROM 'delivery_plan' OR current_user <> 'melarc_owner'
       OR NEW.dispatched_at IS NULL OR NEW.assigned_rider_id IS NULL
       OR (pg_catalog.to_jsonb(NEW) - 'version' - 'state' - 'dispatched_at') IS DISTINCT FROM (pg_catalog.to_jsonb(OLD) - 'version' - 'state' - 'dispatched_at')
       OR NOT EXISTS (SELECT 1 FROM public.delivery_run_receipt AS x
                       WHERE x.delivery_run_id = NEW.id AND x.state = 'ACTIVE' AND x.rider_id = NEW.assigned_rider_id AND x.received_at = pg_catalog.transaction_timestamp()) THEN
      RAISE EXCEPTION 'a delivery run is dispatched by the receipt of its approved load and by nothing else' USING ERRCODE = '23514';
    END IF;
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
-- THE GUARD OF AN ORDER, restated from its last definition (0208): as before, and the receipt's move to ASSIGNED, for every writer.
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
  -- THE RECEIPT (SLICE-002, task D2; state-machines.md section 9): an order becomes ASSIGNED, from READY_FOR_DISPATCH or, for a parcel Ops carried, from
  -- AWAITING_RECIPIENT_CONFIRMATION, by the receipt of the load it is in, as the system under the plan's capability, beside the receipt parcel this
  -- transaction wrote for it, and nothing else of the order changes with it.
  IF NEW.fulfilment_state IS DISTINCT FROM OLD.fulfilment_state AND NEW.fulfilment_state = 'ASSIGNED'
     AND OLD.fulfilment_state IN ('READY_FOR_DISPATCH', 'AWAITING_RECIPIENT_CONFIRMATION') THEN
    IF melarc.principal_type() IS DISTINCT FROM 'SYSTEM' OR melarc.task_capability() IS DISTINCT FROM 'delivery_plan' OR current_user <> 'melarc_owner'
       OR OLD.lane IS DISTINCT FROM 'DOORSTEP'
       OR (pg_catalog.to_jsonb(NEW) - 'version' - 'fulfilment_state') IS DISTINCT FROM (pg_catalog.to_jsonb(OLD) - 'version' - 'fulfilment_state')
       OR NOT EXISTS (SELECT 1 FROM public.delivery_run_receipt_parcel AS x JOIN public.delivery_run_receipt AS y ON y.id = x.receipt_id
                       WHERE x.order_id = NEW.id AND y.state = 'ACTIVE' AND x.created_at = pg_catalog.transaction_timestamp() AND x.previous_fulfilment_state = OLD.fulfilment_state) THEN
      RAISE EXCEPTION 'an order is assigned by the receipt of the load it is in and by nothing else' USING ERRCODE = '23514';
    END IF;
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
-- THE RECEIPT, the one function that commits a dispatch. Judged as the assigned rider (`dispatch.run.execute`) or as an officer on the rider's behalf
-- (`dispatch.run.dispatch`, the rider's own direct word, a connectivity loss or a temporary technical problem); it never starts the run. The order of
-- locks is D1's: the run, the orders in identifier order, then the rider's advisory lock. A receipt that already exists for the named approval is returned
-- first, whoever asks and whatever key the request carried (`REPLAY`, with its actual recorder), before any check of the present state, so that a lost
-- response is resolved without a second handover. Otherwise the named approval must be the live one; **its day must not have ended** (the end of the day in
-- force when it stood, once reached, stays reached, and the day's end now); **every material fact it recorded must be what it is now**, the rider, the date
-- and the membership included; the digest the requester was shown must be the digest of the load; and every check of the approval holds again (the rider's
-- readiness with its device and bike, the gates, the holds, the payer proposals). A refusal that finds the approval no longer true ends it in the same
-- transaction and **returns, so that the caller commits the withdrawal and then answers**; a request naming an approval that is not the live one ends
-- nothing. Only then is anything written: **the approval is consumed first** (so that the writers' triggers find no approval to end), the receipt and its
-- parcels, the run `DRAFT -> DISPATCHED`, every order `-> ASSIGNED` and one expectation for each parcel whose recipient owes an amount. A failed write
-- of any of them raises, and the transaction takes all of them back.
CREATE FUNCTION melarc.receive_delivery_run_load(p_run uuid, p_approval uuid, p_review text, p_receipt uuid, p_confirmation_method text, p_reason text)
RETURNS TABLE (outcome text, receipt_id uuid, violations jsonb)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  previous_type text := coalesce(pg_catalog.current_setting('melarc.principal_type', true), '');
  previous_capability text := coalesce(pg_catalog.current_setting('melarc.task_capability', true), '');
  caller text := melarc.principal_type();
  authority text := coalesce(pg_catalog.current_setting('melarc.authorization_key', true), '');
  recorder uuid;
  recorded_as text;
  method text;
  held boolean;
  run public.delivery_run%ROWTYPE;
  approval public.delivery_run_approval%ROWTYPE;
  existing public.delivery_run_receipt%ROWTYPE;
  orders uuid[];
  kept jsonb;
  facts_differ boolean;
  judged jsonb;
  today date := (pg_catalog.clock_timestamp() AT TIME ZONE 'Africa/Accra')::date;
  parcels integer;
BEGIN
  IF caller IS NOT DISTINCT FROM 'RIDER' AND melarc.holds_run_work_key() THEN
    recorder := melarc.current_rider_id();
    recorded_as := 'RIDER';
    method := 'RIDER';
    IF p_confirmation_method IS NOT NULL OR p_reason IS NOT NULL THEN
      RAISE EXCEPTION 'a rider acknowledges its own load and states no assistance' USING ERRCODE = '23514', DETAIL = 'reason=VALIDATION_FAILED', HINT = 'rule=assisted_facts';
    END IF;
    PERFORM 1 FROM public.delivery_run AS r WHERE r.id = p_run AND r.assigned_rider_id = recorder FOR UPDATE;
    held := FOUND;
  ELSIF caller IS NOT DISTINCT FROM 'STAFF' AND authority = 'dispatch.run.dispatch' THEN
    recorder := melarc.current_principal_id();
    recorded_as := 'STAFF';
    method := 'OPS_ASSISTED';
    IF p_confirmation_method IS NULL OR p_reason IS NULL
       OR p_confirmation_method NOT IN ('IN_PERSON', 'PHONE_CALL') OR p_reason NOT IN ('CONNECTIVITY_LOSS', 'TEMPORARY_TECHNICAL_PROBLEM') THEN
      RAISE EXCEPTION 'a receipt recorded for the rider names the rider''s own direct word and a connectivity loss or a temporary technical problem' USING ERRCODE = '23514', DETAIL = 'reason=VALIDATION_FAILED', HINT = 'rule=assisted_facts';
    END IF;
    held := melarc.lock_delivery_run(p_run);
  ELSE
    RAISE EXCEPTION 'a load is received by its rider or recorded by an officer under the dispatch key' USING ERRCODE = '42501';
  END IF;
  IF NOT held THEN
    RAISE EXCEPTION 'no such delivery run' USING ERRCODE = '23514', DETAIL = 'reason=NOT_FOUND', HINT = 'rule=no_run';
  END IF;
  PERFORM pg_catalog.set_config('melarc.principal_type', 'SYSTEM', true);
  PERFORM pg_catalog.set_config('melarc.task_capability', 'delivery_plan', true);
  SELECT r.* INTO run FROM public.delivery_run AS r WHERE r.id = p_run;
  SELECT a.* INTO approval FROM public.delivery_run_approval AS a WHERE a.id = p_approval AND a.delivery_run_id = p_run;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'no such approval of this run' USING ERRCODE = '23514', DETAIL = 'reason=NOT_FOUND', HINT = 'rule=no_approval';
  END IF;
  -- The receipt that exists is returned first: nothing of the present state is judged against a request that was already granted.
  SELECT x.* INTO existing FROM public.delivery_run_receipt AS x WHERE x.approval_id = p_approval;
  IF FOUND THEN
    PERFORM pg_catalog.set_config('melarc.principal_type', previous_type, true);
    PERFORM pg_catalog.set_config('melarc.task_capability', previous_capability, true);
    RETURN QUERY SELECT 'REPLAY'::text, existing.id, NULL::jsonb;
    RETURN;
  END IF;
  IF run.state <> 'DRAFT' THEN
    RAISE EXCEPTION 'a load is received while the run is a draft' USING ERRCODE = '23514', DETAIL = 'reason=STATE_CONFLICT', HINT = 'rule=not_draft';
  END IF;
  IF approval.state <> 'APPROVED' THEN
    RAISE EXCEPTION 'the approval named is no longer the live approval of the run' USING ERRCODE = '23514', DETAIL = 'reason=STATE_CONFLICT', HINT = 'rule=approval_not_live';
  END IF;
  -- The orders of the approved load in identifier order, then the rider's lock (D1's order), and the approval and the run read again: a writer that held
  -- an order may have ended the approval while this waited.
  SELECT pg_catalog.array_agg(p.order_id ORDER BY p.order_id) INTO orders FROM public.delivery_run_approval_parcel AS p WHERE p.approval_id = p_approval;
  PERFORM 1 FROM public."order" AS o WHERE o.id = ANY (coalesce(orders, ARRAY[]::uuid[])) ORDER BY o.id FOR NO KEY UPDATE;
  IF run.assigned_rider_id IS NOT NULL THEN
    PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('melarc.delivery_approval.rider:' || run.assigned_rider_id::text, 0));
  END IF;
  SELECT r.* INTO run FROM public.delivery_run AS r WHERE r.id = p_run;
  SELECT a.* INTO approval FROM public.delivery_run_approval AS a WHERE a.id = p_approval FOR UPDATE;
  IF approval.state <> 'APPROVED' OR run.state <> 'DRAFT' THEN
    RAISE EXCEPTION 'the approval named is no longer the live approval of the run' USING ERRCODE = '23514', DETAIL = 'reason=STATE_CONFLICT', HINT = 'rule=approval_not_live';
  END IF;
  -- The approval's own day: its end is read from the setting's history and stays reached; the day's end now closes it as well.
  IF run.service_date < today
     OR melarc.approval_day_ended(run.responsible_hub_id, run.service_date, approval.approved_at, pg_catalog.clock_timestamp())
     OR coalesce(melarc.operating_day_ended(run.responsible_hub_id, run.service_date), false) THEN
    PERFORM pg_catalog.set_config('melarc.principal_type', previous_type, true);
    PERFORM pg_catalog.set_config('melarc.task_capability', previous_capability, true);
    PERFORM melarc.end_load_approvals(ARRAY[p_run], 'DAY_ENDED');
    RETURN QUERY SELECT 'REFUSED'::text, NULL::uuid,
      pg_catalog.jsonb_build_array(pg_catalog.jsonb_build_object('code', 'STATE_CONFLICT', 'rule', 'approval_expired', 'stop_id', NULL, 'order_id', NULL));
    RETURN;
  END IF;
  -- Every material fact the approval recorded, against the load now: the rider, the day, the membership and each parcel's date, contact version, commercial
  -- state, amount, payer split and confirmation.
  PERFORM pg_catalog.set_config('melarc.task_capability', 'delivery_plan', true);
  facts_differ := approval.rider_id IS DISTINCT FROM run.assigned_rider_id OR approval.service_date IS DISTINCT FROM run.service_date
    OR EXISTS (
      SELECT 1
        FROM melarc.load_parcel_facts(p_run, run.service_date) AS f
        FULL JOIN (SELECT ap.* FROM public.delivery_run_approval_parcel AS ap WHERE ap.approval_id = p_approval) AS p ON p.order_id = f.order_id
       WHERE f.order_id IS NULL OR p.order_id IS NULL OR p.stop_id IS DISTINCT FROM f.stop_id
          OR p.committed_date IS DISTINCT FROM f.committed_date OR p.contact_version_id IS DISTINCT FROM f.contact_version_id
          OR p.commercial_state IS DISTINCT FROM f.commercial_state OR p.recipient_minor IS DISTINCT FROM f.recipient_minor
          OR p.payer_allocation IS DISTINCT FROM f.payer_allocation OR p.confirmation_state IS DISTINCT FROM f.confirmation_state);
  IF facts_differ THEN
    PERFORM pg_catalog.set_config('melarc.principal_type', previous_type, true);
    PERFORM pg_catalog.set_config('melarc.task_capability', previous_capability, true);
    PERFORM melarc.end_load_approvals(ARRAY[p_run], 'FACTS_CHANGED');
    RETURN QUERY SELECT 'REFUSED'::text, NULL::uuid,
      pg_catalog.jsonb_build_array(pg_catalog.jsonb_build_object('code', 'STATE_CONFLICT', 'rule', 'facts_changed', 'stop_id', NULL, 'order_id', NULL));
    RETURN;
  END IF;
  -- What the requester was shown is not what the load is: the approval still stands, and the request is told to read again.
  IF p_review IS DISTINCT FROM melarc.load_review_token(p_run, run.service_date, run.assigned_rider_id) THEN
    PERFORM pg_catalog.set_config('melarc.principal_type', previous_type, true);
    PERFORM pg_catalog.set_config('melarc.task_capability', previous_capability, true);
    RETURN QUERY SELECT 'REFUSED'::text, NULL::uuid,
      pg_catalog.jsonb_build_array(pg_catalog.jsonb_build_object('code', 'STATE_CONFLICT', 'rule', 'review_stale', 'stop_id', NULL, 'order_id', NULL));
    RETURN;
  END IF;
  -- Every check of the approval, again, with the parcels it carried.
  SELECT coalesce(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object('stop_id', p.stop_id, 'reason', p.kept_reason) ORDER BY p.order_id), '[]'::jsonb) INTO kept
    FROM public.delivery_run_approval_parcel AS p WHERE p.approval_id = p_approval AND p.clearance = 'CARRIED';
  SELECT coalesce(pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object('code', v.code, 'rule', v.rule, 'stop_id', v.stop_id, 'order_id', v.order_id, 'carry_paths', v.carry_paths)), '[]'::jsonb)
    INTO judged FROM melarc.load_violations(p_run, kept) AS v;
  IF pg_catalog.jsonb_array_length(judged) > 0 THEN
    PERFORM pg_catalog.set_config('melarc.principal_type', previous_type, true);
    PERFORM pg_catalog.set_config('melarc.task_capability', previous_capability, true);
    PERFORM melarc.end_load_approvals(ARRAY[p_run], 'FACTS_CHANGED');
    RETURN QUERY SELECT 'REFUSED'::text, NULL::uuid, judged;
    RETURN;
  END IF;
  -- THE COMMIT. The approval is consumed first.
  UPDATE public.delivery_run_approval SET state = 'RECEIVED', ended_at = pg_catalog.clock_timestamp(), ended_by = recorder, ended_cause = 'RECEIVED'
   WHERE id = p_approval AND state = 'APPROVED';
  SELECT pg_catalog.count(*)::integer INTO parcels FROM public.delivery_run_approval_parcel AS p WHERE p.approval_id = p_approval;
  INSERT INTO public.delivery_run_receipt (id, delivery_run_id, responsible_hub_id, approval_id, rider_id, method, recorded_by_type, recorded_by,
                                           confirmation_method, assisted_reason, review_token, parcel_count)
  VALUES (p_receipt, p_run, run.responsible_hub_id, p_approval, run.assigned_rider_id, method, recorded_as, recorder, p_confirmation_method, p_reason, p_review, parcels);
  INSERT INTO public.delivery_run_receipt_parcel (receipt_id, order_id, stop_id, responsible_hub_id, previous_fulfilment_state, conditional, recipient_minor, payer_allocation)
  SELECT p_receipt, f.order_id, f.stop_id, run.responsible_hub_id, f.fulfilment_state, p.clearance = 'CARRIED', f.recipient_minor, f.payer_allocation
    FROM melarc.load_parcel_facts(p_run, run.service_date) AS f
    JOIN public.delivery_run_approval_parcel AS p ON p.approval_id = p_approval AND p.order_id = f.order_id;
  UPDATE public.delivery_run SET state = 'DISPATCHED', dispatched_at = pg_catalog.clock_timestamp() WHERE id = p_run;
  UPDATE public."order" SET fulfilment_state = 'ASSIGNED' WHERE id = ANY (orders);
  INSERT INTO public.rider_cash_custody (id, order_id, responsible_hub_id, rider_id, delivery_run_id, receipt_id, expected_minor, payer_allocation, conditional)
  SELECT pg_catalog.uuidv7(), x.order_id, x.responsible_hub_id, run.assigned_rider_id, p_run, p_receipt, x.recipient_minor, x.payer_allocation, x.conditional
    FROM public.delivery_run_receipt_parcel AS x WHERE x.receipt_id = p_receipt AND x.recipient_minor > 0;
  PERFORM pg_catalog.set_config('melarc.principal_type', previous_type, true);
  PERFORM pg_catalog.set_config('melarc.task_capability', previous_capability, true);
  RETURN QUERY SELECT 'RECEIVED'::text, p_receipt, NULL::jsonb;
END
$$;
--> statement-breakpoint
ALTER FUNCTION melarc.receive_delivery_run_load(uuid, uuid, text, uuid, text, text) OWNER TO melarc_owner;
--> statement-breakpoint
REVOKE ALL ON FUNCTION melarc.receive_delivery_run_load(uuid, uuid, text, uuid, text, text) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION melarc.receive_delivery_run_load(uuid, uuid, text, uuid, text, text) TO melarc_api_runtime;
--> statement-breakpoint
-- THE LOCK OF A RECEIPT, and the receipt that may already stand for the approval named. The service takes this before it compares the run's `ETag`, so that a retry
-- of an act that was already granted is answered with the receipt that exists (its actual recorder included) and is never refused as stale, whatever request key
-- it carries. `held` is false for a run the caller does not hold: for a rider, a run that is not assigned to it (a rider the run was taken from reads nothing);
-- for an officer, a run outside the hubs of the grant.
CREATE FUNCTION melarc.lock_run_for_receipt(p_run uuid, p_approval uuid) RETURNS TABLE (held boolean, receipt_id uuid)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  previous_type text := coalesce(pg_catalog.current_setting('melarc.principal_type', true), '');
  previous_capability text := coalesce(pg_catalog.current_setting('melarc.task_capability', true), '');
  caller text := melarc.principal_type();
  authority text := coalesce(pg_catalog.current_setting('melarc.authorization_key', true), '');
  found_run boolean;
  existing uuid;
BEGIN
  IF caller IS NOT DISTINCT FROM 'RIDER' AND melarc.holds_run_work_key() THEN
    PERFORM 1 FROM public.delivery_run AS r WHERE r.id = p_run AND r.assigned_rider_id = melarc.current_rider_id() FOR UPDATE;
    found_run := FOUND;
  ELSIF caller IS NOT DISTINCT FROM 'STAFF' AND authority = 'dispatch.run.dispatch' THEN
    found_run := melarc.lock_delivery_run(p_run);
  ELSE
    RAISE EXCEPTION 'a load is received by its rider or recorded by an officer under the dispatch key' USING ERRCODE = '42501';
  END IF;
  IF NOT found_run THEN
    RETURN QUERY SELECT false, NULL::uuid;
    RETURN;
  END IF;
  PERFORM pg_catalog.set_config('melarc.principal_type', 'SYSTEM', true);
  PERFORM pg_catalog.set_config('melarc.task_capability', 'delivery_plan', true);
  SELECT x.id INTO existing FROM public.delivery_run_receipt AS x WHERE x.approval_id = p_approval AND x.delivery_run_id = p_run;
  PERFORM pg_catalog.set_config('melarc.principal_type', previous_type, true);
  PERFORM pg_catalog.set_config('melarc.task_capability', previous_capability, true);
  RETURN QUERY SELECT true, existing;
END
$$;
--> statement-breakpoint
ALTER FUNCTION melarc.lock_run_for_receipt(uuid, uuid) OWNER TO melarc_owner;
--> statement-breakpoint
REVOKE ALL ON FUNCTION melarc.lock_run_for_receipt(uuid, uuid) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION melarc.lock_run_for_receipt(uuid, uuid) TO melarc_api_runtime;
--> statement-breakpoint
-- WHAT WAS WRITTEN ON THE PARCEL, beside what the card says now (R4 section 4.2 Q1 and Q2): the recipient's name, number and place as the order first held them, which
-- an amendment or a correction of the recipient kept (`before`), for the orders whose card the caller reads and no other (the card's own rule decides which). The
-- application marks the differences against the card it shows, so that one list of members decides both.
CREATE POLICY "order_amendment_delivery_card_read" ON "order_amendment" FOR SELECT USING (
  CASE melarc.principal_type()
    WHEN 'SYSTEM' THEN melarc.task_capability() = 'delivery_card' AND current_user = 'melarc_owner'
    ELSE false
  END
);
--> statement-breakpoint
CREATE FUNCTION melarc.delivery_card_originals(p_order_ids uuid[]) RETURNS TABLE (order_id uuid, original_name text, original_phone text, original_location jsonb)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  previous_type text := coalesce(pg_catalog.current_setting('melarc.principal_type', true), '');
  previous_capability text := coalesce(pg_catalog.current_setting('melarc.task_capability', true), '');
  visible uuid[];
BEGIN
  IF melarc.principal_type() IS DISTINCT FROM 'STAFF' AND melarc.principal_type() IS DISTINCT FROM 'RIDER' THEN
    RAISE EXCEPTION 'what was written on a parcel is read by staff or by the rider who holds it' USING ERRCODE = '42501';
  END IF;
  SELECT pg_catalog.array_agg(c.order_id) INTO visible FROM melarc.delivery_cards(p_order_ids) AS c;
  IF visible IS NULL THEN
    RETURN;
  END IF;
  PERFORM pg_catalog.set_config('melarc.principal_type', 'SYSTEM', true);
  PERFORM pg_catalog.set_config('melarc.task_capability', 'delivery_card', true);
  RETURN QUERY
    SELECT o.id, first.recipient ->> 'name', first.recipient ->> 'phone', first.recipient -> 'location'
      FROM public."order" AS o
      CROSS JOIN LATERAL (
        SELECT coalesce((SELECT a.before -> 'recipient' FROM public.order_amendment AS a
                          WHERE a.order_id = o.id AND (a.before -> 'recipient') IS NOT NULL ORDER BY a.amended_at, a.id LIMIT 1), o.recipient) AS recipient) AS first
     WHERE o.id = ANY (visible)
     ORDER BY o.id;
  PERFORM pg_catalog.set_config('melarc.principal_type', previous_type, true);
  PERFORM pg_catalog.set_config('melarc.task_capability', previous_capability, true);
  RETURN;
END
$$;
--> statement-breakpoint
ALTER FUNCTION melarc.delivery_card_originals(uuid[]) OWNER TO melarc_owner;
--> statement-breakpoint
REVOKE ALL ON FUNCTION melarc.delivery_card_originals(uuid[]) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION melarc.delivery_card_originals(uuid[]) TO melarc_api_runtime;
--> statement-breakpoint
-- THE LOAD APPROVED FOR THE RIDER'S OWN RUN, before its receipt: which approval stands, since when, how many parcels it holds and the digest of the facts the
-- rider is shown, which the acknowledgement asks with. The rider reads its draft through the plan's reader and never the approval table; this is the one
-- fact of it that is the rider's to have. No row for a run that is not the rider's, that is not a draft or that holds no live approval.
CREATE FUNCTION melarc.rider_load_approval(p_run uuid) RETURNS TABLE (approval_id uuid, approved_at timestamptz, parcel_count integer, review_token text)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  previous_type text := coalesce(pg_catalog.current_setting('melarc.principal_type', true), '');
  previous_capability text := coalesce(pg_catalog.current_setting('melarc.task_capability', true), '');
  me uuid := melarc.current_rider_id();
  run public.delivery_run%ROWTYPE;
  live public.delivery_run_approval%ROWTYPE;
BEGIN
  IF melarc.principal_type() IS DISTINCT FROM 'RIDER'
     OR NOT (coalesce(pg_catalog.current_setting('melarc.authorization_key', true), '') = 'dispatch.read' OR melarc.holds_run_work_key()) THEN
    RAISE EXCEPTION 'a rider reads the load approved for its own run' USING ERRCODE = '42501';
  END IF;
  PERFORM pg_catalog.set_config('melarc.principal_type', 'SYSTEM', true);
  PERFORM pg_catalog.set_config('melarc.task_capability', 'delivery_plan', true);
  SELECT r.* INTO run FROM public.delivery_run AS r WHERE r.id = p_run AND r.state = 'DRAFT' AND r.assigned_rider_id = me;
  IF FOUND THEN
    SELECT a.* INTO live FROM public.delivery_run_approval AS a WHERE a.delivery_run_id = p_run AND a.state = 'APPROVED';
    IF FOUND THEN
      RETURN QUERY SELECT live.id, live.approved_at, (SELECT pg_catalog.count(*)::integer FROM public.delivery_run_approval_parcel AS p WHERE p.approval_id = live.id),
                          melarc.load_review_token(p_run, run.service_date, run.assigned_rider_id);
    END IF;
  END IF;
  PERFORM pg_catalog.set_config('melarc.principal_type', previous_type, true);
  PERFORM pg_catalog.set_config('melarc.task_capability', previous_capability, true);
  RETURN;
END
$$;
--> statement-breakpoint
ALTER FUNCTION melarc.rider_load_approval(uuid) OWNER TO melarc_owner;
--> statement-breakpoint
REVOKE ALL ON FUNCTION melarc.rider_load_approval(uuid) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION melarc.rider_load_approval(uuid) TO melarc_api_runtime;
--> statement-breakpoint
-- The rider's own event of the receipt: its acknowledgement, in the rider's name, only beside the receipt it recorded. `dispatch.run.dispatched` is an
-- enhanced event (the atomic commit of audit.md section 24.5) and so carries its before and after, which the rider's other events do not.
CREATE POLICY "audit_event_insert_rider_receipt" ON "audit_event" FOR INSERT WITH CHECK (
  CASE melarc.principal_type()
    WHEN 'RIDER' THEN actor_type = 'RIDER' AND actor_id = melarc.current_principal_id() AND surface_context = 'RIDER_ANDROID'
      AND coalesce(current_setting('melarc.authorization_key', true), '') = 'dispatch.run.execute'
      AND event_code = 'dispatch.run.dispatched' AND object_type = 'DeliveryRun' AND outcome = 'SUCCEEDED' AND enhanced = true
      AND note IS NULL AND before_after IS NOT NULL AND device_context IS NULL AND actor_bundle IS NULL AND vendor_organization_id IS NULL AND approval_id IS NULL
      AND correlation_id = current_setting('melarc.correlation_id', true)
      AND EXISTS (SELECT 1 FROM "delivery_run_receipt" AS x
                   WHERE x.id::text = "audit_event"."related_ids" ->> 'delivery_run_receipt_id' AND x.delivery_run_id = "audit_event"."object_id"
                     AND x.responsible_hub_id = "audit_event"."responsible_hub_id"
                     AND x.recorded_by = melarc.current_rider_id() AND x.method = 'RIDER' AND x.recorded_by_type = 'RIDER')
    ELSE false
  END
);
--> statement-breakpoint
-- THE CARD, restated from 0203 with one condition more: the rider's card of a stop is the card of a stop that is still its own to work, never of a parcel Ops took off the draft
-- (`STOP_REMOVED`), taken off by the resolution of a report against its load (`LOAD_DISCREPANCY`) or of a draft that was cancelled (`RUN_CANCELLED`), which would otherwise be shown by name, number and place the moment the run is dispatched.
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
             AND (melarc.principal_type() IS DISTINCT FROM 'RIDER' OR r.dispatched_at IS NOT NULL)
             -- A rider is never shown the card of a parcel that was taken off its draft before the run went out (the audit's H7: it shows once a run can be dispatched).
             AND NOT (melarc.principal_type() IS NOT DISTINCT FROM 'RIDER' AND s.state = 'SKIPPED'
                      AND s.skip_snapshot ->> 'reason_code' IN ('STOP_REMOVED', 'RUN_CANCELLED', 'LOAD_DISCREPANCY'))) AS seen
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
