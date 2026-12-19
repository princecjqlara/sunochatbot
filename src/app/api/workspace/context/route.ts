import { NextRequest, NextResponse } from 'next/server';
import { getSessionFromRequest } from '@/lib/get-session';
import { getSupabaseAdmin } from '@/lib/supabase';
import { workspaceScope, philippineDate } from '@/lib/veo-workspace';
import { readVeoRpc } from '@/lib/veo-report-read';
import { loadVeoAccountDirectory, staffLoginReadiness } from '@/lib/veo-account-directory';
import { fetchAllSupabaseRows, SUPABASE_IN_FILTER_BATCH_SIZE } from '@/lib/supabase-pagination';
import { requestDeadline } from '@/lib/request-deadline';

export const dynamic = 'force-dynamic';
const reply = (data: any, status = 200) => NextResponse.json(data, { status, headers: { 'Cache-Control': 'no-store' } });
export async function GET(request: NextRequest) {
    try {
        const session = await getSessionFromRequest(request);
        if (!session?.user?.id) return reply({ error: 'Sign in required' }, 401);
        const scope = await workspaceScope(session.user.id, request);
        if (!scope?.launch_at) return reply({ error: 'Workspace unavailable' }, 403);
        const q = request.nextUrl.searchParams, view = q.get('view') || '', day = q.get('date') || philippineDate();
        if (!/^\d{4}-\d{2}-\d{2}$/.test(day) || day < philippineDate(new Date(scope.launch_at)) || day > philippineDate()) return reply({ error: 'Choose a Philippine work date from launch through today' }, 400);
        const data: any = { scope, accounts: [], tomorrow: [], orders: [], salary: [], submissions: [], sync: [], teams: [], capacity: null };
        const db = getSupabaseAdmin();
        // The dashboard only needs team identities. Suno's scoped report supplies
        // the active roster, song plans and earnings for the selected work date.
        if (view === 'dashboard' && ['owner', 'team_leader'].includes(scope.role)) {
            const ids = [...new Set([scope.user_id, ...scope.worker_ids])];
            data.teams = await requestDeadline(async signal => {
                const teams = [];
                for (let i = 0; i < ids.length; i += SUPABASE_IN_FILTER_BATCH_SIZE) {
                    const query = db.from('veo_teams').select('id,name,manager_id')
                        .eq('tenant_id', scope.tenant_id).in('manager_id', ids.slice(i, i + SUPABASE_IN_FILTER_BATCH_SIZE))
                        .order('id').abortSignal(signal);
                    teams.push(...await fetchAllSupabaseRows(query));
                }
                return teams;
            }, 10000, request.signal);
        }
        if (view === 'capacity') {
            const [capacity, salary, roster] = await Promise.all([
                readVeoRpc(db, 'veo_team_capacity', { p_actor: scope.user_id, p_day: day }),
                readVeoRpc(db, 'veo_salary', { p_user: scope.user_id, p_day: day }),
                loadVeoAccountDirectory(db, scope)
            ]);
            if (capacity.error || salary.error) return reply({ error: 'Capacity is temporarily unavailable' }, 503);
            data.capacity = { ...capacity.data, workforce_readiness: staffLoginReadiness(roster) };data.salary = [salary.data];
        }
        const accounts = q.get('accounts') === '1';
        if (accounts) {
            data.accounts = await loadVeoAccountDirectory(db, scope, view === 'profile');
        }
        return reply(data);
    } catch (error: any) {
        if (error.code === 'ACCOUNT_SUSPENDED') return reply({ error: error.message, code: error.code }, 403);
        const code = String(error?.code || error?.cause?.code || 'UNKNOWN');
        console.error('[WORKSPACE_CONTEXT] unavailable', { code: /^[A-Z0-9_]{1,48}$/.test(code) ? code : 'UNKNOWN' });
        return NextResponse.json({ error: 'Workspace context is temporarily unavailable. Retry shortly.' },
            { status: 503, headers: { 'Cache-Control': 'no-store', 'Retry-After': '30' } });
    }
}
