import { productIds, type TierId } from "@linger/core/pricing";

import { api, type Event } from "@/api";

export interface PurchaseRequest {
    event: Event;
    hostId: string;
    tier: TierId;
    unlimitedShots: boolean;
}

export type PurchaseResult =
    { kind: "paid"; event: Event } | { kind: "cancelled"; event: Event } | { kind: "redirected" };

export function hasPendingClaims(_hostId: string): boolean {
    return false;
}

export class PaymentsUnavailable extends Error {}

export function testPurchases(): boolean {
    return __DEV__;
}

export interface StorePrice {
    priceString: string;
    price: number;
    currencyCode: string;
}

export async function storePrices(
    _hostId: string,
    _ids: string[],
): Promise<Record<string, StorePrice>> {
    return {};
}

export async function claimPending(): Promise<void> {}

export async function purchase(request: PurchaseRequest): Promise<PurchaseResult> {
    if (__DEV__) {
        let event = request.event;
        for (const id of productIds(request.tier, request.unlimitedShots)) {
            event = await api.billing.devClaim(event.id, id);
        }
        return { kind: "paid", event };
    }
    const { url } = await api.billing.checkout(
        request.event.id,
        request.tier,
        request.unlimitedShots,
    );
    globalThis.location.assign(url);
    return { kind: "redirected" };
}
