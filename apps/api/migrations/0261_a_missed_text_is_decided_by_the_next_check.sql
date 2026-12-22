-- A MISSED MORNING TEXT IS DECIDED BY THE NEXT CHECK, NOT WRITTEN BESIDE IT (SLICE-002, Batch 14's repairs, E). A decision of the scheduled check that failed for a parcel is a miss (0241): the record tells the parcel as MISSED,
-- the early send is not offered (0255: `melarc.morning_text_may_go_now` asks for no notice, no miss and nothing that holds the parcel back), and the next check tries the parcel again and ends the miss, once, in the check that
-- decides it. The request that sends the text early (0237, its last definition) looked only for a notice and a blocker, so a request made with the offer in hand (a page read before the check failed) wrote a text beside
-- a miss and left the miss open for good: the offer, the command and the retry told three stories (reproduced through the route first, pre-delivery-sms.db.test.ts). The request now refuses a parcel with a miss that stands,
-- after the rule that holds the parcel back (so that a held parcel is told as held, as the record tells it), with the rule `text_missed`; a recovery by the officer is NOT added (the retry is the one decision of a parcel's
-- text, and no new authority is given). The text goes once, as it did: a notice, once, whoever decides it, and a text whose outcome is not known is never sent again.
CREATE OR REPLACE FUNCTION melarc.request_morning_notice(p_order uuid) RETURNS TABLE (out_written boolean, out_service_date date, out_state text, out_reason text, out_at timestamptz)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  previous_type text := coalesce(pg_catalog.current_setting('melarc.principal_type', true), '');
  previous_capability text := coalesce(pg_catalog.current_setting('melarc.task_capability', true), '');
  officer uuid := melarc.current_principal_id();
  hub uuid;
  today date;
  blocker text;
  written boolean := false;
BEGIN
  IF melarc.principal_type() IS DISTINCT FROM 'STAFF' OR coalesce(pg_catalog.current_setting('melarc.authorization_key', true), '') <> 'dispatch.recipient_confirmation.work' THEN
    RAISE EXCEPTION 'the morning text is sent early by an officer who calls recipients' USING ERRCODE = '42501';
  END IF;
  PERFORM pg_catalog.set_config('melarc.principal_type', 'SYSTEM', true);
  PERFORM pg_catalog.set_config('melarc.task_capability', 'delivery_plan', true);
  SELECT o.responsible_hub_id INTO hub FROM public."order" AS o WHERE o.id = p_order FOR NO KEY UPDATE;
  IF hub IS NULL OR NOT (melarc.hub_scope_mode() = 'ALL' OR hub = ANY (melarc.authorized_hub_ids())) THEN
    RAISE EXCEPTION 'there is no parcel of the officer''s hubs' USING ERRCODE = '23514', DETAIL = 'reason=NOT_FOUND', HINT = 'rule=no_parcel';
  END IF;
  today := melarc.accra_today();
  IF NOT EXISTS (SELECT 1 FROM public.recipient_notice AS n WHERE n.order_id = p_order AND n.kind = 'DELIVERY_MORNING' AND n.service_date = today) THEN
    blocker := melarc.recipient_notice_blocker(p_order, today);
    IF blocker IS NOT NULL THEN
      RAISE EXCEPTION 'the morning text is not sent for this parcel now' USING ERRCODE = '23514', DETAIL = 'reason=STATE_CONFLICT', HINT = 'rule=' || pg_catalog.lower(blocker);
    END IF;
    -- A DECISION THAT FAILED STANDS UNTIL THE NEXT CHECK DECIDES IT: the parcel is told as missed (0241) and the early send is not offered (0255), so the send is refused for the same reason: it does not write a text beside
    -- a miss that no check has decided, which would leave the miss open for good. The scheduled check tries the parcel again and ends the miss once, in the check that decides it.
    IF EXISTS (SELECT 1 FROM public.recipient_notice_miss AS m WHERE m.order_id = p_order AND m.service_date = today AND m.resolved_at IS NULL) THEN
      RAISE EXCEPTION 'the check that decides the morning text failed for this parcel and decides it again at the next check' USING ERRCODE = '23514', DETAIL = 'reason=STATE_CONFLICT', HINT = 'rule=text_missed';
    END IF;
    written := melarc.write_recipient_notice(p_order, 'DELIVERY_MORNING', today, 'STAFF', officer) IS NOT NULL;
  END IF;
  RETURN QUERY SELECT written, today, s.out_state, s.out_reason, s.out_at FROM melarc.morning_notice_state(p_order, today) AS s;
  PERFORM pg_catalog.set_config('melarc.principal_type', previous_type, true);
  PERFORM pg_catalog.set_config('melarc.task_capability', previous_capability, true);
END
$$;
--> statement-breakpoint
ALTER FUNCTION melarc.request_morning_notice(uuid) OWNER TO melarc_owner;
--> statement-breakpoint
REVOKE ALL ON FUNCTION melarc.request_morning_notice(uuid) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION melarc.request_morning_notice(uuid) TO melarc_api_runtime;
