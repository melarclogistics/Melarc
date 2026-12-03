-- SLICE-008, Milestone B (S8.14; contract 5.126.0; the owner's order of 30 November 2026), forward-only: the saved pickup location, which `0045` made read-only to the API, gains its write path for the four
-- operations `createVendorPickupLocation`, `updateVendorPickupLocation`, `setDefaultVendorPickupLocation` and `deactivateVendorPickupLocation`. Applied as melarc_migration_elevated, a member of melarc_owner.
-- Nothing an earlier migration created is amended: the one-default index, the rule that a default is active and the address check of `0045` hold every writer and are the rules the operations lean on.
--
--   * **Two policies and two grants, and nothing wider.** The API holds `INSERT`, and `UPDATE` of five columns (the label, the location, the default flag, the standing and the two columns that say who changed it and
--     when): the organisation, the maker and the moment of creation are never written again by any login the application uses, and there is no `DELETE` (a location is retired, never deleted: domain-model.md section 8).
--   * **Both policies name the key of the operation** (`vendor.pickup_location.manage`) and the owner of the location: a STAFF context writes the locations of an organisation **it can see under that key** (the
--     organisation's own read policy for the key, `0049`, holds the hub of the grant, so the hub is held here without a second statement), and a VENDOR context the locations of its own organisation. An
--     organisation that is not `ACTIVE` takes no new location for staff; a vendor's own session exists only for an organisation that was approved.
--   * **A creation writes an active location by the caller, with no change recorded**, and **a change records its maker and its moment** (`updated_by` the caller, `updated_at` set): the check of the policy refuses
--     a change that does not say who made it.
CREATE POLICY "vendor_pickup_location_manage_insert" ON "vendor_pickup_location" FOR INSERT WITH CHECK (
  CASE melarc.principal_type()
    WHEN 'STAFF' THEN current_setting('melarc.authorization_key', true) = 'vendor.pickup_location.manage'
      AND active AND created_by = melarc.current_principal_id() AND updated_by IS NULL AND updated_at IS NULL
      AND EXISTS (SELECT 1 FROM vendor_organization AS o WHERE o.id = vendor_pickup_location.vendor_organization_id AND o.operational_status = 'ACTIVE')
    WHEN 'VENDOR' THEN current_setting('melarc.authorization_key', true) = 'vendor.pickup_location.manage'
      AND active AND created_by = melarc.current_principal_id() AND updated_by IS NULL AND updated_at IS NULL
      AND vendor_organization_id = melarc.current_vendor_organization_id()
    ELSE false
  END
);
--> statement-breakpoint
CREATE POLICY "vendor_pickup_location_manage_update" ON "vendor_pickup_location" FOR UPDATE USING (
  CASE melarc.principal_type()
    WHEN 'STAFF' THEN current_setting('melarc.authorization_key', true) = 'vendor.pickup_location.manage'
      AND EXISTS (SELECT 1 FROM vendor_organization AS o WHERE o.id = vendor_pickup_location.vendor_organization_id)
    WHEN 'VENDOR' THEN current_setting('melarc.authorization_key', true) = 'vendor.pickup_location.manage'
      AND vendor_organization_id = melarc.current_vendor_organization_id()
    ELSE false
  END
) WITH CHECK (
  CASE melarc.principal_type()
    WHEN 'STAFF' THEN current_setting('melarc.authorization_key', true) = 'vendor.pickup_location.manage'
      AND updated_by = melarc.current_principal_id() AND updated_at IS NOT NULL
      AND EXISTS (SELECT 1 FROM vendor_organization AS o WHERE o.id = vendor_pickup_location.vendor_organization_id)
    WHEN 'VENDOR' THEN current_setting('melarc.authorization_key', true) = 'vendor.pickup_location.manage'
      AND updated_by = melarc.current_principal_id() AND updated_at IS NOT NULL
      AND vendor_organization_id = melarc.current_vendor_organization_id()
    ELSE false
  END
);
--> statement-breakpoint
GRANT INSERT ON "vendor_pickup_location" TO melarc_api_runtime;
--> statement-breakpoint
GRANT UPDATE ("label", "location", "is_default", "active", "updated_by", "updated_at") ON "vendor_pickup_location" TO melarc_api_runtime;
--> statement-breakpoint
-- The vendor's own events (S8.15): the four `vendor.pickup_location.*` events of an act the vendor makes in its own session, written in the same transaction as the act. A second, permissive policy beside the ones of `0006` to
-- `0072`, as `0084` to `0113` add theirs: the arm binds the key of the operation, the actor to the session's own account and surface, the object to a saved location and the event to the vendor's own organisation, and it
-- admits no other event. The Staff arm of the base policy already writes the same events for an officer.
CREATE POLICY "audit_event_insert_vendor_location" ON "audit_event" FOR INSERT WITH CHECK (
  CASE melarc.principal_type()
    WHEN 'VENDOR' THEN actor_type = 'VENDOR_ACCOUNT' AND actor_id = melarc.current_principal_id() AND surface_context = 'VENDOR_PWA'
      AND coalesce(current_setting('melarc.authorization_key', true), '') = 'vendor.pickup_location.manage'
      AND event_code IN ('vendor.pickup_location.created', 'vendor.pickup_location.updated', 'vendor.pickup_location.default_changed', 'vendor.pickup_location.deactivated')
      AND object_type = 'VendorPickupLocation' AND vendor_organization_id = melarc.current_vendor_organization_id()
      AND outcome = 'SUCCEEDED' AND enhanced = false
    ELSE false
  END
);
