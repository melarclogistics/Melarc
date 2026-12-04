CREATE TABLE "security_risk_hold" (
	"id" uuid PRIMARY KEY NOT NULL,
	"vendor_organization_id" uuid NOT NULL,
	"state" text DEFAULT 'OPEN' NOT NULL,
	"opened_by" uuid NOT NULL,
	"opened_at" timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
	"open_reason" text NOT NULL,
	"cleared_by" uuid,
	"cleared_at" timestamp with time zone,
	"clear_reason" text,
	CONSTRAINT "security_risk_hold_state_closed" CHECK ("security_risk_hold"."state" IN ('OPEN', 'CLEARED')),
	CONSTRAINT "security_risk_hold_open_reason_not_blank" CHECK (length(btrim("security_risk_hold"."open_reason")) > 0),
	CONSTRAINT "security_risk_hold_clear_whole" CHECK (("security_risk_hold"."state" = 'CLEARED') = ("security_risk_hold"."cleared_by" IS NOT NULL) AND ("security_risk_hold"."cleared_by" IS NULL) = ("security_risk_hold"."cleared_at" IS NULL) AND ("security_risk_hold"."cleared_by" IS NULL) = ("security_risk_hold"."clear_reason" IS NULL)),
	CONSTRAINT "security_risk_hold_clear_reason_not_blank" CHECK ("security_risk_hold"."clear_reason" IS NULL OR length(btrim("security_risk_hold"."clear_reason")) > 0)
);
--> statement-breakpoint
CREATE TABLE "vendor_suspension" (
	"id" uuid PRIMARY KEY NOT NULL,
	"vendor_organization_id" uuid NOT NULL,
	"responsible_hub_id" uuid NOT NULL,
	"grounds" text NOT NULL,
	"reason" text NOT NULL,
	"suspended_by" uuid NOT NULL,
	"suspended_tier" text NOT NULL,
	"suspended_at" timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
	"lifted_by" uuid,
	"lifted_tier" text,
	"lifted_at" timestamp with time zone,
	"lift_reason" text,
	CONSTRAINT "vendor_suspension_grounds_closed" CHECK ("vendor_suspension"."grounds" IN ('NON_PAYMENT_OVERDUE', 'SUSPECTED_FRAUD_OR_ABUSE', 'SAFETY_OR_LEGAL_VIOLATION', 'REPEATED_SERVICE_QUALITY_FAILURE')),
	CONSTRAINT "vendor_suspension_tier_closed" CHECK ("vendor_suspension"."suspended_tier" IN ('S', 'P') AND ("vendor_suspension"."lifted_tier" IS NULL OR "vendor_suspension"."lifted_tier" IN ('S', 'P'))),
	CONSTRAINT "vendor_suspension_reason_not_blank" CHECK (length(btrim("vendor_suspension"."reason")) > 0),
	CONSTRAINT "vendor_suspension_lift_whole" CHECK (("vendor_suspension"."lifted_by" IS NULL) = ("vendor_suspension"."lifted_at" IS NULL) AND ("vendor_suspension"."lifted_by" IS NULL) = ("vendor_suspension"."lifted_tier" IS NULL) AND ("vendor_suspension"."lifted_by" IS NULL) = ("vendor_suspension"."lift_reason" IS NULL)),
	CONSTRAINT "vendor_suspension_lift_reason_not_blank" CHECK ("vendor_suspension"."lift_reason" IS NULL OR length(btrim("vendor_suspension"."lift_reason")) > 0)
);
--> statement-breakpoint
CREATE TABLE "vendor_suspension_hold" (
	"id" uuid PRIMARY KEY NOT NULL,
	"vendor_suspension_id" uuid NOT NULL,
	"vendor_organization_id" uuid NOT NULL,
	"vendor_name" text NOT NULL,
	"order_id" uuid NOT NULL,
	"order_code" text NOT NULL,
	"responsible_hub_id" uuid NOT NULL,
	"custody_location" text,
	"state" text DEFAULT 'HELD' NOT NULL,
	"grounds" text NOT NULL,
	"reason" text NOT NULL,
	"created_by" uuid NOT NULL,
	"created_at" timestamp with time zone DEFAULT clock_timestamp() NOT NULL,
	"decided_by" uuid,
	"decided_at" timestamp with time zone,
	"decision_reason" text,
	CONSTRAINT "vendor_suspension_hold_state_closed" CHECK ("vendor_suspension_hold"."state" IN ('HELD', 'RESUMED', 'AUTHORIZED_EXCEPTION_DISPOSITION')),
	CONSTRAINT "vendor_suspension_hold_grounds_closed" CHECK ("vendor_suspension_hold"."grounds" IN ('NON_PAYMENT_OVERDUE', 'SUSPECTED_FRAUD_OR_ABUSE', 'SAFETY_OR_LEGAL_VIOLATION', 'REPEATED_SERVICE_QUALITY_FAILURE')),
	CONSTRAINT "vendor_suspension_hold_reason_not_blank" CHECK (length(btrim("vendor_suspension_hold"."reason")) > 0),
	CONSTRAINT "vendor_suspension_hold_decision_whole" CHECK (("vendor_suspension_hold"."decided_by" IS NULL) = ("vendor_suspension_hold"."decided_at" IS NULL) AND ("vendor_suspension_hold"."decided_by" IS NULL) = ("vendor_suspension_hold"."decision_reason" IS NULL)),
	CONSTRAINT "vendor_suspension_hold_decision_reason_not_blank" CHECK ("vendor_suspension_hold"."decision_reason" IS NULL OR length(btrim("vendor_suspension_hold"."decision_reason")) > 0),
	CONSTRAINT "vendor_suspension_hold_escalated_is_decided" CHECK ("vendor_suspension_hold"."state" <> 'AUTHORIZED_EXCEPTION_DISPOSITION' OR "vendor_suspension_hold"."decided_by" IS NOT NULL),
	CONSTRAINT "vendor_suspension_hold_custody_not_blank" CHECK ("vendor_suspension_hold"."custody_location" IS NULL OR length(btrim("vendor_suspension_hold"."custody_location")) > 0)
);
--> statement-breakpoint
ALTER TABLE "audit_event" DROP CONSTRAINT "audit_event_object_type_closed";--> statement-breakpoint
ALTER TABLE "security_risk_hold" ADD CONSTRAINT "security_risk_hold_organization_fkey" FOREIGN KEY ("vendor_organization_id") REFERENCES "public"."vendor_organization"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "vendor_suspension" ADD CONSTRAINT "vendor_suspension_organization_fkey" FOREIGN KEY ("vendor_organization_id") REFERENCES "public"."vendor_organization"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "vendor_suspension_hold" ADD CONSTRAINT "vendor_suspension_hold_suspension_fkey" FOREIGN KEY ("vendor_suspension_id") REFERENCES "public"."vendor_suspension"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "vendor_suspension_hold" ADD CONSTRAINT "vendor_suspension_hold_organization_fkey" FOREIGN KEY ("vendor_organization_id") REFERENCES "public"."vendor_organization"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "vendor_suspension_hold" ADD CONSTRAINT "vendor_suspension_hold_order_fkey" FOREIGN KEY ("order_id","responsible_hub_id") REFERENCES "public"."order"("id","responsible_hub_id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE INDEX "security_risk_hold_organization_idx" ON "security_risk_hold" USING btree ("vendor_organization_id","state");--> statement-breakpoint
CREATE INDEX "vendor_suspension_organization_idx" ON "vendor_suspension" USING btree ("vendor_organization_id");--> statement-breakpoint
CREATE UNIQUE INDEX "vendor_suspension_one_open" ON "vendor_suspension" USING btree ("vendor_organization_id") WHERE "vendor_suspension"."lifted_at" IS NULL;--> statement-breakpoint
CREATE INDEX "vendor_suspension_hold_suspension_idx" ON "vendor_suspension_hold" USING btree ("vendor_suspension_id");--> statement-breakpoint
CREATE INDEX "vendor_suspension_hold_hub_idx" ON "vendor_suspension_hold" USING btree ("responsible_hub_id","state");--> statement-breakpoint
CREATE UNIQUE INDEX "vendor_suspension_hold_one_held_per_order" ON "vendor_suspension_hold" USING btree ("order_id") WHERE "vendor_suspension_hold"."state" = 'HELD';--> statement-breakpoint
ALTER TABLE "audit_event" ADD CONSTRAINT "audit_event_object_type_closed" CHECK ("audit_event"."object_type" IN ('StaffIdentity', 'RiderIdentity', 'VendorAccount', 'VendorCredential', 'Session', 'MfaFactor', 'MfaChallenge', 'RiderSignInChallenge', 'SetupGrant', 'RecoveryRequest', 'RegisteredDevice', 'HUB', 'PickupRequest', 'AdHocSender', 'PickupManifest', 'PickupStop', 'CollectionRecord', 'CollectionHandshake', 'CollectionDispute', 'RunCustodyHandover', 'PickupIntake', 'Order', 'PayerCorrection', 'Evidence', 'RoleBundle', 'FixedPermissionPolicy', 'VendorOrganization', 'VendorPickupLocation', 'VendorAccountAllowance', 'VendorSuspension', 'VendorSuspensionHold', 'SecurityRiskHold'));
--> statement-breakpoint

-- ====================================================================================================================================================================================
-- BY HAND, in the same change (SLICE-008, Milestone D, S8.20; the Product Owner's decisions of 30 November 2026: D-08-01 only orders get a hold row, D-08-07 the vendor reads nothing of its suspension, D-08-11 the hub
-- worklist of held items). Applied as melarc_migration_elevated, a member of melarc_owner. Forward-only: nothing an earlier migration created is amended but the function of the account's lock, restated with the three keys of
-- the new acts (`CREATE OR REPLACE`, keeping its owner and its one grant).
--
--   * The three tables are owned by melarc_owner with forced row-level security; every policy is one `CASE melarc.principal_type()`; **no policy gives the vendor or a rider any row**.
--   * **A suspension's own record** is written by the key of the act that makes it and ended by the key of the act that lifts it, in the hubs of the grant (an organisation's hub), and read by those acts, by the
--     termination and by an all-hub `vendor.read`. **The tier** (`S` or `P`) is held by the policy to the scope of the grant: a Platform Admin's grant is the all-hub one, a Senior Ops' is a hub's.
--   * **A hold is made by one function only**, `melarc.create_vendor_suspension_holds`, which reads the vendor's orders as the owner under the capability `vendor_suspension` (the `order` table is read under no staff key
--     but the owner's) and writes one row for each non-terminal order; no login of the application writes a hold's creation. It is moved by three acts, each with the key and the hub of its own: **the decision** (Senior Ops of the hold's accountable
--     hub or a Platform Admin: the reason and who, the state staying `HELD`), **the escalation** (a Platform Admin: to `AUTHORIZED_EXCEPTION_DISPOSITION`) and **the reactivation** (one act: every `HELD` hold of the organisation to
--     `RESUMED`, in the hubs of the grant).
--   * **The worklist reads a hold without its reason and its maker** (D-08-11): the grant of `SELECT` to the application's login leaves out `reason` and `created_by`, so no statement of the worklist can read them.
--   * **The organisation and its account** are changed by the three acts and by no other key: the status `ACTIVE` to `SUSPENDED` by the key of the suspension, `SUSPENDED` to `ACTIVE` by the key of the lift and `SUSPENDED` to `TERMINATED`
--     by the key of the termination (all hubs), each in the hubs of the grant; the account's standing follows its organisation's. A vendor's live sessions are ended with `SUSPENDED` by the key of the suspension.
-- ====================================================================================================================================================================================

