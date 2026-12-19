'use client';
import { useState } from 'react';
import Link from 'next/link';

export type DashboardTeam = { id: string; name: string; manager_id: string };
type Staff = {
    user_id: string; name: string; role: string; parent_id?: string | null;
    working: number; revisions: number; day_sent: number; capacity: number | null; quota: number | null;
    money: { currency: string; commission_minor: number }[];
};
const money = (amount: number, currency: string) =>
    new Intl.NumberFormat('en-PH', { style: 'currency', currency }).format(amount / 100);

export default function VeoTeamsDashboard({ teams: roster, staff, linkHref = href => href }: {
    teams: DashboardTeam[]; staff: Staff[]; linkHref?: (href: string) => string;
}) {
    const [leader, setLeader] = useState('');
    const accounts = new Map(staff.map(person => [person.user_id, person]));
    const leaders = staff.filter(person => person.role === 'team_leader');
    const selected = leaders.some(person => person.user_id === leader) ? leader : '';
    const teams = roster.filter(team => {
        const supervisor = accounts.get(team.manager_id);
        return supervisor && (!selected || supervisor.user_id === selected || supervisor.parent_id === selected);
    });
    // Managers and working team leaders belong to their own team. Counting
    // a manager under their parent as well would duplicate work and earnings.
    const bySupervisor = new Map<string, Staff[]>();
    for (const person of staff) {
        const worksDirectly = person.working || person.revisions || person.day_sent || person.capacity != null || person.money.length;
        if (person.role === 'owner' || (person.role === 'team_leader' && !worksDirectly)) continue;
        const supervisor = person.role === 'member' ? person.parent_id : person.user_id;
        if (!supervisor) continue;
        const members = bySupervisor.get(supervisor) ?? [];
        members.push(person);
        bySupervisor.set(supervisor, members);
    }
    const count = teams.reduce((total, team) => total + (bySupervisor.get(team.manager_id)?.length || 0), 0);
    return <section className="space-y-5">
        <div className="grid gap-3 sm:grid-cols-3">{[['Team leaders', leaders.length], ['Teams', teams.length], ['Song staff', count]].map(([title, count]) => <div key={title} className="rounded border bg-white p-5"><p className="text-sm text-slate-500">{title}</p><p className="text-3xl font-bold mt-2">{count}</p></div>)}</div>
        <div className="flex flex-wrap justify-between gap-3 items-center"><h2 className="text-xl font-bold">Team results and song capacity</h2><label className="text-sm">Team leader<select className="border rounded p-2 ml-2" value={selected} onChange={e => setLeader(e.target.value)}><option value="">All branches</option>{leaders.map(a => <option key={a.user_id} value={a.user_id}>{a.name}</option>)}</select></label></div>
        <p className="text-sm text-slate-600">A team can be run by its team leader alone. Members can report directly to the team leader; adding a manager is optional.</p>
        {!teams.length && <div className="rounded border bg-white p-6"><p>No teams in this branch yet.</p><Link className="inline-block underline mt-3" href={linkHref('/dashboard/workspace?view=accounts')}>Open Accounts &amp; teams</Link></div>}
        <div className="grid gap-5 xl:grid-cols-2">{teams.map(team => {
            const supervisor = accounts.get(team.manager_id)!;
            const direct = supervisor.role === 'team_leader';
            const head = accounts.get(supervisor.parent_id || '');
            const members = bySupervisor.get(team.manager_id) ?? [];
            const totals = new Map<string, number>();
            for (const person of members) for (const entry of person.money) {
                totals.set(entry.currency, (totals.get(entry.currency) || 0) + Number(entry.commission_minor));
            }
            const planned = members.filter(person => person.capacity != null);
            return <article key={team.id} className="rounded border bg-white p-5 space-y-4">
                <div><h3 className="text-xl font-bold">{team.name}</h3>
                    <p className="text-sm text-slate-500">{direct ? 'Team leader' : 'Manager'}: {supervisor.name}
                        {!direct && head?.role === 'team_leader' && ' · Leader: ' + head.name}</p>
                </div>
                {direct && !members.length && <p className="text-sm text-slate-600">This team is ready with its team leader. <Link className="underline" href={linkHref('/dashboard/workspace?view=accounts')}>Add members directly under this team leader</Link> whenever needed.</p>}
                <div className="grid grid-cols-3 gap-2 text-sm">
                    <p><strong className="block text-2xl">{members.length}</strong>Workers</p>
                    <p><strong className="block text-2xl">{members.reduce((n, p) => n + Number(p.day_sent), 0)}</strong>First sent</p>
                    <p><strong className="block text-2xl">{members.reduce((n, p) => n + Number(p.working) + Number(p.revisions), 0)}</strong>Open now</p>
                </div>
                <p className="text-sm">{planned.length
                    ? 'Available capacity ' + planned.reduce((n, p) => n + Number(p.capacity), 0) + ' · Song quota ' + planned.reduce((n, p) => n + Number(p.quota), 0)
                    : 'No available capacity recorded for this work date.'}</p>
                <div className="text-sm">{Array.from(totals, ([currency, amount]) =>
                    <p key={currency}>{money(amount, currency)} team earnings</p>)}
                    {!totals.size && <p>No verified payments for this work date.</p>}
                </div>
                <details className="border-t pt-3"><summary className="cursor-pointer font-semibold">Worker results and plans</summary>
                    <div className="mt-3 space-y-3">{members.map(person =>
                        <div key={person.user_id} className="border-t py-3 text-sm">
                            <p className="font-semibold">{person.name}</p>
                            <p>{person.day_sent} first sent · Quota {person.quota ?? 'not set'} · {person.working} working · {person.revisions} revisions</p>
                            <Link className="underline" href={linkHref('/dashboard/workspace?view=performance&worker_id=' + encodeURIComponent(person.user_id))}>View staff performance</Link>
                        </div>)}
                        <Link className="text-sm underline" href={linkHref('/dashboard/workspace?view=warnings')}>View poll participation and staff warnings</Link>
                    </div>
                </details>
            </article>;
        })}</div>
    </section>;
}
