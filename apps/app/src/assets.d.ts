interface MetroAsset {
    (path: `${string}.${"png" | "jpg" | "jpeg" | "ttf" | "otf" | "wav"}`): number;
    (path: `${string}.woff2`): string;
}
