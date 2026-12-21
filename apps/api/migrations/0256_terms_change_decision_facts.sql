-- THE CHECKER IS GIVEN THE FACTS OF THE DECISION TOGETHER (SLICE-002, Batch 14, item 06 of the close-out repairs). A change of terms that moves a day or a place is decided by a senior officer who saw the terms and the amounts
-- and, until now, was told that the original promise, the last day a new day can be agreed, the draft that holds the parcel and the recipient's agreement "are not shown", with a link away to find them. This is the smallest
-- projection that puts them beside the change, for the change's own order and nothing wider, read by the keys that read the change (no new permission):
--   * the ORIGINAL PROMISE: the first commitment of the order (sequence 1), the day every later one is counted from;
--   * the LAST DAY A NEW DAY CAN BE AGREED: the original promise plus the hub's reschedule window, or the limit fixed when the one extension was granted, whichever is later (the limit melarc.reschedule_judgement judges
--     'beyond_window' by: asked of it at the boundary by a test, so that the two cannot part); nothing where the hub's window is not set or is not a number, and nothing for a grant older than its limit;
--   * the DRAFT that holds the parcel (its code, day and state), if one does;
--   * the RECIPIENT'S AGREEMENT as the approval would find it NOW: asked of melarc.change_consent_blocker itself (0252), with the sender's consent left out so that only the recipient's part is asked, never judged again
--     here. NOT_NEEDED where the recipient's share does not rise; DECLINED where the place was declined; NOT_ASKED where it rises and no call or day is behind the change, so that the approval asks for no agreement of
--     the recipient (the rule as it stands for a change an officer asks for on their own: the payer is told after); GIVEN where an agreement the recipient spoke stands for exactly this change; SPOKEN_BY_RECEIVER where only
--     a receiver's word stands (it never raises what the recipient pays); MISSING otherwise. What was agreed (who spoke, the amount, the day) comes with it, never a number, a name or an address.
-- Only a change that waits for a decision has facts. Nothing is decided, written or sent here, and the decision judges everything again.
CREATE FUNCTION melarc.terms_change_decision_facts(p_change uuid)
RETURNS TABLE (out_original_promise date, out_last_new_day date, out_draft_code text, out_draft_day date, out_draft_state text, out_agreement text, out_agreed_by text, out_agreed_amount_minor bigint, out_agreed_day date)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  previous_type text := coalesce(pg_catalog.current_setting('melarc.principal_type', true), '');
  previous_capability text := coalesce(pg_catalog.current_setting('melarc.task_capability', true), '');
  chg public.order_terms_change%ROWTYPE;
  ord public."order"%ROWTYPE;
  original date;
  window_value jsonb;
  window_days integer;
  granted_at timestamptz;
  granted_relief boolean;
  granted_limit date;
  limit_day date;
  stop_code text;
  stop_day date;
  stop_state text;
  before_amount bigint;
  after_amount bigint;
  blocker text;
  cand_by text;
  cand_amount bigint;
  cand_day date;
  declined boolean;
  linked boolean;
  verdict text;
