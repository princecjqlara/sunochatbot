import { receiptStorageAvailability } from './veo-receipt-capacity';
import { assertVeoDatabaseUrl } from './veo-database-scope';
import { parseStorageMetrics } from './database-resource-health';

export { parseStorageMetrics };

export async function readStorageMetrics() {
    const url = process.env.NEXT_PUBLIC_SUPABASE_URL || process.env.SUPABASE_URL, key = process.env.SUPABASE_SERVICE_ROLE_KEY;
    if (!url || !key) throw Error('Database monitoring is not configured');assertVeoDatabaseUrl(url);
    const response = await fetch(new URL('/customer/v1/privileged/metrics', url), { headers: { Authorization: 'Basic ' + Buffer.from('service_role:' + key).toString('base64') }, cache: 'no-store', redirect: 'error', signal: AbortSignal.timeout(8000) });
    if (!response.ok) throw Error('Database monitoring is temporarily unavailable');
    const body = await response.text();if (body.length > 5000000) throw Error('Unexpected monitoring response');
    return parseStorageMetrics(body);
}

/** Pause optional bulk growth, never turn a skipped import into success. */
export async function requireStorageForOptionalWork(db: any) {
    const result = await db.rpc('veo_storage_status');
    if (result.error || !result.data || result.data.optional_work_paused !== false) throw Object.assign(Error('Bulk processing is paused while database storage needs attention. Existing data remains available; check Collection health.'), { status: 503, code: 'STORAGE_ATTENTION' });
    return result.data;
}

/** Historical imports can grow faster than normal maintenance can reclaim
 * space. Reserve the warning-to-critical margin for live work and receipts.
 * Upkeep and financial calculations retain their existing pressure checks.
 */
export async function requireStorageForBulkImport(db: any) {
    const state = await requireStorageForOptionalWork(db);
    if (!Number.isSafeInteger(state.database_bytes) || state.database_bytes <= 0 || state.database_bytes >= 350_000_000) {
        throw Object.assign(Error('Historical imports are paused to reserve storage for live clients and receipts. Check Collection health or increase database capacity.'), {
            status: 503, code: 'STORAGE_ATTENTION'
        });
    }
    return state;
}

/** Small, expiring receipt photos are required sales evidence. CPU pressure,
 * stale monitoring and delayed bulk maintenance must not disable staff intake.
 * A bulk budget warning must not claim the physical disk is full. Above the
 * bulk cutoff, require fresh disk measurements with reserved free space.
 */
export async function requireStorageForReceipt(db: any) {
    const result = await db.rpc('veo_storage_status'), state = result.data;
    const capacity = receiptStorageAvailability(state);
    if (result.error || !capacity.available) {
        throw Object.assign(Error(capacity.reason === 'disk_full'
            ? 'Receipt uploads are paused because free disk space is low. Ask your supervisor to check Collection health.'
            : 'Receipt upload availability needs a successful storage check. Try again shortly or check Collection health.'), { status: 503, code: 'STORAGE_ATTENTION' });
    }
    return state;
}