ALTER TABLE "vendor_suspension" OWNER TO melarc_owner;
--> statement-breakpoint
ALTER TABLE "vendor_suspension" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "vendor_suspension" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "vendor_suspension_hold" OWNER TO melarc_owner;
--> statement-breakpoint
ALTER TABLE "vendor_suspension_hold" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "vendor_suspension_hold" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "security_risk_hold" OWNER TO melarc_owner;
--> statement-breakpoint
ALTER TABLE "security_risk_hold" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "security_risk_hold" FORCE ROW LEVEL SECURITY;
--> statement-breakpoint

-- The organisation, read and moved under the keys of the new acts.
-- The organisation is read by the acts that suspend, lift and end its standing, and by the escalation and the security holds, **with no hub clause**, as the approval's key reads it (0034): the act judges the hub of the
-- organisation itself, so that an organisation of another hub is told as the criterion says (`AC-VSUSP-06`: `PERMISSION_DENIED`) and one that does not exist as `NOT_FOUND`. Everything the act then writes is held to the caller's
-- hubs by the policies below. **The worklist of a hub reads no organisation at all**: a hold carries the vendor's name as it was when the item was held.
CREATE POLICY "vendor_organization_suspension_read" ON "vendor_organization" FOR SELECT USING (
  CASE melarc.principal_type()
    WHEN 'STAFF' THEN coalesce(current_setting('melarc.authorization_key', true), '') IN ('vendor.suspension.create', 'vendor.suspension.lift', 'vendor.organization.terminate', 'vendor.held_parcel.escalate', 'vendor.security_hold.manage')
    ELSE false
  END
);
--> statement-breakpoint
CREATE POLICY "vendor_organization_standing_update" ON "vendor_organization" FOR UPDATE USING (
  CASE melarc.principal_type()
    WHEN 'STAFF' THEN (
        (coalesce(current_setting('melarc.authorization_key', true), '') = 'vendor.suspension.create' AND operational_status = 'ACTIVE')
        OR (coalesce(current_setting('melarc.authorization_key', true), '') = 'vendor.suspension.lift' AND operational_status = 'SUSPENDED')
        OR (coalesce(current_setting('melarc.authorization_key', true), '') = 'vendor.organization.terminate' AND operational_status = 'SUSPENDED')
      )
      AND (melarc.hub_scope_mode() = 'ALL' OR responsible_hub_id = ANY (melarc.authorized_hub_ids()))
    ELSE false
  END
) WITH CHECK (
  CASE melarc.principal_type()
    WHEN 'STAFF' THEN (
        (coalesce(current_setting('melarc.authorization_key', true), '') = 'vendor.suspension.create' AND operational_status = 'SUSPENDED')
        OR (coalesce(current_setting('melarc.authorization_key', true), '') = 'vendor.suspension.lift' AND operational_status = 'ACTIVE')
        OR (coalesce(current_setting('melarc.authorization_key', true), '') = 'vendor.organization.terminate' AND operational_status = 'TERMINATED')
      )
      AND (melarc.hub_scope_mode() = 'ALL' OR responsible_hub_id = ANY (melarc.authorized_hub_ids()))
    ELSE false
  END
);
--> statement-breakpoint

