import { productIds, type TierId } from "@linger/core/pricing";
import { Platform } from "react-native";
import Purchases from "react-native-purchases";
import { z } from "zod";

import { api, asApiError, currentHostId, storage, type Event } from "@/api";

export interface PurchaseRequest {
    event: Event;
    hostId: string;
    tier: TierId;
    unlimitedShots: boolean;
}

export type PurchaseResult =
    { kind: "paid"; event: Event } | { kind: "cancelled"; event: Event } | { kind: "redirected" };

const storeKey =
    Platform.OS === "ios"
        ? process.env.EXPO_PUBLIC_REVENUECAT_IOS_KEY
        : process.env.EXPO_PUBLIC_REVENUECAT_ANDROID_KEY;

let configuredFor: string | null = null;

function configure(hostId: string): void {
    if (!storeKey) return;
    if (configuredFor === null) {
        Purchases.configure({ apiKey: storeKey, appUserID: hostId });
        configuredFor = hostId;
    }
}

function isCancelled(error: unknown): boolean {
    return typeof error === "object" && error !== null && "userCancelled" in error
        ? Boolean((error as { userCancelled?: boolean }).userCancelled)
        : false;
}

// Store transactions the API hasn't confirmed yet. Each is saved before its claim is sent and
// removed once the claim succeeds, so a payment is never left unapplied by a dropped connection.

const PENDING_KEY = "pendingClaims";
const MAX_TRIES = 10;

const PendingClaim = z.object({
    hostId: z.string(),
    eventId: z.string(),
    productId: z.string(),
    transactionId: z.string(),
    tries: z.number().int(),
});
type PendingClaim = z.infer<typeof PendingClaim>;

function readPending(): PendingClaim[] {
    try {
        const raw = storage.getString(PENDING_KEY);
        const parsed = raw ? z.array(PendingClaim).safeParse(JSON.parse(raw)) : null;
        return parsed?.success ? parsed.data : [];
    } catch {
        return [];
    }
}

function writePending(list: PendingClaim[]): void {
    storage.set(PENDING_KEY, JSON.stringify(list));
}

function sameClaim(a: PendingClaim, b: PendingClaim): boolean {
    return a.transactionId === b.transactionId && a.productId === b.productId;
}

const HOPELESS = new Set(["not-found", "wrong-state", "unknown-product", "already-covered"]);

async function sendClaim(claim: PendingClaim): Promise<Event | null> {
    try {
        const event = await api.billing.claim(claim.eventId, claim.productId, claim.transactionId);
        writePending(readPending().filter((c) => !sameClaim(c, claim)));
        return event;
    } catch (error) {
        const { code } = asApiError(error);
        const tries = claim.tries + 1;
        const keep = !HOPELESS.has(code) && tries < MAX_TRIES;
        writePending(
            readPending().flatMap((c) =>
                sameClaim(c, claim) ? (keep ? [{ ...c, tries }] : []) : [c],
            ),
        );
        throw error;
    }
}

export function hasPendingClaims(hostId: string): boolean {
    return readPending().some((c) => c.hostId === hostId);
}

export class PaymentsUnavailable extends Error {}

export function testPurchases(): boolean {
    return !storeKey;
}

export interface StorePrice {
    priceString: string;
    price: number;
    currencyCode: string;
}

export async function storePrices(
    hostId: string,
    ids: string[],
): Promise<Record<string, StorePrice>> {
    if (!storeKey || ids.length === 0) return {};
    configure(hostId);
    const products = await Purchases.getProducts(ids, Purchases.PRODUCT_CATEGORY.NON_SUBSCRIPTION);
    const prices: Record<string, StorePrice> = {};
    for (const p of products) {
        prices[p.identifier] = {
            priceString: p.priceString,
            price: p.price,
            currencyCode: p.currencyCode,
        };
    }
    return prices;
}

export async function claimPending(): Promise<void> {
    const hostId = currentHostId();
    if (!storeKey || !hostId) return;
    for (const claim of readPending().filter((c) => c.hostId === hostId)) {
        await sendClaim(claim).catch(() => null);
    }
}

export async function purchase(request: PurchaseRequest): Promise<PurchaseResult> {
    const ids = productIds(request.tier, request.unlimitedShots);
    let event = request.event;

    if (!storeKey) {
        if (!__DEV__) throw new PaymentsUnavailable();
        for (const id of ids) event = await api.billing.devClaim(event.id, id);
        return { kind: "paid", event };
    }

    configure(request.hostId);
    if (configuredFor !== request.hostId) await Purchases.logIn(request.hostId);
    configuredFor = request.hostId;
    await Purchases.setAttributes({ eventId: event.id });

    const products = await Purchases.getProducts(ids, Purchases.PRODUCT_CATEGORY.NON_SUBSCRIPTION);
    for (const id of ids) {
        const product = products.find((p) => p.identifier === id);
        if (!product) throw new Error(`The store has no product ${id}`);
        let transactionId: string;
        try {
            const result = await Purchases.purchaseStoreProduct(product);
            transactionId = result.transaction.transactionIdentifier;
        } catch (error) {
            if (isCancelled(error)) return { kind: "cancelled", event };
            throw error;
        }
        const claim = {
            hostId: request.hostId,
            eventId: event.id,
            productId: id,
            transactionId,
            tries: 0,
        };
        writePending([...readPending(), claim]);
        event = (await sendClaim(claim)) ?? event;
    }
    return { kind: "paid", event };
}