BEGIN
  IF melarc.principal_type() IS DISTINCT FROM 'STAFF'
     OR coalesce(pg_catalog.current_setting('melarc.authorization_key', true), '') NOT IN ('pricing.correction.create', 'pricing.correction.approve', 'hub.intake.itemize', 'pricing.reprice.request', 'pricing.reprice.approve') THEN
    RAISE EXCEPTION 'the facts of a decision are read by the officers who make and decide changes of terms' USING ERRCODE = '42501';
  END IF;
  PERFORM pg_catalog.set_config('melarc.principal_type', 'SYSTEM', true);
  PERFORM pg_catalog.set_config('melarc.task_capability', 'delivery_plan', true);
  SELECT c.* INTO chg FROM public.order_terms_change AS c WHERE c.id = p_change;
  IF NOT FOUND OR chg.state <> 'REQUESTED' THEN
    PERFORM pg_catalog.set_config('melarc.principal_type', previous_type, true);
    PERFORM pg_catalog.set_config('melarc.task_capability', previous_capability, true);
    RETURN;
  END IF;
  SELECT o.* INTO ord FROM public."order" AS o WHERE o.id = chg.order_id;
  SELECT x.committed_date INTO original FROM public.delivery_commitment AS x WHERE x.order_id = chg.order_id AND x.sequence = 1;
  -- The last day a new day can be agreed, from the same two things the judgement of a new day reads: the hub's window (a setting of the configuration) and the limit fixed when the one extension was granted.
  PERFORM pg_catalog.set_config('melarc.task_capability', 'configuration', true);
  SELECT h.value INTO window_value FROM public.hub_setting AS h
   WHERE h.hub_id = ord.responsible_hub_id AND h.setting_key = 'delivery_reschedule_window_days' AND h.scope_ref = '' AND h.effective_from <= pg_catalog.clock_timestamp()
   ORDER BY h.effective_from DESC, h.version DESC LIMIT 1;
  PERFORM pg_catalog.set_config('melarc.task_capability', 'delivery_plan', true);
  IF original IS NOT NULL AND window_value IS NOT NULL AND pg_catalog.jsonb_typeof(window_value) = 'number' AND (window_value #>> '{}') ~ '^[0-9]{1,3}$' THEN
    window_days := (window_value #>> '{}')::integer;
    IF window_days BETWEEN 1 AND 365 THEN
      limit_day := original + window_days;
      SELECT x.delivery_date_limit, x.date_relief, x.approved_at INTO granted_limit, granted_relief, granted_at FROM public.recipient_hold_extension AS x WHERE x.order_id = chg.order_id;
      IF granted_at IS NOT NULL AND coalesce(granted_relief, true) THEN
        IF granted_limit IS NULL THEN
          limit_day := NULL;
        ELSE
          limit_day := GREATEST(limit_day, granted_limit);
        END IF;
      END IF;
    END IF;
  END IF;
  SELECT r.code, r.service_date, r.state INTO stop_code, stop_day, stop_state
    FROM public.delivery_stop AS s JOIN public.delivery_run AS r ON r.id = s.delivery_run_id
   WHERE s.order_id = chg.order_id AND s.released_at IS NULL AND s.state <> 'SKIPPED' LIMIT 1;
  -- The recipient's agreement as the approval would find it now (only the recipient's part: the sender's share is left as it is, so that the sender's consent is never asked of this).
  before_amount := coalesce((ord.payer_allocation ->> 'recipient_minor')::bigint, 0);
  after_amount := coalesce((chg.proposed_terms #>> '{payer_allocation,recipient_minor}')::bigint, 0);
  IF chg.kind <> 'REPRICE' OR after_amount <= before_amount THEN
    verdict := 'NOT_NEEDED';
  ELSE
    blocker := melarc.change_consent_blocker(chg.order_id, chg.new_committed_date, chg.proposed_location, 0, 0, before_amount, after_amount, NULL);
    SELECT g.agreed_by, g.recipient_amount_minor, g.service_date INTO cand_by, cand_amount, cand_day FROM public.recipient_agreement AS g
     WHERE g.order_id = chg.order_id AND g.applied_version_id IS NULL ORDER BY g.recorded_at DESC, g.id DESC LIMIT 1;
    declined := EXISTS (SELECT 1 FROM public.location_change_request AS q
                         WHERE q.order_id = chg.order_id AND q.decision = 'DECLINED'
                           AND pg_catalog.lower(pg_catalog.regexp_replace(pg_catalog.btrim(coalesce(q.requested_location ->> 'address', '')), '\s+', ' ', 'g'))
                             = pg_catalog.lower(pg_catalog.regexp_replace(pg_catalog.btrim(coalesce(chg.proposed_location ->> 'address', '')), '\s+', ' ', 'g')));
    -- Whether a call or a day is behind the change, as the approval asks it (change_consent_blocker): where none is, the approval asks for no agreement at all.
    linked := chg.new_committed_date IS NOT NULL OR EXISTS (SELECT 1 FROM public.location_change_request AS r
                         WHERE r.order_id = chg.order_id AND r.decision IS NULL
                           AND pg_catalog.lower(pg_catalog.regexp_replace(pg_catalog.btrim(coalesce(r.requested_location ->> 'address', '')), '\s+', ' ', 'g'))
                             = pg_catalog.lower(pg_catalog.regexp_replace(pg_catalog.btrim(coalesce(chg.proposed_location ->> 'address', '')), '\s+', ' ', 'g')));
    verdict := CASE WHEN declined THEN 'DECLINED'
                    WHEN NOT linked THEN 'NOT_ASKED'
                    WHEN blocker IS NULL THEN 'GIVEN'
                    WHEN cand_by = 'DESIGNATED_RECEIVER' THEN 'SPOKEN_BY_RECEIVER'
                    ELSE 'MISSING' END;
  END IF;
  PERFORM pg_catalog.set_config('melarc.principal_type', previous_type, true);
  PERFORM pg_catalog.set_config('melarc.task_capability', previous_capability, true);
  RETURN QUERY SELECT original, limit_day, stop_code, stop_day, stop_state, verdict,
                      CASE WHEN verdict IN ('GIVEN', 'SPOKEN_BY_RECEIVER') THEN cand_by END,
                      CASE WHEN verdict IN ('GIVEN', 'SPOKEN_BY_RECEIVER') THEN cand_amount END,
                      CASE WHEN verdict IN ('GIVEN', 'SPOKEN_BY_RECEIVER') THEN cand_day END;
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
