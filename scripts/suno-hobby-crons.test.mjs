import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { expect, it } from 'vitest';

it('schedules each Suno cron route once daily in a separate Vercel Hobby window', () => {
    const { crons } = JSON.parse(readFileSync('vercel.json', 'utf8'));
    const routes = readdirSync('src/app/api/cron')
        .filter(name => existsSync('src/app/api/cron/' + name + '/route.ts'))
        .map(name => '/api/cron/' + name);
    expect(crons.map(job => job.path).sort()).toEqual(routes.sort());
    const hours = new Set();
    for (const { path, schedule } of crons) {
        expect(schedule, path).toMatch(/^(?:[0-5]?\d) (?:[01]?\d|2[0-3]) \* \* \*$/);
        hours.add(Number(schedule.split(' ')[1]));
    }
    expect(hours.size).toBe(crons.length);
});
