import { mkdirSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { requireContext } from "expo-router/internal/testing";
import { getTypedRoutesDeclarationFile } from "@expo/router-server/build/typed-routes/generate.js";

const routes = getTypedRoutesDeclarationFile(requireContext(resolve("app"), true, /\.tsx?$/));
if (!routes.includes("hrefInputParams") || !routes.includes("/e/[code]"))
    throw new Error("Missing Expo routes");
mkdirSync(".expo/types", { recursive: true });
writeFileSync(".expo/types/router.d.ts", routes);
