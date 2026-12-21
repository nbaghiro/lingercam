import { describe, expect, it } from "vitest";
import { TIME_ZONES } from "./zones";

const resolved = (zone: string): string =>
    new Intl.DateTimeFormat("en", { timeZone: zone }).resolvedOptions().timeZone;

describe("TIME_ZONES", () => {
    it("covers every zone the runtime knows", () => {
        const listed = new Set(TIME_ZONES.map(resolved));
        const missing = Intl.supportedValuesOf("timeZone").filter((zone) => !listed.has(zone));
        expect(missing).toEqual([]);
    });

    it("lists only zones the runtime accepts, once each", () => {
        for (const zone of TIME_ZONES) expect(() => resolved(zone)).not.toThrow();
        expect(new Set(TIME_ZONES).size).toBe(TIME_ZONES.length);
    });

    it("uses current names, sorted", () => {
        expect(TIME_ZONES).toContain("Asia/Kolkata");
        expect(TIME_ZONES).toContain("Europe/Kyiv");
        expect(TIME_ZONES).toContain("America/Argentina/Buenos_Aires");
        expect(TIME_ZONES).toContain("America/Indiana/Indianapolis");
        expect(TIME_ZONES).not.toContain("Asia/Calcutta");
        expect(TIME_ZONES).not.toContain("America/Buenos_Aires");
        expect([...TIME_ZONES].sort()).toEqual(TIME_ZONES);
    });
});
