-- The owner's decision D-CL53 of 6 December 2026 (OB-S1-137; SLICE-001 Stage 5): the three hub settings of S1.36 for a hub that was configured before they existed. Forward of 0195; nothing earlier is edited. This migration is applied as
-- melarc_migration_elevated, a member of melarc_owner (MIGRATION_AND_SEEDING.md section 5.1). No table, column, policy or grant changes: it adds rows of data to a table, and only where a hub has none. It is the pattern of 0098 (the receive
-- lock's idle time), for three keys.
--
-- THE DEFECT. A hub's configuration is seeded once (melarc.seed_hub_configuration refuses a second run, 0042), and `MELARC_HIGH_VALUE_TIERS`, `delivery_service_window_start` and `delivery_service_window_end` were added to the plan with S1.36
-- (migration 0110), after some databases had been seeded. On such a database an order with a declared value is refused (`SETTING_MISSING`: a band is never invented), and the first commitment of an order promises no delivery window. A fresh
-- database is seeded from the current plan and behaves correctly.
--
-- THE UPGRADE. Every hub that already has configuration (a row of hub_setting) and no row for a key in its company-wide scope is given the approved value of that key as version 1 (the values of the seed's plan, src/tools/seed/hub-configuration.ts,
-- held to this file by test/database/hub-settings-s136-upgrade.db.test.ts): the bands GH₵500 to GH₵2,000 at GH₵10 and above GH₵2,000 at GH₵20 (each band applies to a declared value strictly above its amount: D-CL53, settings.md section 7.2),
-- and the delivery window 10:00 to 16:00 (Africa/Accra).
--   * EXPLICIT CONFIGURATION IS PRESERVED. A hub that has any row of its own for a key in that scope, a usable value or not, is left exactly as it is for that key: nothing is invented over a decision (a row of this table is never changed in place: the
--     trigger of 0042). Each key is judged by itself.
--   * A HUB WITH NO CONFIGURATION AT ALL IS LEFT WITHOUT ANY. The seed refuses unless the hub's configuration tables are empty, so a row given to a hub before its seed would make the seed fail; such a hub is seeded from the plan, which holds the keys.
--     On a database that is migrated before it is seeded, this migration therefore writes nothing.
--   * THE ROWS ARE THE SYSTEM'S, as the seed's are: `created_by` is the reserved system actor and `effective_from` the migration's own time. It may run again: a second run finds every key present and writes nothing.
--
-- hub_setting is forced row-level security, written only by the seed (policy: SYSTEM under the seed capability). The migration states that context for its own statement, as melarc.seed_hub_configuration does, and puts back what it found, because
-- the run is one transaction.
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
       ('MELARC_HIGH_VALUE_TIERS', '[{"above_minor": 50000, "surcharge_minor": 1000}, {"above_minor": 200000, "surcharge_minor": 2000}]'::jsonb, 'pesewas, by band'),
       ('delivery_service_window_start', '"10:00"'::jsonb, 'time of day, Africa/Accra'),
       ('delivery_service_window_end', '"16:00"'::jsonb, 'time of day, Africa/Accra')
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
