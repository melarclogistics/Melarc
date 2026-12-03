-- S8.22 and S8.25 (SLICE-008, Milestone D), forward-only. Applied as melarc_migration_elevated, a member of melarc_owner.
--
-- 1. THE HUB THAT ANSWERS FOR A HELD ITEM (`melarc.vendor_hold_hub`). A hub's Senior Ops reads the held items of its own hub and no other, so an item of another hub is invisible to it and a disposition of it would be told as an item that does not exist.
--    `AC-VSUSP-09` says it is **`PERMISSION_DENIED`**: the officer may decide only what its hub answers for. The one fact that tells the two apart is the hub of the item and nothing else, so a function gives it, for staff under the two keys that
--    decide or escalate a held item, as the owner under the capability of the holds (`vendor_suspension`, 0150): the hub, and no other column.
-- 2. THE CLEANUP OF A TERMINATION. `melarc.end_vendor_outstanding_credentials` (0142) ends the outstanding setup grants and recovery requests of an account and cancels their delivery jobs, for a rejected application. It is restated for **a vendor
--    terminated in the same transaction** under the termination's own key, and then **also revokes the browsers the account still holds** (a termination revokes them, D-08-03); it answers how many of each. A rejection's behaviour is as it was.

CREATE FUNCTION melarc.vendor_hold_hub(p_hold_id uuid) RETURNS uuid
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  previous_type text := coalesce(pg_catalog.current_setting('melarc.principal_type', true), '');
  previous_capability text := coalesce(pg_catalog.current_setting('melarc.task_capability', true), '');
  hub uuid;
BEGIN
  IF melarc.principal_type() IS DISTINCT FROM 'STAFF'
     OR coalesce(pg_catalog.current_setting('melarc.authorization_key', true), '') NOT IN ('vendor.held_parcel.decide', 'vendor.held_parcel.escalate') THEN
    RAISE EXCEPTION 'the hub of a held item is told to the officers who decide or escalate held items, and to nobody else' USING ERRCODE = '42501';
  END IF;
  IF p_hold_id IS NULL THEN
    RETURN NULL;
  END IF;
  PERFORM pg_catalog.set_config('melarc.principal_type', 'SYSTEM', true);
  PERFORM pg_catalog.set_config('melarc.task_capability', 'vendor_suspension', true);
  SELECT h.responsible_hub_id INTO hub FROM public.vendor_suspension_hold AS h WHERE h.id = p_hold_id;
  PERFORM pg_catalog.set_config('melarc.principal_type', previous_type, true);
  PERFORM pg_catalog.set_config('melarc.task_capability', previous_capability, true);
  RETURN hub;
END
$$;
--> statement-breakpoint
ALTER FUNCTION melarc.vendor_hold_hub(uuid) OWNER TO melarc_owner;
--> statement-breakpoint
REVOKE ALL ON FUNCTION melarc.vendor_hold_hub(uuid) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION melarc.vendor_hold_hub(uuid) TO melarc_api_runtime;
--> statement-breakpoint

DROP FUNCTION melarc.end_vendor_outstanding_credentials(uuid);
--> statement-breakpoint
CREATE FUNCTION melarc.end_vendor_outstanding_credentials(p_account_id uuid)
RETURNS TABLE (ended_setup_grants integer, ended_recovery_requests integer, cancelled_delivery_jobs integer, revoked_devices integer)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  previous_type text := coalesce(pg_catalog.current_setting('melarc.principal_type', true), '');
  previous_capability text := coalesce(pg_catalog.current_setting('melarc.task_capability', true), '');
  grants integer;
  requests integer;
  jobs integer;
  devices integer := 0;
  acting_key text := coalesce(pg_catalog.current_setting('melarc.authorization_key', true), '');
