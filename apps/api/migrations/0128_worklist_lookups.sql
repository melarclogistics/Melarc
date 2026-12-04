-- STAGE 7, THE WORKLIST IS ASKED FOR WHAT A SCREEN NEEDS, NOT PAGED THROUGH (Run H, item 3: the external review of Stage 7; contract 5.122.0).
-- The Ops Portal found one parcel's row, the next parcel to order and the latest orders of a blind vendor by reading the worklist a hundred rows at a time for at most ten pages: a vendor of more than a thousand
-- parcels was past what it could see. melarc.intake_worklist (restated from its last definition, 0126) now takes five filters, each applied BEFORE the page and the keyset, so that a page is of what was asked for:
--   p_parcel         the row of one parcel (an index lookup of the parcel; a vendor counted blind has none);
--   p_after_ordinal  the parcels after a place;
--   p_not_waiting    leaves out a parcel the officer is waiting on the vendor's details for;
--   p_without_order  leaves out a row that has an order;
--   p_newest_first   the keyset runs the other way (the latest orders of a vendor counted blind, in a stable order: the place of an order does not move when a later one is made).
-- Nothing else changes: the same rows, the same authority (staff that read intakes, hub-scoped by the tables' own policies), the same position (place and row). The old five-argument function is dropped, so that no
-- caller can reach the unfiltered one by a second signature.

DROP FUNCTION melarc.intake_worklist(uuid, text, bigint, uuid, integer);
--> statement-breakpoint
CREATE FUNCTION melarc.intake_worklist(p_intake uuid, p_view text, p_after_n bigint, p_after_id uuid, p_limit integer, p_parcel uuid DEFAULT NULL, p_after_ordinal integer DEFAULT NULL,
                                        p_not_waiting boolean DEFAULT false, p_without_order boolean DEFAULT false, p_newest_first boolean DEFAULT false)
RETURNS TABLE (n bigint, row_id uuid, parcel_id uuid, parcel_ordinal integer, parcel_origin text, parcel_state text, door_photo_evidence_id uuid, hub_photo_evidence_id uuid,
               order_id uuid, order_code text, recipient_name text, service_area text, size_class text, commercial_state text, order_confirmed boolean, payment_required boolean, work_state text,
               reversed_order_id uuid, reversed_order_code text, waiting_since timestamptz, waiting_note text)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
#variable_conflict use_column
BEGIN
  IF melarc.principal_type() IS DISTINCT FROM 'STAFF'
     OR coalesce(pg_catalog.current_setting('melarc.authorization_key', true), '') <> 'hub.read' THEN
    RAISE EXCEPTION 'the worklist of an intake is read by staff that read intakes, and by nobody else' USING ERRCODE = '42501';
  END IF;
  IF p_view IS NULL OR p_view NOT IN ('all', 'needs_order', 'awaiting_arrival', 'prepared', 'itemized', 'payment_required', 'missing', 'waiting_for_vendor') OR p_limit IS NULL OR p_limit < 1 THEN
    RAISE EXCEPTION 'the worklist takes a view and a limit of one or more' USING ERRCODE = '22023';
  END IF;
  IF p_not_waiting IS NULL OR p_without_order IS NULL OR p_newest_first IS NULL OR (p_after_ordinal IS NOT NULL AND p_after_ordinal < 0) THEN
    RAISE EXCEPTION 'the filters of the worklist are true or false, and a place is not below nothing' USING ERRCODE = '22023';
  END IF;
  IF (p_after_n IS NULL) <> (p_after_id IS NULL) THEN
    RAISE EXCEPTION 'a position in the worklist is a place and a row together' USING ERRCODE = '22023';
  END IF;
  RETURN QUERY
    SELECT w.n, w.row_id, w.parcel_id, w.parcel_ordinal, w.parcel_origin, w.parcel_state, w.door_photo_evidence_id, w.hub_photo_evidence_id, w.order_id, w.order_code, w.recipient_name,
           w.service_area, w.size_class, w.commercial_state, w.order_confirmed, w.payment_required, w.work_state, w.reversed_order_id, w.reversed_order_code, w.waiting_since, w.waiting_note
      FROM (
        SELECT x.*,
               CASE WHEN x.parcel_state = 'MISSING' THEN 'MISSING'
                    WHEN x.order_id IS NULL THEN CASE x.parcel_state WHEN 'EXPECTED' THEN 'AWAITING_ARRIVAL' ELSE 'NEEDS_ORDER' END
                    WHEN NOT x.order_confirmed THEN 'PREPARED'
                    ELSE 'ITEMIZED' END AS work_state
          FROM (
            SELECT p.ordinal::bigint AS n, p.id AS row_id, p.id AS parcel_id, p.ordinal AS parcel_ordinal, p.origin AS parcel_origin, p.state AS parcel_state,
                   p.door_photo_evidence_id, p.hub_photo_evidence_id,
                   o.id AS order_id, o.code AS order_code, o.recipient ->> 'name' AS recipient_name,
                   coalesce(o.destination_zone_snapshot ->> 'service_area', o.destination_zone_snapshot ->> 'scope') AS service_area,
                   o.size_class, o.commercial_state, coalesce(o.locked_at IS NOT NULL, false) AS order_confirmed, coalesce(o.commercial_state = 'PAYMENT_REQUIRED', false) AS payment_required,
                   rv.id AS reversed_order_id, rv.code AS reversed_order_code,
                   -- The officer is waiting on the vendor for this parcel: a live mark, while the parcel still needs its order.
                   CASE WHEN o.id IS NULL AND p.state IN ('EXPECTED', 'ARRIVED') THEN wt.marked_at END AS waiting_since,
                   CASE WHEN o.id IS NULL AND p.state IN ('EXPECTED', 'ARRIVED') THEN wt.note END AS waiting_note
              FROM public.intake_parcel AS p
              -- An order that was reversed is history: the parcel's order is the one that stands (a parcel that is found again is ordered afresh).
              LEFT JOIN public."order" AS o ON o.intake_parcel_id = p.id AND o.commercial_state IS DISTINCT FROM 'REVERSED'
              -- The live mark of the parcel, if any: one at most (a partial unique key).
              LEFT JOIN public.intake_parcel_wait AS wt ON wt.intake_parcel_id = p.id AND wt.cleared_at IS NULL
              -- The latest order of the parcel that was taken back, in ONE lookup of the parcel; the intake is named beside the parcel, and the partial index of 0121 (order_reversed_parcel_idx) answers it.
              LEFT JOIN LATERAL (
                SELECT r.id, r.code
                  FROM public."order" AS r
                 WHERE r.intake_parcel_id = p.id AND r.pickup_intake_id = p.pickup_intake_id AND r.commercial_state = 'REVERSED'
                 ORDER BY r.created_at DESC, r.id DESC
                 LIMIT 1
              ) AS rv ON true
             WHERE p.pickup_intake_id = p_intake AND p.state <> 'VOID' AND (p_parcel IS NULL OR p.id = p_parcel)
            UNION ALL
            SELECT pg_catalog.row_number() OVER (ORDER BY o.created_at, o.id), o.id, NULL::uuid, NULL::integer, NULL::text, NULL::text, NULL::uuid, NULL::uuid,
                   o.id, o.code, o.recipient ->> 'name',
                   coalesce(o.destination_zone_snapshot ->> 'service_area', o.destination_zone_snapshot ->> 'scope'),
                   o.size_class, o.commercial_state, coalesce(o.locked_at IS NOT NULL, false), coalesce(o.commercial_state = 'PAYMENT_REQUIRED', false), NULL::uuid, NULL::text,
                   NULL::timestamptz, NULL::text
              FROM public."order" AS o
             WHERE o.pickup_intake_id = p_intake AND o.intake_parcel_id IS NULL AND p_parcel IS NULL
          ) AS x
      ) AS w
     WHERE (p_view = 'all'
            OR (p_view = 'needs_order' AND w.work_state = 'NEEDS_ORDER')
            OR (p_view = 'awaiting_arrival' AND w.parcel_state = 'EXPECTED')
            OR (p_view = 'prepared' AND w.work_state = 'PREPARED')
            OR (p_view = 'itemized' AND w.work_state = 'ITEMIZED')
            OR (p_view = 'payment_required' AND w.payment_required AND w.work_state <> 'MISSING')
            OR (p_view = 'missing' AND w.work_state = 'MISSING')
            OR (p_view = 'waiting_for_vendor' AND w.waiting_since IS NOT NULL))
       AND (p_after_ordinal IS NULL OR w.parcel_ordinal > p_after_ordinal)
       AND (NOT p_not_waiting OR w.waiting_since IS NULL)
       AND (NOT p_without_order OR w.order_id IS NULL)
       AND (p_after_n IS NULL OR CASE WHEN p_newest_first THEN (w.n, w.row_id) < (p_after_n, p_after_id) ELSE (w.n, w.row_id) > (p_after_n, p_after_id) END)
     ORDER BY CASE WHEN p_newest_first THEN w.n END DESC NULLS LAST, CASE WHEN NOT p_newest_first THEN w.n END ASC NULLS LAST,
              CASE WHEN p_newest_first THEN w.row_id END DESC NULLS LAST, CASE WHEN NOT p_newest_first THEN w.row_id END ASC NULLS LAST
     LIMIT p_limit;
END
$$;
--> statement-breakpoint
ALTER FUNCTION melarc.intake_worklist(uuid, text, bigint, uuid, integer, uuid, integer, boolean, boolean, boolean) OWNER TO melarc_owner;
--> statement-breakpoint
REVOKE ALL ON FUNCTION melarc.intake_worklist(uuid, text, bigint, uuid, integer, uuid, integer, boolean, boolean, boolean) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION melarc.intake_worklist(uuid, text, bigint, uuid, integer, uuid, integer, boolean, boolean, boolean) TO melarc_api_runtime;
