import assert from "node:assert/strict";
import { tmpdir } from "node:os";
import { execFileSync, spawnSync } from "node:child_process";
import {
    cpSync,
    mkdirSync,
    rmdirSync,
    mkdtempSync,
    rmSync,
    existsSync,
    readFileSync,
    statSync,
} from "node:fs";
import { resolve } from "node:path";

const git = (...args: string[]) => execFileSync("git", args, { encoding: "utf8" }).trimEnd();
const names = (...args: string[]) =>
    git(...args, "-z")
        .split("\0")
        .filter(Boolean);

async function verify() {
    const { default: ts } = await import("typescript");
    const { ESLint } = await import("eslint");
    const lint = new ESLint({
        overrideConfig: {
            languageOptions: { parserOptions: { disallowAutomaticSingleRunInference: true } },
        },
    });
    const files = names("ls-files", "--cached", "--others", "--exclude-standard").filter((file) =>
        existsSync(file),
    );
    const covered = new Set<string>();
    const strict = [
        "strict",
        "noUncheckedIndexedAccess",
        "exactOptionalPropertyTypes",
        "noImplicitOverride",
        "noImplicitReturns",
        "noFallthroughCasesInSwitch",
        "noUnusedLocals",
        "noUnusedParameters",
    ] as const;
    const inherited = [
        "strictBindCallApply",
        "strictFunctionTypes",
        "strictNullChecks",
        "strictPropertyInitialization",
        "alwaysStrict",
        "useUnknownInCatchVariables",
        "noImplicitAny",
        "noImplicitThis",
        "strictBuiltinIteratorReturn",
    ] as const;
    const projects = ["tsconfig.tools.json"];
    for (const file of files.filter((file) =>
        /^(apps|packages)\/[^/]+\/package.json$/.test(file),
    )) {
        const manifest: unknown = JSON.parse(readFileSync(file, "utf8"));
        assert(
            manifest &&
                typeof manifest === "object" &&
                "scripts" in manifest &&
                manifest.scripts &&
                typeof manifest.scripts === "object" &&
                "typecheck" in manifest.scripts,
            file,
        );
        assert(manifest.scripts?.typecheck, `Missing typecheck in ${file}`);
        if (
            [
                "packages/core/package.json",
                "apps/api/package.json",
                "apps/app/package.json",
            ].includes(file)
        )
            assert("test" in manifest.scripts && manifest.scripts.test, `Missing test in ${file}`);
        projects.push(file.replace("package.json", "tsconfig.json"));
    }
    for (const config of projects) {
        const project = ts.getParsedCommandLineOfConfigFile(
            resolve(config),
            {},
            {
                ...ts.sys,
                onUnRecoverableConfigFileDiagnostic: (d) => {
                    throw new Error(ts.flattenDiagnosticMessageText(d.messageText, "\n"));
                },
            },
        );
        assert(project && !project.errors.length, config);
        for (const key of strict)
            assert.equal(project.options[key], true, `${config} requires ${key}`);
        for (const key of inherited)
            assert.notEqual(project.options[key], false, `${config} disables ${key}`);
        assert(!project.options.noCheck, config);
        if (config === "apps/app/tsconfig.json") {
            const file = resolve("apps/app/route-probe.ts");
            const host = ts.createCompilerHost(project.options);
            const read = host.readFile;
            host.readFile = (path) =>
                path === file
                    ? 'import {router} from "expo-router"; router.push({pathname:"/e/[code]",params:{other:1}});'
                    : read(path);
            const program = ts.createProgram([...project.fileNames, file], project.options, host);
            const probe = program.getSourceFile(file);
            assert(
                probe &&
                    program
                        .getSemanticDiagnostics(probe)
                        .some(
                            (d) =>
                                [2322, 2345].includes(d.code) &&
                                ts
                                    .flattenDiagnosticMessageText(d.messageText, " ")
                                    .includes("code"),
                        ),
                "Missing Expo route parameter was accepted",
            );
        }
        for (const file of project.fileNames)
            if (!/\.[cm]?jsx?$/.test(file) || project.options.checkJs) covered.add(resolve(file));
    }
    for (const file of files.filter((file) => /\.(?:[cm]?[jt]sx?|astro)$/.test(file))) {
        assert(
            file.endsWith(".astro") || covered.has(resolve(file)),
            `No strict project for ${file}`,
        );
        assert(!(await lint.isPathIgnored(file)), `ESLint ignores ${file}`);
        if (file.endsWith(".astro"))
            assert(
                !/(?:\/\/|\/\*|<!--)\s*(?:@ts-(?:ignore|nocheck|expect-error)|eslint\b)/.test(
                    readFileSync(file, "utf8"),
                ),
                file,
            );
    }
    assert(statSync(".githooks/pre-commit").mode & 0o111, "Hook is not executable");
    const probe = async (filePath: string, code: string, expected: string) => {
        const [result] = await lint.lintText(code, { filePath });
        assert(
            result?.messages.some(
                (m) => m.ruleId === expected || (!m.ruleId && m.message.includes(expected)),
            ),
            `${filePath} did not reject ${code}: ${JSON.stringify(result?.messages)}`,
        );
    };
    const example = "apps/app/home.e2e.ts";
    for (const directive of ["expect-error: explained", "ignore", "nocheck"])
        await probe(example, `// @ts-${directive}\nlet a=1;`, "@typescript-eslint/ban-ts-comment");
    for (const directive of [
        "eslint-disable-next-line",
        "eslint @typescript-eslint/no-explicit-any: off",
    ])
        await probe(example, `/* ${directive} */\nlet a:any;`, "noInlineConfig");
    for (const method of ["only", "skip", "fixme"])
        await probe(example, `test.${method}('focused',()=>{});`, "no-restricted-syntax");
    await probe(
        "apps/site/src/pages/index.astro",
        "---\nlet x:any;\n---\n<div/>",
        "@typescript-eslint/no-explicit-any",
    );
    for (const form of [
        'import "PATH"',
        'export * from "PATH"',
        'import("PATH")',
        'require("PATH")',
    ]) {
        await probe(example, form.replace("PATH", "../api/src/db"), "workspace/boundary");
        const [result] = await lint.lintText(form.replace("PATH", "@linger/core/events"), {
            filePath: example,
        });
        assert(!result?.messages.some((m) => m.ruleId === "workspace/boundary"), form);
    }
}

