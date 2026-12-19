'use client';

import { useState } from 'react';
import { calendarHeat, calendarRange } from '@/lib/ad-calendar';

const weekdays = ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'];
type Tile = { date: string; value: number | null; provisional?: boolean };

export function WorkspaceCalendarGrid({ month, tiles, label, metric, selected, onSelect }: {
    month: string; tiles: Tile[]; label: string; metric: string;
    selected: string; onSelect: (date: string) => void;
}) {
    const dates = calendarRange(month).days;
    const blank = (new Date(dates[0] + 'T00:00:00Z').getUTCDay() + 6) % 7;
    const byDate = new Map(tiles.map(tile => [tile.date, tile]));
    const scale = Math.max(1, ...tiles.map(tile => Math.abs(tile.value ?? 0)));
    return <div className="overflow-x-auto p-1">
        <div className="grid min-w-[42rem] grid-cols-7 gap-2 text-center text-xs text-slate-500">
            {weekdays.map(name => <span className="pb-2" key={name}>{name}</span>)}
            {Array.from({ length: blank }, (_, index) => <div aria-hidden="true" key={index} />)}
            {dates.map(date => {
                const tile = byDate.get(date);
                return <button type="button" key={date} aria-label={label + ' ' + date}
                    aria-describedby={label.replaceAll(' ', '-') + date} aria-pressed={selected === date}
                    disabled={tile?.value == null} onClick={() => onSelect(date)}
                    style={calendarHeat(tile?.value, scale)}
                    className={`min-w-0 rounded-lg border p-3 text-left disabled:opacity-60 ${selected === date ? 'ring-2 ring-slate-900 ring-offset-1' : ''}`}>
                    <span className="block font-semibold">{Number(date.slice(-2))}</span>
                    <span id={label.replaceAll(' ', '-') + date} className="mt-2 block text-[11px] leading-4">
                        {tile?.value == null ? 'Unavailable' : <>
                            {metric}<strong className="block text-base">{tile.value.toLocaleString('en-PH')}</strong>
                            {tile.provisional && 'Provisional'}
                        </>}
                    </span>
                </button>;
            })}
        </div>
    </div>;
}

type Day = { work_date: string; new_sales: number; songs_sent: number;
    money: { currency: string; net_received_minor: number; commission_minor: number }[] };
const money = (n: number, currency: string) =>
    new Intl.NumberFormat('en-PH', { style: 'currency', currency }).format(n / 100);

export function SongWorkCalendar({ daily, provisional }: { daily: Day[]; provisional: boolean }) {
    const [selected, setSelected] = useState('');
    const [sent, setSent] = useState(true);
    const day = daily.find(row => row.work_date === selected) ?? daily[daily.length - 1];
    if (!day) return <p>No daily results available.</p>;
    const month = day.work_date.slice(0, 7);
    const entries = daily.filter(row => row.work_date.startsWith(month));
    const months = [...new Set(daily.map(row => row.work_date.slice(0, 7)))];
    const index = months.indexOf(month);
    const changeMonth = (step: number) => {
        const first = daily.find(row => row.work_date.startsWith(months[index + step]));
        if (first) setSelected(first.work_date);
    };
    return <>
        <div className="flex flex-wrap items-center gap-3 text-sm">
            <button type="button" className="btn-wireframe disabled:opacity-40" disabled={!index} onClick={() => changeMonth(-1)}>← Previous</button>
            <strong>{month}</strong>
            <button type="button" className="btn-wireframe disabled:opacity-40" disabled={index === months.length - 1} onClick={() => changeMonth(1)}>Next →</button>
            <label>Show <select className="rounded border p-2" value={sent ? 'sent' : 'sales'} onChange={e => setSent(e.target.value === 'sent')}>
                <option value="sent">Songs first sent</option><option value="sales">New sales</option>
            </select></label>
        </div>
        <p className="text-xs text-slate-500">Only dates in the selected range are available. Darker green means more activity.</p>
        <WorkspaceCalendarGrid month={month} label="Work date" metric={sent ? 'First sent' : 'New sales'}
            selected={day.work_date} onSelect={setSelected} tiles={entries.map(row => ({
                date: row.work_date, value: sent ? row.songs_sent : row.new_sales,
                provisional: provisional && row === daily[daily.length - 1]
            }))} />
        <div aria-live="polite" className="rounded-lg border bg-slate-50 p-4 text-sm">
            <h3 className="font-semibold">{day.work_date} · Philippine time</h3>
            <p>{day.new_sales} new sales · {day.songs_sent} songs first sent</p>
            {day.money.map(m => <p key={m.currency}>{money(m.net_received_minor, m.currency)} net payments · {money(m.commission_minor, m.currency)} earnings</p>)}
            {!day.money.length && <p>No recorded payments</p>}
        </div>
    </>;
}
