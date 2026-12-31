import { NextRequest, NextResponse } from 'next/server';
import * as retained from '@/legacy-runtime/app/api/facebook/webhook/route';
import { verifyWebhookSignature } from '@/legacy-runtime/lib/facebook';
import { captureRetainedEvents } from '@/lib/suno-retained-events';
import { studioEnabled } from '@/lib/suno-studio-config';
import { captureStudioInbounds } from '@/lib/suno-studio-messenger';
import { enqueueStudioInbound } from '@/lib/suno-studio-worker';

export const dynamic = 'force-dynamic';
export const maxDuration = 300;

export async function GET(request: NextRequest) {
    return (retained.GET as any)(request);
}

export async function POST(request: NextRequest) {
    const observe = process.env.SUNO_RETAINED_RUNTIME_ENABLED === 'true';
    const studio = observe && studioEnabled();
    const observation = observe ? await request.clone().text() : null;
    // The retained handler allows unsigned local tests. Studio can incur real
    // generation charges, so always require a signed payload when enabled.
    if (studio && !verifyWebhookSignature(observation || '', request.headers.get('x-hub-signature-256') || '',
        process.env.FACEBOOK_APP_SECRET || '')) {
        return NextResponse.json({ error: 'Invalid signature' }, { status: 401 });
    }
    const response = await (retained.POST as any)(request);
    if (response.ok && observation) {
        try {
            const payload = JSON.parse(observation);
            await captureRetainedEvents(payload);
            if (studio) await captureStudioInbounds(payload, enqueueStudioInbound);
        } catch {
            return NextResponse.json({ error: 'Event observation is pending; retry this event' }, { status: 503 });
        }
    }
    return response;
}
