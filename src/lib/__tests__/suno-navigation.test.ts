import { expect, it } from 'vitest';
import { existsSync } from 'node:fs';
import { dashboardNavigation, activeDashboardItem, dashboardLocation } from '../suno-navigation';

it.each(['owner', 'team_leader', 'manager', 'member'])('keeps the %s menu, current link and breadcrumb in sync', role => {
    const groups = dashboardNavigation(role);
    const head = ['owner','team_leader'].includes(role);
    expect(groups.map(group => group.name)).toEqual(['Work','Sales','Team','Reports','Tools & settings']);
    const work = groups[0].items;
    expect(work[0].label).toBe(head ? 'Teams dashboard' : 'Dashboard');
    expect(work.map(item => item.label)).toEqual([work[0].label, 'New clients', ...(head ? [] : ['Clients']), '7-day follow-ups', 'Contacts', 'Contact tags', 'Song work & revisions']);
    const items = groups.flatMap(group => group.items);
    for (const item of items) {
        const url = new URL(item.href, 'https://suno.test');
        expect(existsSync('src/app' + url.pathname + '/page.tsx')).toBe(true);
        expect(items.filter(candidate => activeDashboardItem(candidate.href, url.pathname, url.searchParams))).toEqual([item]);
        expect(dashboardLocation(role, url.pathname, url.searchParams).label).toBe(item.label);
    }
    for (const view of ['receipts', 'deals', 'closed', 'done', 'earnings']) {
        expect(dashboardLocation(role, '/dashboard/workspace', new URLSearchParams({ view })).label)
            .toBe(view === 'earnings' ? 'Earnings' : 'Sales & payments');
    }
});
