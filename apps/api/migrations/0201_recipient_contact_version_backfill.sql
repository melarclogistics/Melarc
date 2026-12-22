-- SLICE-002, task B4: THE VERSION OF THE CONFIRMATIONS MADE BEFORE VERSIONS. Hand-written throughout. Forward of 0200.
--
-- Every recipient_confirmation without a version gets version 1, BACKFILL, of the facts its order holds now; the calls made before stay as they were,
-- naming no version, and count for nothing against the present facts. A confirmation that cannot be shown to be about the present facts is reset as
-- the reconciliation resets one (state-machines.md sections 9 and 11): a CONFIRMED record whose confirming call rang another number, or whose number
-- or place was corrected or changed after it, returns to AWAITING_ATTEMPT, and its order, if ready, to await its recipient, with
-- dispatch.confirmation.reset in the ledger; a landmark of a former place is cleared. **The backfill only ever holds a parcel and never clears
-- one**: an order whose gate opened before this migration is cleared by the next change that reconciles it. It may run again and does nothing then.
-- A change is placed after a call by the instants recorded, a change's being its transaction's start: a change begun before the call was recorded
-- and committed after it is not seen (a number that changed is still caught by the number the call rang).
--
-- It writes through melarc.recipient_contact_version_backfill, a definer that exists for this migration alone, as the system under
-- confirmation_reset (the policies of 0200) and the three policies below, which are dropped at its end.

CREATE POLICY "order_amendment_version_backfill_read" ON "order_amendment" FOR SELECT USING (
  CASE melarc.principal_type()
    WHEN 'SYSTEM' THEN melarc.task_capability() = 'confirmation_reset' AND current_user = 'melarc_owner'
    ELSE false
  END
);
--> statement-breakpoint
CREATE POLICY "recipient_contact_attempt_version_backfill_read" ON "recipient_contact_attempt" FOR SELECT USING (
  CASE melarc.principal_type()
    WHEN 'SYSTEM' THEN melarc.task_capability() = 'confirmation_reset' AND current_user = 'melarc_owner'
    ELSE false
  END
);
--> statement-breakpoint
CREATE POLICY "audit_event_insert_version_backfill" ON "audit_event" FOR INSERT WITH CHECK (
  CASE melarc.principal_type()
    WHEN 'SYSTEM' THEN melarc.task_capability() = 'confirmation_reset' AND current_user = 'melarc_owner' AND actor_id IS NULL
      AND event_code = 'dispatch.confirmation.reset' AND object_type = 'Order' AND outcome = 'SUCCEEDED' AND enhanced = false
    ELSE false
  END
);
--> statement-breakpoint
CREATE FUNCTION melarc.recipient_contact_version_backfill() RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  previous_type text := coalesce(pg_catalog.current_setting('melarc.principal_type', true), '');
  previous_capability text := coalesce(pg_catalog.current_setting('melarc.task_capability', true), '');
  previous_correlation text := coalesce(pg_catalog.current_setting('melarc.correlation_id', true), '');
  candidate record;
  ord record;
  held public.recipient_confirmation%ROWTYPE;
  facts record;
  called record;
  place_moved boolean;
  number_moved boolean;
  reset boolean;
  returned boolean;