-- The account follows its organisation: read, locked and moved under the keys of the suspension and its lift, in the organisation's hubs.
CREATE POLICY "vendor_account_standing_select" ON "vendor_account" FOR SELECT USING (
  CASE melarc.principal_type()
    WHEN 'STAFF' THEN coalesce(current_setting('melarc.authorization_key', true), '') IN ('vendor.suspension.create', 'vendor.suspension.lift', 'vendor.organization.terminate')
      AND EXISTS (SELECT 1 FROM vendor_organization AS o WHERE o.id = vendor_account.vendor_organization_id AND (melarc.hub_scope_mode() = 'ALL' OR o.responsible_hub_id = ANY (melarc.authorized_hub_ids())))
    ELSE false
  END
);
--> statement-breakpoint
CREATE POLICY "vendor_account_standing_update" ON "vendor_account" FOR UPDATE USING (
  CASE melarc.principal_type()
    WHEN 'STAFF' THEN coalesce(current_setting('melarc.authorization_key', true), '') IN ('vendor.suspension.create', 'vendor.suspension.lift', 'vendor.organization.terminate')
      AND EXISTS (SELECT 1 FROM vendor_organization AS o WHERE o.id = vendor_account.vendor_organization_id AND (melarc.hub_scope_mode() = 'ALL' OR o.responsible_hub_id = ANY (melarc.authorized_hub_ids())))
    ELSE false
  END
) WITH CHECK (
  CASE melarc.principal_type()
    WHEN 'STAFF' THEN (
        (coalesce(current_setting('melarc.authorization_key', true), '') = 'vendor.suspension.create' AND status = 'SUSPENDED')
        OR (coalesce(current_setting('melarc.authorization_key', true), '') = 'vendor.suspension.lift' AND status = 'ACTIVE')
        OR (coalesce(current_setting('melarc.authorization_key', true), '') = 'vendor.organization.terminate' AND status = 'SUSPENDED')
      )
      AND EXISTS (SELECT 1 FROM vendor_organization AS o WHERE o.id = vendor_account.vendor_organization_id AND (melarc.hub_scope_mode() = 'ALL' OR o.responsible_hub_id = ANY (melarc.authorized_hub_ids())))
    ELSE false
  END
);
--> statement-breakpoint
GRANT UPDATE ("status") ON "vendor_account" TO melarc_api_runtime;
--> statement-breakpoint

