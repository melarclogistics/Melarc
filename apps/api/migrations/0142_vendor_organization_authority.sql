-- SLICE-008, Milestone A, the correction batch of 29 November 2026 (an external review): four rules of the database made as narrow as the operations they serve. Forward-only: the three objects of 0137 and 0140
-- that were too wide are restated here, and the cleanup a rejection owes is a function of its own. Applied as melarc_migration_elevated, a member of melarc_owner.
--
-- 1. THE NAMES OF THE OFFICERS (`melarc.vendor_organization_names`, 0140) are the names on the organisations **of the caller's hubs**. The organisation's read policies name keys and no hub (0034), so the
--    function itself held no hub: a reader of one hub who asked for an organisation of another was given the two names on it. It now collects the identifiers under the caller's own policies **and** the hub of the grant.
-- 2. THE CREDENTIAL OF A NEW VENDOR (`vendor_credential_create_insert`, 0137) is written for **the account of the creator's own pending application** and for no other account: the policy checked the values of
--    the row (no secret, generation zero, no channel chosen) and not whose row it was.
-- 3. THE DECISION (`vendor_organization_decide_update`, 0137) reads and changes an organisation **that is awaiting review** and no other: it checked the result (`ACTIVE` or `REJECTED`) and not the source, so the key
--    of the decision could have set a suspended organisation `ACTIVE` again, which is the reactivation's act under its own key.
-- 4. THE CLEANUP OF A REJECTION (`melarc.end_vendor_outstanding_credentials`, state-machines.md section 24): the transaction of the rejection, which holds the account's lock, ends every outstanding setup grant and
--    recovery request of the account and cancels their delivery jobs. The recovery request has no writer but the authentication capability (0037), and the jobs of a recovery link no staff key that updates them
--    (0038), so the function, a definer one, does the three statements as that capability for the one account the transaction has locked, under the key of the decision, for an organisation that is `REJECTED`
--    in this transaction, and for nobody else.

-- 1.
CREATE OR REPLACE FUNCTION melarc.vendor_organization_names(p_organization_ids uuid[])
RETURNS TABLE (staff_id uuid, display_name text)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
#variable_conflict use_column
DECLARE
  previous_type text := coalesce(pg_catalog.current_setting('melarc.principal_type', true), '');
  previous_capability text := coalesce(pg_catalog.current_setting('melarc.task_capability', true), '');
  staff_ids uuid[];
