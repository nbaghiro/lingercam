var API = typeof API_URL !== "undefined" && API_URL ? API_URL : "http://localhost:8171";

/** @param {string} method
 * @param {string} path
 * @param {Record<string,unknown> & {device?:string}} [body] */
function send(method, path, body) {
    /** @type {{headers:Record<string,string>, body?:string}} */
    var options = { headers: { "Content-Type": "application/json" } };
    if (body && body.device) options.headers["x-device"] = body.device;
    else if (output.token) options.headers.Authorization = "Bearer " + output.token;
    // Maestro's http.post needs a body, even for routes that read none.
    if (method !== "GET") options.body = JSON.stringify(body === undefined ? {} : body);
    var res =
        method === "DELETE"
            ? http.delete(API + path, options)
            : method === "GET"
              ? http.get(API + path, options)
              : http.post(API + path, options);
    if (res.ok === false || res.status >= 400) {
        throw new Error(method + " " + path + " returned " + res.status + ": " + res.body);
    }
    return json(res.body || "{}");
}

if (["create", "manage", "closed", "closing", "draft", "other"].includes(STEP)) {
    output.token = send("POST", "/v1/auth/demo").session;
    var now = Date.now();
    var later = STEP === "closed" || STEP === "closing";
    if (STEP === "draft") output.draft = "Resume " + now;
    if (STEP === "other") output.other = "Separate " + now;
    var created = send("POST", "/v1/events", {
        occasion: "party",
        title:
            STEP === "manage"
                ? "Game check"
                : STEP === "closed"
                  ? "Closed camera check"
                  : STEP === "closing"
                    ? "Closing camera check"
                    : STEP === "draft"
                      ? output.draft
                      : STEP === "other"
                        ? output.other
                        : "Upload check",
        startsAt: new Date(now - 60000).toISOString(),
        // Long enough for a guest to join and open the camera before it closes.
        endsAt: new Date(now + (STEP === "closing" ? 90000 : 3600000)).toISOString(),
        timeZone: "America/Vancouver",
        revealMode: later ? "custom" : "at-end",
        revealAt: later ? new Date(now + 7200000).toISOString() : undefined,
        shotsPerGuest: 5,
        visibility: "everyone",
        look: "warm-98@1",
    }).event;
    if (STEP !== "draft") send("POST", "/v1/events/" + created.id + "/live");
    output.id = created.id;
    output.code = created.code;
    if (STEP === "closed") send("POST", "/v1/events/" + created.id + "/end");
    if (STEP === "manage") {
        output.spaced = created.code.split("").join(" ");
        for (var i = 0; i < 9; i++) {
            send("POST", "/v1/e/" + output.code + "/join", {
                device: "maestro-" + output.code + "-" + i,
                name: "Guest " + i,
            });
        }
    }
} else if (STEP === "reveal") {
    // An at-end event that reveals while the flow watches, with photos from two other guests.
    output.token = send("POST", "/v1/auth/demo").session;
    var at = Date.now() + parseInt(typeof REVEAL_IN !== "undefined" ? REVEAL_IN : "100", 10) * 1000;
    var reveal = send("POST", "/v1/events", {
        occasion: "party",
        title: typeof TITLE !== "undefined" && TITLE ? TITLE : "Reveal check",
        startsAt: new Date(Date.now() - 60000).toISOString(),
        endsAt: new Date(at).toISOString(),
        timeZone: "America/Vancouver",
        revealMode: "at-end",
        shotsPerGuest: 5,
        visibility: "everyone",
        look: "warm-98@1",
    }).event;
    send("POST", "/v1/events/" + reveal.id + "/live");
    send("POST", "/v1/dev/shots", { code: reveal.code, names: ["Ana Lopez", "Ben"] });
    output.id = reveal.id;
    output.code = reveal.code;
    output.revealsAt = String(at);
} else if (STEP === "onTime") {
    var late = Date.now() - Number(output.revealsAt);
    if (!(late <= parseInt(WITHIN, 10) * 1000)) {
        throw new Error("The moment showed " + Math.round(late / 1000) + " s after the reveal");
    }
} else if (STEP === "pastEnd") {
    output.token = send("POST", "/v1/auth/demo").session;
    var then = Date.now();
    output.id = send("POST", "/v1/events", {
        occasion: "party",
        title: "Past end check",
        startsAt: new Date(then - 3 * 3600000).toISOString(),
        endsAt: new Date(then - 3600000).toISOString(),
        timeZone: "America/Vancouver",
        revealMode: "at-end",
        shotsPerGuest: 5,
        visibility: "everyone",
        look: "warm-98@1",
    }).event.id;
} else if (STEP === "refuseCovers" || STEP === "acceptCovers") {
    output.token = send("POST", "/v1/auth/demo").session;
    send("POST", "/v1/dev/refuse-covers", { refuse: STEP === "refuseCovers" });
} else if (STEP === "coverSaved") {
    output.token = send("POST", "/v1/auth/demo").session;
    var until = Date.now() + 30000;
    var saved = false;
    while (Date.now() < until && !saved) {
        saved = send("GET", "/v1/events").events.some(function (event) {
            return event.settings.title === output.title && Boolean(event.coverUrl);
        });
    }
    if (!saved) throw new Error("The cover for " + output.title + " never arrived");
} else if (STEP === "cleanupHost" && (output.title || output.draft)) {
    output.token = send("POST", "/v1/auth/demo").session;
    var events = send("GET", "/v1/events").events;
    events.forEach(function (event) {
        if ([output.title, output.draft, output.other].includes(event.settings.title))
            send("DELETE", "/v1/events/" + event.id);
    });
} else if (STEP === "paidDraft") {
    output.token = send("POST", "/v1/auth/demo").session;
    var draftStart = Date.now() + 86400000;
    output.title = "Paid draft " + (Date.now() % 100000);
    var draft = send("POST", "/v1/events", {
        occasion: "party",
        title: output.title,
        startsAt: new Date(draftStart).toISOString(),
        endsAt: new Date(draftStart + 3600000).toISOString(),
        timeZone: "America/Vancouver",
        revealMode: "at-end",
        shotsPerGuest: 10,
        visibility: "everyone",
        look: "warm-98@1",
    }).event;
    send("POST", "/v1/billing/dev-claim", {
        eventId: draft.id,
        productId: "linger.addon.unlimited",
    });
    output.id = draft.id;
} else if (STEP === "invite") {
    // A draft for tomorrow with the longest name allowed, for the flow to take live.
    output.token = send("POST", "/v1/auth/demo").session;
    var opens = Date.now() + 86400000;
    var invite = send("POST", "/v1/events", {
        occasion: "wedding",
        title: "Alexandra & Christopher's Midsummer Wedding, Willowbrook Inn",
        startsAt: new Date(opens).toISOString(),
        endsAt: new Date(opens + 3600000).toISOString(),
        timeZone: "Asia/Tokyo",
        revealMode: "next-morning",
        shotsPerGuest: 24,
        visibility: "everyone",
        look: "mono@1",
    }).event;
    output.id = invite.id;
    output.code = invite.code;
    output.spaced = invite.code.split("").join(" ");
} else if (STEP === "cleanup") {
    if (output.id) send("DELETE", "/v1/events/" + output.id);
    output.id = "";
} else if (STEP === "end") {
    send("POST", "/v1/events/" + output.id + "/end");
} else if (STEP === "remove") {
    var people = send("GET", "/v1/e/" + output.code + "/people").people;
    var guest = people.find(function (p) {
        return !p.host && p.name === NAME;
    });
    if (!guest) {
        var names = people.map(function (p) {
            return p.name;
        });
        throw new Error("No guest called " + NAME + " in " + output.code + ": " + names.join(", "));
    }
    send("DELETE", "/v1/events/" + output.id + "/guests/" + guest.id);
} else if (STEP === "arrived") {
    var want = parseInt(COUNT, 10);
    var deadline = Date.now() + 30000;
    var total = 0;
    while (Date.now() < deadline) {
        total = send("GET", "/v1/e/" + output.code + "/gallery").total;
        if (total >= want) break;
    }
    if (total < want) throw new Error("Expected " + want + " photos on the server, got " + total);
}