-- A vendor's live sessions, seen and ended with `SUSPENDED` by the key of the suspension, for the organisation's own account and in its hubs.
CREATE POLICY "session_suspension_select" ON "session" FOR SELECT USING (
  CASE melarc.principal_type()
    WHEN 'STAFF' THEN coalesce(current_setting('melarc.authorization_key', true), '') = 'vendor.suspension.create'
      AND principal_type = 'VENDOR'
      AND EXISTS (
        SELECT 1 FROM vendor_account AS a JOIN vendor_organization AS o ON o.id = a.vendor_organization_id
         WHERE a.id = session.principal_id AND (melarc.hub_scope_mode() = 'ALL' OR o.responsible_hub_id = ANY (melarc.authorized_hub_ids()))
      )
    ELSE false
  END
);
--> statement-breakpoint
CREATE POLICY "session_suspension_update" ON "session" FOR UPDATE USING (
  CASE melarc.principal_type()
    WHEN 'STAFF' THEN coalesce(current_setting('melarc.authorization_key', true), '') = 'vendor.suspension.create'
      AND principal_type = 'VENDOR' AND terminated_at IS NULL
      AND EXISTS (
        SELECT 1 FROM vendor_account AS a JOIN vendor_organization AS o ON o.id = a.vendor_organization_id
         WHERE a.id = session.principal_id AND (melarc.hub_scope_mode() = 'ALL' OR o.responsible_hub_id = ANY (melarc.authorized_hub_ids()))
      )
    ELSE false
  END
) WITH CHECK (
  CASE melarc.principal_type()
    WHEN 'STAFF' THEN coalesce(current_setting('melarc.authorization_key', true), '') = 'vendor.suspension.create'
      AND terminated_at IS NOT NULL AND termination_reason = 'SUSPENDED'
    ELSE false
  END
);
--> statement-breakpoint

