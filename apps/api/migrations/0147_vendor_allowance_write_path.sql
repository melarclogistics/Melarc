-- SLICE-008, Milestone C (S8.18; the Product Owner's decision of 30 November 2026, D-08-10 option (b), D-12 retained), forward-only: the account allowance, which `0139` made read-only to everyone but the
-- creation and the seed, gains its write path for the two operations `enableVendorAllowance` and `disableVendorAllowance`, and its read for the one that shows it, `getVendorAllowance`. Applied as
-- melarc_migration_elevated, a member of melarc_owner. The allowance **records a decision and enforces nothing**: no order reads it, a vendor still pays every vendor portion before dispatch, and changing it
-- reprices, reverses and voids nothing.
--
--   * **Platform Admin at every hub, and nothing wider.** Each policy names the key of one operation and the all-hub scope of the grant (a Platform Admin's). Senior Ops, Ops Staff and Finance hold neither key; an
--     all-hub reader of vendors reads the row through the read key (`0139`), and a Platform Admin acting under an allowance key reads and changes it through the policies below.
--   * **The write is one row, four columns, in one direction for each key**: the enable key writes `ENABLED`, the disable key `DISABLED_PREPAYMENT_ONLY`, both say who decided (the caller), when and why, and the
--     reason is not blank (the table's own checks hold the whole of a decision). The creation and the seed keep their insert policies, and no `DELETE` is given: an allowance is moved, never removed.
--   * **The organisation is read under the keys too** (a second, permissive policy beside `0034`'s and `0049`'s), because the acts judge that the organisation is `ACTIVE` before they move its allowance.

CREATE POLICY "vendor_account_allowance_decide_select" ON "vendor_account_allowance" FOR SELECT USING (
  CASE melarc.principal_type()
    WHEN 'STAFF' THEN coalesce(current_setting('melarc.authorization_key', true), '') IN ('vendor.allowance.enable', 'vendor.allowance.disable')
      AND melarc.hub_scope_mode() = 'ALL'
    ELSE false
  END
);
--> statement-breakpoint
CREATE POLICY "vendor_account_allowance_decide_update" ON "vendor_account_allowance" FOR UPDATE USING (
  CASE melarc.principal_type()
    WHEN 'STAFF' THEN coalesce(current_setting('melarc.authorization_key', true), '') IN ('vendor.allowance.enable', 'vendor.allowance.disable')
      AND melarc.hub_scope_mode() = 'ALL'
    ELSE false
  END
) WITH CHECK (
  CASE melarc.principal_type()
    WHEN 'STAFF' THEN melarc.hub_scope_mode() = 'ALL'
      AND decided_by = melarc.current_principal_id() AND decided_at IS NOT NULL AND reason IS NOT NULL AND length(btrim(reason)) > 0
      AND (
        (coalesce(current_setting('melarc.authorization_key', true), '') = 'vendor.allowance.enable' AND state = 'ENABLED')
        OR (coalesce(current_setting('melarc.authorization_key', true), '') = 'vendor.allowance.disable' AND state = 'DISABLED_PREPAYMENT_ONLY')
      )
    ELSE false
  END
);
--> statement-breakpoint
GRANT UPDATE ("state", "decided_by", "decided_at", "reason") ON "vendor_account_allowance" TO melarc_api_runtime;
--> statement-breakpoint
CREATE POLICY "vendor_organization_allowance_read" ON "vendor_organization" FOR SELECT USING (
  CASE melarc.principal_type()
    WHEN 'STAFF' THEN coalesce(current_setting('melarc.authorization_key', true), '') IN ('vendor.allowance.enable', 'vendor.allowance.disable')
      AND melarc.hub_scope_mode() = 'ALL'
    ELSE false
  END
);
