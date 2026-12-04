-- S8.8 (SLICE-008, Milestone A; domain-model.md section 6.16 `VendorAccountAllowance`; data-scope-registry.md section 4.3), forward-only: nothing an earlier migration created is amended, but the fixture's function, which a fix to must be a new
-- migration (0034's is replaced below, `CREATE OR REPLACE`, keeping its owner and its one grant). Applied as melarc_migration_elevated.
--
-- THE TABLE (the generated part, drizzle-kit, from src/vendor/vendor-account-allowance.schema.ts). One row for each organisation, `DISABLED_PREPAYMENT_ONLY` from the first day, with who, when and why it last moved (empty until it moves). No amount:
-- the limit is one platform figure and the per-vendor state is a flag. It records a Platform Admin's decision and enforces nothing; no order reads it (D-08-10), so a vendor still pays before dispatch.
--
-- THE REST IS BY HAND, in the same change, so that the table never exists for a moment without its owner, its policies and its grants:
--   * owner `melarc_owner`, row-level security enabled and forced;
--   * the read: **an all-hub `vendor.read` and not ordinary hub staff** (the registry's C1 restriction), and the vendor it is about;
--   * the insert of the creation (`createVendorOrganization`, `vendor.organization.create`), which writes the row beside the organisation, the account and the credential, and only in its safe state and for an organisation the
--     creator has just made and still reads; and the seed's, for the backfill and the fixture below. **No update and no delete is given to anyone**: enabling and disabling are the acts of Milestone C (S8.18);
--   * **the row of every organisation that already exists** (the seeded vendor, and any made before), so that "exactly one for each organisation" holds on the first day;
--   * the fixture's own row: `melarc.add_vendor_fixture` writes the allowance beside the organisation it makes, so that a database seeded after this holds the same.
-- The migration `0138` has already dropped `vendor_organization_checker_is_not_maker`; the statement drizzle-kit generated for it, from the schema file, is not repeated here.

CREATE TABLE "vendor_account_allowance" (
	"id" uuid PRIMARY KEY NOT NULL,
	"vendor_organization_id" uuid NOT NULL,
	"state" text DEFAULT 'DISABLED_PREPAYMENT_ONLY' NOT NULL,
	"decided_by" uuid,
	"decided_at" timestamp with time zone,
	"reason" text,
	"created_at" timestamp with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "vendor_account_allowance_state_closed" CHECK ("vendor_account_allowance"."state" IN ('DISABLED_PREPAYMENT_ONLY', 'ENABLED')),
	CONSTRAINT "vendor_account_allowance_decision_whole" CHECK (("vendor_account_allowance"."decided_by" IS NULL) = ("vendor_account_allowance"."decided_at" IS NULL) AND ("vendor_account_allowance"."decided_by" IS NULL) = ("vendor_account_allowance"."reason" IS NULL)),
	CONSTRAINT "vendor_account_allowance_enabled_is_decided" CHECK ("vendor_account_allowance"."state" <> 'ENABLED' OR "vendor_account_allowance"."decided_by" IS NOT NULL),
	CONSTRAINT "vendor_account_allowance_reason_not_blank" CHECK ("vendor_account_allowance"."reason" IS NULL OR length(btrim("vendor_account_allowance"."reason")) > 0)
);
--> statement-breakpoint
ALTER TABLE "vendor_account_allowance" ADD CONSTRAINT "vendor_account_allowance_organization_fkey" FOREIGN KEY ("vendor_organization_id") REFERENCES "public"."vendor_organization"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "vendor_account_allowance_organization_key" ON "vendor_account_allowance" USING btree ("vendor_organization_id");
--> statement-breakpoint
ALTER TABLE "vendor_account_allowance" OWNER TO melarc_owner;
--> statement-breakpoint
ALTER TABLE "vendor_account_allowance" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "vendor_account_allowance" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint

-- The read: an all-hub `vendor.read` (a Platform Admin, Finance), and the vendor it is about. Not the staff of one hub.
CREATE POLICY "vendor_account_allowance_select" ON "vendor_account_allowance" FOR SELECT USING (
  CASE melarc.principal_type()
    WHEN 'STAFF' THEN current_setting('melarc.authorization_key', true) = 'vendor.read' AND melarc.hub_scope_mode() = 'ALL'
    WHEN 'VENDOR' THEN vendor_organization_id = melarc.current_vendor_organization_id()
    ELSE false
  END
);
--> statement-breakpoint
-- The creation writes the row beside the organisation it has just made (and still reads, while it is pending), in its safe state and undecided.
CREATE POLICY "vendor_account_allowance_create_insert" ON "vendor_account_allowance" FOR INSERT WITH CHECK (
  CASE melarc.principal_type()
    WHEN 'STAFF' THEN current_setting('melarc.authorization_key', true) = 'vendor.organization.create'
      AND state = 'DISABLED_PREPAYMENT_ONLY'
      AND decided_by IS NULL AND decided_at IS NULL AND reason IS NULL
      AND EXISTS (SELECT 1 FROM vendor_organization AS o WHERE o.id = vendor_account_allowance.vendor_organization_id)
    ELSE false
  END
);
--> statement-breakpoint
CREATE POLICY "vendor_account_allowance_seed_select" ON "vendor_account_allowance" FOR SELECT USING (
  CASE melarc.principal_type()
    WHEN 'SYSTEM' THEN melarc.task_capability() = 'seed'
    ELSE false
  END
);
--> statement-breakpoint
CREATE POLICY "vendor_account_allowance_seed_insert" ON "vendor_account_allowance" FOR INSERT WITH CHECK (
  CASE melarc.principal_type()
    WHEN 'SYSTEM' THEN melarc.task_capability() = 'seed'
      AND state = 'DISABLED_PREPAYMENT_ONLY' AND decided_by IS NULL AND decided_at IS NULL AND reason IS NULL
    ELSE false
  END
);
--> statement-breakpoint
GRANT SELECT ON "vendor_account_allowance" TO melarc_api_runtime;
--> statement-breakpoint
GRANT INSERT ON "vendor_account_allowance" TO melarc_api_runtime;
--> statement-breakpoint

-- The row of every organisation that exists before this: the seeded vendor, and any made before. Written as the seed capability writes, on the table's own policy.
DO $backfill$
DECLARE
  previous_type text := coalesce(pg_catalog.current_setting('melarc.principal_type', true), '');
  previous_capability text := coalesce(pg_catalog.current_setting('melarc.task_capability', true), '');
BEGIN
  PERFORM pg_catalog.set_config('melarc.principal_type', 'SYSTEM', true);
  PERFORM pg_catalog.set_config('melarc.task_capability', 'seed', true);
  INSERT INTO public.vendor_account_allowance (id, vendor_organization_id, state)
    SELECT pg_catalog.gen_random_uuid(), o.id, 'DISABLED_PREPAYMENT_ONLY'
      FROM public.vendor_organization AS o
     WHERE NOT EXISTS (SELECT 1 FROM public.vendor_account_allowance AS a WHERE a.vendor_organization_id = o.id);
  PERFORM pg_catalog.set_config('melarc.principal_type', previous_type, true);
  PERFORM pg_catalog.set_config('melarc.task_capability', previous_capability, true);
END
$backfill$;
--> statement-breakpoint

-- The non-production vendor fixture (MIGRATION_AND_SEEDING.md section 4b), as 0034 wrote it, with the one row it now also writes: the allowance of the organisation it makes. Its owner and its grant to the provisioning login are kept
-- by `CREATE OR REPLACE`; nothing else of it changes.
CREATE OR REPLACE FUNCTION melarc.add_vendor_fixture(payload jsonb) RETURNS jsonb
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
DECLARE
  previous_type text := coalesce(pg_catalog.current_setting('melarc.principal_type', true), '');
  previous_capability text := coalesce(pg_catalog.current_setting('melarc.task_capability', true), '');
  organization public.vendor_organization;
  account public.vendor_account;
  credential public.vendor_credential;
  found bigint;
BEGIN
  IF pg_catalog.current_setting('transaction_isolation') <> 'read committed' THEN
    RAISE EXCEPTION 'the vendor fixture is added at read committed isolation only' USING ERRCODE = '25000';
  END IF;
  IF payload IS NULL OR pg_catalog.jsonb_typeof(payload) <> 'object'
     OR (SELECT pg_catalog.count(*) FROM pg_catalog.jsonb_object_keys(payload)) <> 3
     OR pg_catalog.jsonb_typeof(payload -> 'vendor_organization') IS DISTINCT FROM 'array'
     OR pg_catalog.jsonb_typeof(payload -> 'vendor_account') IS DISTINCT FROM 'array'
     OR pg_catalog.jsonb_typeof(payload -> 'vendor_credential') IS DISTINCT FROM 'array'
     OR pg_catalog.jsonb_array_length(payload -> 'vendor_organization') <> 1
     OR pg_catalog.jsonb_array_length(payload -> 'vendor_account') <> 1
     OR pg_catalog.jsonb_array_length(payload -> 'vendor_credential') <> 1 THEN
    RAISE EXCEPTION 'the payload is one organisation, one account and one credential' USING ERRCODE = '22023';
  END IF;
  organization := pg_catalog.jsonb_populate_record(NULL::public.vendor_organization, payload -> 'vendor_organization' -> 0);
  account := pg_catalog.jsonb_populate_record(NULL::public.vendor_account, payload -> 'vendor_account' -> 0);
  credential := pg_catalog.jsonb_populate_record(NULL::public.vendor_credential, payload -> 'vendor_credential' -> 0);
  IF account.vendor_organization_id IS DISTINCT FROM organization.id OR credential.vendor_account_id IS DISTINCT FROM account.id THEN
    RAISE EXCEPTION 'the fixture account is the organisation''s and the credential the account''s' USING ERRCODE = '22023';
  END IF;
  -- No secret: the vendor sets its own, through the grant the re-issue sends.
  IF credential.secret_hash IS NOT NULL OR credential.credential_established_at IS NOT NULL THEN
    RAISE EXCEPTION 'the fixture carries no secret' USING ERRCODE = '22023';
  END IF;
  -- A recovery channel no real person holds: an email address of the reserved `.invalid` domain, and no phone.
  IF credential.recovery_phone IS NOT NULL OR credential.recovery_email IS NULL OR credential.recovery_email NOT LIKE '%@%.invalid' THEN
    RAISE EXCEPTION 'the fixture is delivered by an email address of the .invalid domain and has no phone' USING ERRCODE = '22023';
  END IF;

  LOCK TABLE public.vendor_organization IN SHARE ROW EXCLUSIVE MODE;
  PERFORM pg_catalog.set_config('melarc.principal_type', 'SYSTEM', true);
  PERFORM pg_catalog.set_config('melarc.task_capability', 'seed', true);

  SELECT pg_catalog.count(*) INTO found FROM public.vendor_organization AS o WHERE o.created_by = melarc.reserved_system_actor_id();
  IF found <> 0 THEN
    RAISE EXCEPTION 'the vendor fixture is already present: table vendor_organization holds % of them', found
      USING ERRCODE = '55000', TABLE = 'vendor_organization', DETAIL = pg_catalog.format('rows=%s', found);
  END IF;

  INSERT INTO public.vendor_organization (id, responsible_hub_id, legal_name, trading_name, contact_phone, contact_email, operational_status,
                                          created_by, created_at, decided_by, decided_at, decision_reason)
    VALUES (organization.id, organization.responsible_hub_id, organization.legal_name, organization.trading_name, NULL,
            organization.contact_email, 'ACTIVE', melarc.reserved_system_actor_id(), pg_catalog.clock_timestamp(),
            melarc.reserved_system_actor_id(), pg_catalog.clock_timestamp(), NULL);
  INSERT INTO public.vendor_account (id, vendor_organization_id, account_identifier, status, created_at)
    VALUES (account.id, organization.id, account.account_identifier, 'ACTIVE', pg_catalog.clock_timestamp());
  INSERT INTO public.vendor_credential (vendor_account_id, secret_hash, credential_established_at, credential_generation,
                                        failed_attempt_count, locked_until, recovery_phone, recovery_email, delivery_channel)
    VALUES (account.id, NULL, NULL, 0, 0, NULL, NULL, credential.recovery_email, 'EMAIL');
  -- The organisation's allowance, as every organisation has one from its creation: disabled, prepayment only.
  INSERT INTO public.vendor_account_allowance (id, vendor_organization_id, state)
    VALUES (pg_catalog.gen_random_uuid(), organization.id, 'DISABLED_PREPAYMENT_ONLY');

  PERFORM pg_catalog.set_config('melarc.principal_type', previous_type, true);
  PERFORM pg_catalog.set_config('melarc.task_capability', previous_capability, true);
  RETURN pg_catalog.jsonb_build_object('vendor_organization', 1, 'vendor_account', 1, 'vendor_credential', 1, 'vendor_account_allowance', 1);
END
$$;
--> statement-breakpoint
ALTER FUNCTION melarc.add_vendor_fixture(jsonb) OWNER TO melarc_owner;
--> statement-breakpoint
REVOKE ALL ON FUNCTION melarc.add_vendor_fixture(jsonb) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION melarc.add_vendor_fixture(jsonb) TO melarc_provisioning;
