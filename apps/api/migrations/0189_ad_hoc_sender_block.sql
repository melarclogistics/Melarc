-- D-08-09 (SLICE-008; the Product Owner's decision of 6 December 2026 and his approval of the design on 9 December 2026): blocking an ad-hoc sender, forward-only. Applied as melarc_migration_elevated, a member of
-- melarc_owner (MIGRATION_AND_SEEDING.md section 5.1). The key of the lift and the grants of both keys are in 0190, a file of its own that may run again.
--
-- THE RECORD. `ad_hoc_sender_block` (domain-model.md section 6.9 `AdHocSenderBlock`, whose entity and reach the registry settled and no table held): one block on a sender, with its reach as a stored discriminator
-- (`GBT-R7`, `GBT-R8`), the tier of its maker (which fixes the reach: a Senior Ops blocks a hub, a Platform Admin the platform, `MSC-DEC-296`), the four grounds, a reason, and its lift on the same record (who, at which
-- tier, when and why together; a block a Platform Admin made is lifted at that tier alone). At most one block is active for a sender in a hub, and one for the platform. The audit's closed list of object types
-- gains `AdHocSenderBlock` (the two events of a block name it), as the generated statements below say.
--
--   1. THE POLICIES. Read follows reach: a hub-local block is read by the staff of its hub and by an all-hub reader, a platform-wide one by any staff reader of vendors (and by the two acts, for what they act on),
--      and nobody else reads one. The API's login writes a block under `vendor.sender_block.create` in its own name (a hub of the grant for a Senior Ops, every hub for a Platform Admin) and lifts one under
--      `vendor.sender_block.lift`, the four lift columns once; it holds no `DELETE`.
--   2. THE GUARD, for every writer: a block stays as it was made, and a lifted block is final.
--   3. THE BOOKING'S QUESTION, `melarc.ad_hoc_sender_booking_block_open(sender, hub)`: staff under the key that books, in a hub the grant reaches, and then, as the system under the capability `vendor_eligibility` and as the
--      owner (the policy that admits it), whether an active block stops this sender in this hub: one boolean, and nothing of a block. A block in another hub is never told to an officer who may not read it.

CREATE TABLE "ad_hoc_sender_block" (
	"id" uuid PRIMARY KEY NOT NULL,
	"ad_hoc_sender_id" uuid NOT NULL,
	"scope" text NOT NULL,
	"hub_id" uuid,
	"grounds" text NOT NULL,
	"reason" text NOT NULL,
	"created_by" uuid NOT NULL,
	"created_tier" text NOT NULL,
	"created_at" timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
	"lifted_by" uuid,
	"lifted_tier" text,
	"lifted_at" timestamp with time zone,
	"lift_reason" text,
	CONSTRAINT "ad_hoc_sender_block_scope_closed" CHECK ("ad_hoc_sender_block"."scope" IN ('HUB_LOCAL', 'PLATFORM_WIDE')),
	CONSTRAINT "ad_hoc_sender_block_scope_hub" CHECK (("ad_hoc_sender_block"."scope" = 'HUB_LOCAL' AND "ad_hoc_sender_block"."hub_id" IS NOT NULL) OR ("ad_hoc_sender_block"."scope" = 'PLATFORM_WIDE' AND "ad_hoc_sender_block"."hub_id" IS NULL)),
	CONSTRAINT "ad_hoc_sender_block_grounds_closed" CHECK ("ad_hoc_sender_block"."grounds" IN ('NON_PAYMENT_OVERDUE', 'SUSPECTED_FRAUD_OR_ABUSE', 'SAFETY_OR_LEGAL_VIOLATION', 'REPEATED_SERVICE_QUALITY_FAILURE')),
	CONSTRAINT "ad_hoc_sender_block_tier_closed" CHECK ("ad_hoc_sender_block"."created_tier" IN ('S', 'P') AND ("ad_hoc_sender_block"."lifted_tier" IS NULL OR "ad_hoc_sender_block"."lifted_tier" IN ('S', 'P'))),
	CONSTRAINT "ad_hoc_sender_block_scope_by_tier" CHECK (("ad_hoc_sender_block"."created_tier" = 'S' AND "ad_hoc_sender_block"."scope" = 'HUB_LOCAL') OR ("ad_hoc_sender_block"."created_tier" = 'P' AND "ad_hoc_sender_block"."scope" = 'PLATFORM_WIDE')),
	CONSTRAINT "ad_hoc_sender_block_reason_not_blank" CHECK (length(btrim("ad_hoc_sender_block"."reason")) > 0),
	CONSTRAINT "ad_hoc_sender_block_lift_whole" CHECK (("ad_hoc_sender_block"."lifted_by" IS NULL) = ("ad_hoc_sender_block"."lifted_at" IS NULL) AND ("ad_hoc_sender_block"."lifted_by" IS NULL) = ("ad_hoc_sender_block"."lifted_tier" IS NULL) AND ("ad_hoc_sender_block"."lifted_by" IS NULL) = ("ad_hoc_sender_block"."lift_reason" IS NULL)),
	CONSTRAINT "ad_hoc_sender_block_lift_reason_not_blank" CHECK ("ad_hoc_sender_block"."lift_reason" IS NULL OR length(btrim("ad_hoc_sender_block"."lift_reason")) > 0),
	CONSTRAINT "ad_hoc_sender_block_lift_by_tier" CHECK ("ad_hoc_sender_block"."created_tier" = 'S' OR "ad_hoc_sender_block"."lifted_tier" IS NULL OR "ad_hoc_sender_block"."lifted_tier" = 'P')
);
--> statement-breakpoint
ALTER TABLE "audit_event" DROP CONSTRAINT "audit_event_object_type_closed";--> statement-breakpoint
ALTER TABLE "ad_hoc_sender_block" ADD CONSTRAINT "ad_hoc_sender_block_sender_fkey" FOREIGN KEY ("ad_hoc_sender_id") REFERENCES "public"."ad_hoc_sender"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "ad_hoc_sender_block" ADD CONSTRAINT "ad_hoc_sender_block_hub_fkey" FOREIGN KEY ("hub_id") REFERENCES "public"."hub"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "ad_hoc_sender_block_sender_idx" ON "ad_hoc_sender_block" USING btree ("ad_hoc_sender_id");--> statement-breakpoint
CREATE UNIQUE INDEX "ad_hoc_sender_block_one_active_local" ON "ad_hoc_sender_block" USING btree ("ad_hoc_sender_id","hub_id") WHERE "ad_hoc_sender_block"."lifted_at" IS NULL AND "ad_hoc_sender_block"."scope" = 'HUB_LOCAL';--> statement-breakpoint
CREATE UNIQUE INDEX "ad_hoc_sender_block_one_active_platform" ON "ad_hoc_sender_block" USING btree ("ad_hoc_sender_id") WHERE "ad_hoc_sender_block"."lifted_at" IS NULL AND "ad_hoc_sender_block"."scope" = 'PLATFORM_WIDE';--> statement-breakpoint
ALTER TABLE "audit_event" ADD CONSTRAINT "audit_event_object_type_closed" CHECK ("audit_event"."object_type" IN ('StaffIdentity', 'RiderIdentity', 'VendorAccount', 'VendorCredential', 'Session', 'MfaFactor', 'MfaChallenge', 'RiderSignInChallenge', 'SetupGrant', 'RecoveryRequest', 'RegisteredDevice', 'HUB', 'PickupRequest', 'AdHocSender', 'PickupManifest', 'PickupStop', 'CollectionRecord', 'CollectionHandshake', 'CollectionDispute', 'RunCustodyHandover', 'PickupIntake', 'Order', 'PayerCorrection', 'Evidence', 'RoleBundle', 'FixedPermissionPolicy', 'VendorOrganization', 'VendorPickupLocation', 'VendorAccountAllowance', 'VendorSuspension', 'VendorSuspensionHold', 'SecurityRiskHold', 'BundleChange', 'AdHocSenderBlock'));

--> statement-breakpoint
ALTER TABLE "ad_hoc_sender_block" OWNER TO melarc_owner;
--> statement-breakpoint
ALTER TABLE "ad_hoc_sender_block" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "ad_hoc_sender_block" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint

-- READ FOLLOWS REACH, and the one function of the booking.
CREATE POLICY "ad_hoc_sender_block_select" ON "ad_hoc_sender_block" FOR SELECT USING (
  CASE melarc.principal_type()
    WHEN 'STAFF' THEN coalesce(current_setting('melarc.authorization_key', true), '') IN ('vendor.read', 'vendor.sender_block.create', 'vendor.sender_block.lift')
      AND (scope = 'PLATFORM_WIDE' OR melarc.hub_scope_mode() = 'ALL' OR hub_id = ANY (melarc.authorized_hub_ids()))
    WHEN 'SYSTEM' THEN melarc.task_capability() = 'vendor_eligibility' AND current_user = 'melarc_owner'
    ELSE false
  END
);
--> statement-breakpoint
CREATE POLICY "ad_hoc_sender_block_create_insert" ON "ad_hoc_sender_block" FOR INSERT WITH CHECK (
  CASE melarc.principal_type()
    WHEN 'STAFF' THEN coalesce(current_setting('melarc.authorization_key', true), '') = 'vendor.sender_block.create'
      AND created_by = melarc.current_principal_id()
      AND lifted_by IS NULL AND lifted_tier IS NULL AND lifted_at IS NULL AND lift_reason IS NULL
      AND (
        (created_tier = 'S' AND scope = 'HUB_LOCAL' AND hub_id = ANY (melarc.authorized_hub_ids()))
        OR (created_tier = 'P' AND scope = 'PLATFORM_WIDE' AND melarc.hub_scope_mode() = 'ALL')
      )
    ELSE false
  END
);
--> statement-breakpoint
CREATE POLICY "ad_hoc_sender_block_lift_update" ON "ad_hoc_sender_block" FOR UPDATE USING (
  CASE melarc.principal_type()
    WHEN 'STAFF' THEN coalesce(current_setting('melarc.authorization_key', true), '') = 'vendor.sender_block.lift' AND lifted_at IS NULL
      AND (scope = 'PLATFORM_WIDE' OR melarc.hub_scope_mode() = 'ALL' OR hub_id = ANY (melarc.authorized_hub_ids()))
    ELSE false
  END
) WITH CHECK (
  CASE melarc.principal_type()
    WHEN 'STAFF' THEN coalesce(current_setting('melarc.authorization_key', true), '') = 'vendor.sender_block.lift'
      AND lifted_by = melarc.current_principal_id() AND lifted_at IS NOT NULL
      AND (lifted_tier = 'S' OR melarc.hub_scope_mode() = 'ALL')
    ELSE false
  END
);
--> statement-breakpoint
GRANT SELECT, INSERT ON "ad_hoc_sender_block" TO melarc_api_runtime;
--> statement-breakpoint
GRANT UPDATE ("lifted_by", "lifted_tier", "lifted_at", "lift_reason") ON "ad_hoc_sender_block" TO melarc_api_runtime;
--> statement-breakpoint

-- THE GUARD, for every writer: a block stays as it was made (who, which reach, which grounds, which reason), and a lifted block is final.
CREATE FUNCTION melarc.ad_hoc_sender_block_guard() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, pg_temp AS $$
BEGIN
  IF OLD.lifted_at IS NOT NULL
     OR NEW.id IS DISTINCT FROM OLD.id
     OR NEW.ad_hoc_sender_id IS DISTINCT FROM OLD.ad_hoc_sender_id
     OR NEW.scope IS DISTINCT FROM OLD.scope
     OR NEW.hub_id IS DISTINCT FROM OLD.hub_id
     OR NEW.grounds IS DISTINCT FROM OLD.grounds
     OR NEW.reason IS DISTINCT FROM OLD.reason
     OR NEW.created_by IS DISTINCT FROM OLD.created_by
     OR NEW.created_tier IS DISTINCT FROM OLD.created_tier
     OR NEW.created_at IS DISTINCT FROM OLD.created_at THEN
    RAISE EXCEPTION 'a block on a sender stays as it was made, and a lifted block is final'
      USING ERRCODE = '23514', CONSTRAINT = 'ad_hoc_sender_block_kept';
  END IF;
  RETURN NEW;
END
$$;
--> statement-breakpoint
ALTER FUNCTION melarc.ad_hoc_sender_block_guard() OWNER TO melarc_owner;
--> statement-breakpoint
REVOKE ALL ON FUNCTION melarc.ad_hoc_sender_block_guard() FROM PUBLIC;
--> statement-breakpoint
CREATE TRIGGER "ad_hoc_sender_block_guard" BEFORE UPDATE ON "ad_hoc_sender_block"
  FOR EACH ROW EXECUTE FUNCTION melarc.ad_hoc_sender_block_guard();
--> statement-breakpoint

-- THE BOOKING'S QUESTION: whether an active block stops this sender booking in this hub, as one boolean and nothing of a block. Staff under the key that books, for a hub the grant reaches (NULL otherwise, and
-- for no sender); then, as the system under the capability `vendor_eligibility` and as the owner (the policy of this migration that admits it, as the security hold's did in 0149 and 0175).
CREATE FUNCTION melarc.ad_hoc_sender_booking_block_open(p_sender_id uuid, p_hub_id uuid) RETURNS boolean
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, pg_temp AS $$
#variable_conflict use_column
DECLARE
  previous_type text := coalesce(pg_catalog.current_setting('melarc.principal_type', true), '');
  previous_capability text := coalesce(pg_catalog.current_setting('melarc.task_capability', true), '');
  blocked boolean;
BEGIN
  IF melarc.principal_type() <> 'STAFF'
     OR coalesce(pg_catalog.current_setting('melarc.authorization_key', true), '') <> 'pickup.request.create' THEN
    RAISE EXCEPTION 'whether a sender is blocked is read, for a booking, by staff under the key that books, and by nobody else' USING ERRCODE = '42501';
  END IF;
  IF p_sender_id IS NULL OR p_hub_id IS NULL
     OR NOT (melarc.hub_scope_mode() = 'ALL' OR p_hub_id = ANY (melarc.authorized_hub_ids())) THEN
    RETURN NULL;
  END IF;
  PERFORM pg_catalog.set_config('melarc.principal_type', 'SYSTEM', true);
  PERFORM pg_catalog.set_config('melarc.task_capability', 'vendor_eligibility', true);
  SELECT EXISTS (
    SELECT 1 FROM public.ad_hoc_sender_block AS b
     WHERE b.ad_hoc_sender_id = p_sender_id AND b.lifted_at IS NULL AND (b.scope = 'PLATFORM_WIDE' OR b.hub_id = p_hub_id)
  ) INTO blocked;
  PERFORM pg_catalog.set_config('melarc.principal_type', previous_type, true);
  PERFORM pg_catalog.set_config('melarc.task_capability', previous_capability, true);
  RETURN blocked;
END
$$;
--> statement-breakpoint
ALTER FUNCTION melarc.ad_hoc_sender_booking_block_open(uuid, uuid) OWNER TO melarc_owner;
--> statement-breakpoint
REVOKE ALL ON FUNCTION melarc.ad_hoc_sender_booking_block_open(uuid, uuid) FROM PUBLIC;
--> statement-breakpoint
GRANT EXECUTE ON FUNCTION melarc.ad_hoc_sender_booking_block_open(uuid, uuid) TO melarc_api_runtime;
