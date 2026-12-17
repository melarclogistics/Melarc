-- The owner's decisions of 16 December 2026 (SLICE-002, D-02-19 and D-02-38): the two delivery settings for a hub that was configured before they were approved. Forward of 0224; nothing earlier is edited. Applied as
-- melarc_migration_elevated, a member of melarc_owner (MIGRATION_AND_SEEDING.md section 5.1). No table, column, policy or grant changes: it adds rows of data, only where a hub has none. It is the pattern of 0196.
--
-- THE UPGRADE. Every hub that already has configuration (a row of hub_setting) and no row for a key in its company-wide scope is given the approved value as version 1 (the seed's plan, src/tools/seed/hub-configuration.ts, held to
-- this file by test/database/hub-settings-delivery-upgrade.db.test.ts): `delivery_reschedule_window_days` 14 and `delivery_operating_day_end` 23:59 (Africa/Accra).
--   * EXPLICIT CONFIGURATION IS PRESERVED: a hub with a row of its own for a key, a usable value or not, is left exactly as it is for that key.
--   * A HUB WITH NO CONFIGURATION AT ALL IS LEFT WITHOUT ANY, so that the seed can still run on it (the plan holds the keys). On a database migrated before it is seeded this writes nothing.
--   * THE ROWS ARE THE SYSTEM'S: `created_by` is the reserved system actor and `effective_from` the migration's own time. It may run again.
DO $$
DECLARE
  previous_type text := coalesce(pg_catalog.current_setting('melarc.principal_type', true), '');
  previous_capability text := coalesce(pg_catalog.current_setting('melarc.task_capability', true), '');
BEGIN
  PERFORM pg_catalog.set_config('melarc.principal_type', 'SYSTEM', true);
  PERFORM pg_catalog.set_config('melarc.task_capability', 'seed', true);

  INSERT INTO public.hub_setting (id, hub_id, setting_key, scope_ref, version, value, unit, effective_from, created_by)
    SELECT pg_catalog.gen_random_uuid(), h.id, k.setting_key, '', 1, k.value, k.unit,
           pg_catalog.transaction_timestamp(), melarc.reserved_system_actor_id()
      FROM public.hub AS h
     CROSS JOIN (VALUES
       ('delivery_reschedule_window_days', '14'::jsonb, 'days'),
       ('delivery_operating_day_end', '"23:59"'::jsonb, 'time of day, Africa/Accra')
     ) AS k (setting_key, value, unit)
     WHERE EXISTS (SELECT 1 FROM public.hub_setting AS any_setting WHERE any_setting.hub_id = h.id)
       AND NOT EXISTS (
         SELECT 1 FROM public.hub_setting AS own
          WHERE own.hub_id = h.id AND own.setting_key = k.setting_key AND own.scope_ref = ''
       );

  PERFORM pg_catalog.set_config('melarc.principal_type', previous_type, true);
  PERFORM pg_catalog.set_config('melarc.task_capability', previous_capability, true);
END
$$;