BEGIN
  PERFORM pg_catalog.set_config('melarc.principal_type', 'SYSTEM', true);
  PERFORM pg_catalog.set_config('melarc.task_capability', 'confirmation_reset', true);
  PERFORM pg_catalog.set_config('melarc.correlation_id', 'migration-0201', true);
  FOR candidate IN
    SELECT c.order_id FROM public.recipient_confirmation AS c
     WHERE NOT EXISTS (SELECT 1 FROM public.recipient_contact_version AS v WHERE v.order_id = c.order_id)
     ORDER BY c.order_id
  LOOP
    PERFORM 1 FROM public."order" AS o WHERE o.id = candidate.order_id FOR UPDATE;
    SELECT o.fulfilment_state INTO ord FROM public."order" AS o WHERE o.id = candidate.order_id;
    SELECT c.* INTO held FROM public.recipient_confirmation AS c WHERE c.order_id = candidate.order_id FOR UPDATE;
    SELECT f.* INTO facts FROM melarc.recipient_contact_facts(candidate.order_id) AS f;
    INSERT INTO public.recipient_contact_version (id, order_id, responsible_hub_id, generation, official_phone, destination, committed_date, cause)
    VALUES (pg_catalog.uuidv7(), candidate.order_id, held.responsible_hub_id, 1, facts.official_phone, facts.destination, facts.committed_date, 'BACKFILL');
    CONTINUE WHEN ord.fulfilment_state NOT IN ('AWAITING_RECIPIENT_CONFIRMATION', 'READY_FOR_DISPATCH');

    -- The last call made before versions, and what moved after it.
    SELECT a.performed_at, a.contact_number_used, a.pre_dispatch_outcome INTO called
      FROM public.recipient_contact_attempt AS a
     WHERE a.order_id = candidate.order_id AND a.checkpoint = 'PRE_DISPATCH'
     ORDER BY a.performed_at DESC, a.id DESC LIMIT 1;
    place_moved := called.performed_at IS NOT NULL AND (
      EXISTS (SELECT 1 FROM public.order_terms_change AS t
               WHERE t.order_id = candidate.order_id AND t.state = 'APPROVED' AND t.decided_at >= called.performed_at)
      OR EXISTS (SELECT 1 FROM public.order_amendment AS m
                  WHERE m.order_id = candidate.order_id AND m.kind = 'RECIPIENT_CORRECTION' AND m.amended_at >= called.performed_at
                    AND (m.before -> 'recipient' -> 'location') IS DISTINCT FROM (m.after -> 'recipient' -> 'location')));
    number_moved := called.performed_at IS NOT NULL AND (
      called.contact_number_used IS DISTINCT FROM facts.official_phone
      OR EXISTS (SELECT 1 FROM public.order_amendment AS m
                  WHERE m.order_id = candidate.order_id AND m.kind = 'RECIPIENT_CORRECTION' AND m.amended_at >= called.performed_at
                    AND (m.before -> 'recipient' ->> 'phone') IS DISTINCT FROM (m.after -> 'recipient' ->> 'phone')));
    reset := held.state = 'CONFIRMED'
             AND (called.performed_at IS NULL OR called.pre_dispatch_outcome IS DISTINCT FROM 'confirmed' OR number_moved OR place_moved);
    IF reset OR (place_moved AND held.refined_location_note IS NOT NULL) THEN
      UPDATE public.recipient_confirmation
         SET state = CASE WHEN reset THEN 'AWAITING_ATTEMPT' ELSE state END,
             refined_location_note = CASE WHEN place_moved THEN NULL ELSE refined_location_note END
       WHERE order_id = candidate.order_id;
    END IF;
    IF place_moved THEN
      UPDATE public.delivery_stop SET refined_location_note = NULL WHERE order_id = candidate.order_id AND released_at IS NULL AND refined_location_note IS NOT NULL;
    END IF;
    IF reset THEN
      returned := ord.fulfilment_state = 'READY_FOR_DISPATCH';
      IF returned THEN
        UPDATE public."order" SET fulfilment_state = 'AWAITING_RECIPIENT_CONFIRMATION' WHERE id = candidate.order_id;
      END IF;
      INSERT INTO public.audit_event (id, event_code, occurred_at, actor_type, actor_id, surface_context, vendor_organization_id, responsible_hub_id, object_type, object_id,
                                      correlation_id, previous_state, resulting_state, detail, outcome, enhanced, serialisation_version)
      VALUES (pg_catalog.uuidv7(), 'dispatch.confirmation.reset', pg_catalog.clock_timestamp(), 'SYSTEM', NULL, 'SYSTEM', NULL, held.responsible_hub_id, 'Order', candidate.order_id,
              'migration-0201', 'CONFIRMED', 'AWAITING_ATTEMPT', pg_catalog.jsonb_build_object('cause', 'BACKFILL', 'order_returned', returned), 'SUCCEEDED', false, 1);
    END IF;
  END LOOP;
  PERFORM pg_catalog.set_config('melarc.principal_type', previous_type, true);
  PERFORM pg_catalog.set_config('melarc.task_capability', previous_capability, true);
  PERFORM pg_catalog.set_config('melarc.correlation_id', previous_correlation, true);
END
$$;
--> statement-breakpoint
ALTER FUNCTION melarc.recipient_contact_version_backfill() OWNER TO melarc_owner;
--> statement-breakpoint
REVOKE ALL ON FUNCTION melarc.recipient_contact_version_backfill() FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION melarc.recipient_contact_version_backfill() TO melarc_owner;
--> statement-breakpoint
SELECT melarc.recipient_contact_version_backfill();
--> statement-breakpoint
DROP FUNCTION melarc.recipient_contact_version_backfill();
--> statement-breakpoint
DROP POLICY "audit_event_insert_version_backfill" ON "audit_event";
--> statement-breakpoint
DROP POLICY "recipient_contact_attempt_version_backfill_read" ON "recipient_contact_attempt";
--> statement-breakpoint
DROP POLICY "order_amendment_version_backfill_read" ON "order_amendment";
