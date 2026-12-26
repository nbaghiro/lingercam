import type { FullConfig, FullResult, Reporter, Suite } from "@playwright/test/reporter";
import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { basename } from "node:path";

function required(gate: string) {
    const expected = new Map<string, string>();
    const rows = readFileSync(".docs/journeys.md", "utf8").trim().split("\n");
    const header = rows.indexOf("| Owner | Spec | Targets | Runs | Scenario |");
    assert(header >= 0, "Missing journey table");
    for (const row of rows.slice(header + 2)) {
        const [owner, spec, targets, runs, title] = row.slice(2, -2).split(" | ");
        assert(owner && spec && targets && runs && title, row);
        if (!runs.split(", ").includes(gate)) continue;
        for (const target of targets.split(", ")) {
            const key: string = `${target}/${spec} ${title}`;
            assert(!expected.has(key), "Duplicate journey " + key);
            expected.set(key, owner);
        }
    }
    assert(expected.size > 0, "No journeys registered for " + gate);
    return expected;
}

export default class Results implements Reporter {
    private suite?: Suite;

    onBegin(_config: FullConfig, suite: Suite) {
        this.suite = suite;
    }

    async onEnd(result: FullResult) {
        try {
            return this.report(result);
        } catch (error) {
            process.stderr.write(String(error) + "\n");
            return { status: "failed" as const };
        }
    }

    private report(result: FullResult) {
        const gate = process.env.E2E_GATE;
        if (!gate || !this.suite) return;
        const expected = required(gate);
        const native = process.env.E2E_NATIVE;
        const platform = native ? (native.startsWith("emulator-") ? "android" : "ios") : "browser";
        const cases = this.suite.allTests().map((t) => {
            const target = native ? "device" : t.parent.project()?.name;
            const group = target + "/" + basename(t.location.file, ".e2e.ts");
            const key = group + " " + t.title;
            const owner = expected.get(key);
            expected.delete(key);
            const first = t.results[0];
            const passed =
                t.expectedStatus === "passed" &&
                first?.status === "passed" &&
                t.results.length === 1;
            return {
                owner,
                group,
                title: t.title,
                passed,
                started: first?.startTime,
                duration: first?.duration,
            };
        });
        const missing = Array.from(expected, ([key, owner]) => ({ key, owner }));
        const report = {
            sha: process.env.GITHUB_SHA,
            run: process.env.GITHUB_RUN_ID,
            attempt: process.env.GITHUB_RUN_ATTEMPT,
            platform,
            gate,
            missing,
            cases,
        };
        mkdirSync("test-results", { recursive: true });
        writeFileSync(`test-results/${gate}.json`, JSON.stringify(report, null, 2));
        const failed = cases.filter((c) => !c.passed || !c.owner);
        if (missing.length || failed.length || result.status !== "passed") {
            process.stderr.write(
                `Unmet ${gate} requirements ${JSON.stringify({ missing, failed })}\n`,
            );
            return { status: "failed" as const };
        }
        return;
    }
}
