import type { Event } from "@linger/core/events";
import { api, uploadFile } from "@/api";
import { dropCopy, shrinkPhoto } from "@/shrink";

const COVER_EDGE = 1600;

export async function sendCover(eventId: string, uri: string): Promise<Event> {
    const jpeg = await shrinkPhoto(uri, COVER_EDGE);
    try {
        const { uploadUrl } = await api.events.cover(eventId);
        await uploadFile(uploadUrl, jpeg, "image/jpeg");
        return await api.events.coverDone(eventId);
    } finally {
        dropCopy(jpeg);
    }
}
