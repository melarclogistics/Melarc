-- SLICE-002, task B4 close-out (the Product Owner's approval of 14 December 2026): THE CONFIRMATIONS 0201 COULD NOT VERIFY. Hand-written throughout.
-- Forward of 0201. Applied as melarc_migration_elevated, a member of melarc_owner (MIGRATION_AND_SEEDING.md section 5.1).
--
-- 0201 gave every earlier confirmation version 1 and reset those whose recorded instants showed a change after their call. A change's recorded instant
-- is its transaction's start and proves no commit order: a change begun before a call and committed after it reads as before it. So a CONFIRMED record
-- whose confirming call names no version stands only where it is shown to be about the present facts:
--   * the call rang the number the order holds now;
--   * no change of the number or of the place was ever recorded for the order (a recipient correction that moved either, an approved change of terms);
--   * the committed date, which 0201 stored without a history of its own, is invariant by construction: a confirmation is made at the close, only for
--     orders whose price is locked (the close refuses an unpriced order); a commitment is inserted once (sequence 1, delivery_commitment_guard); its
--     dates are rewritten only by the amendment of an order that is not locked (amend_order and the guard refuse a locked one); and none is removed.
-- Otherwise the record returns to AWAITING_ATTEMPT, and its order, if ready, to await its recipient, with dispatch.confirmation.reset (cause
-- LEGACY_REVIEW): it is called again like any other, and no parcel needs an edit. A landmark of a former place is cleared; holds, refusals and every
-- call stay as they were. A record that stands and whose gate has opened is cleared once, by the reconciliation, with delivery.dispatch.cleared.
-- Calls that name a version, and orders past dispatch or reversed, are not touched. It may run again and does nothing then.
--
-- The reset has no changed fact, so no new version is written for it (none is invented): the two guards that accept a reset only beside one are set
-- aside for the reset alone, inside this transaction, under the tables' locks, and are back before the one forward move, which they judge. The run
-- takes the policy keys first (the application takes them before it writes these tables), and "order" before the confirmation, as the application does.

DO $recipient_legacy_review_keys$
BEGIN
  PERFORM melarc.lock_policy_keys(
    ARRAY[
      '5eed0001-0000-4000-8000-000000000001',
      '5eed0001-0000-4000-8000-000000000002',
      '5eed0001-0000-4000-8000-000000000003',
      '5eed0001-0000-4000-8000-000000000004',
      '5eed0001-0000-4000-8000-000000000005',
      '5eed0001-0000-4000-8000-000000000006'
    ]::uuid[],
    ARRAY['RIDER']
  );
END
$recipient_legacy_review_keys$;
--> statement-breakpoint
CREATE POLICY "order_amendment_legacy_review_read" ON "order_amendment" FOR SELECT USING (
  CASE melarc.principal_type()
    WHEN 'SYSTEM' THEN melarc.task_capability() = 'confirmation_reset' AND current_user = 'melarc_owner'
    ELSE false
  END
);
--> statement-breakpoint
CREATE POLICY "recipient_contact_attempt_legacy_review_read" ON "recipient_contact_attempt" FOR SELECT USING (
  CASE melarc.principal_type()
    WHEN 'SYSTEM' THEN melarc.task_capability() = 'confirmation_reset' AND current_user = 'melarc_owner'
    ELSE false
  END
);
--> statement-breakpoint
CREATE POLICY "audit_event_insert_legacy_review" ON "audit_event" FOR INSERT WITH CHECK (
  CASE melarc.principal_type()
    WHEN 'SYSTEM' THEN melarc.task_capability() = 'confirmation_reset' AND current_user = 'melarc_owner' AND actor_id IS NULL
      AND event_code IN ('dispatch.confirmation.reset', 'delivery.dispatch.cleared') AND object_type = 'Order' AND outcome = 'SUCCEEDED' AND enhanced = false
    ELSE false
  END
);
--> statement-breakpoint
-- THE LEGACY CONFIRMATIONS: confirmed, before dispatch, by a call that names no version (or with no call at all); whether each is shown to be about the
-- present facts, and whether its order's place was ever changed.
CREATE FUNCTION melarc.recipient_legacy_confirmations()
RETURNS TABLE (order_id uuid, verified boolean, place_changed boolean)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
  SELECT c.order_id,
         coalesce(confirming.contact_number_used = (o.recipient ->> 'phone'), false) AND NOT changed.number AND NOT changed.place,
         changed.place
    FROM public.recipient_confirmation AS c
    JOIN public."order" AS o ON o.id = c.order_id
    LEFT JOIN LATERAL (
      SELECT a.id, a.contact_number_used, a.contact_version_id
        FROM public.recipient_contact_attempt AS a
       WHERE a.order_id = c.order_id AND a.checkpoint = 'PRE_DISPATCH' AND a.pre_dispatch_outcome = 'confirmed' AND NOT a.superseded
       ORDER BY a.performed_at DESC, a.id DESC
       LIMIT 1) AS confirming ON true
    CROSS JOIN LATERAL (
      SELECT EXISTS (SELECT 1 FROM public.order_amendment AS m
                      WHERE m.order_id = c.order_id AND m.kind = 'RECIPIENT_CORRECTION'
                        AND (m.before -> 'recipient' ->> 'phone') IS DISTINCT FROM (m.after -> 'recipient' ->> 'phone')) AS number,
             EXISTS (SELECT 1 FROM public.order_amendment AS m
                      WHERE m.order_id = c.order_id AND m.kind = 'RECIPIENT_CORRECTION'
                        AND (m.before -> 'recipient' -> 'location') IS DISTINCT FROM (m.after -> 'recipient' -> 'location'))
               OR EXISTS (SELECT 1 FROM public.order_terms_change AS t WHERE t.order_id = c.order_id AND t.state = 'APPROVED') AS place
    ) AS changed
   WHERE c.state = 'CONFIRMED'
     AND o.fulfilment_state IN ('AWAITING_RECIPIENT_CONFIRMATION', 'READY_FOR_DISPATCH')
     AND o.commercial_state IS DISTINCT FROM 'REVERSED'
     AND confirming.contact_version_id IS NULL
$$;
--> statement-breakpoint
ALTER FUNCTION melarc.recipient_legacy_confirmations() OWNER TO melarc_owner;
--> statement-breakpoint
REVOKE ALL ON FUNCTION melarc.recipient_legacy_confirmations() FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION melarc.recipient_legacy_confirmations() TO melarc_owner;
--> statement-breakpoint
CREATE FUNCTION melarc.recipient_legacy_review_reset() RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  previous_type text := coalesce(pg_catalog.current_setting('melarc.principal_type', true), '');
  previous_capability text := coalesce(pg_catalog.current_setting('melarc.task_capability', true), '');
  previous_correlation text := coalesce(pg_catalog.current_setting('melarc.correlation_id', true), '');
  candidate record;
  fulfilment text;
  hub uuid;
  returned boolean;
BEGIN
  PERFORM pg_catalog.set_config('melarc.principal_type', 'SYSTEM', true);
  PERFORM pg_catalog.set_config('melarc.task_capability', 'confirmation_reset', true);
  PERFORM pg_catalog.set_config('melarc.correlation_id', 'migration-0202', true);
  FOR candidate IN SELECT l.order_id, l.place_changed FROM melarc.recipient_legacy_confirmations() AS l WHERE NOT l.verified ORDER BY l.order_id LOOP
    PERFORM 1 FROM public."order" AS o WHERE o.id = candidate.order_id FOR UPDATE;
    SELECT o.fulfilment_state INTO fulfilment FROM public."order" AS o WHERE o.id = candidate.order_id;
    SELECT c.responsible_hub_id INTO hub FROM public.recipient_confirmation AS c WHERE c.order_id = candidate.order_id FOR UPDATE;
    UPDATE public.recipient_confirmation
       SET state = 'AWAITING_ATTEMPT', refined_location_note = CASE WHEN candidate.place_changed THEN NULL ELSE refined_location_note END
     WHERE order_id = candidate.order_id;
    IF candidate.place_changed THEN
      UPDATE public.delivery_stop SET refined_location_note = NULL WHERE order_id = candidate.order_id AND released_at IS NULL AND refined_location_note IS NOT NULL;
    END IF;
    returned := fulfilment = 'READY_FOR_DISPATCH';
    IF returned THEN
      UPDATE public."order" SET fulfilment_state = 'AWAITING_RECIPIENT_CONFIRMATION' WHERE id = candidate.order_id;
    END IF;
    INSERT INTO public.audit_event (id, event_code, occurred_at, actor_type, actor_id, surface_context, vendor_organization_id, responsible_hub_id, object_type, object_id,
                                    correlation_id, previous_state, resulting_state, detail, outcome, enhanced, serialisation_version)
    VALUES (pg_catalog.uuidv7(), 'dispatch.confirmation.reset', pg_catalog.clock_timestamp(), 'SYSTEM', NULL, 'SYSTEM', NULL, hub, 'Order', candidate.order_id,
            'migration-0202', 'CONFIRMED', 'AWAITING_ATTEMPT', pg_catalog.jsonb_build_object('cause', 'LEGACY_REVIEW', 'order_returned', returned), 'SUCCEEDED', false, 1);
  END LOOP;
  -- A record that awaits a call or is held, whose order's place changed: its landmark is of a former place, unless a call that names a version may
  -- have captured it since.
  FOR candidate IN
    SELECT c.order_id, false AS place_changed
      FROM public.recipient_confirmation AS c
      JOIN public."order" AS o ON o.id = c.order_id
     WHERE c.state <> 'CONFIRMED' AND c.refined_location_note IS NOT NULL
       AND o.fulfilment_state IN ('AWAITING_RECIPIENT_CONFIRMATION', 'READY_FOR_DISPATCH') AND o.commercial_state IS DISTINCT FROM 'REVERSED'
       AND (EXISTS (SELECT 1 FROM public.order_amendment AS m WHERE m.order_id = c.order_id AND m.kind = 'RECIPIENT_CORRECTION'
                      AND (m.before -> 'recipient' -> 'location') IS DISTINCT FROM (m.after -> 'recipient' -> 'location'))
            OR EXISTS (SELECT 1 FROM public.order_terms_change AS t WHERE t.order_id = c.order_id AND t.state = 'APPROVED'))
       AND NOT EXISTS (SELECT 1 FROM public.recipient_contact_attempt AS a WHERE a.order_id = c.order_id AND a.contact_version_id IS NOT NULL AND NOT a.superseded)
     ORDER BY c.order_id
  LOOP
    UPDATE public.recipient_confirmation SET refined_location_note = NULL WHERE order_id = candidate.order_id;
    UPDATE public.delivery_stop SET refined_location_note = NULL WHERE order_id = candidate.order_id AND released_at IS NULL AND refined_location_note IS NOT NULL;
  END LOOP;
  PERFORM pg_catalog.set_config('melarc.principal_type', previous_type, true);
  PERFORM pg_catalog.set_config('melarc.task_capability', previous_capability, true);
  PERFORM pg_catalog.set_config('melarc.correlation_id', previous_correlation, true);
END
$$;
--> statement-breakpoint
ALTER FUNCTION melarc.recipient_legacy_review_reset() OWNER TO melarc_owner;
--> statement-breakpoint
REVOKE ALL ON FUNCTION melarc.recipient_legacy_review_reset() FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION melarc.recipient_legacy_review_reset() TO melarc_owner;
--> statement-breakpoint
-- The records that stand and whose gate has opened: cleared by the reconciliation, which judges the facts and the gate as any writer's last step does.
CREATE FUNCTION melarc.recipient_legacy_review_clear() RETURNS void
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  previous_type text := coalesce(pg_catalog.current_setting('melarc.principal_type', true), '');
  previous_capability text := coalesce(pg_catalog.current_setting('melarc.task_capability', true), '');
  previous_correlation text := coalesce(pg_catalog.current_setting('melarc.correlation_id', true), '');
  candidate record;
  done record;
BEGIN
  PERFORM pg_catalog.set_config('melarc.principal_type', 'SYSTEM', true);
  PERFORM pg_catalog.set_config('melarc.task_capability', 'confirmation_reset', true);
  PERFORM pg_catalog.set_config('melarc.correlation_id', 'migration-0202', true);
  FOR candidate IN
    SELECT l.order_id, o.responsible_hub_id
      FROM melarc.recipient_legacy_confirmations() AS l
      JOIN public."order" AS o ON o.id = l.order_id
     WHERE l.verified AND o.lane = 'DOORSTEP' AND o.fulfilment_state = 'AWAITING_RECIPIENT_CONFIRMATION'
       AND o.commercial_state IN ('CREDIT_RESERVED', 'PREPAID', 'NO_VENDOR_CHARGE')
     ORDER BY l.order_id
  LOOP
    SELECT r.order_cleared INTO done FROM melarc.reconcile_recipient_confirmation(candidate.order_id, 'BACKFILL') AS r;
    IF done.order_cleared THEN
      INSERT INTO public.audit_event (id, event_code, occurred_at, actor_type, actor_id, surface_context, vendor_organization_id, responsible_hub_id, object_type, object_id,
                                      correlation_id, previous_state, resulting_state, detail, outcome, enhanced, serialisation_version)
      VALUES (pg_catalog.uuidv7(), 'delivery.dispatch.cleared', pg_catalog.clock_timestamp(), 'SYSTEM', NULL, 'SYSTEM', NULL, candidate.responsible_hub_id, 'Order', candidate.order_id,
              'migration-0202', 'AWAITING_RECIPIENT_CONFIRMATION', 'READY_FOR_DISPATCH', pg_catalog.jsonb_build_object('cause', 'LEGACY_REVIEW'), 'SUCCEEDED', false, 1);
    END IF;
  END LOOP;
  PERFORM pg_catalog.set_config('melarc.principal_type', previous_type, true);
  PERFORM pg_catalog.set_config('melarc.task_capability', previous_capability, true);
  PERFORM pg_catalog.set_config('melarc.correlation_id', previous_correlation, true);
END
$$;
--> statement-breakpoint
ALTER FUNCTION melarc.recipient_legacy_review_clear() OWNER TO melarc_owner;
--> statement-breakpoint
REVOKE ALL ON FUNCTION melarc.recipient_legacy_review_clear() FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION melarc.recipient_legacy_review_clear() TO melarc_owner;
--> statement-breakpoint
ALTER TABLE "order" DISABLE TRIGGER "order_guard";
--> statement-breakpoint
ALTER TABLE "recipient_confirmation" DISABLE TRIGGER "recipient_confirmation_guard";
--> statement-breakpoint
SELECT melarc.recipient_legacy_review_reset();
--> statement-breakpoint
ALTER TABLE "recipient_confirmation" ENABLE TRIGGER "recipient_confirmation_guard";
--> statement-breakpoint
ALTER TABLE "order" ENABLE TRIGGER "order_guard";
--> statement-breakpoint
SELECT melarc.recipient_legacy_review_clear();
--> statement-breakpoint
DROP FUNCTION melarc.recipient_legacy_review_clear();
--> statement-breakpoint
DROP FUNCTION melarc.recipient_legacy_review_reset();
--> statement-breakpoint
DROP FUNCTION melarc.recipient_legacy_confirmations();
--> statement-breakpoint
DROP POLICY "audit_event_insert_legacy_review" ON "audit_event";
--> statement-breakpoint
DROP POLICY "recipient_contact_attempt_legacy_review_read" ON "recipient_contact_attempt";
--> statement-breakpoint
DROP POLICY "order_amendment_legacy_review_read" ON "order_amendment";