-- THE SUSPENSION'S OWN RECORD.
CREATE POLICY "vendor_suspension_select" ON "vendor_suspension" FOR SELECT USING (
  CASE melarc.principal_type()
    WHEN 'STAFF' THEN (
        (coalesce(current_setting('melarc.authorization_key', true), '') IN ('vendor.suspension.create', 'vendor.suspension.lift', 'vendor.organization.terminate')
          AND (melarc.hub_scope_mode() = 'ALL' OR responsible_hub_id = ANY (melarc.authorized_hub_ids())))
        OR (coalesce(current_setting('melarc.authorization_key', true), '') = 'vendor.read' AND melarc.hub_scope_mode() = 'ALL')
      )
    ELSE false
  END
);
--> statement-breakpoint
CREATE POLICY "vendor_suspension_create_insert" ON "vendor_suspension" FOR INSERT WITH CHECK (
  CASE melarc.principal_type()
    WHEN 'STAFF' THEN coalesce(current_setting('melarc.authorization_key', true), '') = 'vendor.suspension.create'
      AND (melarc.hub_scope_mode() = 'ALL' OR responsible_hub_id = ANY (melarc.authorized_hub_ids()))
      AND suspended_by = melarc.current_principal_id()
      AND (suspended_tier = 'S' OR melarc.hub_scope_mode() = 'ALL')
      AND lifted_by IS NULL AND lifted_at IS NULL AND lifted_tier IS NULL AND lift_reason IS NULL
    ELSE false
  END
);
--> statement-breakpoint
CREATE POLICY "vendor_suspension_lift_update" ON "vendor_suspension" FOR UPDATE USING (
  CASE melarc.principal_type()
    WHEN 'STAFF' THEN coalesce(current_setting('melarc.authorization_key', true), '') = 'vendor.suspension.lift' AND lifted_at IS NULL
      AND (melarc.hub_scope_mode() = 'ALL' OR responsible_hub_id = ANY (melarc.authorized_hub_ids()))
    ELSE false
  END
) WITH CHECK (
  CASE melarc.principal_type()
    WHEN 'STAFF' THEN coalesce(current_setting('melarc.authorization_key', true), '') = 'vendor.suspension.lift'
      AND lifted_by = melarc.current_principal_id() AND lifted_at IS NOT NULL
      AND (lifted_tier = 'S' OR melarc.hub_scope_mode() = 'ALL')
      AND (melarc.hub_scope_mode() = 'ALL' OR responsible_hub_id = ANY (melarc.authorized_hub_ids()))
    ELSE false
  END
);
--> statement-breakpoint
GRANT SELECT, INSERT ON "vendor_suspension" TO melarc_api_runtime;
--> statement-breakpoint
GRANT UPDATE ("lifted_by", "lifted_tier", "lifted_at", "lift_reason") ON "vendor_suspension" TO melarc_api_runtime;
--> statement-breakpoint

