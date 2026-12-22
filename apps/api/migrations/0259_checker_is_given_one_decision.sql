-- THE CHECKER IS GIVEN ONE DECISION: ITS EVIDENCE, ITS REASON AND ITS NEXT STEP (SLICE-002, Batch 14's repairs, part C). The facts of 0256 took the speaker, the amount and the day of "the latest agreement not yet used" of the whole order, a
-- row that need not be the one the approval uses; told a place that was once declined as DECLINED before looking whether a later agreement stands (so the checker was told "declined" about a change the approval would accept); told
-- one word, MISSING, for a recipient who refused the price and for no evidence at all; named the receiver's word with an amount nobody was recorded as quoting; labelled every limit it could not work out as the hub's window being
-- unset (a grant made before its limit was kept has a limit the judgement derives); and did not itself hold the change to the officer's hubs. Each was shown with a case before it was mended (terms-change-decision.db.test.ts).
--   * melarc.consenting_agreement(order, day, place, amount) is the ONE answer to "which recipient agreement stands for exactly this change": the blocker asks it (so the approval and the facts cannot part), and the facts read
--     the speaker, the amount and the day from that row alone.
--   * melarc.reschedule_limit(order) is the last day a new day can be agreed, worked out as the judgement of a new day works it out (the hub's window from the first promise, and the limit of the one extension, a grant made before
--     its limit was kept included), with the reason when it cannot be worked out: the hub has set no window, or what it set is not a usable number. The facts ask it, so that they say what the judgement will.
--   * The facts tell why no agreement stands, in the order of what is most true now: PRICE_REFUSED (the recipient refused or disputed the price and nothing since has settled it), DECLINED (Ops declined the place the recipient
--     asked for and nothing waits now), SPOKEN_BY_RECEIVER (a receiver the recipient named proposed this place: no amount is told unless one was recorded), MISSING (no evidence for this change). A decline never overrides
--     a later agreement that stands.
--   * They are read only for a change of the officer's hubs, by a key of the change's own kind, and carry a digest of everything they tell and of whether the parcel is held (it is no part of what they say): the service puts it
--     in the ETag of the change, so a fact that moved between the read and the approval makes the approval stale and the officer reviews again.
-- The blocker and the facts are restated from the LAST definitions (0257 and 0257).
-- THE LAST DAY A NEW DAY CAN BE AGREED, as the judgement of a new day works it out (0229): the hub's window counted from the first promise, and the limit of the one extension granted to this order; where it cannot be worked out, why.
CREATE FUNCTION melarc.reschedule_limit(p_order uuid)
RETURNS TABLE (out_limit date, out_unknown text)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  previous_type text := coalesce(pg_catalog.current_setting('melarc.principal_type', true), '');
  previous_capability text := coalesce(pg_catalog.current_setting('melarc.task_capability', true), '');
  hub uuid;
  original date;
  window_value jsonb;
  window_days integer;
  window_then integer;
  limit_date date;
  granted_limit date;
  granted_relief boolean;
  granted_at timestamptz;
  granted_days integer;
  granted_date date;
BEGIN
  PERFORM pg_catalog.set_config('melarc.principal_type', 'SYSTEM', true);
  PERFORM pg_catalog.set_config('melarc.task_capability', 'delivery_plan', true);
  SELECT o.responsible_hub_id INTO hub FROM public."order" AS o WHERE o.id = p_order;
  SELECT x.committed_date INTO original FROM public.delivery_commitment AS x WHERE x.order_id = p_order AND x.sequence = 1;
  PERFORM pg_catalog.set_config('melarc.task_capability', 'configuration', true);
  SELECT h.value INTO window_value FROM public.hub_setting AS h
   WHERE h.hub_id = hub AND h.setting_key = 'delivery_reschedule_window_days' AND h.scope_ref = '' AND h.effective_from <= pg_catalog.clock_timestamp()
   ORDER BY h.effective_from DESC, h.version DESC LIMIT 1;
  PERFORM pg_catalog.set_config('melarc.task_capability', 'delivery_plan', true);
  IF original IS NULL THEN
  PERFORM pg_catalog.set_config('melarc.principal_type', previous_type, true);
  PERFORM pg_catalog.set_config('melarc.task_capability', previous_capability, true);
    RETURN QUERY SELECT NULL::date, 'NO_PROMISE'::text;
    RETURN;
  END IF;
  IF window_value IS NULL THEN
  PERFORM pg_catalog.set_config('melarc.principal_type', previous_type, true);
  PERFORM pg_catalog.set_config('melarc.task_capability', previous_capability, true);
    RETURN QUERY SELECT NULL::date, 'WINDOW_UNSET'::text;
    RETURN;
  END IF;
  IF pg_catalog.jsonb_typeof(window_value) <> 'number' OR (window_value #>> '{}') !~ '^[0-9]{1,3}$' THEN
  PERFORM pg_catalog.set_config('melarc.principal_type', previous_type, true);
  PERFORM pg_catalog.set_config('melarc.task_capability', previous_capability, true);
    RETURN QUERY SELECT NULL::date, 'WINDOW_INVALID'::text;
    RETURN;
  END IF;
  window_days := (window_value #>> '{}')::integer;
  IF window_days < 1 OR window_days > 365 THEN
  PERFORM pg_catalog.set_config('melarc.principal_type', previous_type, true);
  PERFORM pg_catalog.set_config('melarc.task_capability', previous_capability, true);
    RETURN QUERY SELECT NULL::date, 'WINDOW_INVALID'::text;
    RETURN;
  END IF;
  limit_date := original + window_days;
  -- THE ONE EXTENSION: the parcel it was granted to, and no other, may be moved up to the limit fixed at its approval; a grant made before its limit was kept (no limit, no word on the relief) has the limit derived from the window
  -- in force when it was approved, exactly as the judgement does.
  SELECT x.delivery_date_limit, x.date_relief, x.approved_at, x.expires_on - x.original_deadline INTO granted_date, granted_relief, granted_at, granted_days
    FROM public.recipient_hold_extension AS x WHERE x.order_id = p_order;
  IF granted_at IS NOT NULL AND coalesce(granted_relief, true) THEN
    granted_limit := granted_date;
    IF granted_limit IS NULL AND granted_relief IS NULL THEN
      PERFORM pg_catalog.set_config('melarc.task_capability', 'configuration', true);
      SELECT CASE WHEN pg_catalog.jsonb_typeof(h.value) = 'number' AND (h.value #>> '{}') ~ '^[0-9]{1,3}$' THEN (h.value #>> '{}')::integer END INTO window_then
        FROM public.hub_setting AS h
       WHERE h.hub_id = hub AND h.setting_key = 'delivery_reschedule_window_days' AND h.scope_ref = '' AND h.effective_from <= granted_at
       ORDER BY h.effective_from DESC, h.version DESC LIMIT 1;
      granted_limit := original + window_then + granted_days;
    END IF;
    limit_date := GREATEST(limit_date, granted_limit);
  END IF;
  PERFORM pg_catalog.set_config('melarc.principal_type', previous_type, true);
  PERFORM pg_catalog.set_config('melarc.task_capability', previous_capability, true);
  RETURN QUERY SELECT limit_date, NULL::text;
END
$$;
--> statement-breakpoint
ALTER FUNCTION melarc.reschedule_limit(uuid) OWNER TO melarc_owner;
--> statement-breakpoint
REVOKE ALL ON FUNCTION melarc.reschedule_limit(uuid) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION melarc.reschedule_limit(uuid) TO melarc_owner;
--> statement-breakpoint
-- WHICH AGREEMENT OF THE RECIPIENT STANDS FOR EXACTLY THIS CHANGE: the latest agreement the recipient spoke, for this amount, for the day the change leaves the order on (the day it moves to, or the day in force), for this place told
-- apart by melarc.place_key (or the place in force), made about the facts now in force, not declined with its request and not used by an applied version already. The one answer the blocker and the facts share.
CREATE FUNCTION melarc.consenting_agreement(p_order uuid, p_day date, p_location jsonb, p_recipient_after bigint) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  previous_type text := coalesce(pg_catalog.current_setting('melarc.principal_type', true), '');
  previous_capability text := coalesce(pg_catalog.current_setting('melarc.task_capability', true), '');
  asked_place text := melarc.place_key(p_location ->> 'address');
  in_force public.recipient_contact_version%ROWTYPE;
  found uuid;
BEGIN
  PERFORM pg_catalog.set_config('melarc.principal_type', 'SYSTEM', true);
  PERFORM pg_catalog.set_config('melarc.task_capability', 'delivery_plan', true);
  SELECT v.* INTO in_force FROM public.recipient_contact_version AS v WHERE v.order_id = p_order ORDER BY v.generation DESC LIMIT 1;
  SELECT g.id INTO found
    FROM public.recipient_agreement AS g
   WHERE g.order_id = p_order
     AND g.agreed_by = 'RECIPIENT'
     AND g.recipient_amount_minor = p_recipient_after
     AND g.service_date = coalesce(p_day, in_force.committed_date)
     AND melarc.place_key(g.destination ->> 'address') = CASE WHEN asked_place <> '' THEN asked_place ELSE melarc.place_key(in_force.destination ->> 'address') END
     AND g.applied_version_id IS NULL
     AND g.base_version_id IS NOT DISTINCT FROM in_force.id
     AND NOT EXISTS (SELECT 1 FROM public.recipient_contact_attempt AS x JOIN public.location_change_request AS q ON q.id = x.location_change_request_id
                      WHERE x.id = g.attempt_id AND q.decision = 'DECLINED')
   ORDER BY g.recorded_at DESC, g.id DESC LIMIT 1;
  PERFORM pg_catalog.set_config('melarc.principal_type', previous_type, true);
  PERFORM pg_catalog.set_config('melarc.task_capability', previous_capability, true);
  RETURN found;
END
$$;
--> statement-breakpoint
ALTER FUNCTION melarc.consenting_agreement(uuid, date, jsonb, bigint) OWNER TO melarc_owner;
--> statement-breakpoint
REVOKE ALL ON FUNCTION melarc.consenting_agreement(uuid, date, jsonb, bigint) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION melarc.consenting_agreement(uuid, date, jsonb, bigint) TO melarc_owner;
--> statement-breakpoint
-- WHETHER A CALL IS BEHIND A CHANGE, the one answer the blocker and the facts share: the change was asked while a request for a place waited for Ops (p_governed, written once by the guard and kept whatever Ops answered), it moves
-- the day, a request for a place waits now, or the place it goes to is a place the recipient asked for on a call and Ops declined (asked again afterwards it is not an officer's own correction: the recipient asked for it, and a decline
-- leaves no agreement in force). Only a change none of these governs is an officer's own correction, which the rules of S1.39g leave as they were.
CREATE FUNCTION melarc.behind_a_call(p_order uuid, p_day date, p_location jsonb, p_governed boolean) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  previous_type text := coalesce(pg_catalog.current_setting('melarc.principal_type', true), '');
  previous_capability text := coalesce(pg_catalog.current_setting('melarc.task_capability', true), '');
  asked_place text := melarc.place_key(p_location ->> 'address');
  behind boolean;
BEGIN
  PERFORM pg_catalog.set_config('melarc.principal_type', 'SYSTEM', true);
  PERFORM pg_catalog.set_config('melarc.task_capability', 'delivery_plan', true);
  behind := coalesce(p_governed, false) OR p_day IS NOT NULL
            OR EXISTS (SELECT 1 FROM public.location_change_request AS r WHERE r.order_id = p_order AND r.decision IS NULL)
            OR (asked_place <> '' AND EXISTS (SELECT 1 FROM public.location_change_request AS q WHERE q.order_id = p_order AND q.decision = 'DECLINED' AND melarc.place_key(q.requested_location ->> 'address') = asked_place));
  PERFORM pg_catalog.set_config('melarc.principal_type', previous_type, true);
  PERFORM pg_catalog.set_config('melarc.task_capability', previous_capability, true);
  RETURN behind;
END
$$;
--> statement-breakpoint
ALTER FUNCTION melarc.behind_a_call(uuid, date, jsonb, boolean) OWNER TO melarc_owner;
--> statement-breakpoint
REVOKE ALL ON FUNCTION melarc.behind_a_call(uuid, date, jsonb, boolean) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION melarc.behind_a_call(uuid, date, jsonb, boolean) TO melarc_owner;
--> statement-breakpoint
-- THE BLOCKER, restated from 0257 on the one answer of which agreement stands and the one answer of whether a call is behind the change.
CREATE OR REPLACE FUNCTION melarc.change_consent_blocker(p_order uuid, p_day date, p_location jsonb, p_sender_before bigint, p_sender_after bigint, p_recipient_before bigint, p_recipient_after bigint, p_consent jsonb, p_governed boolean DEFAULT false)
RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  linked boolean;
  agreed boolean;
BEGIN
  -- WHAT A CALL GOVERNS: melarc.behind_a_call.
  linked := melarc.behind_a_call(p_order, p_day, p_location, p_governed);
  -- THE RECIPIENT'S OWN AGREEMENT to this change: the one answer melarc.consenting_agreement gives.
  agreed := melarc.consenting_agreement(p_order, p_day, p_location, p_recipient_after) IS NOT NULL;
  IF NOT linked THEN
    RETURN NULL;
  END IF;
  IF coalesce(p_sender_after, 0) > coalesce(p_sender_before, 0)
     AND (p_consent IS NULL OR pg_catalog.jsonb_typeof(p_consent) <> 'object' OR coalesce(pg_catalog.btrim(p_consent ->> 'given_by'), '') = ''
          OR coalesce(p_consent ->> 'channel', '') NOT IN ('PORTAL', 'PHONE', 'WHATSAPP', 'SMS')) THEN
    RETURN 'vendor_consent_required';
  END IF;
  IF coalesce(p_recipient_after, 0) > coalesce(p_recipient_before, 0) AND NOT agreed THEN
    RETURN 'recipient_agreement_required';
  END IF;
  RETURN NULL;
END
$$;
--> statement-breakpoint
ALTER FUNCTION melarc.change_consent_blocker(uuid, date, jsonb, bigint, bigint, bigint, bigint, jsonb, boolean) OWNER TO melarc_owner;
--> statement-breakpoint
REVOKE ALL ON FUNCTION melarc.change_consent_blocker(uuid, date, jsonb, bigint, bigint, bigint, bigint, jsonb, boolean) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION melarc.change_consent_blocker(uuid, date, jsonb, bigint, bigint, bigint, bigint, jsonb, boolean) TO melarc_owner;
--> statement-breakpoint
-- THE FACTS OF A DECISION, rebuilt: one evidence, one reason, one digest; only for a change of the officer's hubs by a key of its own kind.
DROP FUNCTION melarc.terms_change_decision_facts(uuid);
--> statement-breakpoint
CREATE FUNCTION melarc.terms_change_decision_facts(p_change uuid)
RETURNS TABLE (out_original_promise date, out_last_new_day date, out_last_new_day_unknown text, out_draft_code text, out_draft_day date, out_draft_state text, out_agreement text, out_agreed_by text, out_agreed_amount_minor bigint, out_agreed_day date, out_digest text)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  previous_type text := coalesce(pg_catalog.current_setting('melarc.principal_type', true), '');
  previous_capability text := coalesce(pg_catalog.current_setting('melarc.task_capability', true), '');
  act_key text := coalesce(pg_catalog.current_setting('melarc.authorization_key', true), '');
  chg public.order_terms_change%ROWTYPE;
  ord public."order"%ROWTYPE;
  now_version public.recipient_contact_version%ROWTYPE;
  original date;
  limit_day date;
  limit_unknown text;
  stop_code text;
  stop_day date;
  stop_state text;
  before_amount bigint;
  after_amount bigint;
  asked_place text;
  asked_day date;
  linked boolean;
  qualifying uuid;
  verdict text;
  by_whom text;
  told_amount bigint;
  told_day date;
  refused boolean := false;
  disputed boolean := false;
  vendor_held boolean;
  parcel_held boolean;
  dispute_held boolean;
  held_through date;
  held boolean := false;
BEGIN
  IF melarc.principal_type() IS DISTINCT FROM 'STAFF'
     OR act_key NOT IN ('pricing.correction.create', 'pricing.correction.approve', 'hub.intake.itemize', 'pricing.reprice.request', 'pricing.reprice.approve') THEN
    RAISE EXCEPTION 'the facts of a decision are read by the officers who make and decide changes of terms' USING ERRCODE = '42501';
  END IF;
  PERFORM pg_catalog.set_config('melarc.principal_type', 'SYSTEM', true);
  PERFORM pg_catalog.set_config('melarc.task_capability', 'delivery_plan', true);
  SELECT c.* INTO chg FROM public.order_terms_change AS c WHERE c.id = p_change;
  -- Only a change that waits for a decision has facts, only for the officer's hubs (the key this read runs under reaches the change's hub), and only by a key of the change's own kind or the key of the detail read.
  IF NOT FOUND OR chg.state <> 'REQUESTED'
     OR act_key <> ALL (CASE chg.kind WHEN 'REPRICE' THEN ARRAY['pricing.correction.create', 'pricing.reprice.request', 'pricing.reprice.approve']
                                      ELSE ARRAY['pricing.correction.create', 'hub.intake.itemize', 'pricing.correction.approve'] END) THEN
    -- (act_key <> ALL: no key of the kind is the key held)
  PERFORM pg_catalog.set_config('melarc.principal_type', previous_type, true);
  PERFORM pg_catalog.set_config('melarc.task_capability', previous_capability, true);
    RETURN;
  END IF;
  IF NOT (melarc.hub_scope_mode() = 'ALL' OR chg.responsible_hub_id = ANY (melarc.authorized_hub_ids())) THEN
  PERFORM pg_catalog.set_config('melarc.principal_type', previous_type, true);
  PERFORM pg_catalog.set_config('melarc.task_capability', previous_capability, true);
    RETURN;
  END IF;
  SELECT o.* INTO ord FROM public."order" AS o WHERE o.id = chg.order_id;
  SELECT x.committed_date INTO original FROM public.delivery_commitment AS x WHERE x.order_id = chg.order_id AND x.sequence = 1;
  SELECT l.out_limit, l.out_unknown INTO limit_day, limit_unknown FROM melarc.reschedule_limit(chg.order_id) AS l;
  SELECT r.code, r.service_date, r.state INTO stop_code, stop_day, stop_state
    FROM public.delivery_stop AS s JOIN public.delivery_run AS r ON r.id = s.delivery_run_id
   WHERE s.order_id = chg.order_id AND s.released_at IS NULL AND s.state <> 'SKIPPED' LIMIT 1;
  SELECT r.vendor_held, r.parcel_held, r.dispute_held, r.held_through INTO vendor_held, parcel_held, dispute_held, held_through
    FROM melarc.delivery_order_rows(ARRAY[chg.order_id]) AS r;
  held := coalesce(melarc.order_planning_held(coalesce(vendor_held, false), coalesce(parcel_held, false), coalesce(dispute_held, false), held_through, melarc.accra_today()), false);
  -- The recipient's agreement as the approval would find it now (only the recipient's part: the sender's consent is never asked of this).
  before_amount := coalesce((ord.payer_allocation ->> 'recipient_minor')::bigint, 0);
  after_amount := coalesce((chg.proposed_terms #>> '{payer_allocation,recipient_minor}')::bigint, 0);
  IF chg.kind <> 'REPRICE' OR after_amount <= before_amount THEN
    verdict := 'NOT_NEEDED';
  ELSE
    -- Whether a call or a day is behind the change, as the approval asks it (change_consent_blocker): where none is, the approval asks for no agreement at all (the rule for an officer's own correction is the owner's to decide).
    linked := melarc.behind_a_call(chg.order_id, chg.new_committed_date, chg.proposed_location, chg.governing_request_id IS NOT NULL);
    qualifying := melarc.consenting_agreement(chg.order_id, chg.new_committed_date, chg.proposed_location, after_amount);
    SELECT v.* INTO now_version FROM public.recipient_contact_version AS v WHERE v.order_id = chg.order_id ORDER BY v.generation DESC LIMIT 1;
    asked_place := melarc.place_key(chg.proposed_location ->> 'address');
    asked_day := coalesce(chg.new_committed_date, now_version.committed_date);
    IF NOT linked THEN
      verdict := 'NOT_ASKED';
    ELSIF qualifying IS NOT NULL THEN
      verdict := 'GIVEN';
      SELECT g.agreed_by, g.recipient_amount_minor, g.service_date INTO by_whom, told_amount, told_day FROM public.recipient_agreement AS g WHERE g.id = qualifying;
    ELSE
      SELECT e.refused INTO refused FROM melarc.hold_episode(chg.order_id) AS e;
      disputed := EXISTS (SELECT 1 FROM public.recipient_contact_attempt AS a
                           WHERE a.order_id = chg.order_id AND NOT a.superseded AND a.reason_snapshot ->> 'reason_code' = 'FEE_DISPUTED'
                             AND NOT EXISTS (SELECT 1 FROM public.recipient_dispute_resolution AS x WHERE x.attempt_id = a.id));
      IF coalesce(refused, false) OR disputed THEN
        verdict := 'PRICE_REFUSED';
      ELSIF NOT EXISTS (SELECT 1 FROM public.location_change_request AS r WHERE r.order_id = chg.order_id AND r.decision IS NULL)
            AND EXISTS (SELECT 1 FROM public.location_change_request AS q
                         WHERE q.order_id = chg.order_id AND q.decision = 'DECLINED' AND (q.id = chg.governing_request_id OR melarc.place_key(q.requested_location ->> 'address') = asked_place)) THEN
        verdict := 'DECLINED';
      ELSE
        -- A receiver the recipient named proposed this place for this day: what was recorded of it (never an amount that was not).
        SELECT g.agreed_by, g.recipient_amount_minor, g.service_date INTO by_whom, told_amount, told_day
          FROM public.recipient_agreement AS g
         WHERE g.order_id = chg.order_id AND g.agreed_by = 'DESIGNATED_RECEIVER' AND g.applied_version_id IS NULL AND g.base_version_id IS NOT DISTINCT FROM now_version.id
           AND g.service_date = asked_day
           AND melarc.place_key(g.destination ->> 'address') = CASE WHEN asked_place <> '' THEN asked_place ELSE melarc.place_key(now_version.destination ->> 'address') END
           AND NOT EXISTS (SELECT 1 FROM public.recipient_contact_attempt AS x JOIN public.location_change_request AS q ON q.id = x.location_change_request_id WHERE x.id = g.attempt_id AND q.decision = 'DECLINED')
         ORDER BY g.recorded_at DESC, g.id DESC LIMIT 1;
        verdict := CASE WHEN by_whom IS NOT NULL THEN 'SPOKEN_BY_RECEIVER' ELSE 'MISSING' END;
      END IF;
    END IF;
  END IF;
  PERFORM pg_catalog.set_config('melarc.principal_type', previous_type, true);
  PERFORM pg_catalog.set_config('melarc.task_capability', previous_capability, true);
  RETURN QUERY SELECT original, limit_day, limit_unknown, stop_code, stop_day, stop_state, verdict,
                      CASE WHEN verdict IN ('GIVEN', 'SPOKEN_BY_RECEIVER') THEN by_whom END,
                      CASE WHEN verdict IN ('GIVEN', 'SPOKEN_BY_RECEIVER') THEN told_amount END,
                      CASE WHEN verdict IN ('GIVEN', 'SPOKEN_BY_RECEIVER') THEN told_day END,
                      pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(pg_catalog.jsonb_build_object(
                        'original', original, 'limit', limit_day, 'unknown', limit_unknown, 'draft', pg_catalog.jsonb_build_array(stop_code, stop_day, stop_state),
                        'agreement', verdict, 'by', CASE WHEN verdict IN ('GIVEN', 'SPOKEN_BY_RECEIVER') THEN by_whom END,
                        'amount', CASE WHEN verdict IN ('GIVEN', 'SPOKEN_BY_RECEIVER') THEN told_amount END, 'day', CASE WHEN verdict IN ('GIVEN', 'SPOKEN_BY_RECEIVER') THEN told_day END,
                        'held', held)::text, 'UTF8')), 'hex');
END
$$;
--> statement-breakpoint
ALTER FUNCTION melarc.terms_change_decision_facts(uuid) OWNER TO melarc_owner;
--> statement-breakpoint
REVOKE ALL ON FUNCTION melarc.terms_change_decision_facts(uuid) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION melarc.terms_change_decision_facts(uuid) TO melarc_owner;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION melarc.terms_change_decision_facts(uuid) TO melarc_api_runtime;
--> statement-breakpoint
