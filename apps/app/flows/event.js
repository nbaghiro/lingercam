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

if (STEP === "create" || STEP === "manage" || STEP === "closed") {
    output.token = send("POST", "/v1/auth/demo").session;
    var now = Date.now();
    var created = send("POST", "/v1/events", {
        occasion: "party",
        title:
            STEP === "manage"
                ? "Game check"
                : STEP === "closed"
                  ? "Closed camera check"
                  : "Upload check",
        startsAt: new Date(now - 60000).toISOString(),
        endsAt: new Date(now + 3600000).toISOString(),
        timeZone: "America/Vancouver",
        revealMode: STEP === "closed" ? "custom" : "at-end",
        revealAt: STEP === "closed" ? new Date(now + 7200000).toISOString() : undefined,
        shotsPerGuest: 5,
        visibility: "everyone",
        look: "warm-98@1",
    }).event;
    send("POST", "/v1/events/" + created.id + "/live");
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
} else if (STEP === "cleanupHost" && output.title) {
    output.token = send("POST", "/v1/auth/demo").session;
    var events = send("GET", "/v1/events").events;
    events.forEach(function (event) {
        if (event.settings.title === output.title) send("DELETE", "/v1/events/" + event.id);
    });
} else if (STEP === "cleanup") {
    if (output.id) send("DELETE", "/v1/events/" + output.id);
} else if (STEP === "end") {
    send("POST", "/v1/events/" + output.id + "/end");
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
