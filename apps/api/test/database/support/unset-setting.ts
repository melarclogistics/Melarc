/**
 * A hub setting put back to unset, for a test of the unset case: the seed now holds the delivery settings the owner approved (16 December 2026). The rows are removed as the administrator with the
 * table's guards off, in a disposable test database only; no code of the application removes a setting.
 */
interface Administrator {
  query(text: string, values?: unknown[]): Promise<unknown>;
}

export async function unsetHubSetting(
  admin: Administrator,
  hubId: string,
  key: string,
): Promise<void> {
  await admin.query('begin');
  try {
    await admin.query('set local session_replication_role = replica');
    await admin.query(`delete from hub_setting where hub_id = $1 and setting_key = $2`, [
      hubId,
      key,
    ]);
    await admin.query('commit');
  } catch (error) {
    await admin.query('rollback');
    throw error;
  }
}
