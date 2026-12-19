import { createElement } from 'react';
import { act, create } from 'react-test-renderer';
import { expect, it, vi } from 'vitest';
vi.mock('next/link', () => ({ default: ({ href, children }: any) => createElement('a', { href }, children) }));
import VeoTeamsDashboard from './VeoTeamsDashboard';
const text = (node: any): string => typeof node === 'string' || typeof node === 'number' ? String(node) : node.children.map(text).join('');
const worker = (user_id: string, name: string, role: string, parent_id?: string) => ({
    user_id, name, role, parent_id, day_sent: 0, working: 0, revisions: 0, quota: null, capacity: null, money: []
});

it('shows a standalone team leader without inventing capacity', async () => {
    const staff = [worker('leader', 'Team Leader', 'team_leader')];
    const teams = [{ id: 'team', name: 'Leader Team', manager_id: 'leader' }];
    let view: any; await act(async () => { view = create(createElement(VeoTeamsDashboard, { teams, staff })); });
    try {
        expect(view.root.findAllByType('article')).toHaveLength(1);
        expect(text(view.root)).toContain('Team leader: Team Leader');
        expect(text(view.root)).toContain('This team is ready with its team leader');
        expect(text(view.root)).toContain('No available capacity recorded');
    } finally { await act(async () => view.unmount()); }
});

it('filters direct and managed teams, separates currencies and counts each staff member once', async () => {
    const staff = [
        { ...worker('la', 'Leader A', 'team_leader'), day_sent: 5 }, worker('lb', 'Leader B', 'team_leader'),
        { ...worker('ma', 'Manager A', 'manager', 'la'), day_sent: 2, money: [{ currency: 'PHP', commission_minor: 1000 }, { currency: 'USD', commission_minor: 200 }] },
        { ...worker('wa', 'Member A', 'member', 'ma'), day_sent: 1, money: [{ currency: 'PHP', commission_minor: 2000 }] },
        worker('wb', 'Member B', 'member', 'lb'), worker('direct', 'Direct A', 'member', 'la')
    ];
    const teams = [{ id: 'ta', name: 'Team A', manager_id: 'ma' }, { id: 'tb', name: 'Team B', manager_id: 'lb' }, { id: 'tc', name: 'Direct team', manager_id: 'la' }];
    let view: any; await act(async () => { view = create(createElement(VeoTeamsDashboard, { teams, staff })); });
    try {
        const first = view.root.findAllByType('article')[0];
        expect(text(first)).toContain('3First sent');
        expect(text(first)).toContain(new Intl.NumberFormat('en-PH', { style: 'currency', currency: 'PHP' }).format(30));
        expect(text(first)).toContain(new Intl.NumberFormat('en-PH', { style: 'currency', currency: 'USD' }).format(2));
        await act(async () => view.root.findByType('select').props.onChange({ target: { value: 'la' } }));
        expect(view.root.findAllByType('article')).toHaveLength(2);
        expect(text(view.root)).not.toContain('Team B');
        expect(text(view.root)).toContain('Direct A');
        const direct = view.root.findAllByType('article')[1];
        expect(text(direct)).toContain('5First sent');
        expect(text(direct)).not.toContain('Manager A');
        expect(text(view.root)).not.toMatch(/Closed Deal|Done Deal|35%|40%/);
    } finally { await act(async () => view.unmount()); }
});
