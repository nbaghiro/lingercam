import type { FullConfig, FullResult, Reporter, Suite } from "@playwright/test/reporter";
import { mkdirSync, writeFileSync } from "node:fs";
import { basename } from "node:path";

const minimum: Record<string, Record<string, number>> = {
    split: {
        "chromium/gallery": 28,
        "chromium/guest": 48,
        "chromium/home": 2,
        "chromium/reveal": 4,
        "chromium/site": 12,
        "chromium/uploads": 18,
        "chromium/web": 1,
        "webkit/gallery": 15,
        "webkit/guest": 31,
        "webkit/home": 2,
        "webkit/reveal": 3,
        "webkit/site": 12,
        "webkit/uploads": 8,
    },
    export: {
        "chromium/home": 2,
        "chromium/site": 12,
        "chromium/uploads": 1,
        "webkit/home": 2,
        "webkit/site": 12,
        "webkit/uploads": 1,
    },
    smoke: { "chromium/native": 5 },
    full: { "chromium/native": 23 },
};

export default class Results implements Reporter {
    private suite?: Suite;

    onBegin(_config: FullConfig, suite: Suite) {
        this.suite = suite;
    }

    async onEnd(result: FullResult) {
        const gate = process.env.E2E_GATE;
        if (!gate || !this.suite) return;
        const counts = new Map<string, number>();
        const cases = this.suite.allTests().map((t) => {
            const group = t.parent.project()?.name + "/" + basename(t.location.file, ".e2e.ts");
            const first = t.results[0];
            const passed =
                t.expectedStatus === "passed" &&
                first?.status === "passed" &&
                t.results.length === 1;
            if (passed) counts.set(group, (counts.get(group) ?? 0) + 1);
            return { group, title: t.title, passed, duration: first?.duration };
        });
        const expected = minimum[gate];
        const missing = Object.entries(expected ?? {}).filter(
            ([key, n]) => (counts.get(key) ?? 0) < n,
        );
        mkdirSync("test-results", { recursive: true });
        writeFileSync(
            `test-results/${gate}.json`,
            JSON.stringify({ sha: process.env.GITHUB_SHA, gate, missing, cases }, null, 2),
        );
        if (
            !expected ||
            !cases.length ||
            missing.length ||
            cases.some((c) => !c.passed) ||
            result.status !== "passed"
        ) {
            process.stderr.write(`Unmet ${gate} requirements ${JSON.stringify(missing)}\n`);
            return { status: "failed" as const };
        }
        return;
    }
}
