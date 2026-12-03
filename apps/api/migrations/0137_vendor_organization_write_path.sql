-- S8.6 (SLICE-008, Milestone A; contract 5.125.0; state-machines.md section 24), forward-only: nothing an earlier migration created is amended. Applied as melarc_migration_elevated.
--
-- THE WRITE PATH NOTHING GAVE THE API. Migration 0034 left the three vendor tables to the API at `SELECT` (and the account's row lock): "creating and deciding one are SLICE-008's". This gives the two acts
-- the keys that make them, in the caller's own staff context and by the pattern of migrations 0029 and 0035 (a policy that names the authorization key of the operation), and the one act a policy
-- cannot make, the choice of the credential's delivery channel, by a function of the pattern of 0034 (the credential is the authentication capability's: no staff context reads or writes it).
--
--   * THE CREATION (`createVendorOrganization`, `vendor.organization.create`: Ops Staff and Senior Ops at their own hub, Platform Admin at every hub). The statement inserts the organisation in
--     `PENDING_SENIOR_OPS_REVIEW` (CREATED_BY_OPS is the instant of creation and is never at rest), made by the caller, with no decision, in a hub of the caller's grant; its `ACTIVE` account; and the
--     credential with **no secret**, no lockout and no delivery channel, only the recovery channel the request gave. The creator reads back the one row it made while it is pending (the account's
--     and the credential's policies read that row to be sure they belong to it), and nothing else: it holds no read of any other organisation under this key.
--   * THE DECISION (`decideVendorOrganization`, `vendor.organization.approve`: Senior Ops at their own hub, Platform Admin at every hub). The one row's four decision columns and nothing else, in a hub of
--     the caller's grant, and only to `ACTIVE` or `REJECTED`, the decider being the caller. The decider is not the maker unless the acting grant is at tier P: the application states it first and
--     migration 0138 holds it for every writer.
--   * THE DELIVERY CHANNEL (`melarc.choose_vendor_delivery_channel`). The approver chooses which kind of recovery channel the setup link, and every later link of the account, goes to. The credential is
--     read and written by the authentication capability alone and the runtime holds no `UPDATE` on the column, so the choice is made by a function that runs as the table owner, under the
--     key of the decision and **for the one account the transaction has locked** (`melarc.vendor_locked_facts`, 0034, binds it): it answers `false`, and writes nothing, for a kind the account never
--     registered, which the application turns into `CREDENTIAL_DELIVERY_FAILED`.
--   * THE TRANSITION GUARD (`melarc.vendor_organization_guard`, state-machines.md section 24): an organisation moves along `PENDING_SENIOR_OPS_REVIEW -> ACTIVE | REJECTED`, `ACTIVE -> SUSPENDED`,
--     `SUSPENDED -> ACTIVE | TERMINATED` and along no other pair, **for every writer**; the decision is written once, with the move out of pending, and kept by every later one; an organisation keeps its
--     identity, its maker and its hub; and an approval needs the credential to hold the delivery channel the approver chose, so that no writer activates an organisation whose setup link has nowhere to go.
--
-- No `DELETE`, no `UPDATE` of the recovery channel's address columns and no write of the secret is given to anyone by this file.

GRANT INSERT ON "vendor_organization" TO melarc_api_runtime;
--> statement-breakpoint
GRANT UPDATE ("operational_status", "decided_by", "decided_at", "decision_reason") ON "vendor_organization" TO melarc_api_runtime;
--> statement-breakpoint
GRANT INSERT ON "vendor_account" TO melarc_api_runtime;
--> statement-breakpoint
-- The columns the creation names; every other column of the credential takes its default (no secret, generation 0, no failures, no lockout, no channel chosen).
GRANT INSERT ("vendor_account_id", "recovery_phone", "recovery_email") ON "vendor_credential" TO melarc_api_runtime;
--> statement-breakpoint

-- The creator reads back the one row it made while the application is pending, and no other: the account's policies ask for it.
CREATE POLICY "vendor_organization_create_select" ON "vendor_organization" FOR SELECT USING (
  CASE melarc.principal_type()
    WHEN 'STAFF' THEN current_setting('melarc.authorization_key', true) = 'vendor.organization.create'
      AND created_by = melarc.current_principal_id()
      AND operational_status = 'PENDING_SENIOR_OPS_REVIEW'
    ELSE false
  END
);
--> statement-breakpoint
CREATE POLICY "vendor_organization_create_insert" ON "vendor_organization" FOR INSERT WITH CHECK (
  CASE melarc.principal_type()
    WHEN 'STAFF' THEN current_setting('melarc.authorization_key', true) = 'vendor.organization.create'
      AND operational_status = 'PENDING_SENIOR_OPS_REVIEW'
      AND created_by = melarc.current_principal_id()
      AND decided_by IS NULL AND decided_at IS NULL AND decision_reason IS NULL
      AND (melarc.hub_scope_mode() = 'ALL' OR responsible_hub_id = ANY (melarc.authorized_hub_ids()))
    ELSE false
  END
);
--> statement-breakpoint
CREATE POLICY "vendor_organization_decide_update" ON "vendor_organization" FOR UPDATE USING (
  CASE melarc.principal_type()
    WHEN 'STAFF' THEN current_setting('melarc.authorization_key', true) = 'vendor.organization.approve'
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
-- The same for the account: PostgreSQL judges an `INSERT ... ON CONFLICT` by the read policy of the table it inserts into too, and the creation draws its identifier with one (a draw already taken
-- inserts nothing and is drawn again), so the creator reads the one account of the organisation it made and still reads, and no other.
CREATE POLICY "vendor_account_create_select" ON "vendor_account" FOR SELECT USING (
  CASE melarc.principal_type()
    WHEN 'STAFF' THEN current_setting('melarc.authorization_key', true) = 'vendor.organization.create'
      AND EXISTS (SELECT 1 FROM vendor_organization AS o WHERE o.id = vendor_account.vendor_organization_id)
    ELSE false
  END
);
--> statement-breakpoint
CREATE POLICY "vendor_account_create_insert" ON "vendor_account" FOR INSERT WITH CHECK (
  CASE melarc.principal_type()
    WHEN 'STAFF' THEN current_setting('melarc.authorization_key', true) = 'vendor.organization.create'
      AND status = 'ACTIVE'
      AND EXISTS (SELECT 1 FROM vendor_organization AS o WHERE o.id = vendor_account.vendor_organization_id)
    ELSE false
  END
);
--> statement-breakpoint
CREATE POLICY "vendor_credential_create_insert" ON "vendor_credential" FOR INSERT WITH CHECK (
  CASE melarc.principal_type()
    WHEN 'STAFF' THEN current_setting('melarc.authorization_key', true) = 'vendor.organization.create'
      AND secret_hash IS NULL AND credential_established_at IS NULL AND credential_generation = 0
      AND failed_attempt_count = 0 AND locked_until IS NULL AND delivery_channel IS NULL
    ELSE false
  END
);
--> statement-breakpoint

-- The choice of the delivery channel, made under the key of the decision for the account the transaction has locked.
CREATE FUNCTION melarc.choose_vendor_delivery_channel(p_account_id uuid, p_channel text)
RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  previous_type text := coalesce(pg_catalog.current_setting('melarc.principal_type', true), '');
  previous_capability text := coalesce(pg_catalog.current_setting('melarc.task_capability', true), '');
  has_phone boolean;
  has_email boolean;
  pending boolean;
BEGIN
  IF previous_type <> 'STAFF' OR coalesce(pg_catalog.current_setting('melarc.authorization_key', true), '') <> 'vendor.organization.approve' THEN
    RAISE EXCEPTION 'the delivery channel of a vendor is chosen under the authorization of vendor.organization.approve alone' USING ERRCODE = '42501';
  END IF;
  IF pg_catalog.current_setting('transaction_isolation') <> 'read committed' THEN
    RAISE EXCEPTION 'a mutation reads under its locks at read committed, in no other level' USING ERRCODE = '25000';
  END IF;
  IF p_account_id IS NULL OR p_channel IS NULL OR p_channel NOT IN ('PHONE', 'EMAIL') THEN
    RAISE EXCEPTION 'the delivery channel is PHONE or EMAIL, for one vendor account' USING ERRCODE = '22023';
  END IF;
  -- Only for the account this transaction locked under the approver's key (melarc.vendor_locked_facts).
  IF coalesce(pg_catalog.current_setting('melarc.locked_vendor_account', true), '') <> p_account_id::text THEN
    RAISE EXCEPTION 'the delivery channel is chosen for the vendor account the transaction has locked' USING ERRCODE = '42501';
  END IF;

  PERFORM pg_catalog.set_config('melarc.principal_type', 'SYSTEM', true);
  PERFORM pg_catalog.set_config('melarc.task_capability', 'authentication', true);
  SELECT (c.recovery_phone IS NOT NULL), (c.recovery_email IS NOT NULL), (o.operational_status = 'PENDING_SENIOR_OPS_REVIEW')
    INTO has_phone, has_email, pending
    FROM public.vendor_credential AS c
    JOIN public.vendor_account AS a ON a.id = c.vendor_account_id
    JOIN public.vendor_organization AS o ON o.id = a.vendor_organization_id
   WHERE c.vendor_account_id = p_account_id;
  IF NOT FOUND THEN
    PERFORM pg_catalog.set_config('melarc.principal_type', previous_type, true);
    PERFORM pg_catalog.set_config('melarc.task_capability', previous_capability, true);
    RAISE EXCEPTION 'no such vendor account' USING ERRCODE = 'P0002';
  END IF;
  IF NOT pending THEN
    PERFORM pg_catalog.set_config('melarc.principal_type', previous_type, true);
    PERFORM pg_catalog.set_config('melarc.task_capability', previous_capability, true);
    RAISE EXCEPTION 'the delivery channel is chosen while the application is pending' USING ERRCODE = '55000';
  END IF;
  IF (p_channel = 'PHONE' AND NOT has_phone) OR (p_channel = 'EMAIL' AND NOT has_email) THEN
    PERFORM pg_catalog.set_config('melarc.principal_type', previous_type, true);
    PERFORM pg_catalog.set_config('melarc.task_capability', previous_capability, true);
    RETURN false;
  END IF;
  UPDATE public.vendor_credential SET delivery_channel = p_channel WHERE vendor_account_id = p_account_id;
  PERFORM pg_catalog.set_config('melarc.principal_type', previous_type, true);
  PERFORM pg_catalog.set_config('melarc.task_capability', previous_capability, true);
  RETURN true;
END
$$;
--> statement-breakpoint
ALTER FUNCTION melarc.choose_vendor_delivery_channel(uuid, text) OWNER TO melarc_owner;
--> statement-breakpoint
REVOKE ALL ON FUNCTION melarc.choose_vendor_delivery_channel(uuid, text) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION melarc.choose_vendor_delivery_channel(uuid, text) TO melarc_api_runtime;
--> statement-breakpoint

-- The machine of an organisation (state-machines.md section 24), held for every writer.
CREATE FUNCTION melarc.vendor_organization_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  previous_type text := coalesce(pg_catalog.current_setting('melarc.principal_type', true), '');
  previous_capability text := coalesce(pg_catalog.current_setting('melarc.task_capability', true), '');
  chosen text;
BEGIN
  IF NEW.id IS DISTINCT FROM OLD.id
     OR NEW.created_by IS DISTINCT FROM OLD.created_by
     OR NEW.created_at IS DISTINCT FROM OLD.created_at
     OR NEW.responsible_hub_id IS DISTINCT FROM OLD.responsible_hub_id THEN
    RAISE EXCEPTION 'a vendor organisation keeps its identity, its maker and its hub' USING ERRCODE = '23514', CONSTRAINT = 'vendor_organization_identity_kept';
  END IF;

  IF NEW.operational_status IS DISTINCT FROM OLD.operational_status THEN
    IF (OLD.operational_status, NEW.operational_status) NOT IN (
         ('PENDING_SENIOR_OPS_REVIEW', 'ACTIVE'),
         ('PENDING_SENIOR_OPS_REVIEW', 'REJECTED'),
         ('ACTIVE', 'SUSPENDED'),
         ('SUSPENDED', 'ACTIVE'),
         ('SUSPENDED', 'TERMINATED')) THEN
      RAISE EXCEPTION 'a vendor organisation does not move from % to %', OLD.operational_status, NEW.operational_status
        USING ERRCODE = '23514', CONSTRAINT = 'vendor_organization_transition';
    END IF;
    IF OLD.operational_status = 'PENDING_SENIOR_OPS_REVIEW' THEN
      -- The decision is written once, with the move out of pending (the table's own checks hold its shape: a decider and a moment, a reason for a rejection).
      IF NEW.decided_by IS NULL OR NEW.decided_at IS NULL THEN
        RAISE EXCEPTION 'a decision names its decider and its moment' USING ERRCODE = '23514', CONSTRAINT = 'vendor_organization_decision_by_status';
      END IF;
      IF NEW.operational_status = 'ACTIVE' THEN
        -- No setup link without a place to send it: the approver has chosen the kind of channel the credential is delivered by.
        PERFORM pg_catalog.set_config('melarc.principal_type', 'SYSTEM', true);
        PERFORM pg_catalog.set_config('melarc.task_capability', 'authentication', true);
        SELECT c.delivery_channel INTO chosen
          FROM public.vendor_account AS a
          JOIN public.vendor_credential AS c ON c.vendor_account_id = a.id
         WHERE a.vendor_organization_id = NEW.id;
        PERFORM pg_catalog.set_config('melarc.principal_type', previous_type, true);
        PERFORM pg_catalog.set_config('melarc.task_capability', previous_capability, true);
        IF chosen IS NULL THEN
          RAISE EXCEPTION 'an organisation is approved with the delivery channel of its credential chosen' USING ERRCODE = '23514', CONSTRAINT = 'vendor_organization_approval_has_channel';
        END IF;
      END IF;
    ELSIF NEW.decided_by IS DISTINCT FROM OLD.decided_by
       OR NEW.decided_at IS DISTINCT FROM OLD.decided_at
       OR NEW.decision_reason IS DISTINCT FROM OLD.decision_reason THEN
      RAISE EXCEPTION 'a later move of a vendor organisation keeps the decision that approved it' USING ERRCODE = '23514', CONSTRAINT = 'vendor_organization_decision_kept';
    END IF;
  ELSIF NEW.decided_by IS DISTINCT FROM OLD.decided_by
     OR NEW.decided_at IS DISTINCT FROM OLD.decided_at
     OR NEW.decision_reason IS DISTINCT FROM OLD.decision_reason THEN
    RAISE EXCEPTION 'a decision is written once, with the move out of pending' USING ERRCODE = '23514', CONSTRAINT = 'vendor_organization_decision_kept';
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
ALTER FUNCTION melarc.vendor_organization_guard() OWNER TO melarc_owner;
--> statement-breakpoint
REVOKE ALL ON FUNCTION melarc.vendor_organization_guard() FROM PUBLIC;
--> statement-breakpoint
CREATE TRIGGER "vendor_organization_guard" BEFORE UPDATE ON "vendor_organization"
  FOR EACH ROW EXECUTE FUNCTION melarc.vendor_organization_guard();
