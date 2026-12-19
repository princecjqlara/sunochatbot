import { createElement } from 'react';
import { create, act, type ReactTestRenderer } from 'react-test-renderer';
import { expect, it, vi } from 'vitest';
import { WorkspaceCalendarGrid, SongWorkCalendar } from './WorkspaceCalendarGrid';

it('aligns the first date to Monday, retains zeroes, and disables unavailable dates', async () => {
    const onSelect = vi.fn();
    let view!: ReactTestRenderer;
    await act(async () => {
        view = create(createElement(WorkspaceCalendarGrid, { month: '2026-11', label: 'Inquiry cohort',
            metric: 'Inquiries', selected: '2026-11-01', onSelect,
            tiles: [{ date: '2026-11-01', value: 0 }, { date: '2026-11-02', value: null }] }));
    });
    try {
        expect(view.root.findAllByProps({ 'aria-hidden': 'true' })).toHaveLength(6);
        const first = view.root.findByProps({ 'aria-label': 'Inquiry cohort 2026-11-01' });
        expect(first.props.disabled).toBe(false);
        expect(first.props['aria-pressed']).toBe(true);
        expect(first.findByType('strong').children).toEqual(['0']);
        expect(view.root.findByProps({ 'aria-label': 'Inquiry cohort 2026-11-02' }).props.disabled).toBe(true);
        expect(view.root.findAllByType('button')).toHaveLength(30);
        first.props.onClick();
        expect(onSelect).toHaveBeenCalledWith('2026-11-01');
    } finally { act(() => view.unmount()); }
});

it('navigates across months in the report and shows the chosen work date and currency', async () => {
    const daily = [
        { work_date: '2026-11-30', new_sales: 9, songs_sent: 1, money: [{ currency: 'PHP', net_received_minor: 20000, commission_minor: 4000 }] },
        { work_date: '2026-12-01', new_sales: 1, songs_sent: 2, money: [] }
    ];
    let view!: ReactTestRenderer;
    await act(async () => { view = create(createElement(SongWorkCalendar, { daily, provisional: true })); });
    try {
        expect(view.root.findByProps({ 'aria-label': 'Work date 2026-12-01' }).props['aria-pressed']).toBe(true);
        await act(async () => view.root.findAllByType('button')[0].props.onClick());
        const tile = view.root.findByProps({ 'aria-label': 'Work date 2026-11-30' });
        expect(tile.findByType('strong').children).toEqual(['1']);
        await act(async () => view.root.findByType('select').props.onChange({ target: { value: 'sales' } }));
        expect(tile.findByType('strong').children).toEqual(['9']);
        expect(JSON.stringify(view.toJSON())).toContain('40.00');
    } finally { act(() => view.unmount()); }
});
