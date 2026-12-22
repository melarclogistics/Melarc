ALTER TABLE "delivery_load_discrepancy" DROP CONSTRAINT "delivery_load_discrepancy_resolution_closed";--> statement-breakpoint
ALTER TABLE "parcel_hold" DROP CONSTRAINT "parcel_hold_holder_type_closed";--> statement-breakpoint
ALTER TABLE "delivery_load_discrepancy" ADD COLUMN "pending_action" text;--> statement-breakpoint
ALTER TABLE "delivery_load_discrepancy" ADD COLUMN "identified_by" uuid;--> statement-breakpoint
ALTER TABLE "delivery_load_discrepancy" ADD COLUMN "identified_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "delivery_load_discrepancy" ADD COLUMN "verification_reference" text;--> statement-breakpoint
ALTER TABLE "delivery_load_discrepancy" ADD COLUMN "escalated_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "delivery_load_discrepancy" ADD COLUMN "escalated_by" uuid;--> statement-breakpoint
ALTER TABLE "parcel_hold" ADD COLUMN "holder_basis" text;--> statement-breakpoint
ALTER TABLE "delivery_load_discrepancy" ADD CONSTRAINT "delivery_load_discrepancy_pending_action_closed" CHECK ("delivery_load_discrepancy"."pending_action" IS NULL OR "delivery_load_discrepancy"."pending_action" IN ('RETURN', 'ADD'));--> statement-breakpoint
ALTER TABLE "delivery_load_discrepancy" ADD CONSTRAINT "delivery_load_discrepancy_identified_facts" CHECK (("delivery_load_discrepancy"."pending_action" IS NULL) = ("delivery_load_discrepancy"."identified_by" IS NULL) AND ("delivery_load_discrepancy"."pending_action" IS NULL) = ("delivery_load_discrepancy"."identified_at" IS NULL) AND ("delivery_load_discrepancy"."pending_action" IS NULL OR "delivery_load_discrepancy"."identified_order_id" IS NOT NULL));--> statement-breakpoint
ALTER TABLE "delivery_load_discrepancy" ADD CONSTRAINT "delivery_load_discrepancy_escalated_facts" CHECK (("delivery_load_discrepancy"."escalated_at" IS NULL) = ("delivery_load_discrepancy"."escalated_by" IS NULL));--> statement-breakpoint
ALTER TABLE "delivery_load_discrepancy" ADD CONSTRAINT "delivery_load_discrepancy_resolution_closed" CHECK ("delivery_load_discrepancy"."resolution" IS NULL OR "delivery_load_discrepancy"."resolution" IN ('REMOVED_AND_HELD', 'ISOLATED_FOR_SENIOR', 'IDENTIFIED_RETURNED', 'IDENTIFIED_TO_ADD', 'RETURN_VERIFIED', 'ADDED', 'NOTED', 'VERIFIED', 'RECALLED'));--> statement-breakpoint
ALTER TABLE "parcel_hold" ADD CONSTRAINT "parcel_hold_holder_basis_closed" CHECK ("parcel_hold"."holder_basis" IS NULL OR "parcel_hold"."holder_basis" IN ('HUB_CUSTODY', 'RECEIPT'));--> statement-breakpoint
ALTER TABLE "parcel_hold" ADD CONSTRAINT "parcel_hold_holder_type_closed" CHECK ("parcel_hold"."accountable_holder_type" IN ('RIDER', 'STAFF', 'HUB'));
--> statement-breakpoint
-- SLICE-002, the repairs of Batch 4 (the owner's instruction of 15 December 2026, Phase A; findings A1 to A8). Forward of 0215; nothing earlier is edited.
--
-- A1: a report names the load it is about (an approval before the receipt, a receipt after it) and the rider may make every distinct fault against that exact load, also while the first
--     report is still being investigated; an unexpected parcel is identified and then waits for the evidence of what was promised (its return verified, or its addition made).
-- A2: a parcel a report names is held out of every pool, run and transfer until the report is resolved, and the shared blockers say so; the cancellation of a draft keeps the claim of such a
--     parcel, asks for the hub's accountability for the load awaiting its receipt and hands the open reports to Senior Ops.
-- A3: a hold names who is accountable (the hub before any receipt, the receipt's rider after it) apart from the officer who recorded the incident.
-- A4: a stop skipped with its claim kept (a parcel not recovered, a parcel under a report) is held stock and no assignment: the reads, the calls and the counts of the next rider never see it.
-- A5: a recall freezes the rider's reorder too, refuses a conflicting or contradictory request whole, counts what it newly recorded and leaves no damage investigation to the return of a parcel.
-- A6: the rider is answered only the receipt that is its own, and may be told the officer's name who recorded it on its word.
-- A8: the start judges the day after every wait for a lock.
--> statement-breakpoint
-- The Accra date of this instant, in one place: what a decision made after a wait for a lock reads (a database of a test may replace it to cross midnight).
CREATE FUNCTION melarc.accra_today() RETURNS date LANGUAGE sql VOLATILE SET search_path = pg_catalog, pg_temp AS $$
  SELECT (pg_catalog.clock_timestamp() AT TIME ZONE 'Africa/Accra')::date
$$;
--> statement-breakpoint
ALTER FUNCTION melarc.accra_today() OWNER TO melarc_owner;
--> statement-breakpoint
REVOKE ALL ON FUNCTION melarc.accra_today() FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION melarc.accra_today() TO melarc_owner;
--> statement-breakpoint
-- THE GUARD OF A REPORT, restated from 0214: written once; it changes in three ways only, each once: its identification (an unexpected parcel named as an order, with the action it waits for), its
-- hand-over to Senior Ops (the cancellation of its run) and its closing, which is final. Nothing the rider reported is ever changed.
CREATE OR REPLACE FUNCTION melarc.delivery_load_discrepancy_guard() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  closing boolean := OLD.state = 'OPEN' AND NEW.state = 'RESOLVED';
  naming boolean := OLD.pending_action IS NULL AND NEW.pending_action IS NOT NULL;
  handing boolean := OLD.escalated_at IS NULL AND NEW.escalated_at IS NOT NULL;
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'a report against a load is never removed' USING ERRCODE = '23514';
  END IF;
  IF OLD.state <> 'OPEN'
     OR NOT (closing OR naming OR handing)
     OR (pg_catalog.to_jsonb(NEW) - 'state' - 'resolution' - 'resolved_by' - 'resolved_at' - 'resolution_note' - 'identified_order_id' - 'parcel_hold_id'
                                  - 'pending_action' - 'identified_by' - 'identified_at' - 'verification_reference' - 'escalated_at' - 'escalated_by')
        IS DISTINCT FROM (pg_catalog.to_jsonb(OLD) - 'state' - 'resolution' - 'resolved_by' - 'resolved_at' - 'resolution_note' - 'identified_order_id' - 'parcel_hold_id'
                                  - 'pending_action' - 'identified_by' - 'identified_at' - 'verification_reference' - 'escalated_at' - 'escalated_by')
     OR (OLD.pending_action IS NOT NULL AND (NEW.pending_action IS DISTINCT FROM OLD.pending_action OR NEW.identified_order_id IS DISTINCT FROM OLD.identified_order_id
                                              OR NEW.identified_by IS DISTINCT FROM OLD.identified_by OR NEW.identified_at IS DISTINCT FROM OLD.identified_at))
     OR (OLD.escalated_at IS NOT NULL AND (NEW.escalated_at IS DISTINCT FROM OLD.escalated_at OR NEW.escalated_by IS DISTINCT FROM OLD.escalated_by)) THEN
    RAISE EXCEPTION 'a report against a load is kept as made: only its identification, its hand-over and its closing are written, each once' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
-- No approval is made beside a report that is still open, whatever it names (a corrected list is a new approval, made when Ops has resolved every report).
CREATE OR REPLACE FUNCTION melarc.delivery_run_approval_insert_guard() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp AS $$
BEGIN
  IF NEW.state = 'APPROVED' AND EXISTS (SELECT 1 FROM public.delivery_load_discrepancy AS d WHERE d.delivery_run_id = NEW.delivery_run_id AND d.state = 'OPEN') THEN
    RAISE EXCEPTION 'a load with a report against it open is approved once Ops has resolved the report' USING ERRCODE = '23514', DETAIL = 'reason=STATE_CONFLICT', HINT = 'rule=discrepancy_open';
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
-- delivery_run_guard, restated from its last definition (0215)
CREATE OR REPLACE FUNCTION melarc.delivery_run_guard() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  cancelling boolean := OLD.state = 'DRAFT' AND NEW.state = 'CANCELLED';
  reopening boolean := OLD.state = 'CANCELLED' AND NEW.state = 'DRAFT';
  dispatching boolean := OLD.state = 'DRAFT' AND NEW.state = 'DISPATCHED';
  recalling boolean := OLD.state = 'DISPATCHED' AND NEW.state = 'DRAFT';
  starting boolean := OLD.state = 'DISPATCHED' AND NEW.state = 'IN_PROGRESS';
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
  IF NEW.state IS DISTINCT FROM OLD.state AND NOT (cancelling OR reopening OR dispatching OR recalling OR starting) THEN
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
  -- THE START (task D3; state-machines.md section 9.1): a dispatched run is in progress by the start of its assigned rider and by nothing else, as the system under the plan's
  -- capability, at the moment of this transaction, beside the parcels of the run's active receipt that this transaction sent out, with no recall open and no dispute of the
  -- receipt open, and nothing of the run changes with it but its state and its start time.
  IF starting THEN
    IF melarc.principal_type() IS DISTINCT FROM 'SYSTEM' OR melarc.task_capability() IS DISTINCT FROM 'delivery_plan' OR current_user <> 'melarc_owner'
       OR NEW.started_at IS DISTINCT FROM pg_catalog.transaction_timestamp() OR OLD.started_at IS NOT NULL
       OR (pg_catalog.to_jsonb(NEW) - 'version' - 'state' - 'started_at') IS DISTINCT FROM (pg_catalog.to_jsonb(OLD) - 'version' - 'state' - 'started_at')
       OR NOT EXISTS (SELECT 1 FROM public.delivery_run_receipt_parcel AS x JOIN public.delivery_run_receipt AS y ON y.id = x.receipt_id
                       WHERE y.delivery_run_id = NEW.id AND y.state = 'ACTIVE' AND y.rider_id = NEW.assigned_rider_id AND x.departed_at = pg_catalog.transaction_timestamp())
       OR EXISTS (SELECT 1 FROM public.delivery_run_recall AS c WHERE c.delivery_run_id = NEW.id AND c.state = 'OPEN')
       OR EXISTS (SELECT 1 FROM public.delivery_load_discrepancy AS d WHERE d.delivery_run_id = NEW.id AND d.state = 'OPEN' AND d.receipt_id IS NOT NULL) THEN
      RAISE EXCEPTION 'a dispatched run starts by the start of its assigned rider and by nothing else' USING ERRCODE = '23514';
    END IF;
  END IF;
  IF cancelling THEN
    IF NEW.assigned_rider_id IS DISTINCT FROM OLD.assigned_rider_id OR NEW.released_for_confirmation_at IS DISTINCT FROM OLD.released_for_confirmation_at THEN
      RAISE EXCEPTION 'a cancellation keeps the run as it was' USING ERRCODE = '23514';
    END IF;
    -- A cancelled run holds no parcel for delivery; it may still hold the claim of a parcel under an incident (a parcel not recovered by a recall, a parcel under a report), which only a
    -- recorded disposition releases.
    IF EXISTS (SELECT 1 FROM public.delivery_stop AS s
                WHERE s.delivery_run_id = NEW.id AND s.released_at IS NULL
                  AND NOT (s.state = 'SKIPPED' AND s.skip_snapshot ->> 'reason_code' IN ('NOT_RECOVERED', 'UNDER_REPORT'))) THEN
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
-- delivery_stop_guard, restated from its last definition (0214)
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
    ELSIF skip = 'UNDER_REPORT' THEN
      -- THE CANCELLATION OF A DRAFT (task A2 of the repairs; R3 section 3.7 decision 6): a parcel a report names stays claimed when its draft is cancelled, as the system under the plan's
      -- capability, beside the open report that names it; only the report's resolution releases it.
      IF melarc.principal_type() IS DISTINCT FROM 'SYSTEM' OR melarc.task_capability() IS DISTINCT FROM 'delivery_plan' OR current_user <> 'melarc_owner'
         OR OLD.released_at IS NOT NULL OR NEW.released_at IS NOT NULL
         OR NOT EXISTS (SELECT 1 FROM public.delivery_load_discrepancy AS d
                         WHERE d.delivery_run_id = NEW.delivery_run_id AND d.state = 'OPEN' AND d.order_id = NEW.order_id) THEN
        RAISE EXCEPTION 'a parcel under a report keeps its claim when its draft is cancelled, and by nothing else' USING ERRCODE = '23514';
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
-- delivery_order_rows, restated from its last definition (0211)
CREATE OR REPLACE FUNCTION melarc.delivery_order_rows(p_ids uuid[])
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
         EXISTS (SELECT 1 FROM public.parcel_hold AS p WHERE p.order_id = o.id AND p.released_at IS NULL)
           -- A parcel a report names is held while the report is open (A2 of the repairs): out of every pool, planning, transfer, approval and receipt until it is resolved. An unexpected
           -- parcel identified as an order to be ADDED is not held by it: its addition is judged by the checks every addition meets.
           OR EXISTS (SELECT 1 FROM public.delivery_load_discrepancy AS q
                       WHERE q.state = 'OPEN' AND (q.order_id = o.id OR (q.identified_order_id = o.id AND q.pending_action IS DISTINCT FROM 'ADD'))),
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
-- load_violations, restated from its last definition (0211)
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
  -- A report against the load that is still open bars the approval, whatever it names (A2 of the repairs): the shared blockers say so and the officer's refusal is the recorded one.
  IF EXISTS (SELECT 1 FROM public.delivery_load_discrepancy AS q WHERE q.delivery_run_id = p_run AND q.state = 'OPEN') THEN
    RETURN QUERY SELECT NULL::uuid, NULL::uuid, 'STATE_CONFLICT'::text, 'discrepancy_open'::text, ARRAY[]::text[], NULL::integer;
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
      CROSS JOIN LATERAL (SELECT EXISTS (SELECT 1 FROM public.delivery_load_discrepancy AS q
                                          WHERE q.delivery_run_id = p_run AND q.state = 'OPEN' AND q.order_id = f.order_id) AS yes) AS under_report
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
        ('STATE_CONFLICT', 'parcel_held', f.parcel_held AND NOT under_report.yes),
        ('STATE_CONFLICT', 'discrepancy_open', under_report.yes),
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
ALTER FUNCTION melarc.load_violations(uuid, jsonb) OWNER TO melarc_owner;
--> statement-breakpoint
REVOKE ALL ON FUNCTION melarc.load_violations(uuid, jsonb) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION melarc.load_violations(uuid, jsonb) TO melarc_owner;
--> statement-breakpoint
-- add_delivery_stops, restated from its last definition (0207)
CREATE OR REPLACE FUNCTION melarc.add_delivery_stops(p_run uuid, p_stop_ids uuid[], p_order_ids uuid[]) RETURNS void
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
  -- An incident claim (a parcel not recovered, a parcel under a report) is held stock and no place of the run's work: only the pending stops count toward its size.
  SELECT pg_catalog.count(*) INTO holding FROM public.delivery_stop AS s WHERE s.delivery_run_id = p_run AND s.state = 'PENDING' AND s.released_at IS NULL;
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
-- transfer_delivery_stops, restated from its last definition (0207)
CREATE OR REPLACE FUNCTION melarc.transfer_delivery_stops(p_source uuid, p_target uuid, p_stop_ids uuid[], p_new_stop_ids uuid[]) RETURNS void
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
  -- A parcel a report names stays where it is until the report is resolved (A2 of the repairs).
  IF EXISTS (SELECT 1 FROM public.delivery_load_discrepancy AS q WHERE q.delivery_run_id = p_source AND q.state = 'OPEN' AND q.order_id = ANY (orders)) THEN
    RAISE EXCEPTION 'a parcel under a report against its load stays on the run until the report is resolved' USING ERRCODE = '23514', DETAIL = 'reason=STATE_CONFLICT', HINT = 'rule=discrepancy_open';
  END IF;
  SELECT pg_catalog.count(*) INTO holding FROM public.delivery_stop AS s WHERE s.delivery_run_id = p_target AND s.state = 'PENDING' AND s.released_at IS NULL;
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
-- remove_delivery_stops, restated from its last definition (0211)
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
  -- A parcel a report names stays on the run until the report is resolved: the resolution takes it off (A2 of the repairs).
  IF EXISTS (SELECT 1 FROM public.delivery_load_discrepancy AS q WHERE q.delivery_run_id = p_run AND q.state = 'OPEN' AND q.order_id = ANY (orders)) THEN
    RAISE EXCEPTION 'a parcel under a report against its load stays on the run until the report is resolved' USING ERRCODE = '23514', DETAIL = 'reason=STATE_CONFLICT', HINT = 'rule=discrepancy_open';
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
ALTER FUNCTION melarc.remove_delivery_stops(uuid, uuid[], jsonb, text) OWNER TO melarc_owner;
--> statement-breakpoint
REVOKE ALL ON FUNCTION melarc.remove_delivery_stops(uuid, uuid[], jsonb, text) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION melarc.remove_delivery_stops(uuid, uuid[], jsonb, text) TO melarc_api_runtime;
--> statement-breakpoint
-- rider_holds_call_for, restated from its last definition (0212)
CREATE OR REPLACE FUNCTION melarc.rider_holds_call_for(p_order uuid, p_rider uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
  SELECT p_rider IS NOT NULL AND (EXISTS (
    SELECT 1
      FROM public.delivery_stop AS s
      JOIN public.delivery_run AS r ON r.id = s.delivery_run_id AND r.responsible_hub_id = s.responsible_hub_id
     WHERE s.order_id = p_order AND s.released_at IS NULL AND s.state <> 'SKIPPED'
       AND r.assigned_rider_id = p_rider
       AND (r.state IN ('DISPATCHED', 'IN_PROGRESS')
            OR (r.state = 'DRAFT' AND r.released_for_confirmation_at IS NOT NULL AND melarc.service_day_open(r.responsible_hub_id, r.service_date))))
    OR melarc.callback_run(p_order, p_rider) IS NOT NULL)
$$;
--> statement-breakpoint
ALTER FUNCTION melarc.rider_holds_call_for(uuid, uuid) OWNER TO melarc_owner;
--> statement-breakpoint
REVOKE ALL ON FUNCTION melarc.rider_holds_call_for(uuid, uuid) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION melarc.rider_holds_call_for(uuid, uuid) TO melarc_owner;
--> statement-breakpoint
-- order_on_a_stop, restated from its last definition (0208)
CREATE OR REPLACE FUNCTION melarc.order_on_a_stop(p_order uuid) RETURNS boolean
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  previous_type text := coalesce(pg_catalog.current_setting('melarc.principal_type', true), '');
  previous_capability text := coalesce(pg_catalog.current_setting('melarc.task_capability', true), '');
  held boolean;
BEGIN
  PERFORM pg_catalog.set_config('melarc.principal_type', 'SYSTEM', true);
  PERFORM pg_catalog.set_config('melarc.task_capability', 'recipient_call', true);
  held := EXISTS (SELECT 1 FROM public.delivery_stop AS s WHERE s.order_id = p_order AND s.released_at IS NULL AND s.state <> 'SKIPPED');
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
-- record_recipient_call, restated from its last definition (0211)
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
   WHERE s.order_id = p_order AND s.released_at IS NULL AND s.state <> 'SKIPPED';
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
    SELECT pg_catalog.count(*) INTO holding FROM public.delivery_stop AS s WHERE s.delivery_run_id = restore_run AND s.state = 'PENDING' AND s.released_at IS NULL;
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
ALTER FUNCTION melarc.record_recipient_call(uuid, text, text, text, text, jsonb, uuid, date, time, time, boolean, uuid) OWNER TO melarc_owner;
--> statement-breakpoint
REVOKE ALL ON FUNCTION melarc.record_recipient_call(uuid, text, text, text, text, jsonb, uuid, date, time, time, boolean, uuid) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION melarc.record_recipient_call(uuid, text, text, text, text, jsonb, uuid, date, time, time, boolean, uuid) TO melarc_api_runtime;
--> statement-breakpoint
-- rider_draft_stops, restated from its last definition (0212)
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
  hub uuid;
  day date;
  callable boolean;
  calls jsonb;
  stops jsonb;
BEGIN
  SELECT d.released_for_confirmation_at, d.responsible_hub_id, d.service_date INTO released, hub, day FROM melarc.rider_draft_runs() AS d WHERE d.id = p_run;
  IF NOT FOUND THEN
    RETURN;
  END IF;
  callable := released IS NOT NULL AND melarc.service_day_open(hub, day);
  SELECT pg_catalog.jsonb_agg(pg_catalog.jsonb_build_object(
           'id', s.id, 'order_id', s.order_id, 'sequence', s.sequence, 'state', s.state, 'note', s.refined_location_note,
           'skip', s.skip_snapshot ->> 'reason_code', 'live', s.released_at IS NULL AND s.state <> 'SKIPPED', 'new', released IS NOT NULL AND s.created_at > released))
    INTO stops FROM public.delivery_stop AS s WHERE s.delivery_run_id = p_run;
  -- As the caller: the calls the rider holds (those of a released run alone).
  SELECT pg_catalog.jsonb_object_agg(c.order_id::text, c.state) INTO calls
    FROM public.recipient_confirmation AS c
   WHERE c.order_id IN (SELECT (x.value ->> 'order_id')::uuid FROM pg_catalog.jsonb_array_elements(coalesce(stops, '[]'::jsonb)) AS x);
  PERFORM pg_catalog.set_config('melarc.principal_type', 'SYSTEM', true);
  PERFORM pg_catalog.set_config('melarc.task_capability', 'delivery_card', true);
  RETURN QUERY
    SELECT (x.value ->> 'id')::uuid, (x.value ->> 'order_id')::uuid, (x.value ->> 'sequence')::integer, x.value ->> 'state',
           CASE WHEN (x.value ->> 'live')::boolean THEN x.value ->> 'note' END,
           x.value ->> 'skip', (x.value ->> 'new')::boolean, CASE WHEN (x.value ->> 'live')::boolean THEN calls ->> (x.value ->> 'order_id') END,
           o.code, coalesce(v.trading_name, v.legal_name, a.name), o.recipient ->> 'name',
           CASE WHEN callable AND (x.value ->> 'live')::boolean THEN o.recipient ->> 'phone' END,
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
ALTER FUNCTION melarc.rider_draft_stops(uuid) OWNER TO melarc_owner;
--> statement-breakpoint
REVOKE ALL ON FUNCTION melarc.rider_draft_stops(uuid) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION melarc.rider_draft_stops(uuid) TO melarc_api_runtime;
--> statement-breakpoint
-- delivery_cards, restated from its last definition (0213)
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
                      AND s.skip_snapshot ->> 'reason_code' IN ('STOP_REMOVED', 'RUN_CANCELLED', 'LOAD_DISCREPANCY', 'NOT_RECOVERED', 'UNDER_REPORT'))) AS seen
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
--> statement-breakpoint
-- start_delivery_run, restated from its last definition (0215)
CREATE OR REPLACE FUNCTION melarc.start_delivery_run(p_run uuid) RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  previous_type text := coalesce(pg_catalog.current_setting('melarc.principal_type', true), '');
  previous_capability text := coalesce(pg_catalog.current_setting('melarc.task_capability', true), '');
  me uuid := melarc.current_rider_id();
  run public.delivery_run%ROWTYPE;
  receipt public.delivery_run_receipt%ROWTYPE;
  failures text[];
  today date;
  orders uuid[];
  departing integer;
  moment timestamptz := pg_catalog.transaction_timestamp();
BEGIN
  IF melarc.principal_type() IS DISTINCT FROM 'RIDER' OR NOT melarc.holds_run_work_key() THEN
    RAISE EXCEPTION 'a run is started by the rider it is assigned to' USING ERRCODE = '42501';
  END IF;
  PERFORM 1 FROM public.delivery_run AS r WHERE r.id = p_run AND r.assigned_rider_id = me FOR UPDATE;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'no such delivery run' USING ERRCODE = '23514', DETAIL = 'reason=NOT_FOUND', HINT = 'rule=no_run';
  END IF;
  PERFORM pg_catalog.set_config('melarc.principal_type', 'SYSTEM', true);
  PERFORM pg_catalog.set_config('melarc.task_capability', 'delivery_plan', true);
  SELECT r.* INTO run FROM public.delivery_run AS r WHERE r.id = p_run;
  IF run.state = 'IN_PROGRESS' THEN
    RAISE EXCEPTION 'the run has started' USING ERRCODE = '23514', DETAIL = 'reason=STATE_CONFLICT', HINT = 'rule=already_started';
  END IF;
  IF run.state <> 'DISPATCHED' THEN
    RAISE EXCEPTION 'a run is started once its load is received' USING ERRCODE = '23514', DETAIL = 'reason=STATE_CONFLICT', HINT = 'rule=not_received';
  END IF;
  SELECT x.* INTO receipt FROM public.delivery_run_receipt AS x WHERE x.delivery_run_id = p_run AND x.state = 'ACTIVE' AND x.rider_id = me;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'the run holds no receipt of the rider''s' USING ERRCODE = '23514', DETAIL = 'reason=STATE_CONFLICT', HINT = 'rule=no_receipt';
  END IF;
  IF EXISTS (SELECT 1 FROM public.delivery_run_recall AS c WHERE c.delivery_run_id = p_run AND c.state = 'OPEN') THEN
    RAISE EXCEPTION 'a run whose load is being recalled is not started' USING ERRCODE = '23514', DETAIL = 'reason=STATE_CONFLICT', HINT = 'rule=recall_open';
  END IF;
  IF EXISTS (SELECT 1 FROM public.delivery_load_discrepancy AS d WHERE d.delivery_run_id = p_run AND d.state = 'OPEN' AND d.receipt_id = receipt.id) THEN
    RAISE EXCEPTION 'a run whose receipt is disputed is not started until the dispute is resolved or the load recalled' USING ERRCODE = '23514', DETAIL = 'reason=STATE_CONFLICT', HINT = 'rule=dispute_open';
  END IF;
  -- The orders that may go out, in identifier order, then the rider's lock (the order of every writer of what is judged): the parcels of the current receipt that were
  -- neither verified back, nor held as not recovered, nor gone already, whose stop is still pending and whose order is still assigned.
  SELECT pg_catalog.array_agg(p.order_id ORDER BY p.order_id) INTO orders
    FROM public.delivery_run_receipt_parcel AS p
    JOIN public.delivery_stop AS s ON s.id = p.stop_id AND s.state = 'PENDING' AND s.released_at IS NULL
   WHERE p.receipt_id = receipt.id AND p.restored_at IS NULL AND p.not_recovered_at IS NULL AND p.departed_at IS NULL;
  PERFORM 1 FROM public."order" AS o WHERE o.id = ANY (coalesce(orders, ARRAY[]::uuid[])) ORDER BY o.id FOR NO KEY UPDATE;
  PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('melarc.delivery_approval.rider:' || me::text, 0));
  -- The day is judged here, after every wait for a lock and before the rider is judged fit: the instant of the decision to depart, never the instant the request arrived (A8 of the repairs).
  today := melarc.accra_today();
  IF run.service_date <> today THEN
    RAISE EXCEPTION 'a run is started on its service date' USING ERRCODE = '23514', DETAIL = 'reason=SERVICE_DATE_NOT_PERMITTED',
      HINT = CASE WHEN run.service_date > today THEN 'rule=service_date_not_reached' ELSE 'rule=service_date_passed' END;
  END IF;
  -- The fourth checkpoint: the rider, its device and its bike, judged again at the moment of the start.
  PERFORM pg_catalog.set_config('melarc.task_capability', 'rider_readiness', true);
  failures := melarc.rider_readiness_rows(me, run.service_date);
  PERFORM pg_catalog.set_config('melarc.task_capability', 'delivery_plan', true);
  IF pg_catalog.cardinality(failures) > 0 THEN
    RAISE EXCEPTION 'the rider is not ready' USING ERRCODE = '23514',
      DETAIL = CASE WHEN failures && ARRAY['rider_not_active', 'not_checked_in', 'no_device'] THEN 'reason=RIDER_UNAVAILABLE' ELSE 'reason=NO_SERVICEABLE_MOTORCYCLE' END,
      HINT = 'rule=rider_not_ready';
  END IF;
  UPDATE public.delivery_run_receipt_parcel AS p SET departed_at = moment
    FROM public."order" AS o
   WHERE p.receipt_id = receipt.id AND p.order_id = ANY (coalesce(orders, ARRAY[]::uuid[])) AND o.id = p.order_id AND o.fulfilment_state = 'ASSIGNED';
  GET DIAGNOSTICS departing = ROW_COUNT;
  IF departing = 0 THEN
    RAISE EXCEPTION 'the run has nothing left to send' USING ERRCODE = '23514', DETAIL = 'reason=STATE_CONFLICT', HINT = 'rule=nothing_to_depart';
  END IF;
  UPDATE public.delivery_run SET state = 'IN_PROGRESS', started_at = moment WHERE id = p_run;
  UPDATE public."order" AS o SET fulfilment_state = 'OUT_FOR_DELIVERY'
    FROM public.delivery_run_receipt_parcel AS p WHERE p.receipt_id = receipt.id AND p.departed_at = moment AND o.id = p.order_id;
  PERFORM pg_catalog.set_config('melarc.principal_type', previous_type, true);
  PERFORM pg_catalog.set_config('melarc.task_capability', previous_capability, true);
  RETURN departing;
