-- WHAT WAS RECORDED BEFORE A REFUSAL WAS LIFTED CARRIES NOTHING (SLICE-002, Batch 9, F3 of the Batch 8 review). 0231 sends a parcel whose refusal both words lift back to be called, and 0238 left a confirmation
-- recorded before the lifting out of the flags that say it is confirmed; but the carry's own evidence read the whole day's calls: the office's confirmation of a row written before 0230 (a refusal, then a
-- confirmation over it) stayed the first confirmation that the rider's one fresh miss was "after", so the parcel was offered REACHED_BY_OPS and a carry was recorded on that old confirmation, and the load
-- stored the rider's confirmation of before the lifting beside the one after it. The misses, the first confirmation of the office, a third party's answer, the time of the last confirmation and the attempts
-- a carry is recorded on are now those of the calls since the latest lifting, and so are the rider's confirmations the load keeps; the old calls stay as history. Holds stay facts about the contact (every
-- call, cleared by a confirmation that counts; a refusal both words answered holds nothing more). Both functions are restated from their last definition (0238, 0231) by a script that asserts each anchor.
CREATE OR REPLACE FUNCTION melarc.carry_facts_rows(p_orders uuid[], p_date date, p_attempts integer, p_gap_minutes integer)
RETURNS TABLE (
  order_id uuid,
  paths text[],
  qualifying_attempt_ids uuid[],
  holds text[],
  rider_confirmed boolean,
  ops_confirmed boolean
)
LANGUAGE sql STABLE SET search_path = pg_catalog, pg_temp AS $$
  WITH current_version AS (
    SELECT DISTINCT ON (v.order_id) v.order_id, v.id
      FROM public.recipient_contact_version AS v
     WHERE v.order_id = ANY (p_orders)
     ORDER BY v.order_id, v.generation DESC
  ),
  call AS (
    SELECT a.id, a.order_id, a.performed_at, a.performed_by_actor_type AS actor, a.pre_dispatch_outcome AS outcome,
           a.reason_snapshot ->> 'reason_code' AS reason,
           (a.performed_at AT TIME ZONE 'Africa/Accra')::date = p_date AS on_day
      FROM public.recipient_contact_attempt AS a
      JOIN current_version AS c ON c.order_id = a.order_id AND c.id = a.contact_version_id
     WHERE a.order_id = ANY (p_orders) AND a.checkpoint = 'PRE_DISPATCH' AND NOT a.superseded
    -- An agreement applied to the version in force counts as a confirmation by the one who made the call, on the day the call was made (Batch 5: no second call).
    UNION ALL
    SELECT a.id, a.order_id, a.performed_at, a.performed_by_actor_type, 'confirmed', NULL, (a.performed_at AT TIME ZONE 'Africa/Accra')::date = p_date
      FROM public.recipient_agreement AS g
      JOIN current_version AS c ON c.order_id = g.order_id AND c.id = g.applied_version_id
      JOIN public.recipient_contact_attempt AS a ON a.id = g.attempt_id
     WHERE g.order_id = ANY (p_orders) AND g.applied_version_id <> g.base_version_id AND NOT a.superseded
  ),
  -- WHAT WAS RECORDED BEFORE A REFUSAL WAS LIFTED IS HISTORY (the reinstatement's rule, 0231; SLICE-002, Batch 9, F3 of the Batch 8 review): the parcel is called again, so the misses, the office's first
  -- confirmation, a third party's answer, the time of the last confirmation and the attempts a carry is recorded on are those of the calls since the latest lifting (all of them where none was lifted).
  -- Holds are facts about the contact and stay as they were read: they come from every call, cleared only by a confirmation that counts; the hold of a refusal that both words answered is ended by its answer.
  lifted AS (
    SELECT r.order_id, pg_catalog.max(r.reinstated_at) AS at FROM public.recipient_refusal_reinstatement AS r WHERE r.order_id = ANY (p_orders) AND r.reinstated_at IS NOT NULL GROUP BY r.order_id
  ),
  active AS (
    SELECT c.* FROM call AS c LEFT JOIN lifted ON lifted.order_id = c.order_id WHERE c.performed_at > coalesce(lifted.at, '-infinity'::timestamptz)
  ),
  misses AS (
    SELECT active.* FROM active
     WHERE active.on_day AND active.outcome = 'unreachable' AND active.reason IN ('NO_ANSWER', 'NOT_REACHABLE', 'WENT_TO_VOICEMAIL')
  ),
  seen AS (
    SELECT active.order_id,
           pg_catalog.max(active.performed_at) FILTER (WHERE active.outcome = 'confirmed') AS confirmed_at,
           pg_catalog.bool_or(active.outcome <> 'unreachable') AS reached,
           pg_catalog.bool_or(active.actor = 'RIDER' AND active.outcome = 'confirmed' AND active.on_day) AS rider_confirmed,
           pg_catalog.bool_or(active.actor = 'OPS' AND active.outcome = 'confirmed') AS ops_confirmed,
           pg_catalog.min(active.performed_at) FILTER (WHERE active.actor = 'OPS' AND active.outcome = 'confirmed') AS first_ops_at,
           pg_catalog.array_agg(active.id ORDER BY active.performed_at, active.id) FILTER (WHERE active.actor = 'RIDER' AND active.on_day AND active.reason = 'THIRD_PARTY_ANSWERED') AS third_party
      FROM active
     GROUP BY active.order_id
  ),
  missed AS (
    SELECT m.order_id,
           pg_catalog.array_agg(m.id ORDER BY m.performed_at, m.id) AS ids,
           pg_catalog.max(m.performed_at) - pg_catalog.min(m.performed_at) AS spread,
           pg_catalog.array_agg(m.id ORDER BY m.performed_at, m.id) FILTER (WHERE m.actor = 'RIDER') AS rider_ids
      FROM misses AS m
     GROUP BY m.order_id
  ),
  after_ops AS (
    SELECT s.order_id,
           pg_catalog.array_agg(m.id ORDER BY m.performed_at, m.id) AS rider_ids,
           pg_catalog.max(m.performed_at) AS last_at
      FROM seen AS s
      JOIN misses AS m ON m.order_id = s.order_id AND m.actor = 'RIDER' AND m.performed_at > s.first_ops_at
     GROUP BY s.order_id
  ),
  ops_before AS (
    SELECT a.order_id, pg_catalog.array_agg(c.id ORDER BY c.performed_at, c.id) AS ids
      FROM after_ops AS a
      JOIN active AS c ON c.order_id = a.order_id AND c.actor = 'OPS' AND c.outcome = 'confirmed' AND c.performed_at < a.last_at
     GROUP BY a.order_id
  ),
  held AS (
    SELECT call.order_id, pg_catalog.array_agg(DISTINCT coalesce(call.reason, pg_catalog.upper(call.outcome))) AS holds
      FROM call
      LEFT JOIN seen ON seen.order_id = call.order_id
     WHERE (seen.confirmed_at IS NULL OR call.performed_at > seen.confirmed_at)
       AND (call.outcome IN ('reschedule', 'address_correction')
            OR call.reason = 'NUMBER_INCORRECT'
            OR (call.reason = 'RECIPIENT_DECLINED' AND NOT EXISTS (SELECT 1 FROM public.recipient_refusal_reinstatement AS x WHERE x.attempt_id = call.id AND x.reinstated_at IS NOT NULL))
            OR (call.reason = 'PHONE_SWITCHED_OFF' AND call.on_day))
     GROUP BY call.order_id
  ),
  judged AS (
    SELECT o.id AS order_id,
           coalesce(seen.rider_confirmed, false) AS rider_confirmed,
           coalesce(seen.ops_confirmed, false) AS ops_confirmed,
           ARRAY(SELECT DISTINCT h.h FROM pg_catalog.unnest(coalesce(held.holds, ARRAY[]::text[]) || coalesce(disputes.reasons, ARRAY[]::text[])) AS h(h) ORDER BY h.h) AS holds,
           coalesce(seen.reached, false) = false
             AND p_attempts IS NOT NULL AND p_gap_minutes IS NOT NULL
             AND pg_catalog.cardinality(coalesce(missed.ids, ARRAY[]::uuid[])) >= p_attempts
             AND missed.spread >= pg_catalog.make_interval(mins => p_gap_minutes)
             AND pg_catalog.cardinality(coalesce(missed.rider_ids, ARRAY[]::uuid[])) >= 1 AS nobody_reached,
           pg_catalog.cardinality(coalesce(after_ops.rider_ids, ARRAY[]::uuid[])) >= 1 AS reached_by_ops,
           pg_catalog.cardinality(coalesce(seen.third_party, ARRAY[]::uuid[])) >= 1 AS answered_by_another,
           missed.ids AS missed_ids, after_ops.rider_ids AS after_rider_ids, ops_before.ids AS ops_ids, seen.third_party
      FROM pg_catalog.unnest(p_orders) AS o(id)
      LEFT JOIN seen ON seen.order_id = o.id
      LEFT JOIN missed ON missed.order_id = o.id
      LEFT JOIN after_ops ON after_ops.order_id = o.id
      LEFT JOIN ops_before ON ops_before.order_id = o.id
      LEFT JOIN held ON held.order_id = o.id
      LEFT JOIN melarc.open_disputes(p_orders) AS disputes ON disputes.order_id = o.id
  )
  SELECT j.order_id,
         CASE WHEN j.rider_confirmed OR pg_catalog.cardinality(j.holds) > 0 THEN ARRAY[]::text[]
              ELSE pg_catalog.array_remove(ARRAY[CASE WHEN j.nobody_reached THEN 'NOBODY_REACHED' END,
                                                 CASE WHEN j.reached_by_ops THEN 'REACHED_BY_OPS' END,
                                                 CASE WHEN j.answered_by_another THEN 'THIRD_PARTY_ANSWERED' END], NULL) END,
         CASE WHEN j.rider_confirmed OR pg_catalog.cardinality(j.holds) > 0 THEN ARRAY[]::uuid[]
              ELSE ARRAY(SELECT DISTINCT x.id FROM pg_catalog.unnest(
                     coalesce(CASE WHEN j.nobody_reached THEN j.missed_ids END, ARRAY[]::uuid[])
                     || coalesce(CASE WHEN j.reached_by_ops THEN j.after_rider_ids || j.ops_ids END, ARRAY[]::uuid[])
                     || coalesce(CASE WHEN j.answered_by_another THEN j.third_party END, ARRAY[]::uuid[])) AS x(id) ORDER BY x.id) END,
         j.holds,
         j.rider_confirmed,
         j.ops_confirmed
    FROM judged AS j
$$;
--> statement-breakpoint
CREATE OR REPLACE FUNCTION melarc.load_parcel_facts(p_run uuid, p_date date)
RETURNS TABLE (
  stop_id uuid, order_id uuid, place integer, lane text, commercial_state text, fulfilment_state text, committed_date date,
  confirmation_state text, contact_version_id uuid, recipient_minor bigint, payer_allocation jsonb, vendor_held boolean, parcel_held boolean,
  payer_pending boolean, terms_pending boolean, intake_open boolean, rider_confirmed boolean, ops_confirmed boolean, paths text[],
  qualifying_ids uuid[], holds text[], rider_confirm_ids uuid[], held_through date
)
LANGUAGE plpgsql VOLATILE SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  orders uuid[];
  attempts integer;
  gap integer;
BEGIN
  SELECT pg_catalog.array_agg(s.order_id) INTO orders FROM public.delivery_stop AS s
   WHERE s.delivery_run_id = p_run AND s.state = 'PENDING' AND s.released_at IS NULL;
  IF orders IS NULL THEN
    RETURN;
  END IF;
  PERFORM pg_catalog.set_config('melarc.task_capability', 'configuration', true);
  attempts := melarc.company_count('delivery_carry_attempts_required');
  gap := melarc.company_count('delivery_carry_attempt_gap_minutes');
  PERFORM pg_catalog.set_config('melarc.task_capability', 'delivery_plan', true);
  RETURN QUERY
    SELECT s.id, s.order_id, s.sequence, f.lane, f.commercial_state, f.fulfilment_state, f.committed_date, f.confirmation_state, version.id,
           coalesce((o.payer_allocation ->> 'recipient_minor')::bigint, 0), coalesce(o.payer_allocation, '{}'::jsonb), f.vendor_held, f.parcel_held,
           EXISTS (SELECT 1 FROM public.payer_correction AS p WHERE p.order_id = s.order_id AND p.state = 'REQUESTED'),
           EXISTS (SELECT 1 FROM public.order_terms_change AS t WHERE t.order_id = s.order_id AND t.state = 'REQUESTED'),
           EXISTS (SELECT 1 FROM public.pickup_intake AS i WHERE i.id = o.pickup_intake_id AND i.state <> 'CLOSED'),
           coalesce(carry.rider_confirmed, false), coalesce(carry.ops_confirmed, false), CASE WHEN f.confirmation_state IS NOT DISTINCT FROM 'REFUSED' THEN ARRAY[]::text[] ELSE coalesce(carry.paths, ARRAY[]::text[]) END,
           coalesce(carry.qualifying_attempt_ids, ARRAY[]::uuid[]), coalesce(carry.holds, ARRAY[]::text[]),
           ARRAY(SELECT a.id FROM public.recipient_contact_attempt AS a
                  WHERE a.order_id = s.order_id AND NOT a.superseded AND a.checkpoint = 'PRE_DISPATCH' AND a.performed_by_actor_type = 'RIDER'
                    AND (a.performed_at AT TIME ZONE 'Africa/Accra')::date = p_date
                    AND a.performed_at > coalesce((SELECT pg_catalog.max(x.reinstated_at) FROM public.recipient_refusal_reinstatement AS x WHERE x.order_id = s.order_id AND x.reinstated_at IS NOT NULL), '-infinity'::timestamptz)
                    AND ((a.contact_version_id = version.id AND a.pre_dispatch_outcome = 'confirmed')
                         OR EXISTS (SELECT 1 FROM public.recipient_agreement AS g WHERE g.attempt_id = a.id AND g.applied_version_id = version.id AND g.applied_version_id <> g.base_version_id))
                  ORDER BY a.performed_at, a.id),
           f.held_through
      FROM public.delivery_stop AS s
      JOIN public."order" AS o ON o.id = s.order_id
      LEFT JOIN melarc.delivery_order_rows(orders) AS f ON f.order_id = s.order_id
      LEFT JOIN melarc.carry_facts_rows(orders, p_date, attempts, gap) AS carry ON carry.order_id = s.order_id
      LEFT JOIN LATERAL (SELECT v.id FROM public.recipient_contact_version AS v WHERE v.order_id = s.order_id ORDER BY v.generation DESC LIMIT 1) AS version ON true
     WHERE s.delivery_run_id = p_run AND s.state = 'PENDING' AND s.released_at IS NULL
     ORDER BY s.sequence, s.id;
END
$$;
