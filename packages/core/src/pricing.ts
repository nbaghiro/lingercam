export const TIER_IDS = ["free", "tier-30", "tier-80", "tier-150", "tier-250"] as const;
export type TierId = (typeof TIER_IDS)[number];

export interface Tier {
    id: TierId;
    guests: number;
    priceCents: number;
    productId: string | null;
    popular: boolean;
}

export const TIERS: readonly Tier[] = [
    { id: "free", guests: 10, priceCents: 0, productId: null, popular: false },
    {
        id: "tier-30",
        guests: 30,
        priceCents: 999,
        productId: "linger.tier.30",
        popular: false,
    },
    {
        id: "tier-80",
        guests: 80,
        priceCents: 1999,
        productId: "linger.tier.80",
        popular: true,
    },
    {
        id: "tier-150",
        guests: 150,
        priceCents: 3499,
        productId: "linger.tier.150",
        popular: false,
    },
    {
        id: "tier-250",
        guests: 250,
        priceCents: 4999,
        productId: "linger.tier.250",
        popular: false,
    },
];

export interface AddOn {
    id: "unlimited";
    priceCents: number;
    productId: string;
}

export const UNLIMITED_SHOTS: AddOn = {
    id: "unlimited",
    priceCents: 999,
    productId: "linger.addon.unlimited",
};

export const CURRENCY = "USD";

/** The host is offered more room once this share of the guest limit has joined. */
export const MAKE_ROOM_AT = 0.8;

export function isTierId(value: string): value is TierId {
    return (TIER_IDS as readonly string[]).includes(value);
}

export function productIds(id: TierId, unlimitedShots: boolean): string[] {
    const product = tier(id).productId;
    const ids = product ? [product] : [];
    if (unlimitedShots) ids.push(UNLIMITED_SHOTS.productId);
    return ids;
}

export function tier(id: TierId): Tier {
    const found = TIERS.find((t) => t.id === id);
    if (!found) throw new Error(`Unknown tier ${id}`);
    return found;
}

export type Product = { kind: "tier"; tier: Tier } | { kind: "addon"; addOn: AddOn };

export function productById(productId: string): Product | null {
    if (productId === UNLIMITED_SHOTS.productId) return { kind: "addon", addOn: UNLIMITED_SHOTS };
    const found = TIERS.find((t) => t.productId === productId);
    return found ? { kind: "tier", tier: found } : null;
}

const priceFormats = new Map<string, Intl.NumberFormat>();

export function formatPrice(cents: number, locale = "en-US"): string {
    let format = priceFormats.get(locale);
    if (!format) {
        format = new Intl.NumberFormat(locale, { style: "currency", currency: CURRENCY });
        priceFormats.set(locale, format);
    }
    return format.format(cents / 100);
}

export interface Due {
    tier: Tier | null;
    addOn: AddOn | null;
    cents: number;
}

export function due(
    event: { guestLimit: number; unlimitedShots: boolean } | null,
    id: TierId,
    unlimitedShots: boolean,
): Due {
    const wanted = tier(id);
    const needsTier = wanted.priceCents > 0 && wanted.guests > (event?.guestLimit ?? 0);
    const needsAddOn = unlimitedShots && !(event?.unlimitedShots ?? false);
    const t = needsTier ? wanted : null;
    const addOn = needsAddOn ? UNLIMITED_SHOTS : null;
    return { tier: t, addOn, cents: (t?.priceCents ?? 0) + (addOn?.priceCents ?? 0) };
}