END
$$;
--> statement-breakpoint
ALTER FUNCTION melarc.start_delivery_run(uuid) OWNER TO melarc_owner;
--> statement-breakpoint
REVOKE ALL ON FUNCTION melarc.start_delivery_run(uuid) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION melarc.start_delivery_run(uuid) TO melarc_api_runtime;
--> statement-breakpoint
-- lock_run_for_receipt, restated from its last definition (0213)
CREATE OR REPLACE FUNCTION melarc.lock_run_for_receipt(p_run uuid, p_approval uuid) RETURNS TABLE (held boolean, receipt_id uuid)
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
  SELECT x.id INTO existing FROM public.delivery_run_receipt AS x
   WHERE x.approval_id = p_approval AND x.delivery_run_id = p_run
     -- A rider is answered the receipt that is its own and nobody else's: a rider the run was given to afterwards cannot claim the receipt of the one before (A6 of the repairs).
     AND (caller IS DISTINCT FROM 'RIDER' OR x.rider_id = melarc.current_rider_id());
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
-- receive_delivery_run_load, restated from its last definition (0213)
CREATE OR REPLACE FUNCTION melarc.receive_delivery_run_load(p_run uuid, p_approval uuid, p_review text, p_receipt uuid, p_confirmation_method text, p_reason text)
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
  -- A rider is answered the receipt that is its own and nobody else's (A6 of the repairs): the receipt of the rider the run had before is neither told to nor claimed by the one it has now.
  SELECT x.* INTO existing FROM public.delivery_run_receipt AS x WHERE x.approval_id = p_approval AND (recorded_as <> 'RIDER' OR x.rider_id = recorder);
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
-- THE RIDER'S REORDER, restated from 0205: a load being recalled is frozen, the rider's own plan of it included (A5 of the repairs).
DROP FUNCTION melarc.reorder_my_delivery_stops(uuid, uuid[]);
--> statement-breakpoint
CREATE FUNCTION melarc.reorder_my_delivery_stops(p_run uuid, p_stop_ids uuid[]) RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  previous_type text := coalesce(pg_catalog.current_setting('melarc.principal_type', true), '');
  previous_capability text := coalesce(pg_catalog.current_setting('melarc.task_capability', true), '');
  places integer[];
  recalling boolean;
