-- THE SETTLEMENT OF AN APPROVED CHANGE TELLS A PLACE THE SAME WAY THE APPROVAL DOES (SLICE-002, Batch 14's repairs, part B). The checker's approval of a dearer change already took the place typed with other capitals or
-- other spaces as the place the recipient agreed to (0252, and melarc.place_key of 0257), and applied the price. The settlement that follows it (melarc.settle_agreed_change, through melarc.reconcile_recipient_confirmation)
-- compared the two texts exactly: it closed the request the recipient made as DECLINED ("another place was applied instead"), found no agreement, and sent the parcel back to be called, so the recipient who had agreed to this place,
-- this day and this amount on the one call was asked again (reproduced through the routes first: consent-same-conversation.db.test.ts, seven cases red). A landmark added to the agreed address was told the same way.
--   * melarc.same_place(asked, applied) is the one comparison of a place that was asked for or agreed to and the place that was applied: the addresses are the same by melarc.place_key (capitals and spaces are no different place;
--     other words, other punctuation or another street are), and the landmark is a clarification when the asked side gave none or the two are the same by the same key; another landmark than the one given is another place.
--     What each person typed is kept as typed (the request, the agreement and the change are not rewritten): only the comparison is deterministic. No approximate match, ever.
--   * settle_agreed_change asks it where it closed the request and where it found the agreement, and tells "the place moved" with the key, so that a place typed another way is not a counterproposal. Everything else of it is as
--     0230 left it (an agreement of an earlier day, another number, a later call, a refusal said since and a declined request each keep it from standing, and a day that moves needs that day's own confirmation).
-- Restated from the LAST definition (0230).
CREATE FUNCTION melarc.same_place(p_asked jsonb, p_applied jsonb) RETURNS boolean
LANGUAGE sql IMMUTABLE SET search_path = pg_catalog, pg_temp AS $$
  SELECT melarc.place_key(p_asked ->> 'address') <> ''
     AND melarc.place_key(p_asked ->> 'address') = melarc.place_key(p_applied ->> 'address')
     AND (melarc.place_key(p_asked ->> 'landmark') = '' OR melarc.place_key(p_asked ->> 'landmark') = melarc.place_key(p_applied ->> 'landmark'))
$$;
--> statement-breakpoint
ALTER FUNCTION melarc.same_place(jsonb, jsonb) OWNER TO melarc_owner;
--> statement-breakpoint
REVOKE ALL ON FUNCTION melarc.same_place(jsonb, jsonb) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION melarc.same_place(jsonb, jsonb) TO melarc_owner;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION melarc.settle_agreed_change(p_order uuid, p_previous uuid, p_next uuid, p_state text) RETURNS text
LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  next_version public.recipient_contact_version%ROWTYPE;
  agreement uuid;
  answered boolean := false;
  asked_day date;
BEGIN
  SELECT v.* INTO next_version FROM public.recipient_contact_version AS v WHERE v.id = p_next;
  UPDATE public.location_change_request
     SET decision = 'APPLIED_BY_CHANGE', decided_at = pg_catalog.transaction_timestamp(), decided_by_type = 'STAFF', decided_by = melarc.current_principal_id(), resolved_version_id = p_next
   WHERE order_id = p_order AND decision IS NULL
     AND melarc.same_place(requested_location, next_version.destination);
  answered := FOUND;
  -- Another place applied while a request waits is a counterproposal: the request is closed as declined, and the parcel is called about the place now in force.
  IF melarc.place_key(next_version.destination ->> 'address') IS DISTINCT FROM (SELECT melarc.place_key(v.destination ->> 'address') FROM public.recipient_contact_version AS v WHERE v.id = p_previous) THEN
    UPDATE public.location_change_request
       SET decision = 'DECLINED', decided_at = pg_catalog.transaction_timestamp(), decided_by_type = 'STAFF', decided_by = melarc.current_principal_id(), decision_note = 'Another place was applied instead', resolved_version_id = p_next
     WHERE order_id = p_order AND decision IS NULL;
    answered := answered OR FOUND;
  END IF;
  SELECT g.id INTO agreement
    FROM public.recipient_agreement AS g
    JOIN public."order" AS o ON o.id = g.order_id
   WHERE g.order_id = p_order AND g.applied_version_id IS NULL AND g.base_version_id = p_previous
     -- A day that moves always needs that day's own confirmation: nothing agreed before honours it.
     AND next_version.committed_date IS NOT DISTINCT FROM (SELECT v.committed_date FROM public.recipient_contact_version AS v WHERE v.id = p_previous)
     AND g.service_date IS NOT DISTINCT FROM next_version.committed_date
     AND melarc.same_place(g.destination, next_version.destination)
     -- What the recipient was told or, where the call spoke of no money, the amount then in force: silence never agrees to a higher charge.
     AND coalesce(g.recipient_amount_minor, g.amount_in_force_minor) = coalesce((o.payer_allocation ->> 'recipient_minor')::bigint, 0)
     -- The same official number, no later call that reached the recipient, and the place it asked for was not declined.
     AND next_version.official_phone IS NOT DISTINCT FROM (SELECT v.official_phone FROM public.recipient_contact_version AS v WHERE v.id = p_previous)
     AND NOT EXISTS (SELECT 1 FROM public.recipient_contact_attempt AS z
                      WHERE z.order_id = p_order AND z.id <> g.attempt_id AND NOT z.superseded AND z.outcome = 'SUCCESSFUL'
                        AND z.performed_at > (SELECT x.performed_at FROM public.recipient_contact_attempt AS x WHERE x.id = g.attempt_id))
     -- A refusal said since ends it: a refused parcel comes back by the two words, never by an earlier agreement.
     AND NOT EXISTS (SELECT 1 FROM public.recipient_contact_attempt AS n
                      WHERE n.order_id = p_order AND NOT n.superseded AND n.reason_snapshot ->> 'reason_code' = 'RECIPIENT_DECLINED'
                        AND n.performed_at > (SELECT x.performed_at FROM public.recipient_contact_attempt AS x WHERE x.id = g.attempt_id))
     AND NOT EXISTS (SELECT 1 FROM public.recipient_contact_attempt AS x
                       JOIN public.location_change_request AS q ON q.id = x.location_change_request_id
                      WHERE x.id = g.attempt_id AND q.decision = 'DECLINED')
     AND (g.receiver_contact_id IS NULL OR EXISTS (SELECT 1 FROM public.order_contact AS c WHERE c.id = g.receiver_contact_id AND c.state = 'ACTIVE'))
     AND (g.recorded_at AT TIME ZONE 'Africa/Accra')::date = melarc.accra_today()
   ORDER BY g.recorded_at DESC LIMIT 1;
  IF agreement IS NOT NULL THEN
    UPDATE public.recipient_agreement SET applied_version_id = p_next, applied_at = pg_catalog.transaction_timestamp() WHERE id = agreement;
    RETURN 'CONFIRMED';
  END IF;
  IF p_state = 'DETAILS_CORRECTION_REQUIRED' AND NOT answered THEN
    SELECT a.requested_date INTO asked_day FROM public.recipient_contact_attempt AS a
     WHERE a.order_id = p_order AND a.pre_dispatch_outcome = 'reschedule' AND NOT a.superseded ORDER BY a.performed_at DESC, a.id DESC LIMIT 1;
    answered := asked_day IS NOT NULL AND asked_day = next_version.committed_date;
  END IF;
  IF p_state = 'DETAILS_CORRECTION_REQUIRED' AND answered THEN
    RETURN 'AWAITING';
  END IF;
  RETURN NULL;
END
$$;
