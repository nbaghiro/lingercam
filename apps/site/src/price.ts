import { formatPrice } from "@linger/core/pricing";

export function tierPrice(cents: number): string {
    return cents === 0 ? "Free" : formatPrice(cents);
}
