ALTER TABLE "collection_handshake" ADD COLUMN "code_text_failed_generation" integer;--> statement-breakpoint
ALTER TABLE "collection_handshake" ADD COLUMN "code_text_failed_at" timestamp with time zone;--> statement-breakpoint
ALTER TABLE "collection_handshake" ADD CONSTRAINT "collection_handshake_code_text_mark" CHECK (("collection_handshake"."code_text_failed_generation" IS NULL) = ("collection_handshake"."code_text_failed_at" IS NULL) AND ("collection_handshake"."code_text_failed_generation" IS NULL OR "collection_handshake"."code_text_failed_generation" >= 1));
--> statement-breakpoint
-- Stage 5, 7b, 11 December 2026 (the Product Owner's decision D-CL14 of 5 December 2026, OB-S1-72; state-machines.md section 6, the row `CODE_GENERATED -> CODE_DELIVERED`, whose
-- failure `DELIVERY_CHANNEL_FAILED` was declared and never raised): the notification lane tells the handshake when the text that carries a code has failed for good or was held
-- back. Everything above this comment is generated (drizzle-kit, from src/pickup/collection-handshake.schema.ts, whose header explains the two columns); everything below is in this
-- migration so that the columns never exist for a moment without their guard, grants and operation. Forward of 0070 and 0073; nothing earlier is edited. Applied as
-- melarc_migration_elevated, a member of melarc_owner (MIGRATION_AND_SEEDING.md section 5.1).
--
--   * THE MARK is the generation of the code whose text the lane ended without sending, with the database's own moment. It is read as `state = 'CODE_GENERATED' AND
--     code_text_failed_generation = code_generation`: a code made since (the fallback is a new generation) is not the one that failed, and a text that is then accepted moves the
--     handshake to CODE_DELIVERED, so the mark is stale by itself and is never taken back. The runtime login reads the two columns (the Ops list and the rider's read); it writes none.
--   * THE GUARD (the handshake guard of 0073, with the rule of the mark): a handshake begins with no mark; the mark is set for the live generation, with its moment, while the handshake
--     still awaits the text, and beside no other change; and it is never changed or taken back, whoever writes.
--   * THE OPERATION `melarc.handshake_mark_code_text_not_sent()` is the lane's alone (the notification capability, as `melarc.handshake_mark_delivered` is): it marks the one handshake of
--     the request the leased envelope names, once for a generation, and writes the event `pickup.handshake.code_text_not_sent` as the system in the same change. It answers whether it marked.
--   * THE EVENT is admitted to the lane's own policy of the ledger beside `pickup.handshake.delivered`.

-- 1. What the API's runtime reads: the mark, for Ops's list and for the rider's read of its handshake. It writes nothing of it.
GRANT SELECT ("code_text_failed_generation", "code_text_failed_at") ON "collection_handshake" TO melarc_api_runtime;
--> statement-breakpoint
-- 2. The guard, for every writer: the handshake guard as 0073 made it, with the rule of the mark.
CREATE OR REPLACE FUNCTION melarc.collection_handshake_guard() RETURNS trigger LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp AS $$
BEGIN
  IF TG_OP = 'INSERT' THEN
    IF NEW.version <> 1 OR NEW.attempts <> 0 OR NEW.fallback_sends > 1 THEN
      RAISE EXCEPTION 'a handshake begins at its first version with no wrong code' USING ERRCODE = '23514';
    END IF;
    -- 0199: a handshake begins with no text that failed.
    IF NEW.code_text_failed_generation IS NOT NULL OR NEW.code_text_failed_at IS NOT NULL THEN
      RAISE EXCEPTION 'a handshake begins with no text that could not be sent' USING ERRCODE = '23514';
    END IF;
    -- The relations are named with their schema: the operations that fire this guard run with an empty search path.
    IF NOT EXISTS (
      SELECT 1 FROM public.collection_record c
       WHERE c.pickup_stop_id = NEW.pickup_stop_id AND c.responsible_hub_id = NEW.responsible_hub_id AND c.handshake_type = NEW.direction
    ) THEN
      RAISE EXCEPTION 'a handshake is made for a counted stop, in the direction its record fixes' USING ERRCODE = '23514';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM public.pickup_stop s WHERE s.id = NEW.pickup_stop_id AND s.pickup_request_id = NEW.pickup_request_id) THEN
      RAISE EXCEPTION 'a handshake names the request its stop holds' USING ERRCODE = '23514';
    END IF;
    IF NEW.state NOT IN ('CODE_GENERATED', 'VERIFIED') THEN
      RAISE EXCEPTION 'a handshake is made with a code, or established by an override' USING ERRCODE = '23514';
    END IF;
    RETURN NEW;
  END IF;
  IF NEW.id IS DISTINCT FROM OLD.id OR NEW.pickup_stop_id IS DISTINCT FROM OLD.pickup_stop_id OR NEW.pickup_request_id IS DISTINCT FROM OLD.pickup_request_id
     OR NEW.responsible_hub_id IS DISTINCT FROM OLD.responsible_hub_id OR NEW.direction IS DISTINCT FROM OLD.direction OR NEW.created_at IS DISTINCT FROM OLD.created_at THEN
    RAISE EXCEPTION 'a handshake keeps its stop, its request, its hub, its direction and the moment it was made' USING ERRCODE = '23514';
  END IF;
  IF NEW.code_generation < OLD.code_generation OR NEW.code_generation > OLD.code_generation + 1
     OR NEW.attempts < OLD.attempts OR NEW.fallback_sends < OLD.fallback_sends OR NEW.fallback_sends > OLD.fallback_sends + 1 THEN
    RAISE EXCEPTION 'the counters of a handshake only grow, one code at a time' USING ERRCODE = '23514';
  END IF;
  IF NEW.state IS DISTINCT FROM OLD.state AND NOT (
       (OLD.state = 'CODE_GENERATED' AND NEW.state IN ('CODE_DELIVERED', 'VERIFIED', 'EXPIRED', 'EXHAUSTED'))
    OR (OLD.state = 'CODE_DELIVERED' AND NEW.state IN ('CODE_GENERATED', 'VERIFIED', 'EXPIRED', 'EXHAUSTED'))
    OR (OLD.state IN ('EXPIRED', 'EXHAUSTED') AND NEW.state IN ('VERIFIED', 'MANUALLY_RESOLVED'))
    OR (OLD.state IN ('VERIFIED', 'MANUALLY_RESOLVED') AND NEW.state = 'DISPUTED')
  ) THEN
    RAISE EXCEPTION 'a handshake moves along the state machine of section 6 and no other way' USING ERRCODE = '23514';
  END IF;
  IF OLD.state IN ('VERIFIED', 'MANUALLY_RESOLVED', 'DISPUTED')
     AND (to_jsonb(NEW) - 'state' - 'version') IS DISTINCT FROM (to_jsonb(OLD) - 'state' - 'version') THEN
    RAISE EXCEPTION 'a handshake that has ended well changes no more than its state, and only to DISPUTED' USING ERRCODE = '23514';
  END IF;
  -- What a code is made from (its generation, the key version and the length) is fixed with the generation: whoever makes the code again makes the same one.
  IF NEW.code_generation = OLD.code_generation
     AND (NEW.code_length IS DISTINCT FROM OLD.code_length OR NEW.code_key_version IS DISTINCT FROM OLD.code_key_version) THEN
    RAISE EXCEPTION 'the length and the key version of a code are fixed with its generation' USING ERRCODE = '23514';
  END IF;
  IF NEW.code_generation = OLD.code_generation + 1 AND NOT (OLD.state IN ('CODE_GENERATED', 'CODE_DELIVERED') AND NEW.state = 'CODE_GENERATED') THEN
    RAISE EXCEPTION 'a new code is made only by the fallback, for a handshake whose code is live' USING ERRCODE = '23514';
  END IF;
  -- 0199: the mark of a text that could not be sent. It is set once, for the live generation, with its moment, while the handshake still awaits the text, and beside no other
  -- change; it is never changed or taken back (a code made since is another generation, and the mark of the one before no longer applies to it).
  IF NEW.code_text_failed_generation IS DISTINCT FROM OLD.code_text_failed_generation OR NEW.code_text_failed_at IS DISTINCT FROM OLD.code_text_failed_at THEN
    IF OLD.code_text_failed_generation IS NOT NULL AND NEW.code_text_failed_generation IS NOT DISTINCT FROM OLD.code_text_failed_generation THEN
      RAISE EXCEPTION 'the moment a text could not be sent is kept as it was recorded' USING ERRCODE = '23514';
    END IF;
    IF NEW.code_text_failed_generation IS NULL OR NEW.code_text_failed_at IS NULL
       OR NEW.code_text_failed_generation <> NEW.code_generation
       OR (OLD.code_text_failed_generation IS NOT NULL AND NEW.code_text_failed_generation <= OLD.code_text_failed_generation)
       OR OLD.state <> 'CODE_GENERATED' OR NEW.state <> 'CODE_GENERATED' THEN
      RAISE EXCEPTION 'a text that could not be sent is marked once, for the code that stands, while the handshake awaits it, and is never taken back' USING ERRCODE = '23514';
    END IF;
    IF (to_jsonb(NEW) - 'code_text_failed_generation' - 'code_text_failed_at' - 'version') IS DISTINCT FROM (to_jsonb(OLD) - 'code_text_failed_generation' - 'code_text_failed_at' - 'version') THEN
      RAISE EXCEPTION 'the mark of a text that could not be sent changes nothing else of the handshake' USING ERRCODE = '23514';
    END IF;
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
-- 3. The lane's operation: it tells the one handshake of the request its leased envelope names that the text of its live code could not be sent. As `melarc.handshake_mark_delivered`
-- (0070) it answers the notification capability alone and runs as the owner. It marks only a handshake that still awaits the text (CODE_GENERATED: a code whose text was accepted, or that
-- has ended, has nothing left to fail), once for a generation, and writes the event for the system; it answers whether it marked. The generation is the one that stands when the
-- statement runs, under the handshake's lock: the lane makes the code of the generation that stands, whichever envelope it works, so the text that failed is that code's.
CREATE FUNCTION melarc.handshake_mark_code_text_not_sent() RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  request uuid := melarc.outbox_aggregate_id();
  h public.collection_handshake%ROWTYPE;
BEGIN
  IF melarc.principal_type() <> 'SYSTEM' OR melarc.task_capability() IS DISTINCT FROM 'notification' THEN
    RAISE EXCEPTION 'a text of a code that could not be sent is recorded by the notification lane, and by nobody else' USING ERRCODE = '42501';
  END IF;
  IF request IS NULL THEN
    RAISE EXCEPTION 'the failure is recorded for the request the envelope names' USING ERRCODE = '42501';
  END IF;
  SELECT * INTO h FROM public.collection_handshake AS x WHERE x.pickup_request_id = request FOR UPDATE;
  IF NOT FOUND OR h.state <> 'CODE_GENERATED' OR h.code_text_failed_generation IS NOT DISTINCT FROM h.code_generation THEN
    RETURN false;
  END IF;
  UPDATE public.collection_handshake SET code_text_failed_generation = h.code_generation, code_text_failed_at = pg_catalog.clock_timestamp() WHERE id = h.id;
  PERFORM melarc.handshake_event('pickup.handshake.code_text_not_sent', 'CollectionHandshake', h.id, h.responsible_hub_id, 'CODE_GENERATED', 'CODE_GENERATED',
    pg_catalog.jsonb_build_object('pickup_stop_id', h.pickup_stop_id::text, 'pickup_request_id', h.pickup_request_id::text),
    pg_catalog.jsonb_build_object('direction', h.direction, 'generation', h.code_generation));
  RETURN true;
END
$$;
--> statement-breakpoint
ALTER FUNCTION melarc.handshake_mark_code_text_not_sent() OWNER TO melarc_owner;
--> statement-breakpoint
REVOKE ALL ON FUNCTION melarc.handshake_mark_code_text_not_sent() FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION melarc.handshake_mark_code_text_not_sent() TO melarc_worker_cap_notification;
--> statement-breakpoint
-- 4. The ledger admits the lane's second event beside its first (the policy of 0070, with the code list widened and nothing else changed).
ALTER POLICY "audit_event_insert_notification" ON "audit_event" WITH CHECK (
  CASE melarc.principal_type()
    WHEN 'SYSTEM' THEN melarc.task_capability() = 'notification' AND current_user = 'melarc_owner' AND actor_id IS NULL
      AND event_code IN ('pickup.handshake.delivered', 'pickup.handshake.code_text_not_sent') AND object_type = 'CollectionHandshake' AND outcome = 'SUCCEEDED' AND enhanced = false
      AND vendor_organization_id IS NULL AND approval_id IS NULL AND note IS NULL AND before_after IS NULL AND device_context IS NULL AND actor_bundle IS NULL
      AND EXISTS (SELECT 1 FROM "collection_handshake" h WHERE h.id = "audit_event"."object_id" AND h.responsible_hub_id = "audit_event"."responsible_hub_id"
                    AND h.pickup_request_id = melarc.outbox_aggregate_id())
    ELSE false
  END
);
