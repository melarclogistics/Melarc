-- S9.27 (SLICE-009, Milestone D; contract 5.137.0; domain-model.md sections 3.9 and 6.8.2; state-machines.md section 28; the Product Owner's decision D-09-09 of 5 December 2026), forward-only: nothing an earlier migration created is amended but the three constraints of `reason_code` and
-- `audit_event` that the generated part replaces below. Applied as melarc_migration_elevated. This file is the generated part (drizzle-kit, from src/staff/bundle-change.schema.ts, src/platform/database/schema/reference-data.ts and src/platform/audit/audit-vocabulary.ts), with the hand edits named here (the
-- owner and row-level security of the new table, at its end); the write path (the grants, the policies, the guards, the keys, the session arm and the functions) is migration 0168.
--
-- THE BUNDLE CHANGE is one human decision on one staff member's assigned bundle: the person, the bundle in force when it was proposed, the bundle proposed, a reason code, the proposer and, once decided, the decider and the moment. At most one is `PROPOSED` for a person (a partial unique
-- index), a decision is whole (a decider and a moment exactly when the change has left `PROPOSED`), the two bundles differ, and **nobody proposes or decides a change on their own account** (`bundle_change_not_on_oneself`: D-09-21, open, so the specifications' silence is read as not enabled, for every writer).
-- THE REASON DOMAIN `BUNDLE_CHANGE` joins the closed set of `reason_code`; its three codes are seeded by the repeatable seed (src/tools/seed/reasons.ts) and are drafts for the Product Owner (D-09-04). THE AUDIT OBJECT TYPE `BundleChange` joins the closed set of `audit_event`.
CREATE TABLE "bundle_change" (
	"id" uuid PRIMARY KEY DEFAULT gen_random_uuid() NOT NULL,
	"staff_identity_id" uuid NOT NULL,
	"from_role_bundle_id" uuid NOT NULL,
	"to_role_bundle_id" uuid NOT NULL,
	"state" text DEFAULT 'PROPOSED' NOT NULL,
	"proposed_by" uuid NOT NULL,
	"approved_by" uuid,
	"reason_code" text NOT NULL,
	"proposed_at" timestamp with time zone DEFAULT now() NOT NULL,
	"decided_at" timestamp with time zone,
	CONSTRAINT "bundle_change_state_closed" CHECK ("bundle_change"."state" IN ('PROPOSED', 'APPROVED', 'REJECTED')),
	CONSTRAINT "bundle_change_bundles_differ" CHECK ("bundle_change"."from_role_bundle_id" <> "bundle_change"."to_role_bundle_id"),
	CONSTRAINT "bundle_change_decision_whole" CHECK (("bundle_change"."approved_by" IS NOT NULL) = ("bundle_change"."state" <> 'PROPOSED') AND ("bundle_change"."decided_at" IS NOT NULL) = ("bundle_change"."approved_by" IS NOT NULL)),
	CONSTRAINT "bundle_change_reason_not_blank" CHECK (length(btrim("bundle_change"."reason_code")) > 0),
	CONSTRAINT "bundle_change_not_on_oneself" CHECK ("bundle_change"."proposed_by" <> "bundle_change"."staff_identity_id" AND ("bundle_change"."approved_by" IS NULL OR "bundle_change"."approved_by" <> "bundle_change"."staff_identity_id"))
);
--> statement-breakpoint
ALTER TABLE "reason_code" DROP CONSTRAINT "reason_code_domain_closed";--> statement-breakpoint
ALTER TABLE "reason_code" DROP CONSTRAINT "reason_code_operations_by_domain";--> statement-breakpoint
ALTER TABLE "audit_event" DROP CONSTRAINT "audit_event_object_type_closed";--> statement-breakpoint
ALTER TABLE "bundle_change" ADD CONSTRAINT "bundle_change_person_fkey" FOREIGN KEY ("staff_identity_id") REFERENCES "public"."staff_identity"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "bundle_change" ADD CONSTRAINT "bundle_change_from_fkey" FOREIGN KEY ("from_role_bundle_id") REFERENCES "public"."role_bundle"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "bundle_change" ADD CONSTRAINT "bundle_change_to_fkey" FOREIGN KEY ("to_role_bundle_id") REFERENCES "public"."role_bundle"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "bundle_change" ADD CONSTRAINT "bundle_change_proposer_fkey" FOREIGN KEY ("proposed_by") REFERENCES "public"."staff_identity"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
ALTER TABLE "bundle_change" ADD CONSTRAINT "bundle_change_decider_fkey" FOREIGN KEY ("approved_by") REFERENCES "public"."staff_identity"("id") ON DELETE restrict ON UPDATE no action;--> statement-breakpoint
CREATE UNIQUE INDEX "bundle_change_one_open_per_person" ON "bundle_change" USING btree ("staff_identity_id") WHERE "bundle_change"."state" = 'PROPOSED';--> statement-breakpoint
CREATE INDEX "bundle_change_person_idx" ON "bundle_change" USING btree ("staff_identity_id","proposed_at");--> statement-breakpoint
ALTER TABLE "reason_code" ADD CONSTRAINT "reason_code_domain_closed" CHECK ("reason_code"."domain" IN ('DELIVERY_FAILURE', 'RECIPIENT_CONTACT', 'PICKUP_STOP_SKIP', 'HANDOFF_FAILURE', 'PICKUP_CANCELLATION', 'PICKUP_FAILURE', 'PICKUP_SHORT_COUNT', 'PICKUP_CARRYOVER', 'PICKUP_OVER_COUNT', 'SESSION_REVOCATION', 'STAFF_PROFILE_REJECTION', 'STAFF_MFA_RESET', 'CREDENTIAL_ADMINISTRATION', 'RIDER_DEVICE_REPLACEMENT', 'RIDER_DEVICE_REVOCATION', 'RIDER_PROFILE_REJECTION', 'BUNDLE_CHANGE'));--> statement-breakpoint
ALTER TABLE "reason_code" ADD CONSTRAINT "reason_code_operations_by_domain" CHECK (("reason_code"."domain" IN ('SESSION_REVOCATION', 'STAFF_PROFILE_REJECTION', 'STAFF_MFA_RESET', 'CREDENTIAL_ADMINISTRATION', 'RIDER_DEVICE_REPLACEMENT', 'RIDER_DEVICE_REVOCATION', 'RIDER_PROFILE_REJECTION', 'BUNDLE_CHANGE') AND "reason_code"."permitted_operations" IS NOT NULL AND cardinality("reason_code"."permitted_operations") >= 1 AND "reason_code"."permitted_operations"::text ~ '^\{[A-Za-z][A-Za-z0-9]*(#[A-Z][A-Z_]*)?(,[A-Za-z][A-Za-z0-9]*(#[A-Z][A-Z_]*)?)*\}$') OR ("reason_code"."domain" NOT IN ('SESSION_REVOCATION', 'STAFF_PROFILE_REJECTION', 'STAFF_MFA_RESET', 'CREDENTIAL_ADMINISTRATION', 'RIDER_DEVICE_REPLACEMENT', 'RIDER_DEVICE_REVOCATION', 'RIDER_PROFILE_REJECTION', 'BUNDLE_CHANGE') AND "reason_code"."permitted_operations" IS NULL));--> statement-breakpoint
ALTER TABLE "audit_event" ADD CONSTRAINT "audit_event_object_type_closed" CHECK ("audit_event"."object_type" IN ('StaffIdentity', 'RiderIdentity', 'VendorAccount', 'VendorCredential', 'Session', 'MfaFactor', 'MfaChallenge', 'RiderSignInChallenge', 'SetupGrant', 'RecoveryRequest', 'RegisteredDevice', 'HUB', 'PickupRequest', 'AdHocSender', 'PickupManifest', 'PickupStop', 'CollectionRecord', 'CollectionHandshake', 'CollectionDispute', 'RunCustodyHandover', 'PickupIntake', 'Order', 'PayerCorrection', 'Evidence', 'RoleBundle', 'FixedPermissionPolicy', 'VendorOrganization', 'VendorPickupLocation', 'VendorAccountAllowance', 'VendorSuspension', 'VendorSuspensionHold', 'SecurityRiskHold', 'BundleChange'));
--> statement-breakpoint
ALTER TABLE "bundle_change" OWNER TO melarc_owner;
--> statement-breakpoint
ALTER TABLE "bundle_change" ENABLE ROW LEVEL SECURITY;
--> statement-breakpoint
ALTER TABLE "bundle_change" FORCE ROW LEVEL SECURITY;
