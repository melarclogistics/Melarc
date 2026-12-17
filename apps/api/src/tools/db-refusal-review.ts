import pg from 'pg';

import { postgresConnectionSettings } from '../platform/database/postgres-url.js';
import { runCli } from './database/cli.js';
import { readLocalPostgres } from './database/local-env.js';
import { buildDatabaseUrl } from './database/provisioning.js';
import {
  checkRefusalReview,
  formatRefusalReviewReport,
  isClear,
  parseRefusalReviewArguments,
} from './database/refusal-review-check.js';
import {
  assertDisposableName,
  assertLocalHost,
  assertNotDeployedEnvironment,
} from './database/safety.js';

/**
 * Which parcels stand past a refusal nobody answered (SLICE-002, the third review of Batch 6). It reads and writes nothing, and it has no flag that would. See `database/refusal-review-check.ts`.
 *
 * It connects to a database on this machine and refuses any database but `melarc_dev` and the test databases, and any environment but a local one. A deployed database is checked by its administrator with
 * the statements of `database/refusal-review-check.ts`. The exit code is 0 when it is clear, 2 when it found a parcel, and 1 on a failure.
 *
 * usage: node dist/tools/db-refusal-review.js [database]
 */
await runCli(async () => {
  const request = parseRefusalReviewArguments(process.argv.slice(2));
  // Before any connection: a name that is not a development or test database never reaches the server.
  assertDisposableName(request.database);
  assertNotDeployedEnvironment(process.env);
  const settings = readLocalPostgres();
  assertLocalHost(settings.host);

  const client = new pg.Client({
    ...postgresConnectionSettings(
      buildDatabaseUrl({
        host: settings.host,
        port: settings.port,
        user: 'postgres',
        password: settings.adminPassword,
        database: request.database,
      }),
    ),
    application_name: 'melarc-refusal-review',
    connectionTimeoutMillis: 5_000,
  });
  await client.connect();
  try {
    // A read-only transaction: whatever the statement is, nothing can be written through this connection.
    await client.query('begin read only');
    const report = await checkRefusalReview(client);
    await client.query('rollback');
    process.stdout.write(formatRefusalReviewReport(request.database, report));
    process.exitCode = isClear(report) ? 0 : 2;
  } finally {
    await client.end();
  }
});
