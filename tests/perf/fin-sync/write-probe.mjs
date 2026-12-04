// Ordinary row from the fixed-seed fixture; no business data, no insert fallback.
export const probeKey = 'k_0_ランチ';
export const probeSql = `update public.app_state set updated_at = clock_timestamp() where key = '${probeKey}' returning key`;
export function checkWrite(result) {
  if (result.rowCount !== 1 || result.rows[0]?.key !== probeKey)
    throw new Error('write probe must update exactly one fixture row');
}