BEGIN
  IF NOT melarc.lock_my_delivery_run(p_run) THEN
    RAISE EXCEPTION 'no such run of the rider''s before its departure' USING ERRCODE = '23514', DETAIL = 'reason=NOT_FOUND', HINT = 'rule=no_run';
  END IF;
  PERFORM pg_catalog.set_config('melarc.principal_type', 'SYSTEM', true);
  PERFORM pg_catalog.set_config('melarc.task_capability', 'delivery_plan', true);
  recalling := EXISTS (SELECT 1 FROM public.delivery_run_recall AS c WHERE c.delivery_run_id = p_run AND c.state = 'OPEN');
  PERFORM pg_catalog.set_config('melarc.principal_type', previous_type, true);
  PERFORM pg_catalog.set_config('melarc.task_capability', previous_capability, true);
  IF recalling THEN
    RAISE EXCEPTION 'the load of a run being recalled is frozen' USING ERRCODE = '23514', DETAIL = 'reason=STATE_CONFLICT', HINT = 'rule=recall_open';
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
-- THE OFFICER WHO RECORDED A RECEIPT, as the rider that receipt belongs to may be told (A6 of the repairs; R4 section 4.2.1 decision 3: the rider sees the officer): the officer's full name and
-- nothing else of the identity, and only to the rider the receipt was made for. The name is read under the capability that reads a name and no other column (0106).
CREATE FUNCTION melarc.receipt_recorder_display(p_receipt uuid) RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  previous_type text := coalesce(pg_catalog.current_setting('melarc.principal_type', true), '');
  previous_capability text := coalesce(pg_catalog.current_setting('melarc.task_capability', true), '');
  me uuid := melarc.current_rider_id();
  officer uuid;
  shown text;