BEGIN
  IF melarc.principal_type() IS DISTINCT FROM 'STAFF'
     OR coalesce(pg_catalog.current_setting('melarc.authorization_key', true), '') NOT IN ('vendor.read', 'vendor.organization.create', 'vendor.organization.approve') THEN
    RAISE EXCEPTION 'the names on a vendor application are read by the officers who read, make and decide applications, and by nobody else' USING ERRCODE = '42501';
  END IF;
  IF p_organization_ids IS NULL OR pg_catalog.cardinality(p_organization_ids) > 1000 THEN
    RAISE EXCEPTION 'the names are asked for at most a thousand organisations at a time' USING ERRCODE = '22023';
  END IF;
  -- As the caller: the officers named on the organisations the caller may see **and whose hub the grant reaches** (the organisation's own policies hold the key and, for a creator, the row it made; the hub is held here).
  SELECT coalesce(pg_catalog.array_agg(DISTINCT x.actor), ARRAY[]::uuid[]) INTO staff_ids FROM (
    SELECT o.created_by AS actor FROM public.vendor_organization AS o
     WHERE o.id = ANY (p_organization_ids)
       AND (melarc.hub_scope_mode() = 'ALL' OR o.responsible_hub_id = ANY (melarc.authorized_hub_ids()))
    UNION
    SELECT o.decided_by FROM public.vendor_organization AS o
     WHERE o.id = ANY (p_organization_ids)
       AND (melarc.hub_scope_mode() = 'ALL' OR o.responsible_hub_id = ANY (melarc.authorized_hub_ids()))
  ) AS x WHERE x.actor IS NOT NULL;
  -- As the system, for the one statement that reads the names of those ids and no other column (the capability of 0106).
  PERFORM pg_catalog.set_config('melarc.principal_type', 'SYSTEM', true);
  PERFORM pg_catalog.set_config('melarc.task_capability', 'receiving_names', true);
  RETURN QUERY SELECT t.id, t.full_name FROM public.staff_identity AS t WHERE t.id = ANY (staff_ids) ORDER BY t.id;
  PERFORM pg_catalog.set_config('melarc.principal_type', previous_type, true);
  PERFORM pg_catalog.set_config('melarc.task_capability', previous_capability, true);
  RETURN;
END
$$;
--> statement-breakpoint
ALTER FUNCTION melarc.vendor_organization_names(uuid[]) OWNER TO melarc_owner;
--> statement-breakpoint
REVOKE ALL ON FUNCTION melarc.vendor_organization_names(uuid[]) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION melarc.vendor_organization_names(uuid[]) TO melarc_api_runtime;
--> statement-breakpoint

-- 2.
DROP POLICY "vendor_credential_create_insert" ON "vendor_credential";
--> statement-breakpoint
CREATE POLICY "vendor_credential_create_insert" ON "vendor_credential" FOR INSERT WITH CHECK (
  CASE melarc.principal_type()
    WHEN 'STAFF' THEN current_setting('melarc.authorization_key', true) = 'vendor.organization.create'
      AND secret_hash IS NULL AND credential_established_at IS NULL AND credential_generation = 0
      AND failed_attempt_count = 0 AND locked_until IS NULL AND delivery_channel IS NULL
      AND EXISTS (
        SELECT 1 FROM vendor_account AS a JOIN vendor_organization AS o ON o.id = a.vendor_organization_id
         WHERE a.id = vendor_credential.vendor_account_id
           AND o.created_by = melarc.current_principal_id()
           AND o.operational_status = 'PENDING_SENIOR_OPS_REVIEW'
      )
    ELSE false
  END
);
--> statement-breakpoint

-- 3.
DROP POLICY "vendor_organization_decide_update" ON "vendor_organization";
--> statement-breakpoint
CREATE POLICY "vendor_organization_decide_update" ON "vendor_organization" FOR UPDATE USING (
  CASE melarc.principal_type()
    WHEN 'STAFF' THEN current_setting('melarc.authorization_key', true) = 'vendor.organization.approve'
      AND operational_status = 'PENDING_SENIOR_OPS_REVIEW'
      AND (melarc.hub_scope_mode() = 'ALL' OR responsible_hub_id = ANY (melarc.authorized_hub_ids()))
    ELSE false
  END
) WITH CHECK (
  CASE melarc.principal_type()
    WHEN 'STAFF' THEN current_setting('melarc.authorization_key', true) = 'vendor.organization.approve'
      AND operational_status IN ('ACTIVE', 'REJECTED')
      AND decided_by = melarc.current_principal_id()
      AND decided_at IS NOT NULL
      AND (melarc.hub_scope_mode() = 'ALL' OR responsible_hub_id = ANY (melarc.authorized_hub_ids()))
    ELSE false
  END
);
--> statement-breakpoint

-- 4.
CREATE FUNCTION melarc.end_vendor_outstanding_credentials(p_account_id uuid)
RETURNS TABLE (ended_setup_grants integer, ended_recovery_requests integer, cancelled_delivery_jobs integer)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  previous_type text := coalesce(pg_catalog.current_setting('melarc.principal_type', true), '');
  previous_capability text := coalesce(pg_catalog.current_setting('melarc.task_capability', true), '');
  grants integer;
  requests integer;
  jobs integer;
BEGIN
  IF melarc.principal_type() IS DISTINCT FROM 'STAFF'
     OR coalesce(pg_catalog.current_setting('melarc.authorization_key', true), '') <> 'vendor.organization.approve'
     OR p_account_id IS NULL
     OR nullif(pg_catalog.current_setting('melarc.locked_vendor_account', true), '')::uuid IS DISTINCT FROM p_account_id THEN
    RAISE EXCEPTION 'the outstanding credentials of an account are ended under the key of the decision, for the account the transaction has locked' USING ERRCODE = '42501';
  END IF;
  -- As the caller: the account's organisation is rejected, in this transaction (the row the caller's own decision policy reached).
  IF NOT EXISTS (
    SELECT 1 FROM public.vendor_account AS a JOIN public.vendor_organization AS o ON o.id = a.vendor_organization_id
     WHERE a.id = p_account_id AND o.operational_status = 'REJECTED'
  ) THEN
    RAISE EXCEPTION 'only the credentials of a rejected application are ended here' USING ERRCODE = '55000';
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
  PERFORM pg_catalog.set_config('melarc.principal_type', previous_type, true);
  PERFORM pg_catalog.set_config('melarc.task_capability', previous_capability, true);
  RETURN QUERY SELECT grants, requests, jobs;
END
$$;
--> statement-breakpoint
ALTER FUNCTION melarc.end_vendor_outstanding_credentials(uuid) OWNER TO melarc_owner;
--> statement-breakpoint
REVOKE ALL ON FUNCTION melarc.end_vendor_outstanding_credentials(uuid) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION melarc.end_vendor_outstanding_credentials(uuid) TO melarc_api_runtime;
