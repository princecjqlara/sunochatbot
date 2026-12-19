import Link from 'next/link';
import { activeDashboardItem, dashboardNavigation } from '@/lib/suno-navigation';

export default function WorkspaceAreas({ role, view }: { role?: string; view: string }) {
    if (!role) return null;
    const search = new URLSearchParams({ view });
    const groups = dashboardNavigation(role).map(group => ({
        name: group.name === 'Tools & settings' ? 'More' : group.name === 'Reports' ? 'Reports & Planning' : group.name,
        items: group.items.filter(item => item.href.startsWith('/dashboard/workspace') || item.href === '/dashboard/insights')
    })).filter(group => group.items.length);
    return <details key={view} className="rounded-xl border border-slate-200 bg-white">
        <summary className="cursor-pointer px-4 py-3 text-sm font-semibold">Switch workspace area</summary>
        <nav aria-label="Workspace areas" className="grid gap-4 border-t border-slate-100 p-4 sm:grid-cols-2 lg:grid-cols-5">
            {groups.map(group => <div key={group.name}>
                <p className="mb-2 text-xs font-semibold uppercase tracking-wide text-slate-500">{group.name}</p>
                {group.items.map(item => {
                    const active = activeDashboardItem(item.href, '/dashboard/workspace', search);
                    return <Link prefetch={false} aria-current={active ? 'page' : undefined}
                        className={`block rounded px-3 py-2 text-sm ${active ? 'bg-slate-900 text-white' : 'hover:bg-slate-100'}`}
                        key={item.href} href={item.href}>{item.label}</Link>;
                })}
            </div>)}
        </nav>
    </details>;
}