BEGIN
  IF melarc.principal_type() IS DISTINCT FROM 'RIDER' THEN
    RAISE EXCEPTION 'the officer of a receipt is told to the rider it was made for' USING ERRCODE = '42501';
  END IF;
  PERFORM pg_catalog.set_config('melarc.principal_type', 'SYSTEM', true);
  PERFORM pg_catalog.set_config('melarc.task_capability', 'delivery_plan', true);
  SELECT x.recorded_by INTO officer FROM public.delivery_run_receipt AS x WHERE x.id = p_receipt AND x.rider_id = me AND x.recorded_by_type = 'STAFF';
  IF FOUND THEN
    PERFORM pg_catalog.set_config('melarc.task_capability', 'receiving_names', true);
    SELECT s.full_name INTO shown FROM public.staff_identity AS s WHERE s.id = officer;
  END IF;
  PERFORM pg_catalog.set_config('melarc.principal_type', previous_type, true);
  PERFORM pg_catalog.set_config('melarc.task_capability', previous_capability, true);
  RETURN shown;
END
$$;
--> statement-breakpoint
ALTER FUNCTION melarc.receipt_recorder_display(uuid) OWNER TO melarc_owner;
--> statement-breakpoint
REVOKE ALL ON FUNCTION melarc.receipt_recorder_display(uuid) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION melarc.receipt_recorder_display(uuid) TO melarc_api_runtime;
--> statement-breakpoint
-- THE REPORT (the rider's act), asked of the load it names. **The rider names the load it reviewed**: an approval before the receipt, a receipt after it, and never the latest of the run by
-- guess. The first fault of an approved load ends the approval at once; the others the rider found in the same load are reported against that same approval while its investigation is open.
-- A stale request (a load that was corrected and approved again, recalled, reissued, reassigned or received first) is refused with its own rule, and the answer to a request that raced the
-- receipt says the load was received, so that the rider disputes it by naming the receipt. A rider is told nothing of another rider's loads: one that is not its own is `not_this_load`.
-- D1's order of locks holds: the run, the orders in identifier order, the rider's lock.
DROP FUNCTION melarc.report_load_discrepancy(uuid, uuid, text, uuid, text, text, uuid[]);
--> statement-breakpoint
CREATE FUNCTION melarc.report_load_discrepancy(p_run uuid, p_id uuid, p_kind text, p_order uuid, p_reference text, p_note text, p_evidence uuid[], p_approval uuid, p_receipt uuid)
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
  first_fault boolean := false;
BEGIN
  IF melarc.principal_type() IS DISTINCT FROM 'RIDER' OR NOT melarc.holds_run_work_key() THEN
    RAISE EXCEPTION 'a load is reported against by the rider who holds it' USING ERRCODE = '42501';
  END IF;
  IF (p_approval IS NULL) = (p_receipt IS NULL) THEN
    RAISE EXCEPTION 'a report names the approval or the receipt of the load it is about, and one of them only' USING ERRCODE = '23514', DETAIL = 'reason=VALIDATION_FAILED', HINT = 'rule=names_the_load';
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
  IF p_approval IS NOT NULL THEN
    -- Before the receipt: the approval the rider reviewed, and nothing else.
    SELECT a.* INTO approval FROM public.delivery_run_approval AS a WHERE a.id = p_approval AND a.delivery_run_id = p_run AND a.rider_id = me;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'that load is not one of this rider''s' USING ERRCODE = '23514', DETAIL = 'reason=STATE_CONFLICT', HINT = 'rule=not_this_load';
    END IF;
    IF approval.state = 'RECEIVED' THEN
      RAISE EXCEPTION 'that load has been received: a fault found now is a dispute of its receipt' USING ERRCODE = '23514', DETAIL = 'reason=STATE_CONFLICT', HINT = 'rule=approval_received';
    END IF;
    IF run.state <> 'DRAFT' THEN
      RAISE EXCEPTION 'the approval is no longer the load of the run' USING ERRCODE = '23514', DETAIL = 'reason=STATE_CONFLICT', HINT = 'rule=approval_not_live';
    END IF;
    SELECT pg_catalog.array_agg(p.order_id ORDER BY p.order_id) INTO orders FROM public.delivery_run_approval_parcel AS p WHERE p.approval_id = p_approval;
    PERFORM 1 FROM public."order" AS o WHERE o.id = ANY (coalesce(orders, ARRAY[]::uuid[])) ORDER BY o.id FOR NO KEY UPDATE;
    PERFORM pg_catalog.pg_advisory_xact_lock(pg_catalog.hashtextextended('melarc.delivery_approval.rider:' || me::text, 0));
    SELECT a.* INTO approval FROM public.delivery_run_approval AS a WHERE a.id = p_approval FOR UPDATE;
    IF approval.state = 'APPROVED' THEN
      first_fault := true;
    ELSIF approval.state = 'WITHDRAWN' AND approval.ended_cause = 'LOAD_DISCREPANCY'
          AND EXISTS (SELECT 1 FROM public.delivery_load_discrepancy AS d WHERE d.approval_id = p_approval AND d.state = 'OPEN') THEN
      -- The first fault ended the approval and its investigation is not over: the rider goes on reporting what else it found in that very load.
      first_fault := false;
    ELSE
      RAISE EXCEPTION 'the approval is no longer the load of the run' USING ERRCODE = '23514', DETAIL = 'reason=STATE_CONFLICT', HINT = 'rule=approval_not_live';
    END IF;
    IF p_order IS NOT NULL THEN
      in_load := p_order = ANY (coalesce(orders, ARRAY[]::uuid[]));
    END IF;
  ELSE
    -- After the receipt: the receipt the rider holds, in force.
    SELECT x.* INTO receipt FROM public.delivery_run_receipt AS x WHERE x.id = p_receipt AND x.delivery_run_id = p_run AND x.rider_id = me;
    IF NOT FOUND THEN
      RAISE EXCEPTION 'that load is not one of this rider''s' USING ERRCODE = '23514', DETAIL = 'reason=STATE_CONFLICT', HINT = 'rule=not_this_load';
    END IF;
    IF receipt.state <> 'ACTIVE' THEN
      RAISE EXCEPTION 'that receipt is no longer the load of the run' USING ERRCODE = '23514', DETAIL = 'reason=STATE_CONFLICT', HINT = 'rule=receipt_not_active';
    END IF;
    IF run.state <> 'DISPATCHED' THEN
      RAISE EXCEPTION 'a load is reported against before the run starts' USING ERRCODE = '23514', DETAIL = 'reason=STATE_CONFLICT', HINT = 'rule=not_before_the_start';
    END IF;
    IF p_order IS NOT NULL THEN
      in_load := EXISTS (SELECT 1 FROM public.delivery_run_receipt_parcel AS p
                          WHERE p.receipt_id = receipt.id AND p.order_id = p_order AND p.restored_at IS NULL AND p.not_recovered_at IS NULL);
    END IF;
  END IF;
  IF NOT in_load THEN
    RAISE EXCEPTION 'a parcel is reported if it is one of the load, and a rider adds none' USING ERRCODE = '23514', DETAIL = 'reason=VALIDATION_FAILED', HINT = 'rule=not_in_the_load';
  END IF;
  -- A second report of the same parcel for the same fault, while the first is open, is the first one; a parcel is not at once missing and damaged.
  IF p_order IS NOT NULL AND EXISTS (SELECT 1 FROM public.delivery_load_discrepancy AS d
                                      WHERE d.delivery_run_id = p_run AND d.kind = p_kind AND d.order_id = p_order AND d.state = 'OPEN') THEN
    RAISE EXCEPTION 'that parcel is already reported for that fault' USING ERRCODE = '23514', DETAIL = 'reason=STATE_CONFLICT', HINT = 'rule=already_reported';
  END IF;
  IF p_order IS NOT NULL AND p_kind IN ('MISSING', 'DAMAGED') AND EXISTS (SELECT 1 FROM public.delivery_load_discrepancy AS d
                                      WHERE d.delivery_run_id = p_run AND d.kind IN ('MISSING', 'DAMAGED') AND d.kind <> p_kind AND d.order_id = p_order AND d.state = 'OPEN') THEN
    RAISE EXCEPTION 'a parcel is reported missing or damaged, not both' USING ERRCODE = '23514', DETAIL = 'reason=STATE_CONFLICT', HINT = 'rule=contradicts_open_report';
  END IF;
  IF p_kind = 'UNEXPECTED' AND EXISTS (SELECT 1 FROM public.delivery_load_discrepancy AS d
                                        WHERE d.delivery_run_id = p_run AND d.kind = 'UNEXPECTED' AND d.state = 'OPEN' AND pg_catalog.lower(d.parcel_reference) = pg_catalog.lower(reference)) THEN
    RAISE EXCEPTION 'that parcel is already reported for that fault' USING ERRCODE = '23514', DETAIL = 'reason=STATE_CONFLICT', HINT = 'rule=already_reported';
  END IF;
  -- The photographs: stored records the reporting rider captured of this very parcel, each cited once.
  IF p_kind = 'DAMAGED' AND (SELECT pg_catalog.count(DISTINCT e.id) FROM public.evidence AS e
                              WHERE e.id = ANY (cited) AND e.state = 'STORED' AND e.owner_type = 'ORDER' AND e.owner_id = p_order AND e.purpose = 'CONDITION'
                                AND e.captured_by_principal_type = 'RIDER' AND e.captured_by_actor = me) IS DISTINCT FROM pg_catalog.cardinality(cited) THEN
    RAISE EXCEPTION 'the photographs of a damaged parcel are stored records the rider captured of it, each cited once' USING ERRCODE = '23514', DETAIL = 'reason=VALIDATION_FAILED', HINT = 'rule=damage_photographs';
  END IF;
  INSERT INTO public.delivery_load_discrepancy (id, delivery_run_id, responsible_hub_id, approval_id, receipt_id, reported_by, kind, order_id, parcel_reference, note, evidence_ids)
  VALUES (p_id, p_run, run.responsible_hub_id, coalesce(p_approval, receipt.approval_id), receipt.id, me, p_kind, p_order, reference, note, cited);
  IF first_fault THEN
    -- The approval the rider was shown ends, in the rider's name, and the corrected list is a new approval.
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
ALTER FUNCTION melarc.report_load_discrepancy(uuid, uuid, text, uuid, text, text, uuid[], uuid, uuid) OWNER TO melarc_owner;
--> statement-breakpoint
REVOKE ALL ON FUNCTION melarc.report_load_discrepancy(uuid, uuid, text, uuid, text, text, uuid[], uuid, uuid) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION melarc.report_load_discrepancy(uuid, uuid, text, uuid, text, text, uuid[], uuid, uuid) TO melarc_api_runtime;
--> statement-breakpoint
-- THE RESOLUTION (Ops's act), under the run's lock, in the stages of a report. **A missing or damaged parcel** is taken off the load and placed under a hold with its incident: the hold names who
-- is accountable (the hub before any receipt: custody has not moved; never the officer for recording it), the officer who recorded it is the one of the session. **An unexpected parcel** is
-- identified first (it waits for what was promised) and the report closes only with its evidence: the verified return, or the addition the checks of every addition let through. **After the
-- receipt** a dispute of another fault is closed by a verified outcome in words; a missing parcel by the verification that found it, with its reference; a damaged one by the recall alone.
DROP FUNCTION melarc.resolve_load_discrepancy(uuid, uuid, text, text, uuid, text);
--> statement-breakpoint
CREATE FUNCTION melarc.resolve_load_discrepancy(p_run uuid, p_discrepancy uuid, p_resolution text, p_incident text, p_identified uuid, p_note text, p_reference text)
RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  previous_type text := coalesce(pg_catalog.current_setting('melarc.principal_type', true), '');
  previous_capability text := coalesce(pg_catalog.current_setting('melarc.task_capability', true), '');
  officer uuid := melarc.current_principal_id();
  d public.delivery_load_discrepancy%ROWTYPE;
  run public.delivery_run%ROWTYPE;
  receipt public.delivery_run_receipt%ROWTYPE;
  stop public.delivery_stop%ROWTYPE;
  incident_text text := nullif(pg_catalog.btrim(coalesce(p_incident, '')), '');
  note_text text := nullif(pg_catalog.btrim(coalesce(p_note, '')), '');
  reference_text text := nullif(pg_catalog.btrim(coalesce(p_reference, '')), '');
  hold uuid;
  expected text;
  dispute boolean := false;
  instant timestamptz;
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
    SELECT x.* INTO receipt FROM public.delivery_run_receipt AS x WHERE x.id = d.receipt_id;
    dispute := receipt.state = 'ACTIVE';
  END IF;
  IF dispute THEN
    IF run.state <> 'DISPATCHED' THEN
      RAISE EXCEPTION 'the load is no longer received' USING ERRCODE = '23514', DETAIL = 'reason=STATE_CONFLICT', HINT = 'rule=not_dispatched';
    END IF;
  ELSIF run.state NOT IN ('DRAFT', 'CANCELLED') THEN
    RAISE EXCEPTION 'a report made before the receipt is resolved while the run is a draft' USING ERRCODE = '23514', DETAIL = 'reason=STATE_CONFLICT', HINT = 'rule=not_draft';
  END IF;
  instant := pg_catalog.clock_timestamp();
  IF d.kind IN ('MISSING', 'DAMAGED') AND NOT dispute THEN
    expected := CASE d.kind WHEN 'MISSING' THEN 'REMOVED_AND_HELD' ELSE 'ISOLATED_FOR_SENIOR' END;
    IF p_resolution IS DISTINCT FROM expected THEN
      RAISE EXCEPTION 'a missing parcel is removed and held, and a damaged one isolated for Senior Ops' USING ERRCODE = '23514', DETAIL = 'reason=VALIDATION_FAILED', HINT = 'rule=resolution_not_for_kind';
    END IF;
    IF incident_text IS NULL THEN
      RAISE EXCEPTION 'the hold names the incident it was opened under' USING ERRCODE = '23514', DETAIL = 'reason=VALIDATION_FAILED', HINT = 'rule=incident_required';
    END IF;
    PERFORM 1 FROM public."order" AS o WHERE o.id = d.order_id FOR NO KEY UPDATE;
    IF EXISTS (SELECT 1 FROM public.parcel_hold AS h WHERE h.order_id = d.order_id AND h.released_at IS NULL) THEN
      RAISE EXCEPTION 'the parcel is already held under another incident' USING ERRCODE = '23514', DETAIL = 'reason=STATE_CONFLICT', HINT = 'rule=already_held';
    END IF;
    SELECT s.* INTO stop FROM public.delivery_stop AS s WHERE s.delivery_run_id = p_run AND s.order_id = d.order_id AND s.released_at IS NULL FOR UPDATE;
    IF NOT FOUND OR NOT (stop.state = 'PENDING' OR (stop.state = 'SKIPPED' AND stop.skip_snapshot ->> 'reason_code' = 'UNDER_REPORT')) THEN
      RAISE EXCEPTION 'the parcel is no longer a stop of the run to take off' USING ERRCODE = '23514', DETAIL = 'reason=STATE_CONFLICT', HINT = 'rule=stop_not_pending';
    END IF;
    hold := pg_catalog.uuidv7();
    -- Custody has not moved before a receipt: the hub is accountable; the officer is the recorder of the incident and nothing more.
    INSERT INTO public.parcel_hold (id, order_id, responsible_hub_id, kind, accountable_holder_type, accountable_holder_id, holder_basis, incident_reference, recorded_by, escalated_at)
    VALUES (hold, d.order_id, d.responsible_hub_id, d.kind, 'HUB', run.responsible_hub_id, 'HUB_CUSTODY', incident_text, officer, CASE d.kind WHEN 'DAMAGED' THEN instant END);
    UPDATE public.delivery_load_discrepancy SET state = 'RESOLVED', resolution = p_resolution, resolved_by = officer, resolved_at = pg_catalog.transaction_timestamp(),
           resolution_note = note_text, parcel_hold_id = hold
     WHERE id = d.id;
    IF stop.state = 'PENDING' THEN
      UPDATE public.delivery_stop SET state = 'SKIPPED', released_at = instant,
             skip_snapshot = pg_catalog.jsonb_build_object('reason_code', 'LOAD_DISCREPANCY', 'discrepancy_id', d.id::text, 'kind', d.kind, 'skipped_by', officer::text)
       WHERE id = stop.id;
    ELSE
      -- The claim a cancelled draft kept for the parcel is released by the disposition that took the parcel off.
      UPDATE public.delivery_stop SET released_at = instant WHERE id = stop.id;
    END IF;
  ELSIF d.kind IN ('MISSING', 'DAMAGED') THEN
    -- A dispute of the receipt: closed by a verified outcome in words; a parcel reported missing by the verification that found it, with its reference.
    IF p_resolution IS DISTINCT FROM 'VERIFIED' THEN
      RAISE EXCEPTION 'a dispute of a receipt is closed by a verified outcome, in words, or by the recall' USING ERRCODE = '23514', DETAIL = 'reason=VALIDATION_FAILED', HINT = 'rule=dispute_is_verified_or_recalled';
    END IF;
    IF note_text IS NULL OR (d.kind = 'MISSING' AND reference_text IS NULL) THEN
      -- A parcel reported missing is found by a verification that has a reference and is told in words; a damaged one is judged again in words (its recall isolates it for Senior Ops).
      RAISE EXCEPTION 'a dispute of a receipt is closed by a verified outcome told in words, and a missing parcel with the reference of the verification that found it' USING ERRCODE = '23514', DETAIL = 'reason=VALIDATION_FAILED', HINT = 'rule=verification_reference_required';
    END IF;
    UPDATE public.delivery_load_discrepancy SET state = 'RESOLVED', resolution = 'VERIFIED', resolved_by = officer, resolved_at = pg_catalog.transaction_timestamp(),
           resolution_note = note_text, verification_reference = reference_text
     WHERE id = d.id;
  ELSIF d.kind = 'UNEXPECTED' THEN
    IF p_resolution IN ('IDENTIFIED_RETURNED', 'IDENTIFIED_TO_ADD') THEN
      IF d.pending_action IS NOT NULL THEN
        RAISE EXCEPTION 'the parcel has been identified' USING ERRCODE = '23514', DETAIL = 'reason=STATE_CONFLICT', HINT = 'rule=already_identified';
      END IF;
      IF p_identified IS NULL THEN
        RAISE EXCEPTION 'a parcel that was not expected is identified as an order, and goes back to its assignment or is added after the checks' USING ERRCODE = '23514', DETAIL = 'reason=VALIDATION_FAILED', HINT = 'rule=resolution_not_for_kind';
      END IF;
      IF p_resolution = 'IDENTIFIED_TO_ADD' AND (dispute OR run.state <> 'DRAFT') THEN
        RAISE EXCEPTION 'an addition to a load that has been received, or to a run that is no longer a draft, is not made here' USING ERRCODE = '23514', DETAIL = 'reason=STATE_CONFLICT', HINT = 'rule=add_not_possible';
      END IF;
      IF NOT EXISTS (SELECT 1 FROM public."order" AS o WHERE o.id = p_identified AND o.responsible_hub_id = d.responsible_hub_id) THEN
        RAISE EXCEPTION 'the order the parcel is identified as is one of the hub''s' USING ERRCODE = '23514', DETAIL = 'reason=VALIDATION_FAILED', HINT = 'rule=unknown_order';
      END IF;
      -- A parcel that was not expected is none of the load: an order that is a live stop of this very run is not what it is identified as (the fault is another one, noted in words).
      IF EXISTS (SELECT 1 FROM public.delivery_stop AS s WHERE s.delivery_run_id = p_run AND s.order_id = p_identified AND s.state = 'PENDING' AND s.released_at IS NULL) THEN
        RAISE EXCEPTION 'a parcel that was not expected is none of the load' USING ERRCODE = '23514', DETAIL = 'reason=VALIDATION_FAILED', HINT = 'rule=identified_is_in_the_load';
      END IF;
      -- Identified, and open: what was promised (its return, its addition) still needs its evidence.
      UPDATE public.delivery_load_discrepancy SET identified_order_id = p_identified, identified_by = officer, identified_at = instant,
             pending_action = CASE p_resolution WHEN 'IDENTIFIED_RETURNED' THEN 'RETURN' ELSE 'ADD' END, resolution_note = note_text
       WHERE id = d.id;
    ELSIF p_resolution = 'RETURN_VERIFIED' THEN
      IF d.pending_action IS DISTINCT FROM 'RETURN' AND NOT (d.pending_action = 'ADD' AND run.state = 'CANCELLED') THEN
        RAISE EXCEPTION 'the parcel waits for no return to be verified' USING ERRCODE = '23514', DETAIL = 'reason=STATE_CONFLICT', HINT = 'rule=not_pending_return';
      END IF;
      IF reference_text IS NULL THEN
        RAISE EXCEPTION 'the return of a parcel is verified with a reference' USING ERRCODE = '23514', DETAIL = 'reason=VALIDATION_FAILED', HINT = 'rule=verification_reference_required';
      END IF;
      UPDATE public.delivery_load_discrepancy SET state = 'RESOLVED', resolution = 'RETURN_VERIFIED', resolved_by = officer, resolved_at = pg_catalog.transaction_timestamp(),
             resolution_note = coalesce(note_text, resolution_note), verification_reference = reference_text
       WHERE id = d.id;
    ELSIF p_resolution = 'ADDED' THEN
      IF d.pending_action IS DISTINCT FROM 'ADD' THEN
        RAISE EXCEPTION 'the parcel waits for no addition' USING ERRCODE = '23514', DETAIL = 'reason=STATE_CONFLICT', HINT = 'rule=not_pending_add';
      END IF;
      IF run.state <> 'DRAFT' OR NOT EXISTS (SELECT 1 FROM public.delivery_stop AS s
                                               WHERE s.delivery_run_id = p_run AND s.order_id = d.identified_order_id AND s.state = 'PENDING' AND s.released_at IS NULL) THEN
        RAISE EXCEPTION 'the parcel has not been added to the run through the checks of an addition' USING ERRCODE = '23514', DETAIL = 'reason=STATE_CONFLICT', HINT = 'rule=not_added';
      END IF;
      UPDATE public.delivery_load_discrepancy SET state = 'RESOLVED', resolution = 'ADDED', resolved_by = officer, resolved_at = pg_catalog.transaction_timestamp(),
             resolution_note = coalesce(note_text, resolution_note)
       WHERE id = d.id;
    ELSE
      RAISE EXCEPTION 'a parcel that was not expected is identified, and its return or its addition is verified' USING ERRCODE = '23514', DETAIL = 'reason=VALIDATION_FAILED', HINT = 'rule=resolution_not_for_kind';
    END IF;
  ELSE
    expected := CASE WHEN dispute THEN 'VERIFIED' ELSE 'NOTED' END;
    IF p_resolution IS DISTINCT FROM expected OR note_text IS NULL THEN
      RAISE EXCEPTION 'another fault is noted, in words' USING ERRCODE = '23514', DETAIL = 'reason=VALIDATION_FAILED',
        HINT = CASE WHEN dispute THEN 'rule=dispute_is_verified_or_recalled' ELSE 'rule=resolution_not_for_kind' END;
    END IF;
    UPDATE public.delivery_load_discrepancy SET state = 'RESOLVED', resolution = p_resolution, resolved_by = officer, resolved_at = pg_catalog.transaction_timestamp(), resolution_note = note_text
     WHERE id = d.id;
  END IF;
  PERFORM pg_catalog.set_config('melarc.principal_type', previous_type, true);
  PERFORM pg_catalog.set_config('melarc.task_capability', previous_capability, true);
END
$$;
--> statement-breakpoint
ALTER FUNCTION melarc.resolve_load_discrepancy(uuid, uuid, text, text, uuid, text, text) OWNER TO melarc_owner;
--> statement-breakpoint
REVOKE ALL ON FUNCTION melarc.resolve_load_discrepancy(uuid, uuid, text, text, uuid, text, text) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION melarc.resolve_load_discrepancy(uuid, uuid, text, text, uuid, text, text) TO melarc_api_runtime;
--> statement-breakpoint
-- THE CANCELLATION OF A DRAFT (Ops's act, R3 section 3.7), restated from 0207: **a load awaiting its receipt is withdrawn by it and every parcel of it is accounted for at the hub first** (the
-- request names each, with the reference of the count); a parcel a report names keeps its claim (the report is preserved and handed to Senior Ops); a received load is recalled, not cancelled.
DROP FUNCTION melarc.cancel_delivery_run(uuid, jsonb, text);
--> statement-breakpoint
CREATE FUNCTION melarc.cancel_delivery_run(p_run uuid, p_reason jsonb, p_note text, p_accounted jsonb) RETURNS integer
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  previous_type text := coalesce(pg_catalog.current_setting('melarc.principal_type', true), '');
  previous_capability text := coalesce(pg_catalog.current_setting('melarc.task_capability', true), '');
  officer uuid := melarc.current_principal_id();
  held text;
  orders uuid[];
  reported uuid[];
  required uuid[];
  accounted uuid[] := ARRAY[]::uuid[];
  references_by_order jsonb := '{}'::jsonb;
  awaiting boolean;
  entry jsonb;
  entry_order uuid;
  entry_reference text;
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
  IF held IN ('DISPATCHED', 'IN_PROGRESS') THEN
    RAISE EXCEPTION 'a load that has been received is recalled, not cancelled' USING ERRCODE = '23514', DETAIL = 'reason=STATE_CONFLICT', HINT = 'rule=received';
  END IF;
  IF held <> 'DRAFT' THEN
    RAISE EXCEPTION 'only a draft is cancelled' USING ERRCODE = '23514', DETAIL = 'reason=STATE_CONFLICT', HINT = 'rule=not_draft';
  END IF;
  SELECT pg_catalog.array_agg(s.order_id) INTO orders FROM public.delivery_stop AS s WHERE s.delivery_run_id = p_run AND s.state = 'PENDING' AND s.released_at IS NULL;
  PERFORM pg_catalog.set_config('melarc.principal_type', 'SYSTEM', true);
  PERFORM pg_catalog.set_config('melarc.task_capability', 'delivery_plan', true);
  PERFORM 1 FROM public."order" AS o WHERE o.id = ANY (coalesce(orders, ARRAY[]::uuid[])) ORDER BY o.id FOR NO KEY UPDATE;
  awaiting := EXISTS (SELECT 1 FROM public.delivery_run_approval AS a WHERE a.delivery_run_id = p_run AND a.state = 'APPROVED');
  SELECT pg_catalog.array_agg(DISTINCT q.order_id) INTO reported FROM public.delivery_load_discrepancy AS q
   WHERE q.delivery_run_id = p_run AND q.state = 'OPEN' AND q.order_id IS NOT NULL;
  reported := coalesce(reported, ARRAY[]::uuid[]);
  IF awaiting THEN
    FOR entry IN SELECT pg_catalog.jsonb_array_elements(coalesce(p_accounted, '[]'::jsonb)) LOOP
      entry_order := (entry ->> 'order_id')::uuid;
      entry_reference := nullif(pg_catalog.btrim(coalesce(entry ->> 'reference', '')), '');
      IF entry_reference IS NULL THEN
        RAISE EXCEPTION 'each parcel accounted for at the hub is given the reference of the count' USING ERRCODE = '23514', DETAIL = 'reason=VALIDATION_FAILED', HINT = 'rule=accounted_reference';
      END IF;
      IF entry_order IS NULL OR NOT (entry_order = ANY (coalesce(orders, ARRAY[]::uuid[]))) THEN
        RAISE EXCEPTION 'a parcel accounted for is one of the run''s pending stops' USING ERRCODE = '23514', DETAIL = 'reason=VALIDATION_FAILED', HINT = 'rule=accounted_not_on_run';
      END IF;
      IF entry_order = ANY (accounted) THEN
        RAISE EXCEPTION 'a parcel is accounted for once' USING ERRCODE = '23514', DETAIL = 'reason=VALIDATION_FAILED', HINT = 'rule=accounted_twice';
      END IF;
      accounted := accounted || entry_order;
      references_by_order := references_by_order || pg_catalog.jsonb_build_object(entry_order::text, entry_reference);
    END LOOP;
    SELECT pg_catalog.array_agg(o.id) INTO required FROM pg_catalog.unnest(coalesce(orders, ARRAY[]::uuid[])) AS o(id) WHERE NOT (o.id = ANY (reported));
    IF EXISTS (SELECT 1 FROM pg_catalog.unnest(coalesce(required, ARRAY[]::uuid[])) AS r(id) WHERE NOT (r.id = ANY (accounted))) THEN
      RAISE EXCEPTION 'every parcel of a load awaiting its receipt is accounted for at the hub before the draft is cancelled' USING ERRCODE = '23514', DETAIL = 'reason=VALIDATION_FAILED', HINT = 'rule=parcels_not_accounted_for';
    END IF;
  END IF;
  instant := pg_catalog.clock_timestamp();
  -- A parcel a report names keeps its claim (and its report stays open, handed to Senior Ops): only the report's resolution releases it.
  UPDATE public.delivery_stop
     SET state = 'SKIPPED',
         skip_snapshot = pg_catalog.jsonb_build_object('reason_code', 'UNDER_REPORT', 'skipped_by', officer, 'skipped_at', instant)
   WHERE delivery_run_id = p_run AND state = 'PENDING' AND released_at IS NULL AND order_id = ANY (reported);
  UPDATE public.delivery_load_discrepancy SET escalated_at = instant, escalated_by = officer
   WHERE delivery_run_id = p_run AND state = 'OPEN' AND escalated_at IS NULL;
  PERFORM pg_catalog.set_config('melarc.principal_type', previous_type, true);
  PERFORM pg_catalog.set_config('melarc.task_capability', previous_capability, true);
  UPDATE public.delivery_stop AS s
     SET state = 'SKIPPED', released_at = instant,
         skip_snapshot = pg_catalog.jsonb_build_object('reason_code', 'RUN_CANCELLED', 'skipped_by', officer, 'skipped_at', instant)
                         || CASE WHEN references_by_order ? s.order_id::text THEN pg_catalog.jsonb_build_object('accounted_reference', references_by_order ->> s.order_id::text) ELSE '{}'::jsonb END
   WHERE s.delivery_run_id = p_run AND s.state = 'PENDING' AND s.released_at IS NULL;
  GET DIAGNOSTICS released = ROW_COUNT;
  UPDATE public.delivery_run
     SET state = 'CANCELLED', cancelled_at = instant,
         cancellation_snapshot = p_reason || pg_catalog.jsonb_build_object('note', p_note, 'cancelled_by', officer)
   WHERE id = p_run;
  RETURN released;
END
$$;
--> statement-breakpoint
ALTER FUNCTION melarc.cancel_delivery_run(uuid, jsonb, text, jsonb) OWNER TO melarc_owner;
--> statement-breakpoint
REVOKE ALL ON FUNCTION melarc.cancel_delivery_run(uuid, jsonb, text, jsonb) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION melarc.cancel_delivery_run(uuid, jsonb, text, jsonb) TO melarc_api_runtime;
--> statement-breakpoint
-- THE RECALL (Ops's act, repeated), restated from 0214: before the start only. The request is judged **whole** before anything is written (a parcel twice, a parcel both verified and held, a
-- reference that contradicts the one already recorded, a parcel outside the load), a repeat of what is recorded is no new fact and keeps the officer, the reference and the moment of the first
-- request, and the answer says what this request newly recorded. The rider stays accountable for a parcel held as not recovered (the receipt's rider, whoever the run goes to next). **When it completes**,
-- each verified order returns to the state it held before the receipt; a parcel reported missing is settled by what became of it, a damaged one that came back is isolated for Senior Ops (a return does
-- not settle a damage investigation), a fault of another kind is closed with the recall, and an unexpected parcel stays reported until it is identified and its return verified.
DROP FUNCTION melarc.recall_delivery_run_load(uuid, uuid, jsonb, jsonb, boolean);
--> statement-breakpoint
CREATE FUNCTION melarc.recall_delivery_run_load(p_run uuid, p_recall uuid, p_verified jsonb, p_held jsonb, p_escalate boolean)
RETURNS TABLE (recall_id uuid, completed boolean, verified_new integer, held_new integer, escalated boolean, opened boolean)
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
  recorded_row public.delivery_run_recall_parcel%ROWTYPE;
  d public.delivery_load_discrepancy%ROWTYPE;
  verified_ids uuid[] := ARRAY[]::uuid[];
  held_ids uuid[] := ARRAY[]::uuid[];
  hold uuid;
  total integer;
  settled integer;
  fresh_verified integer := 0;
  fresh_held integer := 0;
  now_opened boolean := false;
  now_escalated boolean := false;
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
  -- The request, judged whole, before anything is written.
  FOR entry IN SELECT pg_catalog.jsonb_array_elements(coalesce(p_verified, '[]'::jsonb)) LOOP
    entry_order := (entry ->> 'order_id')::uuid;
    IF nullif(pg_catalog.btrim(coalesce(entry ->> 'reference', '')), '') IS NULL THEN
      RAISE EXCEPTION 'each parcel verified back is given the reference of its verification' USING ERRCODE = '23514', DETAIL = 'reason=VALIDATION_FAILED', HINT = 'rule=reference_required';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM public.delivery_run_receipt_parcel AS p WHERE p.receipt_id = receipt.id AND p.order_id = entry_order) THEN
      RAISE EXCEPTION 'a parcel verified back is one of the received load' USING ERRCODE = '23514', DETAIL = 'reason=VALIDATION_FAILED', HINT = 'rule=not_in_the_load';
    END IF;
    IF entry_order = ANY (verified_ids) THEN
      RAISE EXCEPTION 'a parcel is verified once in a request' USING ERRCODE = '23514', DETAIL = 'reason=VALIDATION_FAILED', HINT = 'rule=duplicate_entry';
    END IF;
    verified_ids := verified_ids || entry_order;
  END LOOP;
  FOR entry IN SELECT pg_catalog.jsonb_array_elements(coalesce(p_held, '[]'::jsonb)) LOOP
    entry_order := (entry ->> 'order_id')::uuid;
    IF nullif(pg_catalog.btrim(coalesce(entry ->> 'incident_reference', '')), '') IS NULL THEN
      RAISE EXCEPTION 'the hold names the incident it was opened under' USING ERRCODE = '23514', DETAIL = 'reason=VALIDATION_FAILED', HINT = 'rule=incident_required';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM public.delivery_run_receipt_parcel AS p WHERE p.receipt_id = receipt.id AND p.order_id = entry_order) THEN
      RAISE EXCEPTION 'a parcel held as not recovered is one of the received load' USING ERRCODE = '23514', DETAIL = 'reason=VALIDATION_FAILED', HINT = 'rule=not_in_the_load';
    END IF;
    IF entry_order = ANY (held_ids) THEN
      RAISE EXCEPTION 'a parcel is held once in a request' USING ERRCODE = '23514', DETAIL = 'reason=VALIDATION_FAILED', HINT = 'rule=duplicate_entry';
    END IF;
    IF entry_order = ANY (verified_ids) THEN
      RAISE EXCEPTION 'a parcel is verified back or held as not recovered, not both' USING ERRCODE = '23514', DETAIL = 'reason=VALIDATION_FAILED', HINT = 'rule=contradictory_entry';
    END IF;
    held_ids := held_ids || entry_order;
  END LOOP;
  SELECT c.* INTO recall FROM public.delivery_run_recall AS c WHERE c.delivery_run_id = p_run AND c.state = 'OPEN' FOR UPDATE;
  IF NOT FOUND THEN
    INSERT INTO public.delivery_run_recall (id, delivery_run_id, responsible_hub_id, receipt_id, opened_by) VALUES (p_recall, p_run, run.responsible_hub_id, receipt.id, officer);
    SELECT c.* INTO recall FROM public.delivery_run_recall AS c WHERE c.id = p_recall;
    now_opened := true;
  END IF;
  -- The parcels the hub has verified back.
  FOR entry IN SELECT pg_catalog.jsonb_array_elements(coalesce(p_verified, '[]'::jsonb)) LOOP
    entry_order := (entry ->> 'order_id')::uuid;
    entry_reference := pg_catalog.btrim(entry ->> 'reference');
    SELECT x.* INTO recorded_row FROM public.delivery_run_recall_parcel AS x WHERE x.recall_id = recall.id AND x.order_id = entry_order;
    IF FOUND THEN
      IF recorded_row.outcome <> 'VERIFIED' THEN
        RAISE EXCEPTION 'the parcel was held as not recovered' USING ERRCODE = '23514', DETAIL = 'reason=STATE_CONFLICT', HINT = 'rule=already_held';
      END IF;
      IF recorded_row.reference <> entry_reference THEN
        RAISE EXCEPTION 'the parcel was verified back under another reference' USING ERRCODE = '23514', DETAIL = 'reason=STATE_CONFLICT', HINT = 'rule=reference_conflict';
      END IF;
    ELSE
      INSERT INTO public.delivery_run_recall_parcel (recall_id, order_id, responsible_hub_id, outcome, recorded_by, reference)
      VALUES (recall.id, entry_order, run.responsible_hub_id, 'VERIFIED', officer, entry_reference);
      fresh_verified := fresh_verified + 1;
    END IF;
  END LOOP;
  -- The parcels a Senior Ops holds as not recovered: the rider of the receipt stays accountable, and the incident is the hold's.
  FOR entry IN SELECT pg_catalog.jsonb_array_elements(coalesce(p_held, '[]'::jsonb)) LOOP
    entry_order := (entry ->> 'order_id')::uuid;
    entry_reference := pg_catalog.btrim(entry ->> 'incident_reference');
    SELECT x.* INTO recorded_row FROM public.delivery_run_recall_parcel AS x WHERE x.recall_id = recall.id AND x.order_id = entry_order;
    IF FOUND THEN
      IF recorded_row.outcome <> 'HELD' THEN
        RAISE EXCEPTION 'the parcel was verified back' USING ERRCODE = '23514', DETAIL = 'reason=STATE_CONFLICT', HINT = 'rule=already_verified';
      END IF;
      IF recorded_row.reference <> entry_reference THEN
        RAISE EXCEPTION 'the parcel was held under another incident' USING ERRCODE = '23514', DETAIL = 'reason=STATE_CONFLICT', HINT = 'rule=reference_conflict';
      END IF;
    ELSE
      PERFORM 1 FROM public."order" AS o WHERE o.id = entry_order FOR NO KEY UPDATE;
      SELECT h.id INTO hold FROM public.parcel_hold AS h WHERE h.order_id = entry_order AND h.released_at IS NULL;
      IF NOT FOUND THEN
        hold := pg_catalog.uuidv7();
        INSERT INTO public.parcel_hold (id, order_id, responsible_hub_id, kind, accountable_holder_type, accountable_holder_id, holder_basis, incident_reference, recorded_by, escalated_at)
        VALUES (hold, entry_order, run.responsible_hub_id, 'MISSING', 'RIDER', receipt.rider_id, 'RECEIPT', entry_reference, officer, pg_catalog.clock_timestamp());
      END IF;
      INSERT INTO public.delivery_run_recall_parcel (recall_id, order_id, responsible_hub_id, outcome, recorded_by, reference, parcel_hold_id)
      VALUES (recall.id, entry_order, run.responsible_hub_id, 'HELD', officer, entry_reference, hold);
      fresh_held := fresh_held + 1;
    END IF;
  END LOOP;
  -- An escalation records the gap, once, and clears nothing.
  IF coalesce(p_escalate, false) AND recall.escalated_at IS NULL THEN
    UPDATE public.delivery_run_recall SET escalated_at = pg_catalog.clock_timestamp(), escalated_by = officer WHERE id = recall.id;
    now_escalated := true;
  END IF;
  SELECT pg_catalog.count(*)::integer INTO total FROM public.delivery_run_receipt_parcel AS p WHERE p.receipt_id = receipt.id;
  SELECT pg_catalog.count(*)::integer INTO settled FROM public.delivery_run_recall_parcel AS x WHERE x.recall_id = recall.id;
  IF settled < total THEN
    PERFORM pg_catalog.set_config('melarc.principal_type', previous_type, true);
    PERFORM pg_catalog.set_config('melarc.task_capability', previous_capability, true);
    RETURN QUERY SELECT recall.id, false, fresh_verified, fresh_held, now_escalated, now_opened;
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
  -- The disputes of the receipt: a parcel reported missing is settled by what became of it, a damaged one that came back is isolated for Senior Ops (its return does not settle the damage),
  -- a fault of another kind ends with the recall, and an unexpected parcel stays reported until it is identified and its return verified.
  FOR d IN SELECT x.* FROM public.delivery_load_discrepancy AS x
            WHERE x.delivery_run_id = p_run AND x.receipt_id = receipt.id AND x.state = 'OPEN' ORDER BY x.reported_at, x.id FOR UPDATE LOOP
    IF d.kind = 'UNEXPECTED' THEN
      CONTINUE;
    ELSIF d.kind = 'OTHER' THEN
      UPDATE public.delivery_load_discrepancy SET state = 'RESOLVED', resolution = 'RECALLED', resolved_by = officer, resolved_at = pg_catalog.clock_timestamp(),
             resolution_note = 'The load was recalled'
       WHERE id = d.id;
    ELSE
      SELECT x.* INTO recorded_row FROM public.delivery_run_recall_parcel AS x WHERE x.recall_id = recall.id AND x.order_id = d.order_id;
      IF recorded_row.outcome = 'HELD' THEN
        UPDATE public.delivery_load_discrepancy SET state = 'RESOLVED', resolution = 'RECALLED', resolved_by = officer, resolved_at = pg_catalog.clock_timestamp(),
               resolution_note = 'The parcel is held as not recovered', parcel_hold_id = recorded_row.parcel_hold_id
         WHERE id = d.id;
      ELSIF d.kind = 'MISSING' THEN
        UPDATE public.delivery_load_discrepancy SET state = 'RESOLVED', resolution = 'RECALLED', resolved_by = officer, resolved_at = pg_catalog.clock_timestamp(),
               resolution_note = 'The parcel was verified back by the recall', verification_reference = recorded_row.reference
         WHERE id = d.id;
      ELSE
        -- Damaged, and back at the hub: isolated for Senior Ops under a hold of its own (the rider of the receipt was accountable for it), never returned to an eligible list.
        SELECT h.id INTO hold FROM public.parcel_hold AS h WHERE h.order_id = d.order_id AND h.released_at IS NULL;
        IF NOT FOUND THEN
          hold := pg_catalog.uuidv7();
          INSERT INTO public.parcel_hold (id, order_id, responsible_hub_id, kind, accountable_holder_type, accountable_holder_id, holder_basis, incident_reference, recorded_by, escalated_at)
          VALUES (hold, d.order_id, d.responsible_hub_id, 'DAMAGED', 'RIDER', receipt.rider_id, 'RECEIPT', 'DAMAGE-' || pg_catalog.left(d.id::text, 8), officer, pg_catalog.clock_timestamp());
        END IF;
        UPDATE public.delivery_load_discrepancy SET state = 'RESOLVED', resolution = 'ISOLATED_FOR_SENIOR', resolved_by = officer, resolved_at = pg_catalog.clock_timestamp(),
               resolution_note = 'The parcel came back damaged and is isolated for Senior Ops', parcel_hold_id = hold, verification_reference = recorded_row.reference
         WHERE id = d.id;
      END IF;
    END IF;
  END LOOP;
  PERFORM pg_catalog.set_config('melarc.principal_type', previous_type, true);
  PERFORM pg_catalog.set_config('melarc.task_capability', previous_capability, true);
  RETURN QUERY SELECT recall.id, true, fresh_verified, fresh_held, now_escalated, now_opened;
END
$$;
--> statement-breakpoint
ALTER FUNCTION melarc.recall_delivery_run_load(uuid, uuid, jsonb, jsonb, boolean) OWNER TO melarc_owner;
--> statement-breakpoint
REVOKE ALL ON FUNCTION melarc.recall_delivery_run_load(uuid, uuid, jsonb, jsonb, boolean) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION melarc.recall_delivery_run_load(uuid, uuid, jsonb, jsonb, boolean) TO melarc_api_runtime;