-- THE HOLDS.
CREATE POLICY "vendor_suspension_hold_select" ON "vendor_suspension_hold" FOR SELECT USING (
  CASE melarc.principal_type()
    WHEN 'STAFF' THEN (
        (coalesce(current_setting('melarc.authorization_key', true), '') = 'vendor.held_parcel.decide' AND (melarc.hub_scope_mode() = 'ALL' OR responsible_hub_id = ANY (melarc.authorized_hub_ids())))
        OR (coalesce(current_setting('melarc.authorization_key', true), '') IN ('vendor.held_parcel.escalate', 'vendor.organization.terminate', 'vendor.read') AND melarc.hub_scope_mode() = 'ALL')
        OR (coalesce(current_setting('melarc.authorization_key', true), '') IN ('vendor.suspension.create', 'vendor.suspension.lift') AND EXISTS (SELECT 1 FROM vendor_organization AS o WHERE o.id = vendor_organization_id AND (melarc.hub_scope_mode() = 'ALL' OR o.responsible_hub_id = ANY (melarc.authorized_hub_ids()))))
      )
    WHEN 'SYSTEM' THEN melarc.task_capability() = 'vendor_suspension' AND current_user = 'melarc_owner'
    ELSE false
  END
);
--> statement-breakpoint
CREATE POLICY "vendor_suspension_hold_system_insert" ON "vendor_suspension_hold" FOR INSERT WITH CHECK (
  CASE melarc.principal_type()
    WHEN 'SYSTEM' THEN melarc.task_capability() = 'vendor_suspension' AND current_user = 'melarc_owner'
      AND state = 'HELD' AND decided_by IS NULL AND decided_at IS NULL AND decision_reason IS NULL
    ELSE false
  END
);
--> statement-breakpoint
CREATE POLICY "vendor_suspension_hold_decide_update" ON "vendor_suspension_hold" FOR UPDATE USING (
  CASE melarc.principal_type()
    WHEN 'STAFF' THEN coalesce(current_setting('melarc.authorization_key', true), '') = 'vendor.held_parcel.decide' AND state = 'HELD'
      AND (melarc.hub_scope_mode() = 'ALL' OR responsible_hub_id = ANY (melarc.authorized_hub_ids()))
    ELSE false
  END
) WITH CHECK (
  CASE melarc.principal_type()
    WHEN 'STAFF' THEN coalesce(current_setting('melarc.authorization_key', true), '') = 'vendor.held_parcel.decide' AND state = 'HELD'
      AND decided_by = melarc.current_principal_id() AND decided_at IS NOT NULL AND decision_reason IS NOT NULL
    ELSE false
  END
);
--> statement-breakpoint
CREATE POLICY "vendor_suspension_hold_escalate_update" ON "vendor_suspension_hold" FOR UPDATE USING (
  CASE melarc.principal_type()
    WHEN 'STAFF' THEN coalesce(current_setting('melarc.authorization_key', true), '') = 'vendor.held_parcel.escalate' AND state = 'HELD' AND melarc.hub_scope_mode() = 'ALL'
    ELSE false
  END
) WITH CHECK (
  CASE melarc.principal_type()
    WHEN 'STAFF' THEN coalesce(current_setting('melarc.authorization_key', true), '') = 'vendor.held_parcel.escalate' AND state = 'AUTHORIZED_EXCEPTION_DISPOSITION'
      AND decided_by = melarc.current_principal_id() AND decided_at IS NOT NULL AND decision_reason IS NOT NULL
    ELSE false
  END
);
--> statement-breakpoint
CREATE POLICY "vendor_suspension_hold_lift_update" ON "vendor_suspension_hold" FOR UPDATE USING (
  CASE melarc.principal_type()
    WHEN 'STAFF' THEN coalesce(current_setting('melarc.authorization_key', true), '') = 'vendor.suspension.lift' AND state = 'HELD' AND EXISTS (SELECT 1 FROM vendor_organization AS o WHERE o.id = vendor_organization_id AND (melarc.hub_scope_mode() = 'ALL' OR o.responsible_hub_id = ANY (melarc.authorized_hub_ids())))
    ELSE false
  END
) WITH CHECK (
  CASE melarc.principal_type()
    WHEN 'STAFF' THEN coalesce(current_setting('melarc.authorization_key', true), '') = 'vendor.suspension.lift' AND state = 'RESUMED' AND EXISTS (SELECT 1 FROM vendor_organization AS o WHERE o.id = vendor_organization_id AND (melarc.hub_scope_mode() = 'ALL' OR o.responsible_hub_id = ANY (melarc.authorized_hub_ids())))
    ELSE false
  END
);
--> statement-breakpoint
-- The login reads a hold **without its reason and its maker** (D-08-11), and writes a decision's four columns; the creation is the function's alone.
GRANT SELECT ("id", "vendor_suspension_id", "vendor_organization_id", "vendor_name", "order_id", "order_code", "responsible_hub_id", "custody_location", "state", "grounds", "created_at", "decided_by", "decided_at", "decision_reason") ON "vendor_suspension_hold" TO melarc_api_runtime;
--> statement-breakpoint
GRANT UPDATE ("state", "decided_by", "decided_at", "decision_reason") ON "vendor_suspension_hold" TO melarc_api_runtime;
--> statement-breakpoint

