-- D-08-15 (4) (SLICE-008; the Product Owner's decision of 6 December 2026 and his approval of the design on 9 December 2026): the correction of a vendor's business contact, forward-only: nothing an
-- earlier migration created is amended. Applied as melarc_migration_elevated, a member of melarc_owner (MIGRATION_AND_SEEDING.md section 5.1).
--
-- No operation corrected the business contact of a vendor (the phone and the e-mail that its escalation notices go to, and that a booking takes its default pickup phone from), and the API's login held no
-- write of either column. This gives the one act that corrects them, under the key 'vendor.contact.correct' (a Senior Ops at the organisation's hub, a Platform Admin at every hub; Ops Staff do not hold it:
-- the approver reviewed the contact, and an unreviewed change would undo that), and holds its rules for every writer. The key and its grants are in 0188, a file of its own that may run again.
--
--   1. THE WRITE. The login may update the two contact columns and no other new column; the policy admits the key, the caller's hubs and an organisation that is ACTIVE or SUSPENDED (where its
--      notices go), and nothing else. The organisation is read, and its account locked, under the key without a hub clause, as the suspension reads them (the act judges the hub itself, so that an
--      organisation of another hub is PERMISSION_DENIED and one that does not exist NOT_FOUND); the account policy lets the key lock the row and never change it.
--   2. THE GUARD. For every writer, a contact moves while the organisation is ACTIVE or SUSPENDED and in no statement that also moves its standing or its decision; and the runtime login moves one
--      only under the key of the correction: another key's policy that reaches the row (the approval's, the suspension's) cannot be used to rewrite a contact.
--   3. THE TWO FUNCTIONS THAT JUDGE A KEY. The account's lock (melarc.vendor_locked_facts, 0149) and the names on an application (melarc.vendor_organization_names, 0152) are restated with the new key and with
--      nothing else changed.

GRANT UPDATE ("contact_phone", "contact_email") ON "vendor_organization" TO melarc_api_runtime;
--> statement-breakpoint

-- The organisation, read with no hub clause under the key (the act judges the hub), and changed in the caller's hubs while it is active or suspended.
CREATE POLICY "vendor_organization_contact_read" ON "vendor_organization" FOR SELECT USING (
  CASE melarc.principal_type()
    WHEN 'STAFF' THEN coalesce(current_setting('melarc.authorization_key', true), '') = 'vendor.contact.correct'
    ELSE false
  END
);
--> statement-breakpoint
CREATE POLICY "vendor_organization_contact_update" ON "vendor_organization" FOR UPDATE USING (
  CASE melarc.principal_type()
    WHEN 'STAFF' THEN coalesce(current_setting('melarc.authorization_key', true), '') = 'vendor.contact.correct'
      AND operational_status IN ('ACTIVE', 'SUSPENDED')
      AND (melarc.hub_scope_mode() = 'ALL' OR responsible_hub_id = ANY (melarc.authorized_hub_ids()))
    ELSE false
  END
) WITH CHECK (
  CASE melarc.principal_type()
    WHEN 'STAFF' THEN coalesce(current_setting('melarc.authorization_key', true), '') = 'vendor.contact.correct'
      AND operational_status IN ('ACTIVE', 'SUSPENDED')
      AND (melarc.hub_scope_mode() = 'ALL' OR responsible_hub_id = ANY (melarc.authorized_hub_ids()))
    ELSE false
  END
);
--> statement-breakpoint

-- The account follows its organisation: read and locked under the key in the organisation's hubs, and never changed by it (a lock needs the row's update policy; its check admits nothing).
CREATE POLICY "vendor_account_contact_select" ON "vendor_account" FOR SELECT USING (
  CASE melarc.principal_type()
    WHEN 'STAFF' THEN coalesce(current_setting('melarc.authorization_key', true), '') = 'vendor.contact.correct'
      AND EXISTS (SELECT 1 FROM vendor_organization AS o WHERE o.id = vendor_account.vendor_organization_id AND (melarc.hub_scope_mode() = 'ALL' OR o.responsible_hub_id = ANY (melarc.authorized_hub_ids())))
    ELSE false
  END
);
--> statement-breakpoint
CREATE POLICY "vendor_account_contact_update" ON "vendor_account" FOR UPDATE USING (
  CASE melarc.principal_type()
    WHEN 'STAFF' THEN coalesce(current_setting('melarc.authorization_key', true), '') = 'vendor.contact.correct'
      AND EXISTS (SELECT 1 FROM vendor_organization AS o WHERE o.id = vendor_account.vendor_organization_id AND (melarc.hub_scope_mode() = 'ALL' OR o.responsible_hub_id = ANY (melarc.authorized_hub_ids())))
    ELSE false
  END
) WITH CHECK (
  CASE melarc.principal_type()
    WHEN 'STAFF' THEN false
    ELSE false
  END
);
--> statement-breakpoint

