import { createHmac } from "node:crypto";
import { sql } from "drizzle-orm";
import { boss, db } from "./db.ts";
import { ApiError } from "./http.ts";

/** The database, or a transaction that should hold the count with the rest of its work. */
type Runner = Pick<typeof db, "execute">;

const DAY_SECONDS = 86_400;

const secret = process.env.SESSION_SECRET || "local-development-only";

/** Keys hold addresses and emails, so only a keyed hash of them is stored. */
export const keyFor = (name: string, id: string) =>
    `${name}:${createHmac("sha256", secret).update(id).digest("base64url")}`;

const refuse = () =>
    new ApiError(429, "too-many", "That's a lot of tries. Wait a few minutes and try again.");

export interface Limiter {
    /** Refuses once the key has used its tries in the window, without counting this one. */
    check(id: string, on?: Runner): Promise<void>;
    /**
     * Counts a try, or refuses if none are left, in one statement, so parallel tries can't pass
     * together.
     */
    take(id: string, on?: Runner): Promise<void>;
    /** Hands back the last try counted, for one that turned out not to count. */
    giveBack(id: string, on?: Runner): Promise<void>;
}

export function limiter(name: string, max: number, windowMs: number): Limiter {
    const seconds = windowMs / 1000;
    const keyOf = (id: string) => keyFor(name, id);
    const recent = sql`now() - make_interval(secs => ${seconds})`;
    return {
        async check(id, on = db) {
            const [row] = await on.execute<{ n: number }>(sql`
                select count(*)::int as n
                from rate_limits r, unnest(r.hits) as t(at)
                where r.key = ${keyOf(id)} and t.at > ${recent}`);
            if ((row?.n ?? 0) >= max) throw refuse();
        },
        async take(id, on = db) {
            const taken = await on.execute(sql`
                insert into rate_limits as r (key, hits) values (${keyOf(id)}, array[now()])
                on conflict (key) do update
                set hits = array(select t.at from unnest(r.hits) as t(at) where t.at > ${recent})
                    || now()
                where (select count(*) from unnest(r.hits) as t(at) where t.at > ${recent}) < ${max}
                returning 1`);
            if (taken.length === 0) throw refuse();
        },
        async giveBack(id, on = db) {
            await on.execute(sql`
                update rate_limits set hits = hits[1:cardinality(hits) - 1]
                where key = ${keyOf(id)} and cardinality(hits) > 0`);
        },
    };
}

export async function forgetLimits(): Promise<void> {
    await db.execute(sql`delete from rate_limits`);
}

/** No window is longer than a day, so a key with nothing newer has nothing left to count. */
export async function expireLimits(): Promise<number> {
    const gone = await db.execute(sql`
        delete from rate_limits
        where coalesce(hits[cardinality(hits)], '-infinity')
            < now() - make_interval(secs => ${DAY_SECONDS})
        returning 1`);
    return gone.length;
}

export async function startLimitWorkers(): Promise<void> {
    await boss.work("expire-limits", async () => {
        await expireLimits();
    });
    await boss.schedule("expire-limits", "37 * * * *");
}
