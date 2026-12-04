import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { API, startStaffRoutes, type Actor, type StaffRoutes } from './support/staff-routes.js';
import { clientFor } from './support/test-database.js';

/**
 * What a request waits for before it is known who made it, against the real application and a real PostgreSQL: the table `session` and no other (migration 0156). A policy is expanded into every statement on its table, and
 * the planner takes a lock on every table such a statement names, the policies' tables included and, through their own policies, the tables of the pickups: a policy of `session` that names another table, in a subselect, makes
 * every request of every principal wait for any exclusive lock on it (a migration's, a maintenance statement's, a test's that holds one to stall a lookup), and nobody can be told who they are while one is held. The earlier
 * policies of `session` name no table (0030, 0040), and the two that migration 0149 added did, until 0156 moved their subselect into a function that is run only when the branch of the policy is.
 *
 * The tables are the ones those subselects reached: the vendor's, and the pickup request, stop and collection the policies of the vendor's tables name in their turn. The request is the signed-in staff member's read of their own
 * session, which asks nothing of any of them.
 */
const TABLES = [
  'vendor_account',
  'vendor_organization',
  'pickup_request',
  'pickup_stop',
  'collection_record',
] as const;

let routes: StaffRoutes;
let officer: Actor;

beforeAll(async () => {
  routes = await startStaffRoutes();
  officer = await routes.opsStaff();
}, 240_000);

afterAll(async () => {
  await routes.stop();
});

describe('authenticating a request waits for no table but `session` (migration 0156)', () => {
  // Break caught: a policy of `session` that names a table of another domain in a subselect, so that the lock of that table, and of those its own policies name, reaches the lookup of every session.
  it.each(TABLES)(
    'answers a signed-in staff member while %s is locked against every reader by someone else',
    async (table) => {
      const holder = clientFor(routes.database.urlFor('postgres'));
      await holder.connect();
      try {
        await holder.query('begin');
        await holder.query(`lock table ${table} in access exclusive mode`);
        const answered = await officer.client.get(`${API}/auth/session`);
        expect(answered.status, answered.text).toBe(200);
      } finally {
        await holder.query('rollback').catch(() => undefined);
        await holder.end();
      }
    },
  );
});
