-- SLICE-002, task A2: THE RECORD OF THE CALL FOR AN INTAKE CLOSED BEFORE THE CLOSE MADE IT. Hand-written throughout. Forward of 0173.
--
-- An intake closed before migration 0173 left its doorstep orders with no recipient_confirmation, so they could never be called or dispatched. This
-- gives each of them one, in AWAITING_ATTEMPT, by the rule the close counts by (an order of a CLOSED intake, DOORSTEP, not REVERSED, whose parcel
-- ARRIVED or that has none), as melarc.close_intake now does in the transaction of every close. It may run again and does nothing then
-- (ON CONFLICT); an intake that is still open gets nothing here, and gets its records from its close.
--
-- It writes as the SYSTEM principal under the seed capability (MIGRATION_AND_SEEDING.md: a backfill writes a forced-RLS table so), through
-- policies that exist for this migration alone and are dropped below, as 0083 does: a SYSTEM arm names one capability and the rows it may touch.

CREATE POLICY "order_confirmation_backfill_read" ON "order" FOR SELECT USING (
  CASE melarc.principal_type()
    WHEN 'SYSTEM' THEN melarc.task_capability() = 'seed' AND "order"."lane" = 'DOORSTEP'
    ELSE false
  END
);
--> statement-breakpoint
CREATE POLICY "pickup_intake_confirmation_backfill_read" ON "pickup_intake" FOR SELECT USING (
  CASE melarc.principal_type()
    WHEN 'SYSTEM' THEN melarc.task_capability() = 'seed' AND "pickup_intake"."state" = 'CLOSED'
    ELSE false
  END
);
--> statement-breakpoint
CREATE POLICY "intake_parcel_confirmation_backfill_read" ON "intake_parcel" FOR SELECT USING (
  CASE melarc.principal_type()
    WHEN 'SYSTEM' THEN melarc.task_capability() = 'seed' AND "intake_parcel"."state" = 'ARRIVED'
    ELSE false
  END
);
--> statement-breakpoint
-- An INSERT with a conflict target holds the new row to the read policies too, so the backfill reads what it writes for as long as it runs.
CREATE POLICY "recipient_confirmation_backfill_read" ON "recipient_confirmation" FOR SELECT USING (
  CASE melarc.principal_type()
    WHEN 'SYSTEM' THEN melarc.task_capability() = 'seed'
    ELSE false
  END
);
--> statement-breakpoint
CREATE POLICY "recipient_confirmation_backfill_insert" ON "recipient_confirmation" FOR INSERT WITH CHECK (
  CASE melarc.principal_type()
    WHEN 'SYSTEM' THEN melarc.task_capability() = 'seed' AND "recipient_confirmation"."state" = 'AWAITING_ATTEMPT'
      AND "recipient_confirmation"."escalated_at" IS NULL AND "recipient_confirmation"."refined_location_note" IS NULL
    ELSE false
  END
);
--> statement-breakpoint
DO $recipient_confirmation_backfill$
DECLARE
  previous_type text := coalesce(pg_catalog.current_setting('melarc.principal_type', true), '');
  previous_capability text := coalesce(pg_catalog.current_setting('melarc.task_capability', true), '');
BEGIN
  PERFORM pg_catalog.set_config('melarc.principal_type', 'SYSTEM', true);
  PERFORM pg_catalog.set_config('melarc.task_capability', 'seed', true);
  INSERT INTO public.recipient_confirmation (id, order_id, responsible_hub_id)
  SELECT pg_catalog.uuidv7(), o.id, o.responsible_hub_id
    FROM public."order" AS o
    JOIN public.pickup_intake AS i ON i.id = o.pickup_intake_id AND i.state = 'CLOSED'
   WHERE o.lane = 'DOORSTEP' AND o.commercial_state IS DISTINCT FROM 'REVERSED'
     AND (o.intake_parcel_id IS NULL OR EXISTS (SELECT 1 FROM public.intake_parcel AS p WHERE p.id = o.intake_parcel_id AND p.state = 'ARRIVED'))
  ON CONFLICT (order_id) DO NOTHING;
  PERFORM pg_catalog.set_config('melarc.principal_type', previous_type, true);
  PERFORM pg_catalog.set_config('melarc.task_capability', previous_capability, true);
END
$recipient_confirmation_backfill$;
--> statement-breakpoint
DROP POLICY "order_confirmation_backfill_read" ON "order";
--> statement-breakpoint
DROP POLICY "pickup_intake_confirmation_backfill_read" ON "pickup_intake";
--> statement-breakpoint
DROP POLICY "intake_parcel_confirmation_backfill_read" ON "intake_parcel";
--> statement-breakpoint
DROP POLICY "recipient_confirmation_backfill_read" ON "recipient_confirmation";
--> statement-breakpoint
DROP POLICY "recipient_confirmation_backfill_insert" ON "recipient_confirmation";
