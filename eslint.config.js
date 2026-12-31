import { dirname, relative, resolve } from "node:path";
import * as astro from "astro-eslint-parser";
import js from "@eslint/js";
import reactHooks from "eslint-plugin-react-hooks";
import globals from "globals";
import tseslint from "typescript-eslint";

/** @type {import("eslint").Rule.RuleModule} */
const boundary = {
    create(context) {
        const file = relative(context.cwd, context.filename).replaceAll("\\", "/");
        const owner = file.split("/").slice(0, 2).join("/");
        function check(/** @type {import("estree").Node} */ node) {
            const spec =
                node.type === "Literal"
                    ? node.value
                    : node.type === "TemplateLiteral" && !node.expressions.length
                      ? node.quasis[0]?.value.cooked
                      : null;
            if (typeof spec === "string") {
                if (spec.startsWith(".") || spec.startsWith("/")) {
                    const target = relative(
                        context.cwd,
                        resolve(dirname(context.filename), spec),
                    ).replaceAll("\\", "/");
                    if (
                        target.startsWith(owner + "/") ||
                        (owner !== "packages/core" && target.startsWith("brand/"))
                    )
                        return;
                } else if (owner === "packages/core") {
                    if (
                        spec === "zod" ||
                        (file.endsWith(".test.ts") && ["vitest", "canvaskit-wasm"].includes(spec))
                    )
                        return;
                } else if (!/^(?:@linger\/)?(?:app|api|site)(?:\/|$)/.test(spec)) return;
            }
            context.report({
                node,
                message: "Use a literal import within this workspace or a shared core package.",
            });
        }
        return {
            ImportDeclaration: (node) => check(node.source),
            ExportAllDeclaration: (node) => check(node.source),
            ExportNamedDeclaration: (node) => {
                if (node.source) check(node.source);
            },
            ImportExpression: (node) => check(node.source),
            CallExpression: (node) => {
                if (
                    node.callee.type === "Identifier" &&
                    node.callee.name === "require" &&
                    node.arguments[0]
                )
                    check(node.arguments[0]);
            },
        };
    },
};

export default tseslint.config(
    {
        ignores: [
            ".scratchpad/**",
            "playwright-report/**",
            "test-results/**",
            ".scratchpad/**",
            "**/node_modules/**",
            "**/dist/**",
            "**/.expo/**",
            "**/.astro/**",
            "**/ios/**",
            "**/android/**",
            "**/expo-env.d.ts",
            "**/drizzle/**",
            ".scratchpad/**",
        ],
    },
    {
        linterOptions: {
            noInlineConfig: true,
            reportUnusedDisableDirectives: "error",
            reportUnusedInlineConfigs: "error",
        },
    },
    js.configs.recommended,
    ...tseslint.configs.recommended,
    {
        files: ["**/*.astro"],
        languageOptions: {
            parser: astro,
            globals: { Fragment: "readonly", URL: "readonly" },
            parserOptions: { parser: tseslint.parser },
        },
    },
    {
        files: ["**/*.{ts,tsx,js,mjs,cjs,astro}"],
        rules: {
            "@typescript-eslint/ban-ts-comment": [
                "error",
                { "ts-expect-error": true, "ts-ignore": true, "ts-nocheck": true },
            ],
            "@typescript-eslint/no-explicit-any": "error",
            "no-restricted-syntax": [
                "error",
                {
                    selector: "MemberExpression[property.name=/^(only|fixme|todo|skipIf|runIf)$/]",
                    message: "Do not focus or disable tests.",
                },
                {
                    selector:
                        "MemberExpression[computed=true][property.value=/^(only|skip|fixme|todo)$/]",
                    message: "Do not focus or disable tests.",
                },
                {
                    selector: "MemberExpression[property.name=skip]",
                    message: "Select prerequisites in the runner.",
                },
            ],
        },
    },
    {
        files: ["**/*.{ts,tsx}"],
        languageOptions: {
            parserOptions: {
                project: [
                    "./apps/*/tsconfig.json",
                    "./packages/*/tsconfig.json",
                    "./tsconfig.tools.json",
                ],
                tsconfigRootDir: import.meta.dirname,
            },
        },
        rules: {
            "@typescript-eslint/no-floating-promises": ["error", { ignoreVoid: false }],
            "@typescript-eslint/no-misused-promises": "error",
            "@typescript-eslint/no-unsafe-assignment": "error",
            "@typescript-eslint/no-base-to-string": "error",
            "@typescript-eslint/no-unsafe-argument": "error",
            "@typescript-eslint/no-unsafe-call": "error",
            "@typescript-eslint/no-unsafe-member-access": "error",
            "@typescript-eslint/no-unsafe-return": "error",
            "@typescript-eslint/no-unnecessary-type-assertion": "error",
            "@typescript-eslint/no-non-null-assertion": "error",
        },
    },
    {
        files: ["**/*.{ts,tsx}"],
        plugins: { "react-hooks": reactHooks },
        rules: {
            ...reactHooks.configs.recommended.rules,
            "@typescript-eslint/consistent-type-imports": "error",
            "@typescript-eslint/no-unused-vars": ["error", { argsIgnorePattern: "^_" }],
            "no-console": "error",
            "no-void": "error",
        },
    },
    {
        files: ["**/*.{js,cjs,mjs}"],
        languageOptions: { globals: { ...globals.node } },
    },
    {
        files: ["apps/app/flows/**/*.js"],
        languageOptions: {
            globals: {
                http: "readonly",
                output: "readonly",
                json: "readonly",
                STEP: "readonly",
                COUNT: "readonly",
                API_URL: "readonly",
                EMAIL: "readonly",
                SECONDS: "readonly",
                NAME: "readonly",
                REVEAL_IN: "readonly",
                TITLE: "readonly",
                WITHIN: "readonly",
                HOLD_MS: "readonly",
            },
        },
    },
    {
        files: ["apps/**", "packages/core/**"],
        plugins: { workspace: { rules: { boundary } } },
        rules: { "workspace/boundary": "error" },
    },
    {
        // React Native bundles images, fonts and sounds through require().
        files: ["apps/app/**"],
        rules: {
            "@typescript-eslint/no-require-imports": [
                "error",
                { allow: ["\\.(png|jpe?g|otf|ttf|woff2|wav)$"] },
            ],
        },
    },
    {
        files: ["apps/app/metro.config.js"],
        rules: {
            "@typescript-eslint/no-require-imports": ["error", { allow: ["^expo/metro-config$"] }],
        },
    },
);