-- THE VENDOR-LEVEL SECURITY HOLDS: a Platform Admin's, read by an all-hub reader of vendors, and by the eligibility's one function.
CREATE POLICY "security_risk_hold_select" ON "security_risk_hold" FOR SELECT USING (
  CASE melarc.principal_type()
    WHEN 'STAFF' THEN coalesce(current_setting('melarc.authorization_key', true), '') IN ('vendor.read', 'vendor.security_hold.manage') AND melarc.hub_scope_mode() = 'ALL'
    WHEN 'SYSTEM' THEN melarc.task_capability() = 'vendor_eligibility' AND current_user = 'melarc_owner'
    ELSE false
  END
);
--> statement-breakpoint
CREATE POLICY "security_risk_hold_open_insert" ON "security_risk_hold" FOR INSERT WITH CHECK (
  CASE melarc.principal_type()
    WHEN 'STAFF' THEN coalesce(current_setting('melarc.authorization_key', true), '') = 'vendor.security_hold.manage' AND melarc.hub_scope_mode() = 'ALL'
      AND state = 'OPEN' AND opened_by = melarc.current_principal_id() AND cleared_by IS NULL
    ELSE false
  END
);
--> statement-breakpoint
CREATE POLICY "security_risk_hold_clear_update" ON "security_risk_hold" FOR UPDATE USING (
  CASE melarc.principal_type()
    WHEN 'STAFF' THEN coalesce(current_setting('melarc.authorization_key', true), '') = 'vendor.security_hold.manage' AND melarc.hub_scope_mode() = 'ALL' AND state = 'OPEN'
    ELSE false
  END
) WITH CHECK (
  CASE melarc.principal_type()
    WHEN 'STAFF' THEN coalesce(current_setting('melarc.authorization_key', true), '') = 'vendor.security_hold.manage' AND state = 'CLEARED'
      AND cleared_by = melarc.current_principal_id() AND cleared_at IS NOT NULL AND clear_reason IS NOT NULL
    ELSE false
  END
);
--> statement-breakpoint
GRANT SELECT, INSERT ON "security_risk_hold" TO melarc_api_runtime;
--> statement-breakpoint
GRANT UPDATE ("state", "cleared_by", "cleared_at", "clear_reason") ON "security_risk_hold" TO melarc_api_runtime;
--> statement-breakpoint

-- The account's lock, restated with the keys of the new acts (migration 0034): it locks the account row and binds the transaction to it; everything else is as it was.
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
     OR coalesce(pg_catalog.current_setting('melarc.authorization_key', true), '') NOT IN ('vendor.organization.approve', 'vendor.credential.recover', 'vendor.suspension.create', 'vendor.suspension.lift', 'vendor.organization.terminate') THEN
    RAISE EXCEPTION 'the facts an act reads under a vendor credential''s lock are read by the keys that decide, recover, suspend, reactivate and terminate a vendor alone' USING ERRCODE = '42501';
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
