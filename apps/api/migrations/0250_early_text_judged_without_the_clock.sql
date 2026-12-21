-- THE EARLY MORNING TEXT, JUDGED WHETHER OR NOT THE HUB HAS SET A TIME (SLICE-002, Batch 13, C3 of the second audit). melarc.morning_notice_state (0241, its last definition) told NOT_CONFIGURED as soon as the hub's
-- time was unset, before it judged anything of the parcel, so the record could not say whether an officer might send the text now and the portal had to ASK: a parcel a hold, a missing number or an unsettled amount kept from
-- a text was offered the same ask as one that could be sent, and the answer came only from the request. The request (melarc.request_morning_notice, 0237) never looks at the hub's time: it judges the parcel (the same
-- melarc.recipient_notice_blocker) and writes the notice, which replaces the scheduled one for that parcel and day and goes once.
--
-- The state is now the parcel's own, whether or not the hub has a time:
--   * the parcel of a draft of today, on an open day, that something holds back is BLOCKED with its reason, with a time or without one;
--   * the parcel that nothing holds back, with no time set, is NOT_CONFIGURED: nothing goes by itself, and an officer may send it now (the request judges it again at the send);
--   * a parcel whose day has ended or whose load was received, with no time set, is MISSED (no text goes and none waits), as it is with a time;
--   * with a time, every state is as it was.
-- No wording, no time and no switch is set by this; nothing is sent.
CREATE OR REPLACE FUNCTION melarc.morning_notice_state(p_order uuid, p_date date) RETURNS TABLE (out_state text, out_reason text, out_at timestamptz)
LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  today date := melarc.accra_today();
  notice record;
  message record;
  stop record;
  configured jsonb;
  blocker text;
  sendable boolean;
BEGIN
  SELECT n.id, n.decided_at INTO notice FROM public.recipient_notice AS n WHERE n.order_id = p_order AND n.kind = 'DELIVERY_MORNING' AND n.service_date = p_date;
  IF FOUND THEN
    SELECT m.state, m.suppression_reason, m.outcome_class, m.reserved_at, coalesce(m.delivered_at, m.sent_at, m.created_at) AS at INTO message
      FROM public.outbox AS e JOIN public.notification AS m ON m.outbox_id = e.id AND m.message_kind = 'DELIVERY_MORNING_RECIPIENT'
     WHERE e.event_type = 'delivery.pre_delivery_sms.due' AND e.correlation_id = notice.id::text;
    RETURN QUERY SELECT
      CASE
        WHEN message.state IS NULL OR message.state IN ('QUEUED', 'LEASED', 'RETRYABLE') THEN 'QUEUED'
        WHEN message.state = 'SENT' THEN 'ACCEPTED'
        WHEN message.state = 'DELIVERED' THEN 'DELIVERED'
        WHEN message.state = 'SUPPRESSED' THEN 'SUPPRESSED'
        WHEN message.state = 'EXPIRED' AND message.reserved_at IS NOT NULL THEN 'UNCERTAIN'
        WHEN message.state = 'EXPIRED' THEN 'MISSED'
        WHEN message.outcome_class = 'UNKNOWN' THEN 'UNCERTAIN'
        ELSE 'FAILED'
      END,
      CASE WHEN message.state = 'SUPPRESSED' THEN message.suppression_reason WHEN message.state = 'FAILED' THEN message.outcome_class END,
      coalesce(message.at, notice.decided_at);
    RETURN;
  END IF;
  SELECT r.state, r.responsible_hub_id INTO stop FROM public.delivery_stop AS s JOIN public.delivery_run AS r ON r.id = s.delivery_run_id
   WHERE s.order_id = p_order AND s.released_at IS NULL AND s.state <> 'SKIPPED' AND r.service_date = p_date;
  IF NOT FOUND OR stop.state = 'CANCELLED' THEN
    RETURN;
  END IF;
  IF p_date > today THEN
    RETURN QUERY SELECT 'NOT_DUE'::text, NULL::text, NULL::timestamptz;
    RETURN;
  END IF;
  -- THE PARCEL'S OWN ELIGIBILITY, whether or not the hub has set a time: a parcel of a draft of today, on an open day, that something holds back cannot be sent a text now.
  sendable := p_date = today AND stop.state = 'DRAFT' AND melarc.service_day_open(stop.responsible_hub_id, p_date);
  IF sendable THEN
    blocker := melarc.recipient_notice_blocker(p_order, p_date);
    IF blocker IS NOT NULL THEN
      RETURN QUERY SELECT 'BLOCKED'::text, blocker, NULL::timestamptz;
      RETURN;
    END IF;
  END IF;
  configured := melarc.hold_setting(stop.responsible_hub_id, 'delivery_morning_sms_time');
  IF configured IS NULL OR pg_catalog.jsonb_typeof(configured) <> 'string' OR (configured #>> '{}') !~ '^([01][0-9]|2[0-3]):[0-5][0-9]$' THEN
    -- No time: nothing goes by itself. Where nothing holds the parcel back an officer may send it now; where the day has ended or the load was received no text goes and none waits.
    IF sendable THEN
      RETURN QUERY SELECT 'NOT_CONFIGURED'::text, NULL::text, NULL::timestamptz;
    ELSE
      RETURN QUERY SELECT 'MISSED'::text, NULL::text, NULL::timestamptz;
    END IF;
    RETURN;
  END IF;
  IF sendable THEN
    IF (pg_catalog.clock_timestamp() AT TIME ZONE 'Africa/Accra')::time < (configured #>> '{}')::time THEN
      RETURN QUERY SELECT 'NOT_DUE'::text, NULL::text, NULL::timestamptz;
      RETURN;
    END IF;
    -- A check that failed to decide this parcel today, and none that has since, is a miss (it stands through a retry that only met the parcel's lock); otherwise it is the day's next check's to decide.
    IF NOT EXISTS (SELECT 1 FROM public.recipient_notice_miss AS m WHERE m.order_id = p_order AND m.service_date = p_date AND m.resolved_at IS NULL) THEN
      RETURN QUERY SELECT 'DUE'::text, NULL::text, NULL::timestamptz;
      RETURN;
    END IF;
  END IF;
  -- The day has ended, the load has been received (no text goes after), or a check failed: no text, and none waits.
  RETURN QUERY SELECT 'MISSED'::text, NULL::text, NULL::timestamptz;
END
$$;
