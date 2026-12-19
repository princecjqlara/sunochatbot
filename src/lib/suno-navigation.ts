import { dashboardNavigation as inheritedNavigation, activeDashboardItem as matches, type NavigationItem } from './veo-navigation';

export const salesViews = ['sales', 'deals', 'closed', 'done', 'receipts', 'clients'];
export function canonicalView(view: string) {
    if (view === 'earnings') return 'salary';
    if (view !== 'clients' && salesViews.includes(view)) return 'sales';
    return view || 'dashboard';
}

export function dashboardNavigation(role?: string) {
    const area = (view: string, label: string, icon: NavigationItem['icon'] = 'chart'): NavigationItem =>
        ({ href: '/dashboard/workspace?view=' + view, label, icon });
    const groups = inheritedNavigation(role);
    const work = groups.find(group => group.name === 'Work')!;
    work.items.push(area('songs', 'Song work & revisions', 'file'));
    const sales = groups.find(group => group.name === 'Sales')!;
    sales.items = [
        area('sales', 'Sales & payments', 'file'), area('salary', 'Earnings'),
        ...sales.items.filter(item => !item.href.startsWith('/dashboard/workspace'))
    ];
    let reports = groups.find(group => group.name === 'Reports');
    if (!reports) {
        reports = { name: 'Reports', items: [] };
        groups.splice(groups.findIndex(group => group.name === 'Tools & settings'), 0, reports);
    }
    reports.items = reports.items.map(item => {
        if (item.href.endsWith('view=calendar')) return area('calendar', 'Sales & work calendar');
        if (item.href.endsWith('view=performance')) return area('performance', 'Staff performance');
        if (item.href.endsWith('view=rankings')) return area('rankings', 'Staff rankings');
        return item;
    });
    if (!reports.items.some(item => item.href.endsWith('view=calendar'))) {
        reports.items.unshift(area('calendar', 'Sales & work calendar'));
    }
    return groups;
}

export function activeDashboardItem(href: string, pathname: string, search: Pick<URLSearchParams, 'get'>) {
    if (pathname !== '/dashboard/workspace') return matches(href, pathname, search);
    const view = canonicalView(search.get('view') || '');
    if (view === 'insights') return href === '/dashboard/insights';
    return matches(href, pathname, new URLSearchParams({ view }));
}

export function dashboardLocation(role: string | undefined, pathname: string, search: Pick<URLSearchParams, 'get'>) {
    for (const group of dashboardNavigation(role)) {
        const current = group.items.find(item => activeDashboardItem(item.href, pathname, search));
        if (current) return { group: group.name, label: pathname.startsWith('/dashboard/contacts/') ? 'Contact profile' : current.label };
    }
    return { group: 'Workspace', label: pathname.split('/').filter(Boolean).pop()?.replaceAll('-', ' ') || 'Dashboard' };
}
