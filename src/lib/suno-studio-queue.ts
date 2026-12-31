export const studioFilters = {
    handoff: {
        label: 'Queue',
        options: { all: 'All orders', staff: 'Handed to staff', verification: 'Payment review', active: 'With bot' }
    },
    payment: {
        label: 'Song payment',
        options: { all: 'All payments', paid: 'Paid in full', unpaid: 'Unpaid or partial', unbilled: 'No sale yet' }
    },
    preview: {
        label: 'Trimmed preview',
        options: { all: 'All previews', sent: 'Sent', pending: 'Not sent' }
    },
    final: {
        label: 'Full song',
        options: {
            all: 'All deliveries', delivered: 'Delivered', pending: 'Not delivered',
            automatic: 'Sent by bot', staff: 'Confirmed by staff'
        }
    }
} as const;

export type StudioFilter = keyof typeof studioFilters;
export const studioFilterNames = Object.keys(studioFilters) as StudioFilter[];

export type StudioQueueItem = {
    id: string;
    version: number;
    page_id: string;
    contact_id: string;
    sale_id: string | null;
    matching_sales: { sale_id: string; created_at: string }[];
    song_id: string | null;
    job_id: string | null;
    job_kind: string | null;
    contact_name: string | null;
    page_name: string;
    assignee_name: string;
    stage: string;
    handoff_reason: string | null;
    updated_at: string;
    busy: boolean;
    payment: 'unbilled' | 'paid' | 'unpaid';
    approved_export?: boolean;
    preview_at: string | null;
    delivered_at: string | null;
    delivery: 'pending' | 'staff' | 'automatic';
    reminders: number;
    song_revisions: number;
    lyrics_revisions: number;
};
