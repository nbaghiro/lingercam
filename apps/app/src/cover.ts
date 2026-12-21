import { randomUUID } from "expo-crypto";
import type { Event } from "@linger/core/events";
import { api, uploadFile } from "@/api";
import { dropCopy, shrinkPhoto } from "@/shrink";

const COVER_EDGE = 1600;

export async function sendCover(eventId: string, uri: string): Promise<Event> {
    const jpeg = await shrinkPhoto(uri, COVER_EDGE);
    try {
        const uploadId = randomUUID();
        const { uploadUrl, version } = await api.events.cover(eventId, uploadId);
        await uploadFile(uploadUrl, jpeg, "image/jpeg");
        return await api.events.coverDone(eventId, uploadId, version);
    } finally {
        dropCopy(jpeg);
    }
}
