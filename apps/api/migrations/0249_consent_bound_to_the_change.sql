-- THE RECIPIENT'S AGREEMENT TO A DEARER CHANGE IS THE AGREEMENT TO THAT CHANGE (SLICE-002, Batch 13, B2 of the second audit). The checker's approval of a price that RISES for the recipient asks melarc.change_consent_blocker
-- (0222, its only definition) whether the recipient agreed to pay it, and it took any agreement of the order for the same amount: with no new day supplied (a change of place) the agreement could be for another
-- destination, another version of the facts, a receiver since ended, a request Ops declined, or an agreement an applied version had already used, and the approval then raised the recipient's portion on the word
-- the recipient gave about something else. Reproduced on the real routes first (place-agreement.db.test.ts, "Batch 13, B2"): an approval answered 200 and the recipient's portion went from GHS 35 to GHS 80.
--
-- The agreement the approval takes is now the agreement for THIS change, judged as the call that settles it judges it (settle_agreed_change, 0230), and bound to what the change is about:
--   * the amount: exactly what the recipient agreed to pay (a quote that was not agreed to is never stored as an agreement: the call form sends the amount only with the recipient's yes);
--   * the day: the day the change moves the order to, when it moves it;
--   * the place: the place the change goes to, or the place in force where it names none; a landmark at the same address is the same place, a different address is another (as `linked` below already compares);
--   * still its own: not used by an applied version already (so the same word is never spent on two changes), made about the version of the facts in force (the same official number), by a receiver that still
--     stands, and whose request Ops did not decline.
-- What the change needs is as it was: the Vendor's consent where the sender's portion rises, the recipient's agreement where the recipient's does, nothing for a change no call or day is behind. The one agreement of a
-- change that moves the day and the place is the same agreement, once. No new authority, no new policy: the rule that already stood, held to the facts it is about.
CREATE OR REPLACE FUNCTION melarc.change_consent_blocker(p_order uuid, p_day date, p_location jsonb, p_sender_before bigint, p_sender_after bigint, p_recipient_before bigint, p_recipient_after bigint, p_consent jsonb)
RETURNS text
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  previous_type text := coalesce(pg_catalog.current_setting('melarc.principal_type', true), '');
  previous_capability text := coalesce(pg_catalog.current_setting('melarc.task_capability', true), '');
  linked boolean;
  agreed boolean;
BEGIN
  PERFORM pg_catalog.set_config('melarc.principal_type', 'SYSTEM', true);
  PERFORM pg_catalog.set_config('melarc.task_capability', 'delivery_plan', true);
  linked := p_day IS NOT NULL OR EXISTS (SELECT 1 FROM public.location_change_request AS r WHERE r.order_id = p_order AND r.decision IS NULL
                                          AND pg_catalog.btrim(r.requested_location ->> 'address') = pg_catalog.btrim(coalesce(p_location ->> 'address', '')));
  agreed := EXISTS (
    SELECT 1
      FROM public.recipient_agreement AS g
      JOIN public."order" AS o ON o.id = g.order_id
     WHERE g.order_id = p_order
       AND g.recipient_amount_minor = p_recipient_after
       AND (p_day IS NULL OR g.service_date = p_day)
       AND pg_catalog.btrim(coalesce(g.destination ->> 'address', '')) = pg_catalog.btrim(coalesce(p_location ->> 'address', o.recipient -> 'location' ->> 'address', ''))
       AND g.applied_version_id IS NULL
       AND g.base_version_id IS NOT DISTINCT FROM (SELECT v.id FROM public.recipient_contact_version AS v WHERE v.order_id = p_order ORDER BY v.generation DESC LIMIT 1)
       AND (g.receiver_contact_id IS NULL OR EXISTS (SELECT 1 FROM public.order_contact AS c WHERE c.id = g.receiver_contact_id AND c.state = 'ACTIVE'))
       AND NOT EXISTS (SELECT 1 FROM public.recipient_contact_attempt AS x JOIN public.location_change_request AS q ON q.id = x.location_change_request_id
                        WHERE x.id = g.attempt_id AND q.decision = 'DECLINED'));
  PERFORM pg_catalog.set_config('melarc.principal_type', previous_type, true);
  PERFORM pg_catalog.set_config('melarc.task_capability', previous_capability, true);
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
ALTER FUNCTION melarc.change_consent_blocker(uuid, date, jsonb, bigint, bigint, bigint, bigint, jsonb) OWNER TO melarc_owner;
--> statement-breakpoint
REVOKE ALL ON FUNCTION melarc.change_consent_blocker(uuid, date, jsonb, bigint, bigint, bigint, bigint, jsonb) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION melarc.change_consent_blocker(uuid, date, jsonb, bigint, bigint, bigint, bigint, jsonb) TO melarc_owner;
