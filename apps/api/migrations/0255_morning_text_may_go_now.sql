-- THE EARLY MORNING TEXT IS OFFERED ONLY FOR THE DAY IT CAN GO (SLICE-002, Batch 14, item 05 of the close-out repairs). The record told a parcel's morning text as NOT_DUE both for a parcel of TODAY'S draft before the hub's time (an
-- officer may send it now) and for a parcel of a draft of a LATER day (an early send is refused: the request judges today), and the screen offered the early send in both because it knew only the word. The offer is now the server's own
-- decision, taken where the send is taken: `melarc.morning_text_may_go_now(order)` is true exactly when the request that sends it (`melarc.request_morning_notice`, 0237) would accept it now, that is, when nothing is decided for
-- today (no notice written, no miss) and `melarc.recipient_notice_blocker(order, today)` finds nothing to hold it back (the parcel is promised today, on a draft of today, on an open day, not held, awaiting no decision of Ops, with
-- its amount settled and a number). It reads the same function as the send, so the offer and the command cannot differ, and it never looks at the browser's clock or at the hub's time of day: before the hub's time and with no
-- time set are both a parcel nothing holds back. The record carries it as `may_send_now`; the state words keep their meaning. No wording, setting, grant or send is added.
CREATE FUNCTION melarc.morning_text_may_go_now(p_order uuid) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  previous_type text := coalesce(pg_catalog.current_setting('melarc.principal_type', true), '');
  previous_capability text := coalesce(pg_catalog.current_setting('melarc.task_capability', true), '');
  today date := melarc.accra_today();
  hub uuid;
  may boolean := false;
BEGIN
  -- Judged as the read of the text is: staff who read dispatch, and a parcel of their hubs; anything else is told no.
  IF melarc.principal_type() IS DISTINCT FROM 'STAFF'
     OR coalesce(pg_catalog.current_setting('melarc.authorization_key', true), '') NOT IN ('dispatch.read', 'dispatch.recipient_confirmation.work') THEN
    RAISE EXCEPTION 'the morning text is read by staff who read dispatch' USING ERRCODE = '42501';
  END IF;
  PERFORM pg_catalog.set_config('melarc.principal_type', 'SYSTEM', true);
  PERFORM pg_catalog.set_config('melarc.task_capability', 'delivery_plan', true);
  SELECT o.responsible_hub_id INTO hub FROM public."order" AS o WHERE o.id = p_order;
  IF hub IS NOT NULL AND (melarc.hub_scope_mode() = 'ALL' OR hub = ANY (melarc.authorized_hub_ids())) THEN
  may := NOT EXISTS (SELECT 1 FROM public.recipient_notice AS n WHERE n.order_id = p_order AND n.kind = 'DELIVERY_MORNING' AND n.service_date = today)
         AND NOT EXISTS (SELECT 1 FROM public.recipient_notice_miss AS m WHERE m.order_id = p_order AND m.service_date = today AND m.resolved_at IS NULL)
         AND melarc.recipient_notice_blocker(p_order, today) IS NULL;
  END IF;
  PERFORM pg_catalog.set_config('melarc.principal_type', previous_type, true);
  PERFORM pg_catalog.set_config('melarc.task_capability', previous_capability, true);
  RETURN may;
END
$$;
--> statement-breakpoint
ALTER FUNCTION melarc.morning_text_may_go_now(uuid) OWNER TO melarc_owner;
--> statement-breakpoint
REVOKE ALL ON FUNCTION melarc.morning_text_may_go_now(uuid) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION melarc.morning_text_may_go_now(uuid) TO melarc_owner;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION melarc.morning_text_may_go_now(uuid) TO melarc_api_runtime;