-- The guard, for every writer.
CREATE FUNCTION melarc.vendor_organization_contact_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp AS $$
BEGIN
  IF NEW.contact_phone IS NOT DISTINCT FROM OLD.contact_phone AND NEW.contact_email IS NOT DISTINCT FROM OLD.contact_email THEN
    RETURN NEW;
  END IF;
  IF OLD.operational_status NOT IN ('ACTIVE', 'SUSPENDED')
     OR NEW.operational_status IS DISTINCT FROM OLD.operational_status
     OR NEW.decided_by IS DISTINCT FROM OLD.decided_by
     OR NEW.decided_at IS DISTINCT FROM OLD.decided_at
     OR NEW.decision_reason IS DISTINCT FROM OLD.decision_reason THEN
    RAISE EXCEPTION 'the business contact of a vendor is corrected while it is active or suspended, and by no act that moves its standing or its decision'
      USING ERRCODE = '23514', CONSTRAINT = 'vendor_organization_contact_kept';
  END IF;
  -- The runtime login moves a contact under the key of the correction alone: the policies of the other keys that reach the row admit no change of it.
  IF melarc.principal_type() = 'STAFF'
     AND coalesce(pg_catalog.current_setting('melarc.authorization_key', true), '') <> 'vendor.contact.correct' THEN
    RAISE EXCEPTION 'a vendor''s business contact is corrected by the act that corrects it and by no other' USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
ALTER FUNCTION melarc.vendor_organization_contact_guard() OWNER TO melarc_owner;
--> statement-breakpoint
REVOKE ALL ON FUNCTION melarc.vendor_organization_contact_guard() FROM PUBLIC;
--> statement-breakpoint
CREATE TRIGGER "vendor_organization_contact_guard" BEFORE UPDATE ON "vendor_organization"
  FOR EACH ROW EXECUTE FUNCTION melarc.vendor_organization_contact_guard();
--> statement-breakpoint

-- The account's lock and the names on an application, restated with the key of the correction (0149 and 0152): everything else is as it was.
CREATE OR REPLACE FUNCTION melarc.vendor_locked_facts(p_id uuid)
RETURNS TABLE (
  vendor_account_id uuid,
  account_status text,
  organization_status text,
  credential_established boolean,
  credential_generation integer,
  has_recovery_email boolean,
  has_recovery_phone boolean,
  delivery_channel text,
  delivery_destination text
)
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  previous_type text := coalesce(pg_catalog.current_setting('melarc.principal_type', true), '');
  previous_capability text := coalesce(pg_catalog.current_setting('melarc.task_capability', true), '');
  locked uuid;
BEGIN
  IF previous_type <> 'STAFF'
     OR coalesce(pg_catalog.current_setting('melarc.authorization_key', true), '') NOT IN ('vendor.organization.approve', 'vendor.credential.recover', 'vendor.suspension.create', 'vendor.suspension.lift', 'vendor.organization.terminate', 'vendor.contact.correct') THEN
    RAISE EXCEPTION 'the facts an act reads under a vendor credential''s lock are read by the keys that decide, recover, suspend, reactivate, terminate and correct the contact of a vendor alone' USING ERRCODE = '42501';
  END IF;
  IF pg_catalog.current_setting('transaction_isolation') <> 'read committed' THEN
    RAISE EXCEPTION 'a mutation reads under its locks at read committed, in no other level' USING ERRCODE = '25000';
  END IF;
  IF p_id IS NULL THEN
    RAISE EXCEPTION 'the facts are asked for one vendor account' USING ERRCODE = '22023';
  END IF;

  -- The account the transaction acts on is none until one is locked in the caller's scope.
  PERFORM pg_catalog.set_config('melarc.locked_vendor_account', '', true);
  -- The account, in the caller's own context and under the lock: the policy of the key decides whether the scope shows it.
  SELECT a.id INTO locked FROM public.vendor_account AS a WHERE a.id = p_id FOR NO KEY UPDATE;
  IF locked IS NULL THEN
    RETURN;
  END IF;
  -- The binding of the policies of the grant and the delivery job: this account, which the scope showed and this transaction holds.
  PERFORM pg_catalog.set_config('melarc.locked_vendor_account', locked::text, true);

  -- The facts, in a statement of their own and so in a snapshot taken after any wait for the lock.
  PERFORM pg_catalog.set_config('melarc.principal_type', 'SYSTEM', true);
  PERFORM pg_catalog.set_config('melarc.task_capability', 'authentication', true);
  RETURN QUERY
    SELECT a.id, a.status, o.operational_status, (c.secret_hash IS NOT NULL), c.credential_generation::integer,
           (c.recovery_email IS NOT NULL), (c.recovery_phone IS NOT NULL), c.delivery_channel,
           CASE c.delivery_channel WHEN 'EMAIL' THEN c.recovery_email WHEN 'PHONE' THEN c.recovery_phone END
      FROM public.vendor_account AS a
      JOIN public.vendor_organization AS o ON o.id = a.vendor_organization_id
      JOIN public.vendor_credential AS c ON c.vendor_account_id = a.id
     WHERE a.id = locked;

  PERFORM pg_catalog.set_config('melarc.principal_type', previous_type, true);
  PERFORM pg_catalog.set_config('melarc.task_capability', previous_capability, true);
  RETURN;
END
$$;
--> statement-breakpoint
ALTER FUNCTION melarc.vendor_locked_facts(uuid) OWNER TO melarc_owner;
--> statement-breakpoint
REVOKE ALL ON FUNCTION melarc.vendor_locked_facts(uuid) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION melarc.vendor_locked_facts(uuid) TO melarc_api_runtime;
--> statement-breakpoint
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
     OR coalesce(pg_catalog.current_setting('melarc.authorization_key', true), '') NOT IN ('vendor.read', 'vendor.organization.create', 'vendor.organization.approve', 'vendor.suspension.create', 'vendor.suspension.lift', 'vendor.organization.terminate', 'vendor.contact.correct') THEN
    RAISE EXCEPTION 'the names on a vendor application are read by the officers who read, make, decide, suspend, reactivate, end and correct the contact of applications, and by nobody else' USING ERRCODE = '42501';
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
