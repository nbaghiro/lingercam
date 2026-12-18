interface MetroAsset {
    (path: `${string}.${"png" | "jpg" | "jpeg" | "ttf" | "otf"}`): number;
    (path: `${string}.woff2`): string;
}
