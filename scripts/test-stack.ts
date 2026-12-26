import { createServer } from "node:net";
import { once } from "node:events";

export default async function lockTestStack() {
    const lock = createServer((socket) => socket.destroy());
    lock.listen(8180, "127.0.0.1");
    try {
        await once(lock, "listening");
    } catch (cause) {
        throw new Error(
            "The LingerCam test stack is busy. Browser and native runs share accounts, rate limits and storage on this machine.",
            { cause },
        );
    }
    return () => {
        lock.close();
    };
}
