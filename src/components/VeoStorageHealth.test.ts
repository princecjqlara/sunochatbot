import { createElement } from 'react';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { afterEach, expect, it, vi } from 'vitest';
vi.mock('next/link', () => ({ default: ({ children, ...props }: any) => createElement('a', props, children) }));
import Health from './VeoStorageHealth';
let view: ReactTestRenderer;
it('distinguishes local calendar partitions and stored history from a second database', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => Response.json({ status:'healthy', history:{
        slots:1024,inbox_bytes:35000000,last_event_at:null,
        shards:[0,1].map(id=>({id,calendar_bytes:18000000,archive_bytes:1500000,packed:20,raw_bytes:2600000,stored_bytes:1000000}))
    }})));
    await act(async () => { view = create(createElement(Health)); });
    expect(view.root.findAllByType('h4')).toHaveLength(2);
    const text=JSON.stringify(view.toJSON());
    expect(text).toContain('share one Suno database');
    expect(text).toContain('2.6 MB');
    expect(text).toContain('1.0 MB');
});
afterEach(async () => { if (view) await act(async () => view.unmount());vi.unstubAllGlobals(); });
it('keeps a healthy compact check quiet while making critical or stale storage visible', async () => {
    let healthy = true;vi.stubGlobal('fetch', vi.fn(async () => Response.json({ status: healthy ? 'healthy' : 'critical', maintenance_healthy: true, metrics_fresh: healthy, resource_metrics_fresh: true, resource_pressure: false, optional_work_paused: !healthy, database_bytes: 89000000, database_budget_bytes: 500000000, disk_size_bytes: 2000000000, disk_available_bytes: healthy ? 1500000000 : 200000000 })));
    await act(async () => { view = create(createElement(Health, { compact: true })); });expect(view.toJSON()).toBeNull();
    healthy = false;await act(async () => view.update(createElement(Health, { compact: false })));
    await act(async () => view.root.findByType('button').props.onClick());
    const text = JSON.stringify(view.toJSON());expect(text).toContain('needs attention');expect(text).toContain('paused');expect(text).toContain('stale');
});
it('shows memory pressure even when disk and cleanup are healthy', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => Response.json({ status: 'healthy', metrics_fresh: true, maintenance_healthy: true,
        resource_metrics_fresh: true, resource_pressure: true, resource_pressure_reasons: ['low_memory'], optional_work_paused: true })));
    await act(async () => { view = create(createElement(Health, { compact: true })); });
    const text = JSON.stringify(view.toJSON());expect(text).toContain('low available memory');expect(text).toContain('resume automatically');
});
it('shows failed monitoring explicitly instead of a healthy storage claim', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => Response.json({ error: 'offline' }, { status: 503 })));
    await act(async () => { view = create(createElement(Health, { compact: true })); });expect(view.root.findByProps({ role: 'alert' })).toBeTruthy();
});
