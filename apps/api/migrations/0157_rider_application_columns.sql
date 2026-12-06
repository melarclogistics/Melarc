-- S9.5 (SLICE-009, Milestone A; state-machines.md section 27; domain-model.md sections 3.9 and 6.8), forward-only: nothing an earlier migration created is amended but the two constraints the generated part
-- replaces below. Applied as melarc_migration_elevated. This file is the generated part (drizzle-kit, from src/staff/rider-identity.schema.ts and src/platform/database/schema/reference-data.ts), with the hand edits
-- named here; the write path (policies, guards, grants, the names function and the fixture) is migration 0158 and the phone rule between a rider and an ad-hoc sender is 0159.
--
-- THE APPLICATION OF A RIDER (the Product Owner's decision of 4 December 2026, D-09-02 option (a)): `PENDING_APPROVAL` and `REJECTED` join the one status, and the row says who made the rider and who decided it
-- (`created_by`, `approved_by`, `decided_at`, `decision_reason_code`), as a staff identity does (0016, 0029). A checker and a moment exactly when the rider has left pending; a reason exactly on a rejection; a pending or a
-- rejected rider holds no PIN and no lockout. No foreign key: the reserved system actor, which the seed's riders hold as both actors, is no identity of any table.
--
-- THE RIDERS THAT EXIST BEFORE THIS (the non-production fixture alone: no operation has made a rider, and the fixture is refused in production) are ACTIVE and take the reserved system actor as both their maker and their
-- checker and the moment of this migration as the moment of the decision. The columns are added with a default that gives those rows their values, with no `UPDATE` of a table whose rows row-level security forces; the defaults
-- are dropped in the same migration, so that every writer after it says who it is.
--
-- THE PHONE has one current holder: the unique index no longer covers a `REJECTED` rider, whose number is released (a rejected application is history and a business correction is a new application).
-- The reason domain `RIDER_PROFILE_REJECTION` joins the closed set of `reason_code`; its two codes are seeded by the repeatable seed (src/tools/seed/reasons.ts) and are drafts for the Product Owner.
ALTER TABLE "reason_code" DROP CONSTRAINT "reason_code_domain_closed";--> statement-breakpoint
ALTER TABLE "reason_code" DROP CONSTRAINT "reason_code_operations_by_domain";--> statement-breakpoint
ALTER TABLE "rider_identity" DROP CONSTRAINT "rider_identity_status_closed";--> statement-breakpoint
DROP INDEX "rider_identity_phone_key";--> statement-breakpoint
ALTER TABLE "rider_identity" ADD COLUMN "created_by" uuid NOT NULL DEFAULT melarc.reserved_system_actor_id();--> statement-breakpoint
ALTER TABLE "rider_identity" ADD COLUMN "approved_by" uuid DEFAULT melarc.reserved_system_actor_id();--> statement-breakpoint
ALTER TABLE "rider_identity" ADD COLUMN "decided_at" timestamp with time zone DEFAULT pg_catalog.now();--> statement-breakpoint
ALTER TABLE "rider_identity" ADD COLUMN "decision_reason_code" text;--> statement-breakpoint
ALTER TABLE "rider_identity" ALTER COLUMN "created_by" DROP DEFAULT;--> statement-breakpoint
ALTER TABLE "rider_identity" ALTER COLUMN "approved_by" DROP DEFAULT;--> statement-breakpoint
ALTER TABLE "rider_identity" ALTER COLUMN "decided_at" DROP DEFAULT;--> statement-breakpoint
CREATE UNIQUE INDEX "rider_identity_phone_key" ON "rider_identity" USING btree ("phone") WHERE "rider_identity"."status" <> 'REJECTED';--> statement-breakpoint
ALTER TABLE "reason_code" ADD CONSTRAINT "reason_code_domain_closed" CHECK ("reason_code"."domain" IN ('DELIVERY_FAILURE', 'RECIPIENT_CONTACT', 'PICKUP_STOP_SKIP', 'HANDOFF_FAILURE', 'PICKUP_CANCELLATION', 'PICKUP_FAILURE', 'PICKUP_SHORT_COUNT', 'PICKUP_CARRYOVER', 'PICKUP_OVER_COUNT', 'SESSION_REVOCATION', 'STAFF_PROFILE_REJECTION', 'STAFF_MFA_RESET', 'CREDENTIAL_ADMINISTRATION', 'RIDER_DEVICE_REPLACEMENT', 'RIDER_DEVICE_REVOCATION', 'RIDER_PROFILE_REJECTION'));--> statement-breakpoint
ALTER TABLE "reason_code" ADD CONSTRAINT "reason_code_operations_by_domain" CHECK (("reason_code"."domain" IN ('SESSION_REVOCATION', 'STAFF_PROFILE_REJECTION', 'STAFF_MFA_RESET', 'CREDENTIAL_ADMINISTRATION', 'RIDER_DEVICE_REPLACEMENT', 'RIDER_DEVICE_REVOCATION', 'RIDER_PROFILE_REJECTION') AND "reason_code"."permitted_operations" IS NOT NULL AND cardinality("reason_code"."permitted_operations") >= 1 AND "reason_code"."permitted_operations"::text ~ '^\{[A-Za-z][A-Za-z0-9]*(#[A-Z][A-Z_]*)?(,[A-Za-z][A-Za-z0-9]*(#[A-Z][A-Z_]*)?)*\}$') OR ("reason_code"."domain" NOT IN ('SESSION_REVOCATION', 'STAFF_PROFILE_REJECTION', 'STAFF_MFA_RESET', 'CREDENTIAL_ADMINISTRATION', 'RIDER_DEVICE_REPLACEMENT', 'RIDER_DEVICE_REVOCATION', 'RIDER_PROFILE_REJECTION') AND "reason_code"."permitted_operations" IS NULL));--> statement-breakpoint
ALTER TABLE "rider_identity" ADD CONSTRAINT "rider_identity_decision_whole" CHECK (("rider_identity"."approved_by" IS NOT NULL) = ("rider_identity"."status" <> 'PENDING_APPROVAL')
        AND ("rider_identity"."decided_at" IS NOT NULL) = ("rider_identity"."approved_by" IS NOT NULL));--> statement-breakpoint
ALTER TABLE "rider_identity" ADD CONSTRAINT "rider_identity_rejection_has_reason" CHECK (("rider_identity"."decision_reason_code" IS NOT NULL) = ("rider_identity"."status" = 'REJECTED'));--> statement-breakpoint
ALTER TABLE "rider_identity" ADD CONSTRAINT "rider_identity_reason_not_blank" CHECK ("rider_identity"."decision_reason_code" IS NULL OR length(btrim("rider_identity"."decision_reason_code")) > 0);--> statement-breakpoint
ALTER TABLE "rider_identity" ADD CONSTRAINT "rider_identity_unapproved_holds_nothing" CHECK ("rider_identity"."status" NOT IN ('PENDING_APPROVAL', 'REJECTED')
        OR ("rider_identity"."pin_hash" IS NULL AND "rider_identity"."failed_attempt_count" = 0 AND "rider_identity"."locked_until" IS NULL));--> statement-breakpoint
ALTER TABLE "rider_identity" ADD CONSTRAINT "rider_identity_status_closed" CHECK ("rider_identity"."status" IN ('PENDING_APPROVAL', 'ACTIVE', 'INACTIVE', 'TEMPORARILY_UNAVAILABLE', 'SUSPENDED', 'OFFBOARDED', 'REJECTED'));