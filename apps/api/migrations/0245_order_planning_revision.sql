-- THE REVISION OF A PARCEL AS A PLANNER REVIEWED IT (SLICE-002, Batch 12, finding F1 of the independent review of Batch 11: "a stale selection must be reconciled by the server at save even when the page has not
-- refreshed"). A run is saved from what the pool showed; the save named order ids and a day, so a change made after the last read (an address, a landmark a call took, a zone, a number) was invisible to it: the server
-- could not know which address the officer saw. `contact_version` is no answer, because it covers the number, the destination in force and the committed date and not the recipient's name, the note a call took, the
-- zone, the payer or what the card says of the parcel. This file adds the one function that says what a planner reviewed, and nothing else changes:
--   * melarc.order_planning_revision(order) is a digest of the canonical text of exactly what the pool's card and visit show of one order, read as the pool reads it. Its two callers, the pool's read (the revision
--     each item carries) and the check of a save (`createDeliveryRun` and `addDeliveryStops`, under the locks they already take), call THIS function, so that no second list of the facts exists anywhere.
-- WHAT IT COVERS, and why: the order and its hub; what the pool projects of a parcel (`melarc.delivery_order_rows`, the pool's own reader: the commercial state, the committed day and the facts of its priority, which
-- are the commitment's sequence and reason, the corridor's off-day fee and the zone the parcel is placed in); the recipient's name; the place in force (address and landmark, as the order's terms hold them) and the zone's
-- snapshot (its name, service area and alias); the note a call took of the place (`refined_location_note`); who pays and the amount due at the door; the size class and the handling flags; the sender; and the version of
-- the contact in force (the number, the destination and the day as the confirmation last settled them). WHAT IT LEAVES OUT, and why: the confirmation state (a call that confirms a parcel changes nothing the planner
-- reviewed, and every change of what a confirmation rests on is in the contact version and the place above; the eligibility of a parcel is judged by the save itself, which refuses a parcel that is held, claimed, not
-- cleared or promised another day by its own rules, told before this one), the parcel's photograph and the age of the order (never reviewed), the price, the fee and how it was made (the card never shows them: the
-- boundary of what a planner is shown is the boundary of what a revision covers), the hub's service days and the batch day (a setting of the hub and no fact of a parcel), and the other parcels of a visit (a visit is
-- derived from the facts of each of its parcels, which are covered; who else stands in it is the planner's selection, not a fact of this parcel).
-- THE VALUE is the first sixteen bytes of a SHA-256 digest, as thirty-two hexadecimal characters: opaque, made with the order's identifier so that no two orders' revisions are comparable, and holding no name, number
-- or address. The text it is made of is a `jsonb` document (its keys in the database's own order, so the same facts give the same text on every call) of the facts above only.
-- WHO MAY ASK: staff under the key that reads or builds runs, for an order of the hubs of the grant (the pool's own judgement); an order the caller's hubs do not reach has none (NULL). The read is as the system under
-- `delivery_plan`, the capability the pool and the locks of a run read under, for the one statement.
CREATE FUNCTION melarc.order_planning_revision(p_order uuid) RETURNS text
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  previous_type text := coalesce(pg_catalog.current_setting('melarc.principal_type', true), '');
  previous_capability text := coalesce(pg_catalog.current_setting('melarc.task_capability', true), '');
  facts jsonb;
BEGIN
  IF melarc.principal_type() IS DISTINCT FROM 'STAFF'
     OR coalesce(pg_catalog.current_setting('melarc.authorization_key', true), '') NOT IN ('dispatch.read', 'dispatch.run.create') THEN
    RAISE EXCEPTION 'the revision of a parcel is read by staff under the key that reads or builds runs' USING ERRCODE = '42501';
  END IF;
  PERFORM pg_catalog.set_config('melarc.principal_type', 'SYSTEM', true);
  PERFORM pg_catalog.set_config('melarc.task_capability', 'delivery_plan', true);
  SELECT pg_catalog.jsonb_build_object(
           'order', o.id,
           'pool', pg_catalog.jsonb_build_object(
             'hub', pool.responsible_hub_id,
             'commercial_state', pool.commercial_state,
             'committed_date', pool.committed_date,
             'zone_id', pool.zone_id,
             'service_area', pool.service_area,
             'locality', pool.locality,
             'change_reason_code', pool.change_reason_code,
             'commitment_sequence', pool.commitment_sequence,
             'off_day_premium', pool.off_day_premium),
           'recipient_name', o.recipient ->> 'name',
           'place', terms.in_force -> 'location',
           'zone', terms.in_force -> 'destination_zone_snapshot',
           'refined_location_note', c.refined_location_note,
           'payer_intent', o.payer_allocation ->> 'payer_intent',
           'amount_due_minor', o.payer_allocation ->> 'recipient_minor',
           'size_class', o.size_class,
           'high_value', o.is_high_value,
           'serialized_goods', o.is_serialized_goods,
           'sender', pg_catalog.jsonb_build_array(o.vendor_organization_id, o.ad_hoc_sender_id),
           'contact_version', version.id)
    INTO facts
    FROM public."order" AS o
    CROSS JOIN LATERAL (SELECT melarc.order_terms_in_force(o.id) AS in_force) AS terms
    CROSS JOIN LATERAL (SELECT r.responsible_hub_id, r.commercial_state, r.committed_date, r.zone_id, r.service_area, r.locality, r.change_reason_code,
                               r.commitment_sequence, r.off_day_premium
                          FROM melarc.delivery_order_rows(ARRAY[o.id]) AS r LIMIT 1) AS pool
    LEFT JOIN public.recipient_confirmation AS c ON c.order_id = o.id
    LEFT JOIN LATERAL (SELECT v.id FROM public.recipient_contact_version AS v WHERE v.order_id = o.id ORDER BY v.generation DESC LIMIT 1) AS version ON true
   WHERE o.id = p_order
     AND (melarc.hub_scope_mode() = 'ALL' OR o.responsible_hub_id = ANY (melarc.authorized_hub_ids()));
  PERFORM pg_catalog.set_config('melarc.principal_type', previous_type, true);
  PERFORM pg_catalog.set_config('melarc.task_capability', previous_capability, true);
  IF facts IS NULL THEN
    RETURN NULL;
  END IF;
  RETURN pg_catalog.left(pg_catalog.encode(pg_catalog.sha256(pg_catalog.convert_to(facts::text, 'UTF8')), 'hex'), 32);
END
$$;
--> statement-breakpoint
ALTER FUNCTION melarc.order_planning_revision(uuid) OWNER TO melarc_owner;
--> statement-breakpoint
REVOKE ALL ON FUNCTION melarc.order_planning_revision(uuid) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION melarc.order_planning_revision(uuid) TO melarc_api_runtime;
