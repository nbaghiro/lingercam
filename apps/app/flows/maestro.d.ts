declare const STEP: string, COUNT: string, API_URL: string, EMAIL: string, SECONDS: string;
declare const NAME: string, REVEAL_IN: string, WITHIN: string, HOLD_MS: string;
type MaestroPerson = { id: string; name: string; host: boolean };
declare const output: Record<string, string>;
type MaestroRequest = (
    url: string,
    options?: { headers: Record<string, string>; body?: string },
) => { ok: boolean; status: number; body: string };
declare const http: { get: MaestroRequest; post: MaestroRequest; delete: MaestroRequest };
type MaestroEvent = {
    guestLimit: number;
    unlimitedShots: boolean;
    state: string;
    code: string;
    id: string;
    coverUrl: string | null;
    settings: { title: string };
};
declare function json(text: string): {
    session: string;
    event: MaestroEvent;
    events: MaestroEvent[];
    total: number;
    items?: { id: string; url: string; takenAt: string }[];
    people: MaestroPerson[];
};