switch (process.argv[2]) {
    case "android":
    case "ios": {
        const android = process.argv[2] === "android";
        const device = android ? process.env.E2E_ANDROID_DEVICE : process.env.E2E_IOS_DEVICE;
        assert(
            device && (android ? /^emulator-\d+$/ : /^[0-9A-F-]{36}$/i).test(device),
            "Set E2E_ANDROID_DEVICE to the emulator serial or E2E_IOS_DEVICE to the simulator UDID",
        );
        const lock = resolve(tmpdir(), `linger-${device.toUpperCase()}`);
        mkdirSync(lock);
        try {
            if (android) {
                assert.match(
                    execFileSync("adb", ["-s", device, "shell", "pm", "path", "app.lingercam"], {
                        encoding: "utf8",
                    }),
                    /package:/,
                );
                for (const port of [8170, 8171, 8173, 8174, 8176])
                    execFileSync("adb", ["-s", device, "reverse", `tcp:${port}`, `tcp:${port}`]);
            } else {
                execFileSync("xcrun", ["simctl", "get_app_container", device, "app.lingercam"], {
                    stdio: "ignore",
                });
            }
            execFileSync(
                "pnpm",
                [
                    "exec",
                    "playwright",
                    "test",
                    "native.e2e.ts",
                    "--project=chromium",
                    "--forbid-only",
                    ...process.argv.slice(3),
                ],
                {
                    env: { ...process.env, E2E_NATIVE: device },
                    stdio: "inherit",
                },
            );
        } finally {
            rmdirSync(lock);
        }
        break;
    }
    case "links": {
        const dir = mkdtempSync(resolve(tmpdir(), "join-"));
        try {
            cpSync("apps/app/links.mjs", resolve(dir, "links.mjs"));
            cpSync("apps/app/dist/.well-known", resolve(dir, "dist/.well-known"), {
                recursive: true,
            });
            const run = (release: boolean, team = "", certs = "") =>
                spawnSync(process.execPath, ["links.mjs", ...(release ? ["--release"] : [])], {
                    cwd: dir,
                    env: { APPLE_TEAM_ID: team, ANDROID_SHA256_FINGERPRINTS: certs },
                    encoding: "utf8",
                });
            const cert = Array(32).fill("AB").join(":");
            assert.match(run(true).stderr, /fingerprints/);
            assert.match(run(false, "bad", cert).stderr, /distribution Apple/);
            assert.match(run(false, "ABCDEFGHIJ", "bad").stderr, /fingerprints/);
            assert.equal(run(false, "", cert).status, 0);
            assert.match(run(true).stderr, /Apple distribution/);
            assert.equal(run(false, "ABCDEFGHIJ", cert).status, 0);
            assert.equal(run(true).status, 0);
        } finally {
            rmSync(dir, { recursive: true, force: true });
        }
        break;
    }
    case "hooks":
        if (existsSync(".git")) git("config", "core.hooksPath", ".githooks");
        break;
    case "staged": {
        const staged = new Set(names("diff", "--cached", "--name-only", "--no-renames"));
        for (const file of names("diff", "--name-only", "--no-renames").concat(
            names("ls-files", "--others", "--exclude-standard"),
        ))
            assert(
                !staged.has(file),
                `Partially staged file: ${file}. Stage or stash the remaining edits first.`,
            );
        break;
    }
    default:
        await verify();
}