BEGIN
  IF melarc.principal_type() IS DISTINCT FROM 'STAFF'
     OR acting_key NOT IN ('vendor.organization.approve', 'vendor.organization.terminate')
     OR p_account_id IS NULL
     OR nullif(pg_catalog.current_setting('melarc.locked_vendor_account', true), '')::uuid IS DISTINCT FROM p_account_id THEN
    RAISE EXCEPTION 'the outstanding credentials of an account are ended under the key of the decision or of the termination, for the account the transaction has locked' USING ERRCODE = '42501';
  END IF;
  -- As the caller: the account's organisation is rejected, in this transaction (the row the caller's own decision policy reached).
  IF NOT EXISTS (
    SELECT 1 FROM public.vendor_account AS a JOIN public.vendor_organization AS o ON o.id = a.vendor_organization_id
     WHERE a.id = p_account_id AND o.operational_status = CASE acting_key WHEN 'vendor.organization.approve' THEN 'REJECTED' ELSE 'TERMINATED' END
  ) THEN
    RAISE EXCEPTION 'only the credentials of a rejected application, or of a vendor terminated in this transaction, are ended here' USING ERRCODE = '55000';
  END IF;
  PERFORM pg_catalog.set_config('melarc.principal_type', 'SYSTEM', true);
  PERFORM pg_catalog.set_config('melarc.task_capability', 'authentication', true);
  WITH locked AS (
    SELECT id, expires_at FROM public.setup_grant
     WHERE principal_type = 'VENDOR' AND principal_id = p_account_id AND state = 'PENDING'
     ORDER BY id FOR NO KEY UPDATE
  )
  UPDATE public.setup_grant AS g
     SET state = CASE WHEN l.expires_at IS NOT NULL AND l.expires_at <= pg_catalog.clock_timestamp() THEN 'EXPIRED' ELSE 'SUPERSEDED' END
    FROM locked AS l WHERE g.id = l.id;
  GET DIAGNOSTICS grants = ROW_COUNT;
  WITH locked AS (
    SELECT id, expires_at FROM public.recovery_request
     WHERE principal_type = 'VENDOR' AND principal_id = p_account_id AND state = 'PENDING'
     ORDER BY id FOR NO KEY UPDATE
  )
  UPDATE public.recovery_request AS r
     SET state = CASE WHEN l.expires_at <= pg_catalog.clock_timestamp() THEN 'EXPIRED' ELSE 'SUPERSEDED' END
    FROM locked AS l WHERE r.id = l.id;
  GET DIAGNOSTICS requests = ROW_COUNT;
  UPDATE public.credential_delivery_job
     SET state = 'CANCELLED', outcome_class = 'CANCELLED', payload_ciphertext = NULL, payload_nonce = NULL, payload_key_version = NULL,
         payload_envelope_version = NULL, payload_erased_at = pg_catalog.clock_timestamp()
   WHERE principal_type = 'VENDOR' AND principal_id = p_account_id AND state IN ('QUEUED', 'LEASED', 'RETRYABLE');
  GET DIAGNOSTICS jobs = ROW_COUNT;
  -- A termination also ends the registered browsers the vendor still holds (D-08-03, confirmed 29 November 2026: a termination revokes them), under the same capability that registers and revokes them.
  IF acting_key = 'vendor.organization.terminate' THEN
    UPDATE public.registered_device
       SET status = 'REVOKED', ended_at = pg_catalog.clock_timestamp()
     WHERE principal_type = 'VENDOR' AND principal_id = p_account_id AND status = 'ACTIVE';
    GET DIAGNOSTICS devices = ROW_COUNT;
  END IF;
  PERFORM pg_catalog.set_config('melarc.principal_type', previous_type, true);
  PERFORM pg_catalog.set_config('melarc.task_capability', previous_capability, true);
  RETURN QUERY SELECT grants, requests, jobs, devices;
END
$$;
--> statement-breakpoint
ALTER FUNCTION melarc.end_vendor_outstanding_credentials(uuid) OWNER TO melarc_owner;
--> statement-breakpoint
REVOKE ALL ON FUNCTION melarc.end_vendor_outstanding_credentials(uuid) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION melarc.end_vendor_outstanding_credentials(uuid) TO melarc_api_runtime;
