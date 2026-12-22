CREATE TABLE "delivery_load_discrepancy" (
	"id" uuid PRIMARY KEY NOT NULL,
	"delivery_run_id" uuid NOT NULL,
	"responsible_hub_id" uuid NOT NULL,
	"approval_id" uuid NOT NULL,
	"receipt_id" uuid,
	"reported_by" uuid NOT NULL,
	"reported_at" timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
	"kind" text NOT NULL,
	"order_id" uuid,
	"parcel_reference" text,
	"note" text,
	"evidence_ids" uuid[] DEFAULT '{}'::uuid[] NOT NULL,
	"state" text DEFAULT 'OPEN' NOT NULL,
	"resolution" text,
	"resolved_by" uuid,
	"resolved_at" timestamp with time zone,
	"resolution_note" text,
	"identified_order_id" uuid,
	"parcel_hold_id" uuid,
	CONSTRAINT "delivery_load_discrepancy_kind_closed" CHECK ("delivery_load_discrepancy"."kind" IN ('MISSING', 'UNEXPECTED', 'DAMAGED', 'OTHER')),
	CONSTRAINT "delivery_load_discrepancy_state_closed" CHECK ("delivery_load_discrepancy"."state" IN ('OPEN', 'RESOLVED')),
	CONSTRAINT "delivery_load_discrepancy_resolution_closed" CHECK ("delivery_load_discrepancy"."resolution" IS NULL OR "delivery_load_discrepancy"."resolution" IN ('REMOVED_AND_HELD', 'ISOLATED_FOR_SENIOR', 'IDENTIFIED_RETURNED', 'IDENTIFIED_TO_ADD', 'NOTED', 'VERIFIED', 'RECALLED')),
	CONSTRAINT "delivery_load_discrepancy_kind_facts" CHECK (("delivery_load_discrepancy"."kind" IN ('MISSING', 'DAMAGED') AND "delivery_load_discrepancy"."order_id" IS NOT NULL) OR ("delivery_load_discrepancy"."kind" = 'UNEXPECTED' AND "delivery_load_discrepancy"."order_id" IS NULL AND "delivery_load_discrepancy"."parcel_reference" IS NOT NULL) OR ("delivery_load_discrepancy"."kind" = 'OTHER' AND "delivery_load_discrepancy"."note" IS NOT NULL)),
	CONSTRAINT "delivery_load_discrepancy_damage_photographs" CHECK ("delivery_load_discrepancy"."kind" <> 'DAMAGED' OR (cardinality("delivery_load_discrepancy"."evidence_ids") BETWEEN 1 AND 5)),
	CONSTRAINT "delivery_load_discrepancy_resolved_facts" CHECK (("delivery_load_discrepancy"."state" = 'RESOLVED') = ("delivery_load_discrepancy"."resolution" IS NOT NULL) AND ("delivery_load_discrepancy"."state" = 'RESOLVED') = ("delivery_load_discrepancy"."resolved_at" IS NOT NULL) AND ("delivery_load_discrepancy"."state" = 'RESOLVED') = ("delivery_load_discrepancy"."resolved_by" IS NOT NULL))
);
--> statement-breakpoint
CREATE TABLE "delivery_run_recall" (
	"id" uuid PRIMARY KEY NOT NULL,
	"delivery_run_id" uuid NOT NULL,
	"responsible_hub_id" uuid NOT NULL,
	"receipt_id" uuid NOT NULL,
	"opened_by" uuid NOT NULL,
	"opened_at" timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
	"state" text DEFAULT 'OPEN' NOT NULL,
	"escalated_at" timestamp with time zone,
	"escalated_by" uuid,
	"completed_at" timestamp with time zone,
	"completed_by" uuid,
	CONSTRAINT "delivery_run_recall_state_closed" CHECK ("delivery_run_recall"."state" IN ('OPEN', 'COMPLETED')),
	CONSTRAINT "delivery_run_recall_completed_facts" CHECK (("delivery_run_recall"."state" = 'COMPLETED') = ("delivery_run_recall"."completed_at" IS NOT NULL) AND ("delivery_run_recall"."completed_at" IS NULL) = ("delivery_run_recall"."completed_by" IS NULL)),
	CONSTRAINT "delivery_run_recall_escalated_facts" CHECK (("delivery_run_recall"."escalated_at" IS NULL) = ("delivery_run_recall"."escalated_by" IS NULL))
);
--> statement-breakpoint
CREATE TABLE "delivery_run_recall_parcel" (
	"recall_id" uuid NOT NULL,
	"order_id" uuid NOT NULL,
	"responsible_hub_id" uuid NOT NULL,
	"outcome" text NOT NULL,
	"recorded_by" uuid NOT NULL,
	"recorded_at" timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
	"reference" text NOT NULL,
	"parcel_hold_id" uuid,
	CONSTRAINT "delivery_run_recall_parcel_pkey" PRIMARY KEY("recall_id","order_id"),
	CONSTRAINT "delivery_run_recall_parcel_outcome_closed" CHECK ("delivery_run_recall_parcel"."outcome" IN ('VERIFIED', 'HELD')),
	CONSTRAINT "delivery_run_recall_parcel_hold_facts" CHECK (("delivery_run_recall_parcel"."outcome" = 'HELD') = ("delivery_run_recall_parcel"."parcel_hold_id" IS NOT NULL)),
	CONSTRAINT "delivery_run_recall_parcel_reference" CHECK (length(btrim("delivery_run_recall_parcel"."reference")) > 0)
);
--> statement-breakpoint
ALTER TABLE "delivery_run_approval" DROP CONSTRAINT "delivery_run_approval_cause_closed";--> statement-breakpoint
ALTER TABLE "delivery_load_discrepancy" ADD CONSTRAINT "delivery_load_discrepancy_run_fkey" FOREIGN KEY ("delivery_run_id","responsible_hub_id") REFERENCES "public"."delivery_run"("id","responsible_hub_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "delivery_load_discrepancy" ADD CONSTRAINT "delivery_load_discrepancy_receipt_fkey" FOREIGN KEY ("receipt_id","responsible_hub_id") REFERENCES "public"."delivery_run_receipt"("id","responsible_hub_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "delivery_load_discrepancy" ADD CONSTRAINT "delivery_load_discrepancy_rider_fkey" FOREIGN KEY ("reported_by") REFERENCES "public"."rider_identity"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "delivery_load_discrepancy" ADD CONSTRAINT "delivery_load_discrepancy_order_fkey" FOREIGN KEY ("order_id","responsible_hub_id") REFERENCES "public"."order"("id","responsible_hub_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "delivery_load_discrepancy" ADD CONSTRAINT "delivery_load_discrepancy_hold_fkey" FOREIGN KEY ("parcel_hold_id") REFERENCES "public"."parcel_hold"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "delivery_run_recall" ADD CONSTRAINT "delivery_run_recall_run_fkey" FOREIGN KEY ("delivery_run_id","responsible_hub_id") REFERENCES "public"."delivery_run"("id","responsible_hub_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "delivery_run_recall" ADD CONSTRAINT "delivery_run_recall_receipt_fkey" FOREIGN KEY ("receipt_id","responsible_hub_id") REFERENCES "public"."delivery_run_receipt"("id","responsible_hub_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "delivery_run_recall_id_hub_key" ON "delivery_run_recall" USING btree ("id","responsible_hub_id");--> statement-breakpoint
ALTER TABLE "delivery_run_recall_parcel" ADD CONSTRAINT "delivery_run_recall_parcel_recall_fkey" FOREIGN KEY ("recall_id","responsible_hub_id") REFERENCES "public"."delivery_run_recall"("id","responsible_hub_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "delivery_run_recall_parcel" ADD CONSTRAINT "delivery_run_recall_parcel_order_fkey" FOREIGN KEY ("order_id","responsible_hub_id") REFERENCES "public"."order"("id","responsible_hub_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "delivery_run_recall_parcel" ADD CONSTRAINT "delivery_run_recall_parcel_hold_fkey" FOREIGN KEY ("parcel_hold_id") REFERENCES "public"."parcel_hold"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "delivery_load_discrepancy_run_idx" ON "delivery_load_discrepancy" USING btree ("delivery_run_id","reported_at");--> statement-breakpoint
CREATE UNIQUE INDEX "delivery_load_discrepancy_one_open" ON "delivery_load_discrepancy" USING btree ("delivery_run_id","kind","order_id") WHERE "delivery_load_discrepancy"."state" = 'OPEN' AND "delivery_load_discrepancy"."order_id" IS NOT NULL;--> statement-breakpoint
CREATE UNIQUE INDEX "delivery_run_recall_receipt_key" ON "delivery_run_recall" USING btree ("receipt_id");--> statement-breakpoint
CREATE UNIQUE INDEX "delivery_run_recall_open_key" ON "delivery_run_recall" USING btree ("delivery_run_id") WHERE "delivery_run_recall"."state" = 'OPEN';--> statement-breakpoint
ALTER TABLE "delivery_run_approval" ADD CONSTRAINT "delivery_run_approval_cause_closed" CHECK ("delivery_run_approval"."ended_cause" IS NULL OR "delivery_run_approval"."ended_cause" IN ('OFFICER', 'REPLACED', 'STOPS_CHANGED', 'RIDER_CHANGED', 'RUN_CHANGED', 'RIDER_NOT_READY', 'CONTACT_CHANGED', 'CALL_RECORDED', 'CONFIRMATION_CHANGED', 'CHANGE_REQUESTED', 'ORDER_CHANGED', 'PARCEL_HELD', 'VENDOR_HELD', 'INTAKE_REOPENED', 'RECEIVED', 'DAY_ENDED', 'FACTS_CHANGED', 'LOAD_DISCREPANCY'));
--> statement-breakpoint
-- SLICE-002, task D2, part 2 (the owner's Batch 4 instruction of 15 December 2026; openapi.yaml `reportLoadDiscrepancy`, `resolveLoadDiscrepancy` and
-- `recallDeliveryRunLoad`; R3 section 3.2, R4 sections 4.1 Q5, 4.2.1 Q3; decisions D-02-33, D-02-43, D-02-48; AC-SLICE-002-62 and -66): the recovery of a load.
-- Before the receipt a rider reports a parcel missing, unexpected or damaged (with photographs), which ends the approval and is Ops's to resolve; after it, a dispute
-- is linked to the receipt and blocks the start; a recall brings a received load back, parcel by parcel as the hub verifies each, and completes only when every parcel is
-- verified or a Senior Ops has held it as not recovered. **Built before signature**: the state-machine rows it uses are proposals (state-machines.md sections 9, 12,
-- 12.1 and 16.3), the guards below admit each move only beside the row that proves it, and nothing of it is reachable by a grant until the owner signs and grants
-- `dispatch.run.dispatch`. The tables above are generated; the rest is written by hand so that no table exists for a moment without its owner, row-level security,
-- policies, grants and guards.
--> statement-breakpoint
ALTER TABLE "delivery_load_discrepancy" OWNER TO melarc_owner;
--> statement-breakpoint
ALTER TABLE "delivery_load_discrepancy" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "delivery_load_discrepancy" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "delivery_run_recall" OWNER TO melarc_owner;
--> statement-breakpoint
ALTER TABLE "delivery_run_recall" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "delivery_run_recall" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "delivery_run_recall_parcel" OWNER TO melarc_owner;
--> statement-breakpoint
ALTER TABLE "delivery_run_recall_parcel" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "delivery_run_recall_parcel" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
GRANT SELECT ON "delivery_load_discrepancy" TO melarc_api_runtime;
--> statement-breakpoint
GRANT SELECT ON "delivery_run_recall" TO melarc_api_runtime;
--> statement-breakpoint
GRANT SELECT ON "delivery_run_recall_parcel" TO melarc_api_runtime;
--> statement-breakpoint
-- A report is read by the staff of its hub under a key of the dispatch domain and by the rider that made it; written and closed by the database's functions alone.
CREATE POLICY "delivery_load_discrepancy_read" ON "delivery_load_discrepancy" FOR SELECT USING (
  CASE melarc.principal_type()
    WHEN 'STAFF' THEN split_part(coalesce(current_setting('melarc.authorization_key', true), ''), '.', 1) IN ('dispatch') AND (melarc.hub_scope_mode() = 'ALL' OR "delivery_load_discrepancy"."responsible_hub_id" = ANY (melarc.authorized_hub_ids()))
    WHEN 'RIDER' THEN coalesce(current_setting('melarc.authorization_key', true), '') IN ('dispatch.run.execute', 'dispatch.read') AND "delivery_load_discrepancy"."reported_by" = melarc.current_rider_id()
    WHEN 'SYSTEM' THEN melarc.task_capability() = 'delivery_plan' AND current_user = 'melarc_owner'
    ELSE false
  END
);
--> statement-breakpoint
CREATE POLICY "delivery_load_discrepancy_write" ON "delivery_load_discrepancy" FOR INSERT WITH CHECK (
  CASE melarc.principal_type()
    WHEN 'SYSTEM' THEN melarc.task_capability() = 'delivery_plan' AND current_user = 'melarc_owner'
    ELSE false
  END
);
--> statement-breakpoint
CREATE POLICY "delivery_load_discrepancy_resolve" ON "delivery_load_discrepancy" FOR UPDATE USING (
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
-- The recall and what became of each of its parcels are the staff's of the hub (the rider reads none of it) and the database's to write.
CREATE POLICY "delivery_run_recall_read" ON "delivery_run_recall" FOR SELECT USING (
  CASE melarc.principal_type()
    WHEN 'STAFF' THEN split_part(coalesce(current_setting('melarc.authorization_key', true), ''), '.', 1) IN ('dispatch') AND (melarc.hub_scope_mode() = 'ALL' OR "delivery_run_recall"."responsible_hub_id" = ANY (melarc.authorized_hub_ids()))
    WHEN 'SYSTEM' THEN melarc.task_capability() = 'delivery_plan' AND current_user = 'melarc_owner'
    ELSE false
  END
);
--> statement-breakpoint
CREATE POLICY "delivery_run_recall_write" ON "delivery_run_recall" FOR INSERT WITH CHECK (
  CASE melarc.principal_type()
    WHEN 'SYSTEM' THEN melarc.task_capability() = 'delivery_plan' AND current_user = 'melarc_owner'
    ELSE false
  END
);
--> statement-breakpoint
CREATE POLICY "delivery_run_recall_mark" ON "delivery_run_recall" FOR UPDATE USING (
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
CREATE POLICY "delivery_run_recall_parcel_read" ON "delivery_run_recall_parcel" FOR SELECT USING (
  CASE melarc.principal_type()
    WHEN 'STAFF' THEN split_part(coalesce(current_setting('melarc.authorization_key', true), ''), '.', 1) IN ('dispatch') AND (melarc.hub_scope_mode() = 'ALL' OR "delivery_run_recall_parcel"."responsible_hub_id" = ANY (melarc.authorized_hub_ids()))
    WHEN 'SYSTEM' THEN melarc.task_capability() = 'delivery_plan' AND current_user = 'melarc_owner'
    ELSE false
  END
);
--> statement-breakpoint
CREATE POLICY "delivery_run_recall_parcel_write" ON "delivery_run_recall_parcel" FOR INSERT WITH CHECK (
  CASE melarc.principal_type()
    WHEN 'SYSTEM' THEN melarc.task_capability() = 'delivery_plan' AND current_user = 'melarc_owner'
    ELSE false
  END
);
--> statement-breakpoint
-- The parcel hold is written, for the first time, by the resolution of a discrepancy and by the completion of a recall (its table and its immutability are 0203's).
CREATE POLICY "parcel_hold_delivery_plan_write" ON "parcel_hold" FOR INSERT WITH CHECK (
  CASE melarc.principal_type()
    WHEN 'SYSTEM' THEN melarc.task_capability() = 'delivery_plan' AND current_user = 'melarc_owner'
    ELSE false
  END
);
--> statement-breakpoint
-- What the recovery writes of a run's stops, as the system under the plan's capability: the resolution of a report takes a parcel off the load and the completion of a recall
-- skips a parcel not recovered. The policies of the planning keys admit staff's own edits and no write of the system; the guard below admits each of these two moves only
-- beside the row that proves it.
CREATE POLICY "delivery_stop_recovery_move" ON "delivery_stop" FOR UPDATE USING (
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
-- The photographs a damage report cites are read by the database, as the system under the plan's capability, to prove they are stored, the rider's and of that parcel.
CREATE POLICY "evidence_load_discrepancy_read" ON "evidence" FOR SELECT USING (
  CASE melarc.principal_type()
    WHEN 'SYSTEM' THEN melarc.task_capability() = 'delivery_plan' AND current_user = 'melarc_owner'
    ELSE false
  END
);
--> statement-breakpoint
-- THE GUARD OF A REPORT: written once; its only change is its closing, which is final, and nothing of what the rider reported is ever changed.
CREATE FUNCTION melarc.delivery_load_discrepancy_guard() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'a report against a load is never removed' USING ERRCODE = '23514';
  END IF;
  IF OLD.state <> 'OPEN' OR NEW.state <> 'RESOLVED'
     OR (pg_catalog.to_jsonb(NEW) - 'state' - 'resolution' - 'resolved_by' - 'resolved_at' - 'resolution_note' - 'identified_order_id' - 'parcel_hold_id')
        IS DISTINCT FROM (pg_catalog.to_jsonb(OLD) - 'state' - 'resolution' - 'resolved_by' - 'resolved_at' - 'resolution_note' - 'identified_order_id' - 'parcel_hold_id') THEN
    RAISE EXCEPTION 'a report against a load is kept as made: only its closing is written, and once' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
ALTER FUNCTION melarc.delivery_load_discrepancy_guard() OWNER TO melarc_owner;
--> statement-breakpoint
REVOKE ALL ON FUNCTION melarc.delivery_load_discrepancy_guard() FROM PUBLIC;
--> statement-breakpoint
CREATE TRIGGER "delivery_load_discrepancy_guard" BEFORE UPDATE OR DELETE ON "delivery_load_discrepancy"
  FOR EACH ROW EXECUTE FUNCTION melarc.delivery_load_discrepancy_guard();
--> statement-breakpoint
-- THE GUARD OF A RECALL: opened once; it is escalated once and completed once, and nothing else of it changes.
CREATE FUNCTION melarc.delivery_run_recall_guard() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'a recall is never removed' USING ERRCODE = '23514';
  END IF;
  IF (pg_catalog.to_jsonb(NEW) - 'state' - 'escalated_at' - 'escalated_by' - 'completed_at' - 'completed_by')
       IS DISTINCT FROM (pg_catalog.to_jsonb(OLD) - 'state' - 'escalated_at' - 'escalated_by' - 'completed_at' - 'completed_by')
     OR (OLD.escalated_at IS NOT NULL AND (NEW.escalated_at IS DISTINCT FROM OLD.escalated_at OR NEW.escalated_by IS DISTINCT FROM OLD.escalated_by))
     OR (OLD.state = 'COMPLETED' AND NEW.state IS DISTINCT FROM OLD.state)
     OR (NEW.state IS DISTINCT FROM OLD.state AND NOT (OLD.state = 'OPEN' AND NEW.state = 'COMPLETED'))
     OR (OLD.completed_at IS NOT NULL AND (NEW.completed_at IS DISTINCT FROM OLD.completed_at OR NEW.completed_by IS DISTINCT FROM OLD.completed_by)) THEN
    RAISE EXCEPTION 'a recall is escalated once and completed once, and is otherwise kept as opened' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
ALTER FUNCTION melarc.delivery_run_recall_guard() OWNER TO melarc_owner;
--> statement-breakpoint
REVOKE ALL ON FUNCTION melarc.delivery_run_recall_guard() FROM PUBLIC;
--> statement-breakpoint
CREATE TRIGGER "delivery_run_recall_guard" BEFORE UPDATE OR DELETE ON "delivery_run_recall"
  FOR EACH ROW EXECUTE FUNCTION melarc.delivery_run_recall_guard();
--> statement-breakpoint
-- THE GUARD OF WHAT BECAME OF A PARCEL: a parcel verified is verified and a parcel held is held, for every writer.
CREATE FUNCTION melarc.delivery_run_recall_parcel_guard() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp AS $$
BEGIN
  RAISE EXCEPTION 'what became of a parcel of a recall is written once and never changed or removed' USING ERRCODE = '23514';
  RETURN NULL;
END
$$;
--> statement-breakpoint
ALTER FUNCTION melarc.delivery_run_recall_parcel_guard() OWNER TO melarc_owner;
--> statement-breakpoint
REVOKE ALL ON FUNCTION melarc.delivery_run_recall_parcel_guard() FROM PUBLIC;
--> statement-breakpoint
CREATE TRIGGER "delivery_run_recall_parcel_guard" BEFORE UPDATE OR DELETE ON "delivery_run_recall_parcel"
  FOR EACH ROW EXECUTE FUNCTION melarc.delivery_run_recall_parcel_guard();
--> statement-breakpoint
-- A LOAD WITH A REPORT OPEN IS NOT APPROVED: the corrected list is a new approval, and it is made when Ops has resolved the report, never beside it (AC-SLICE-002-62).
CREATE FUNCTION melarc.delivery_run_approval_insert_guard() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp AS $$
BEGIN
  IF NEW.state = 'APPROVED' AND EXISTS (SELECT 1 FROM public.delivery_load_discrepancy AS d
                                         WHERE d.delivery_run_id = NEW.delivery_run_id AND d.state = 'OPEN' AND d.receipt_id IS NULL) THEN
    RAISE EXCEPTION 'a load with a report against it open is approved once Ops has resolved the report' USING ERRCODE = '23514', DETAIL = 'reason=STATE_CONFLICT', HINT = 'rule=discrepancy_open';
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
ALTER FUNCTION melarc.delivery_run_approval_insert_guard() OWNER TO melarc_owner;
--> statement-breakpoint
REVOKE ALL ON FUNCTION melarc.delivery_run_approval_insert_guard() FROM PUBLIC;
--> statement-breakpoint
CREATE TRIGGER "delivery_run_approval_insert_guard" BEFORE INSERT ON "delivery_run_approval"
  FOR EACH ROW EXECUTE FUNCTION melarc.delivery_run_approval_insert_guard();
--> statement-breakpoint
-- THE GUARD OF A RECEIPT, restated from 0213 with its one change tied to its cause: a receipt is marked recalled by the completion of the recall of its load, written in this
-- transaction, and by nothing else, whoever the writer is (the recall's tables are born in this migration, which is why the proof is asked here and not in 0213).
CREATE OR REPLACE FUNCTION melarc.delivery_run_receipt_guard() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'a receipt is never removed' USING ERRCODE = '23514';
  END IF;
  IF OLD.state <> 'ACTIVE' OR NEW.state <> 'RECALLED'
     OR (pg_catalog.to_jsonb(NEW) - 'state' - 'recalled_at') IS DISTINCT FROM (pg_catalog.to_jsonb(OLD) - 'state' - 'recalled_at') THEN
    RAISE EXCEPTION 'a receipt is kept as written: a recall marks it and nothing else changes' USING ERRCODE = '23514';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.delivery_run_recall AS c
                  WHERE c.receipt_id = NEW.id AND c.state = 'COMPLETED' AND c.completed_at = pg_catalog.transaction_timestamp()) THEN
    RAISE EXCEPTION 'a receipt is marked recalled by the completion of the recall of its load and by nothing else' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
-- THE GUARD OF AN EXPECTATION OF CASH, restated from 0213 with its one exit tied to its cause: an expectation is resolved `RECALLED` by the completed recall that verified its
-- parcel back, written in this transaction, and by nothing else; its amount is never changed (D-02-43; state-machines.md section 16.3, proposed).
CREATE OR REPLACE FUNCTION melarc.rider_cash_custody_guard() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'an expectation of cash is never removed' USING ERRCODE = '23514';
  END IF;
  IF OLD.state <> 'EXPECTED' OR NEW.state <> 'RESOLVED' OR NEW.resolution_reason_code IS DISTINCT FROM 'RECALLED'
     OR (pg_catalog.to_jsonb(NEW) - 'state' - 'resolution_reason_code' - 'resolved_at') IS DISTINCT FROM (pg_catalog.to_jsonb(OLD) - 'state' - 'resolution_reason_code' - 'resolved_at') THEN
    RAISE EXCEPTION 'an expectation of cash keeps its amount and is resolved by a recall alone, for now' USING ERRCODE = '23514';
  END IF;
  IF NOT EXISTS (SELECT 1 FROM public.delivery_run_recall_parcel AS x
                   JOIN public.delivery_run_recall AS c ON c.id = x.recall_id
                  WHERE c.receipt_id = NEW.receipt_id AND x.order_id = NEW.order_id AND x.outcome = 'VERIFIED'
                    AND c.state = 'COMPLETED' AND c.completed_at = pg_catalog.transaction_timestamp()) THEN
    RAISE EXCEPTION 'an expectation of cash is resolved by the completed recall that verified its parcel back and by nothing else' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
-- THE GUARD OF A RUN, restated from its last definition (0213): as before, and the recall's move, `DISPATCHED -> DRAFT`, for every writer.
CREATE OR REPLACE FUNCTION melarc.delivery_run_guard() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  cancelling boolean := OLD.state = 'DRAFT' AND NEW.state = 'CANCELLED';
  reopening boolean := OLD.state = 'CANCELLED' AND NEW.state = 'DRAFT';
  dispatching boolean := OLD.state = 'DRAFT' AND NEW.state = 'DISPATCHED';
  recalling boolean := OLD.state = 'DISPATCHED' AND NEW.state = 'DRAFT';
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
  IF NEW.state IS DISTINCT FROM OLD.state AND NOT (cancelling OR reopening OR dispatching OR recalling) THEN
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
  -- THE RECALL (task D2 part 2; state-machines.md section 9.1, proposed): a dispatched run returns to draft by the completion of the recall of its load and by nothing else,
  -- as the system under the plan's capability, beside the recall this transaction completed, and nothing of the run changes with it but its dispatch time, which is cleared.
  IF recalling THEN
    IF melarc.principal_type() IS DISTINCT FROM 'SYSTEM' OR melarc.task_capability() IS DISTINCT FROM 'delivery_plan' OR current_user <> 'melarc_owner'
       OR NEW.dispatched_at IS NOT NULL
       OR (pg_catalog.to_jsonb(NEW) - 'version' - 'state' - 'dispatched_at') IS DISTINCT FROM (pg_catalog.to_jsonb(OLD) - 'version' - 'state' - 'dispatched_at')
       OR NOT EXISTS (SELECT 1 FROM public.delivery_run_recall AS c
                       WHERE c.delivery_run_id = NEW.id AND c.state = 'COMPLETED' AND c.completed_at = pg_catalog.transaction_timestamp()) THEN
      RAISE EXCEPTION 'a dispatched run returns to draft by the recall of its load and by nothing else' USING ERRCODE = '23514';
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
-- THE GUARD OF AN ORDER, restated from its last definition (0213): as before, and the recall's move back from ASSIGNED for a parcel verified back, for every writer.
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
  -- THE RECALL (SLICE-002, task D2 part 2; state-machines.md section 9, proposed): an assigned order returns to the state it held before the receipt (ready, or awaiting its call for
  -- a parcel Ops carried) once the hub has verified it back, as the system under the plan's capability, beside the receipt parcel this transaction marked restored to that
  -- very state, and nothing else of the order changes with it. A parcel not verified back does not move.
  IF NEW.fulfilment_state IS DISTINCT FROM OLD.fulfilment_state AND OLD.fulfilment_state = 'ASSIGNED'
     AND NEW.fulfilment_state IN ('READY_FOR_DISPATCH', 'AWAITING_RECIPIENT_CONFIRMATION') THEN
    IF melarc.principal_type() IS DISTINCT FROM 'SYSTEM' OR melarc.task_capability() IS DISTINCT FROM 'delivery_plan' OR current_user <> 'melarc_owner'
       OR OLD.lane IS DISTINCT FROM 'DOORSTEP'
       OR (pg_catalog.to_jsonb(NEW) - 'version' - 'fulfilment_state') IS DISTINCT FROM (pg_catalog.to_jsonb(OLD) - 'version' - 'fulfilment_state')
       OR NOT EXISTS (SELECT 1 FROM public.delivery_run_receipt_parcel AS x
                       WHERE x.order_id = NEW.id AND x.restored_at = pg_catalog.transaction_timestamp() AND x.restored_to = NEW.fulfilment_state) THEN
      RAISE EXCEPTION 'an order returns from assigned by the recall of its load, once the hub has verified it back, and by nothing else' USING ERRCODE = '23514';
    END IF;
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
-- THE GUARD OF A STOP, restated from its last definition (0208): as before, and two skips of the recovery (a parcel taken off by the resolution of its report; a parcel not recovered).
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
    IF skip = 'NOT_RECOVERED' THEN
      -- THE RECALL (task D2 part 2; state-machines.md section 12.1, proposed): a parcel the hub did not verify back, held by a Senior Ops as not recovered, is skipped with its
      -- claim KEPT, beside the receipt parcel this transaction marked and its live hold, as the system under the plan's capability; nothing releases it but the hold's disposition.
      IF melarc.principal_type() IS DISTINCT FROM 'SYSTEM' OR melarc.task_capability() IS DISTINCT FROM 'delivery_plan' OR current_user <> 'melarc_owner'
         OR OLD.released_at IS NOT NULL OR NEW.released_at IS NOT NULL
         OR NOT EXISTS (SELECT 1 FROM public.delivery_run_receipt_parcel AS x WHERE x.stop_id = NEW.id AND x.not_recovered_at = pg_catalog.transaction_timestamp())
         OR NOT EXISTS (SELECT 1 FROM public.parcel_hold AS h WHERE h.order_id = NEW.order_id AND h.released_at IS NULL) THEN
        RAISE EXCEPTION 'a parcel not recovered keeps its claim and its hold: it is skipped by the completion of a recall and by nothing else' USING ERRCODE = '23514';
      END IF;
    ELSIF skip = 'LOAD_DISCREPANCY' THEN
      -- THE RESOLUTION OF A REPORT (task D2 part 2): a missing or damaged parcel is taken off the load, claim released, beside the resolution this transaction wrote and the hold it names.
      IF melarc.principal_type() IS DISTINCT FROM 'SYSTEM' OR melarc.task_capability() IS DISTINCT FROM 'delivery_plan' OR current_user <> 'melarc_owner'
         OR OLD.released_at IS NOT NULL OR NEW.released_at IS NULL
         OR NOT EXISTS (SELECT 1 FROM public.delivery_run AS r WHERE r.id = NEW.delivery_run_id AND r.state = 'DRAFT')
         OR NOT EXISTS (SELECT 1 FROM public.delivery_load_discrepancy AS d
                         WHERE d.id::text = (NEW.skip_snapshot ->> 'discrepancy_id') AND d.delivery_run_id = NEW.delivery_run_id AND d.order_id = NEW.order_id
                           AND d.state = 'RESOLVED' AND d.resolution IN ('REMOVED_AND_HELD', 'ISOLATED_FOR_SENIOR') AND d.resolved_at = pg_catalog.transaction_timestamp()
                           AND d.parcel_hold_id IS NOT NULL) THEN
        RAISE EXCEPTION 'a parcel is taken off the load by the resolution of its report and by nothing else' USING ERRCODE = '23514';
      END IF;
    ELSE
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
-- THE REPORT (the rider's act). Before the receipt it ends the approval the rider was shown (the corrected list is a new approval) and the run stays a draft; after it
-- it is a dispute linked to the receipt, which blocks the start. The rider names a parcel of the load or what it read on one it did not expect, and **cannot add a
-- parcel**; a damaged parcel cites stored photographs the rider captured of it. D1's order of locks holds: the run, the orders in identifier order, the rider's lock.
CREATE FUNCTION melarc.report_load_discrepancy(p_run uuid, p_id uuid, p_kind text, p_order uuid, p_reference text, p_note text, p_evidence uuid[])
RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  previous_type text := coalesce(pg_catalog.current_setting('melarc.principal_type', true), '');
  previous_capability text := coalesce(pg_catalog.current_setting('melarc.task_capability', true), '');
  me uuid := melarc.current_rider_id();
  run public.delivery_run%ROWTYPE;
  approval public.delivery_run_approval%ROWTYPE;
  receipt public.delivery_run_receipt%ROWTYPE;
  orders uuid[];
  reference text := nullif(pg_catalog.btrim(coalesce(p_reference, '')), '');
  note text := nullif(pg_catalog.btrim(coalesce(p_note, '')), '');
  cited uuid[] := coalesce(p_evidence, ARRAY[]::uuid[]);
  in_load boolean := true;
BEGIN
  IF melarc.principal_type() IS DISTINCT FROM 'RIDER' OR NOT melarc.holds_run_work_key() THEN
    RAISE EXCEPTION 'a load is reported against by the rider who holds it' USING ERRCODE = '42501';
  END IF;
  PERFORM 1 FROM public.delivery_run AS r WHERE r.id = p_run AND r.assigned_rider_id = me FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'no such delivery run' USING ERRCODE = '23514', DETAIL = 'reason=NOT_FOUND', HINT = 'rule=no_run';
  END IF;
  PERFORM pg_catalog.set_config('melarc.principal_type', 'SYSTEM', true);
  PERFORM pg_catalog.set_config('melarc.task_capability', 'delivery_plan', true);
  SELECT r.* INTO run FROM public.delivery_run AS r WHERE r.id = p_run;
  -- What the report is of, in the shape of its kind.
  IF p_kind IS NULL OR p_kind NOT IN ('MISSING', 'UNEXPECTED', 'DAMAGED', 'OTHER') THEN
    RAISE EXCEPTION 'a report is of a parcel missing, unexpected, damaged or of another fault' USING ERRCODE = '23514', DETAIL = 'reason=VALIDATION_FAILED', HINT = 'rule=kind';
  END IF;
  IF p_kind IN ('MISSING', 'DAMAGED') AND p_order IS NULL THEN
    RAISE EXCEPTION 'a missing or damaged parcel is named' USING ERRCODE = '23514', DETAIL = 'reason=VALIDATION_FAILED', HINT = 'rule=names_a_parcel';
  END IF;
  IF p_kind = 'UNEXPECTED' AND (p_order IS NOT NULL OR reference IS NULL) THEN
    RAISE EXCEPTION 'a parcel that was not expected is told by what was read on it, and the rider names no order' USING ERRCODE = '23514', DETAIL = 'reason=VALIDATION_FAILED', HINT = 'rule=names_what_was_read';
  END IF;
  IF p_kind = 'OTHER' AND note IS NULL THEN
    RAISE EXCEPTION 'another fault is told in words' USING ERRCODE = '23514', DETAIL = 'reason=VALIDATION_FAILED', HINT = 'rule=needs_a_note';
  END IF;
  IF p_kind <> 'DAMAGED' AND pg_catalog.cardinality(cited) > 0 THEN
    RAISE EXCEPTION 'photographs are cited for a damaged parcel' USING ERRCODE = '23514', DETAIL = 'reason=VALIDATION_FAILED', HINT = 'rule=photographs_are_for_damage';
  END IF;
  IF p_kind = 'DAMAGED' AND NOT (pg_catalog.cardinality(cited) BETWEEN 1 AND 5) THEN
    RAISE EXCEPTION 'a damaged parcel cites its photographs' USING ERRCODE = '23514', DETAIL = 'reason=VALIDATION_FAILED', HINT = 'rule=damage_photographs';
  END IF;
  -- Which stage the load is at.
  IF run.state = 'DRAFT' THEN
    SELECT a.* INTO approval FROM public.delivery_run_approval AS a WHERE a.delivery_run_id = p_run AND a.state = 'APPROVED';
    IF NOT FOUND THEN
      RAISE EXCEPTION 'there is no approved load to report against' USING ERRCODE = '23514', DETAIL = 'reason=STATE_CONFLICT', HINT = 'rule=no_approval';
    END IF;
    SELECT pg_catalog.array_agg(p.order_id ORDER BY p.order_id) INTO orders FROM public.delivery_run_approval_parcel AS p WHERE p.approval_id = approval.id;
    PERFORM 1 FROM public."order" AS o WHERE o.id = ANY (coalesce(orders, ARRAY[]::uuid[])) ORDER BY o.id FOR NO KEY UPDATE;
    PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('melarc.delivery_approval.rider:' || me::text, 0));
    SELECT a.* INTO approval FROM public.delivery_run_approval AS a WHERE a.id = approval.id FOR UPDATE;
    IF approval.state <> 'APPROVED' THEN
      RAISE EXCEPTION 'the approval is no longer the live approval of the run' USING ERRCODE = '23514', DETAIL = 'reason=STATE_CONFLICT', HINT = 'rule=approval_not_live';
    END IF;
    IF p_order IS NOT NULL THEN
      in_load := p_order = ANY (coalesce(orders, ARRAY[]::uuid[]));
    END IF;
  ELSIF run.state = 'DISPATCHED' THEN
    SELECT x.* INTO receipt FROM public.delivery_run_receipt AS x WHERE x.delivery_run_id = p_run AND x.state = 'ACTIVE';
    IF NOT FOUND THEN
      RAISE EXCEPTION 'the run holds no receipt to dispute' USING ERRCODE = '23514', DETAIL = 'reason=STATE_CONFLICT', HINT = 'rule=no_receipt';
    END IF;
    IF p_order IS NOT NULL THEN
      in_load := EXISTS (SELECT 1 FROM public.delivery_run_receipt_parcel AS p
                          WHERE p.receipt_id = receipt.id AND p.order_id = p_order AND p.restored_at IS NULL AND p.not_recovered_at IS NULL);
    END IF;
  ELSE
    RAISE EXCEPTION 'a load is reported against before the run starts' USING ERRCODE = '23514', DETAIL = 'reason=STATE_CONFLICT', HINT = 'rule=not_before_the_start';
  END IF;
  IF NOT in_load THEN
    RAISE EXCEPTION 'a parcel is reported if it is one of the load, and a rider adds none' USING ERRCODE = '23514', DETAIL = 'reason=VALIDATION_FAILED', HINT = 'rule=not_in_the_load';
  END IF;
  -- A second report of the same parcel for the same fault, while the first is open, is the first one.
  IF p_order IS NOT NULL AND EXISTS (SELECT 1 FROM public.delivery_load_discrepancy AS d
                                      WHERE d.delivery_run_id = p_run AND d.kind = p_kind AND d.order_id = p_order AND d.state = 'OPEN') THEN
    RAISE EXCEPTION 'that parcel is already reported for that fault' USING ERRCODE = '23514', DETAIL = 'reason=STATE_CONFLICT', HINT = 'rule=already_reported';
  END IF;
  -- The photographs: stored records the reporting rider captured of this very parcel, each cited once.
  IF p_kind = 'DAMAGED' AND (SELECT pg_catalog.count(DISTINCT e.id) FROM public.evidence AS e
                              WHERE e.id = ANY (cited) AND e.state = 'STORED' AND e.owner_type = 'ORDER' AND e.owner_id = p_order AND e.purpose = 'CONDITION'
                                AND e.captured_by_principal_type = 'RIDER' AND e.captured_by_actor = me) IS DISTINCT FROM pg_catalog.cardinality(cited) THEN
    RAISE EXCEPTION 'the photographs of a damaged parcel are stored records the rider captured of it, each cited once' USING ERRCODE = '23514', DETAIL = 'reason=VALIDATION_FAILED', HINT = 'rule=damage_photographs';
  END IF;
  INSERT INTO public.delivery_load_discrepancy (id, delivery_run_id, responsible_hub_id, approval_id, receipt_id, reported_by, kind, order_id, parcel_reference, note, evidence_ids)
  VALUES (p_id, p_run, run.responsible_hub_id, coalesce(approval.id, receipt.approval_id), receipt.id, me, p_kind, p_order, reference, note, cited);
  IF run.state = 'DRAFT' THEN
    -- Before the receipt the approval the rider was shown ends, in the rider's name, and the corrected list is a new approval.
    PERFORM pg_catalog.set_config('melarc.principal_type', previous_type, true);
    PERFORM pg_catalog.set_config('melarc.task_capability', previous_capability, true);
    PERFORM melarc.end_load_approvals(ARRAY[p_run], 'LOAD_DISCREPANCY');
  END IF;
  PERFORM pg_catalog.set_config('melarc.principal_type', previous_type, true);
  PERFORM pg_catalog.set_config('melarc.task_capability', previous_capability, true);
  RETURN p_id;
END
$$;
--> statement-breakpoint
ALTER FUNCTION melarc.report_load_discrepancy(uuid, uuid, text, uuid, text, text, uuid[]) OWNER TO melarc_owner;
--> statement-breakpoint
REVOKE ALL ON FUNCTION melarc.report_load_discrepancy(uuid, uuid, text, uuid, text, text, uuid[]) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION melarc.report_load_discrepancy(uuid, uuid, text, uuid, text, text, uuid[]) TO melarc_api_runtime;
--> statement-breakpoint
-- THE RESOLUTION (Ops's act), under the run's lock. Before the receipt: a missing parcel is taken off the load and placed under a hold with the incident (never back
-- in the pool), a damaged one the same and isolated for Senior Ops, an unexpected one is identified (it goes back to its own assignment or is to be added after the
-- checks, which is `addDeliveryStops`' to judge), another fault is noted; the list is corrected by a new approval. After the receipt: a dispute is closed by a verified
-- outcome, in words, and never by a second acknowledgement. A missing parcel after the receipt is the recall's, not this act's.
CREATE FUNCTION melarc.resolve_load_discrepancy(p_run uuid, p_discrepancy uuid, p_resolution text, p_incident text, p_identified uuid, p_note text)
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  previous_type text := coalesce(pg_catalog.current_setting('melarc.principal_type', true), '');
  previous_capability text := coalesce(pg_catalog.current_setting('melarc.task_capability', true), '');
  officer uuid := melarc.current_principal_id();
  d public.delivery_load_discrepancy%ROWTYPE;
  run public.delivery_run%ROWTYPE;
  incident_text text := nullif(pg_catalog.btrim(coalesce(p_incident, '')), '');
  note_text text := nullif(pg_catalog.btrim(coalesce(p_note, '')), '');
  hold uuid;
  taken integer;
  expected text;
BEGIN
  IF melarc.principal_type() IS DISTINCT FROM 'STAFF' OR coalesce(pg_catalog.current_setting('melarc.authorization_key', true), '') <> 'dispatch.run.dispatch' THEN
    RAISE EXCEPTION 'a report against a load is resolved by an officer under the dispatch key' USING ERRCODE = '42501';
  END IF;
  IF NOT melarc.lock_delivery_run(p_run) THEN
    RAISE EXCEPTION 'no such delivery run' USING ERRCODE = '23514', DETAIL = 'reason=NOT_FOUND', HINT = 'rule=no_run';
  END IF;
  PERFORM pg_catalog.set_config('melarc.principal_type', 'SYSTEM', true);
  PERFORM pg_catalog.set_config('melarc.task_capability', 'delivery_plan', true);
  SELECT x.* INTO d FROM public.delivery_load_discrepancy AS x WHERE x.id = p_discrepancy AND x.delivery_run_id = p_run FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'no such report against this run' USING ERRCODE = '23514', DETAIL = 'reason=NOT_FOUND', HINT = 'rule=no_discrepancy';
  END IF;
  IF d.state <> 'OPEN' THEN
    RAISE EXCEPTION 'the report has been resolved' USING ERRCODE = '23514', DETAIL = 'reason=STATE_CONFLICT', HINT = 'rule=already_resolved';
  END IF;
  SELECT r.* INTO run FROM public.delivery_run AS r WHERE r.id = p_run;
  IF d.receipt_id IS NOT NULL THEN
    -- A dispute of the receipt: closed by a verified outcome in words, while the load stands received.
    IF p_resolution IS DISTINCT FROM 'VERIFIED' OR note_text IS NULL THEN
      RAISE EXCEPTION 'a dispute of a receipt is closed by a verified outcome, in words, or by the recall' USING ERRCODE = '23514', DETAIL = 'reason=VALIDATION_FAILED', HINT = 'rule=dispute_is_verified_or_recalled';
    END IF;
    IF run.state <> 'DISPATCHED' THEN
      RAISE EXCEPTION 'the load is no longer received' USING ERRCODE = '23514', DETAIL = 'reason=STATE_CONFLICT', HINT = 'rule=not_dispatched';
    END IF;
    UPDATE public.delivery_load_discrepancy SET state = 'RESOLVED', resolution = 'VERIFIED', resolved_by = officer, resolved_at = pg_catalog.transaction_timestamp(), resolution_note = note_text
     WHERE id = d.id;
  ELSE
    IF run.state <> 'DRAFT' THEN
      RAISE EXCEPTION 'a report made before the receipt is resolved while the run is a draft' USING ERRCODE = '23514', DETAIL = 'reason=STATE_CONFLICT', HINT = 'rule=not_draft';
    END IF;
    IF d.kind IN ('MISSING', 'DAMAGED') THEN
      expected := CASE d.kind WHEN 'MISSING' THEN 'REMOVED_AND_HELD' ELSE 'ISOLATED_FOR_SENIOR' END;
      IF p_resolution IS DISTINCT FROM expected THEN
        RAISE EXCEPTION 'a missing parcel is removed and held, and a damaged one isolated for Senior Ops' USING ERRCODE = '23514', DETAIL = 'reason=VALIDATION_FAILED', HINT = 'rule=resolution_not_for_kind';
      END IF;
      IF incident_text IS NULL THEN
        RAISE EXCEPTION 'the hold names the incident it was opened under' USING ERRCODE = '23514', DETAIL = 'reason=VALIDATION_FAILED', HINT = 'rule=incident_required';
      END IF;
      PERFORM 1 FROM public."order" AS o WHERE o.id = d.order_id FOR NO KEY UPDATE;
      hold := pg_catalog.uuidv7();
      INSERT INTO public.parcel_hold (id, order_id, responsible_hub_id, kind, accountable_holder_type, accountable_holder_id, incident_reference, recorded_by, escalated_at)
      VALUES (hold, d.order_id, d.responsible_hub_id, d.kind, 'STAFF', officer, incident_text, officer, CASE d.kind WHEN 'DAMAGED' THEN pg_catalog.clock_timestamp() END);
      UPDATE public.delivery_load_discrepancy SET state = 'RESOLVED', resolution = p_resolution, resolved_by = officer, resolved_at = pg_catalog.transaction_timestamp(),
             resolution_note = note_text, parcel_hold_id = hold
       WHERE id = d.id;
      -- The parcel is taken off the load: its stop is skipped with its claim released, beside the resolution just written, and the hold keeps it out of the pool.
      UPDATE public.delivery_stop SET state = 'SKIPPED', released_at = pg_catalog.clock_timestamp(),
             skip_snapshot = pg_catalog.jsonb_build_object('reason_code', 'LOAD_DISCREPANCY', 'discrepancy_id', d.id::text, 'kind', d.kind, 'skipped_by', officer::text)
       WHERE delivery_run_id = p_run AND order_id = d.order_id AND state = 'PENDING' AND released_at IS NULL;
      GET DIAGNOSTICS taken = ROW_COUNT;
      IF taken <> 1 THEN
        RAISE EXCEPTION 'the parcel is no longer a pending stop of the run' USING ERRCODE = '23514', DETAIL = 'reason=STATE_CONFLICT', HINT = 'rule=stop_not_pending';
      END IF;
    ELSIF d.kind = 'UNEXPECTED' THEN
      IF p_resolution IS NULL OR p_resolution NOT IN ('IDENTIFIED_RETURNED', 'IDENTIFIED_TO_ADD') OR p_identified IS NULL THEN
        RAISE EXCEPTION 'a parcel that was not expected is identified, and goes back to its assignment or is to be added after the checks' USING ERRCODE = '23514', DETAIL = 'reason=VALIDATION_FAILED', HINT = 'rule=resolution_not_for_kind';
      END IF;
      IF NOT EXISTS (SELECT 1 FROM public."order" AS o WHERE o.id = p_identified AND o.responsible_hub_id = d.responsible_hub_id) THEN
        RAISE EXCEPTION 'the order the parcel is identified as is one of the hub''s' USING ERRCODE = '23514', DETAIL = 'reason=VALIDATION_FAILED', HINT = 'rule=unknown_order';
      END IF;
      -- A parcel that was not expected is none of the load: an order that is a live stop of this very run is not what it is identified as (the fault is another one, noted in words).
      IF EXISTS (SELECT 1 FROM public.delivery_stop AS s WHERE s.delivery_run_id = p_run AND s.order_id = p_identified AND s.state = 'PENDING' AND s.released_at IS NULL) THEN
        RAISE EXCEPTION 'a parcel that was not expected is none of the load' USING ERRCODE = '23514', DETAIL = 'reason=VALIDATION_FAILED', HINT = 'rule=identified_is_in_the_load';
      END IF;
      UPDATE public.delivery_load_discrepancy SET state = 'RESOLVED', resolution = p_resolution, resolved_by = officer, resolved_at = pg_catalog.transaction_timestamp(),
             resolution_note = note_text, identified_order_id = p_identified
       WHERE id = d.id;
    ELSE
      IF p_resolution IS DISTINCT FROM 'NOTED' OR note_text IS NULL THEN
        RAISE EXCEPTION 'another fault is noted, in words' USING ERRCODE = '23514', DETAIL = 'reason=VALIDATION_FAILED', HINT = 'rule=resolution_not_for_kind';
      END IF;
      UPDATE public.delivery_load_discrepancy SET state = 'RESOLVED', resolution = 'NOTED', resolved_by = officer, resolved_at = pg_catalog.transaction_timestamp(), resolution_note = note_text
       WHERE id = d.id;
    END IF;
  END IF;
  PERFORM pg_catalog.set_config('melarc.principal_type', previous_type, true);
  PERFORM pg_catalog.set_config('melarc.task_capability', previous_capability, true);
END
$$;
--> statement-breakpoint
ALTER FUNCTION melarc.resolve_load_discrepancy(uuid, uuid, text, text, uuid, text) OWNER TO melarc_owner;
--> statement-breakpoint
REVOKE ALL ON FUNCTION melarc.resolve_load_discrepancy(uuid, uuid, text, text, uuid, text) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION melarc.resolve_load_discrepancy(uuid, uuid, text, text, uuid, text) TO melarc_api_runtime;
--> statement-breakpoint
-- THE RECALL (Ops's act, repeated), under the run's lock: before the start only. The first request opens it and freezes the load; each request records the parcels
-- the hub has verified back (the officer, the moment and the reference of each) and, where a Senior Ops says so, the parcels held as not recovered (the incident of
-- each); an escalation records the gap and clears nothing. **It completes, in the request that records the last parcel, only when every parcel of the receipt is
-- verified or held**: then the run is a draft again (its dispatch time cleared, its history kept in the receipt, which is marked recalled), each verified order returns
-- to the state it held before the receipt with its expectation resolved, each held parcel's stop is skipped as not recovered with its claim kept and its order still
-- assigned, its expectation open and its hold live, and the disputes still open are closed by the recall.
CREATE FUNCTION melarc.recall_delivery_run_load(p_run uuid, p_recall uuid, p_verified jsonb, p_held jsonb, p_escalate boolean)
RETURNS TABLE (recall_id uuid, completed boolean)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  previous_type text := coalesce(pg_catalog.current_setting('melarc.principal_type', true), '');
  previous_capability text := coalesce(pg_catalog.current_setting('melarc.task_capability', true), '');
  officer uuid := melarc.current_principal_id();
  run public.delivery_run%ROWTYPE;
  receipt public.delivery_run_receipt%ROWTYPE;
  recall public.delivery_run_recall%ROWTYPE;
  entry jsonb;
  entry_order uuid;
  entry_reference text;
  recorded public.delivery_run_recall_parcel%ROWTYPE;
  hold uuid;
  total integer;
  settled integer;
  moment timestamptz := pg_catalog.transaction_timestamp();
BEGIN
  IF melarc.principal_type() IS DISTINCT FROM 'STAFF' OR coalesce(pg_catalog.current_setting('melarc.authorization_key', true), '') <> 'dispatch.run.dispatch' THEN
    RAISE EXCEPTION 'a load is recalled by an officer under the dispatch key' USING ERRCODE = '42501';
  END IF;
  IF NOT melarc.lock_delivery_run(p_run) THEN
    RAISE EXCEPTION 'no such delivery run' USING ERRCODE = '23514', DETAIL = 'reason=NOT_FOUND', HINT = 'rule=no_run';
  END IF;
  PERFORM pg_catalog.set_config('melarc.principal_type', 'SYSTEM', true);
  PERFORM pg_catalog.set_config('melarc.task_capability', 'delivery_plan', true);
  SELECT r.* INTO run FROM public.delivery_run AS r WHERE r.id = p_run;
  IF run.state <> 'DISPATCHED' THEN
    RAISE EXCEPTION 'a load is recalled while it is received and before the run starts' USING ERRCODE = '23514', DETAIL = 'reason=STATE_CONFLICT', HINT = 'rule=not_dispatched';
  END IF;
  SELECT x.* INTO receipt FROM public.delivery_run_receipt AS x WHERE x.delivery_run_id = p_run AND x.state = 'ACTIVE';
  IF NOT FOUND THEN
    RAISE EXCEPTION 'the run holds no receipt to recall' USING ERRCODE = '23514', DETAIL = 'reason=STATE_CONFLICT', HINT = 'rule=no_receipt';
  END IF;
  SELECT c.* INTO recall FROM public.delivery_run_recall AS c WHERE c.delivery_run_id = p_run AND c.state = 'OPEN' FOR UPDATE;
  IF NOT FOUND THEN
    INSERT INTO public.delivery_run_recall (id, delivery_run_id, responsible_hub_id, receipt_id, opened_by) VALUES (p_recall, p_run, run.responsible_hub_id, receipt.id, officer);
    SELECT c.* INTO recall FROM public.delivery_run_recall AS c WHERE c.id = p_recall;
  END IF;
  -- The parcels the hub has verified back.
  FOR entry IN SELECT pg_catalog.jsonb_array_elements(coalesce(p_verified, '[]'::jsonb)) LOOP
    entry_order := (entry ->> 'order_id')::uuid;
    entry_reference := nullif(pg_catalog.btrim(coalesce(entry ->> 'reference', '')), '');
    IF entry_reference IS NULL THEN
      RAISE EXCEPTION 'each parcel verified back is given the reference of its verification' USING ERRCODE = '23514', DETAIL = 'reason=VALIDATION_FAILED', HINT = 'rule=reference_required';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM public.delivery_run_receipt_parcel AS p WHERE p.receipt_id = receipt.id AND p.order_id = entry_order) THEN
      RAISE EXCEPTION 'a parcel verified back is one of the received load' USING ERRCODE = '23514', DETAIL = 'reason=VALIDATION_FAILED', HINT = 'rule=not_in_the_load';
    END IF;
    SELECT x.* INTO recorded FROM public.delivery_run_recall_parcel AS x WHERE x.recall_id = recall.id AND x.order_id = entry_order;
    IF FOUND THEN
      IF recorded.outcome <> 'VERIFIED' THEN
        RAISE EXCEPTION 'the parcel was held as not recovered' USING ERRCODE = '23514', DETAIL = 'reason=STATE_CONFLICT', HINT = 'rule=already_held';
      END IF;
    ELSE
      INSERT INTO public.delivery_run_recall_parcel (recall_id, order_id, responsible_hub_id, outcome, recorded_by, reference)
      VALUES (recall.id, entry_order, run.responsible_hub_id, 'VERIFIED', officer, entry_reference);
    END IF;
  END LOOP;
  -- The parcels a Senior Ops holds as not recovered: the rider stays accountable, and the incident is the hold's.
  FOR entry IN SELECT pg_catalog.jsonb_array_elements(coalesce(p_held, '[]'::jsonb)) LOOP
    entry_order := (entry ->> 'order_id')::uuid;
    entry_reference := nullif(pg_catalog.btrim(coalesce(entry ->> 'incident_reference', '')), '');
    IF entry_reference IS NULL THEN
      RAISE EXCEPTION 'the hold names the incident it was opened under' USING ERRCODE = '23514', DETAIL = 'reason=VALIDATION_FAILED', HINT = 'rule=incident_required';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM public.delivery_run_receipt_parcel AS p WHERE p.receipt_id = receipt.id AND p.order_id = entry_order) THEN
      RAISE EXCEPTION 'a parcel held as not recovered is one of the received load' USING ERRCODE = '23514', DETAIL = 'reason=VALIDATION_FAILED', HINT = 'rule=not_in_the_load';
    END IF;
    SELECT x.* INTO recorded FROM public.delivery_run_recall_parcel AS x WHERE x.recall_id = recall.id AND x.order_id = entry_order;
    IF FOUND THEN
      IF recorded.outcome <> 'HELD' THEN
        RAISE EXCEPTION 'the parcel was verified back' USING ERRCODE = '23514', DETAIL = 'reason=STATE_CONFLICT', HINT = 'rule=already_verified';
      END IF;
    ELSE
      PERFORM 1 FROM public."order" AS o WHERE o.id = entry_order FOR NO KEY UPDATE;
      hold := pg_catalog.uuidv7();
      INSERT INTO public.parcel_hold (id, order_id, responsible_hub_id, kind, accountable_holder_type, accountable_holder_id, incident_reference, recorded_by, escalated_at)
      VALUES (hold, entry_order, run.responsible_hub_id, 'MISSING', 'RIDER', run.assigned_rider_id, entry_reference, officer, pg_catalog.clock_timestamp());
      INSERT INTO public.delivery_run_recall_parcel (recall_id, order_id, responsible_hub_id, outcome, recorded_by, reference, parcel_hold_id)
      VALUES (recall.id, entry_order, run.responsible_hub_id, 'HELD', officer, entry_reference, hold);
    END IF;
  END LOOP;
  -- An escalation records the gap, once, and clears nothing.
  IF coalesce(p_escalate, false) AND recall.escalated_at IS NULL THEN
    UPDATE public.delivery_run_recall SET escalated_at = pg_catalog.clock_timestamp(), escalated_by = officer WHERE id = recall.id;
  END IF;
  SELECT pg_catalog.count(*)::integer INTO total FROM public.delivery_run_receipt_parcel AS p WHERE p.receipt_id = receipt.id;
  SELECT pg_catalog.count(*)::integer INTO settled FROM public.delivery_run_recall_parcel AS x WHERE x.recall_id = recall.id;
  IF settled < total THEN
    PERFORM pg_catalog.set_config('melarc.principal_type', previous_type, true);
    PERFORM pg_catalog.set_config('melarc.task_capability', previous_capability, true);
    RETURN QUERY SELECT recall.id, false;
    RETURN;
  END IF;
  -- THE COMPLETION, in this transaction.
  UPDATE public.delivery_run_recall SET state = 'COMPLETED', completed_at = moment, completed_by = officer WHERE id = recall.id;
  UPDATE public.delivery_run SET state = 'DRAFT', dispatched_at = NULL WHERE id = p_run;
  UPDATE public.delivery_run_receipt SET state = 'RECALLED', recalled_at = moment WHERE id = receipt.id;
  UPDATE public.delivery_run_receipt_parcel AS p SET restored_at = moment, restored_to = p.previous_fulfilment_state
    FROM public.delivery_run_recall_parcel AS x
   WHERE p.receipt_id = receipt.id AND x.recall_id = recall.id AND x.order_id = p.order_id AND x.outcome = 'VERIFIED';
  UPDATE public."order" AS o SET fulfilment_state = p.previous_fulfilment_state
    FROM public.delivery_run_receipt_parcel AS p WHERE p.receipt_id = receipt.id AND p.restored_at = moment AND o.id = p.order_id;
  UPDATE public.rider_cash_custody AS c SET state = 'RESOLVED', resolution_reason_code = 'RECALLED', resolved_at = pg_catalog.clock_timestamp()
    FROM public.delivery_run_receipt_parcel AS p
   WHERE c.receipt_id = receipt.id AND p.receipt_id = receipt.id AND p.order_id = c.order_id AND p.restored_at = moment AND c.state = 'EXPECTED';
  UPDATE public.delivery_run_receipt_parcel AS p SET not_recovered_at = moment
    FROM public.delivery_run_recall_parcel AS x
   WHERE p.receipt_id = receipt.id AND x.recall_id = recall.id AND x.order_id = p.order_id AND x.outcome = 'HELD';
  UPDATE public.delivery_stop AS s SET state = 'SKIPPED',
         skip_snapshot = pg_catalog.jsonb_build_object('reason_code', 'NOT_RECOVERED', 'recall_id', recall.id::text, 'skipped_by', officer::text)
    FROM public.delivery_run_receipt_parcel AS p WHERE p.receipt_id = receipt.id AND p.not_recovered_at = moment AND s.id = p.stop_id;
  UPDATE public.delivery_load_discrepancy SET state = 'RESOLVED', resolution = 'RECALLED', resolved_by = officer, resolved_at = pg_catalog.clock_timestamp(),
         resolution_note = 'The load was recalled'
   WHERE delivery_run_id = p_run AND receipt_id = receipt.id AND state = 'OPEN';
  PERFORM pg_catalog.set_config('melarc.principal_type', previous_type, true);
  PERFORM pg_catalog.set_config('melarc.task_capability', previous_capability, true);
  RETURN QUERY SELECT recall.id, true;
END
$$;
--> statement-breakpoint
ALTER FUNCTION melarc.recall_delivery_run_load(uuid, uuid, jsonb, jsonb, boolean) OWNER TO melarc_owner;
--> statement-breakpoint
REVOKE ALL ON FUNCTION melarc.recall_delivery_run_load(uuid, uuid, jsonb, jsonb, boolean) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION melarc.recall_delivery_run_load(uuid, uuid, jsonb, jsonb, boolean) TO melarc_api_runtime;
--> statement-breakpoint
-- The rider's own event of a report, in the rider's name, only beside the report it made.
CREATE POLICY "audit_event_insert_rider_discrepancy" ON "audit_event" FOR INSERT WITH CHECK (
  CASE melarc.principal_type()
    WHEN 'RIDER' THEN actor_type = 'RIDER' AND actor_id = melarc.current_principal_id() AND surface_context = 'RIDER_ANDROID'
      AND coalesce(current_setting('melarc.authorization_key', true), '') = 'dispatch.run.execute'
      AND event_code = 'dispatch.run.load_discrepancy_reported' AND object_type = 'DeliveryRun' AND outcome = 'SUCCEEDED' AND enhanced = false
      AND note IS NULL AND before_after IS NULL AND device_context IS NULL AND actor_bundle IS NULL AND vendor_organization_id IS NULL AND approval_id IS NULL
      AND correlation_id = current_setting('melarc.correlation_id', true)
      AND EXISTS (SELECT 1 FROM "delivery_load_discrepancy" AS d
                   WHERE d.id::text = "audit_event"."related_ids" ->> 'delivery_load_discrepancy_id' AND d.delivery_run_id = "audit_event"."object_id"
                     AND d.responsible_hub_id = "audit_event"."responsible_hub_id" AND d.reported_by = melarc.current_rider_id())
    ELSE false
  END
);
