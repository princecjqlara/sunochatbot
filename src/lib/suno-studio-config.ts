// Server-only. This is an allowlist of CRM page UUIDs, never Facebook IDs.
export type StudioPage = {
    assigneeId: string
    pageId: string
    driveFolderId: string
    pageName: string
    amountMinor: number
    payment: string
    reminders: number[]
    autoDeliver: boolean
    orderApi?: boolean
    staffBilling?: boolean
}
export const studioEnabled = () => process.env.SUNO_STUDIO_ENABLED === 'true'
const id = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/
export const studioDriveRoot = '1UbWBIzz2wr-rv-0n2L_LIQpY_5dlfE9j'
export function validDestination(pageId:string, driveFolderId:string) {
    return typeof pageId==='string' && /^\d{1,64}$/.test(pageId) &&
        typeof driveFolderId==='string' && /^[A-Za-z0-9_-]{10,128}$/.test(driveFolderId) && driveFolderId!==studioDriveRoot
}
export function studioPages(): Record<string,StudioPage> {
    if (!studioEnabled()) return {}
    const pages = JSON.parse(process.env.SUNO_STUDIO_PAGES || '{}')
    const result: Record<string, StudioPage> = {}
    for (const [key, p] of Object.entries(pages) as [string, StudioPage][]) {
        const reminders = p.reminders ?? [240, 720]
        if (!id.test(key) || !id.test(p.assigneeId) || typeof p.pageName !== 'string' ||
            !validDestination(p.pageId,p.driveFolderId) ||
            Object.values(result).some(other=>other.pageId===p.pageId || other.driveFolderId===p.driveFolderId ||
                other.pageName.toLowerCase()===p.pageName.toLowerCase()) ||
            !p.pageName.trim() || /[\\/\r\n]/.test(p.pageName) ||
            !Number.isSafeInteger(p.amountMinor) || p.amountMinor < 1 || p.amountMinor > 9000000000000 ||
            typeof p.payment !== 'string' || (!p.payment.trim() && p.staffBilling !== true) || p.payment.length > 1200 ||
            (p.staffBilling === true && (p.orderApi !== true || p.autoDeliver === true)) ||
            (p.orderApi !== undefined && typeof p.orderApi !== 'boolean') ||
            (p.staffBilling !== undefined && typeof p.staffBilling !== 'boolean') ||
            !Array.isArray(reminders) || reminders.length > 5 ||
            reminders.some((v,i) => !Number.isInteger(v) || v <= (reminders[i-1] ?? 0) || v >= 1440)) {
            throw new Error('Invalid Studio page configuration')
        }
        result[key] = { ...p, reminders, autoDeliver: p.autoDeliver === true }
    }
    return result
}
export const studioPage = (pageId:string): StudioPage | null => studioPages()[pageId] ?? null
