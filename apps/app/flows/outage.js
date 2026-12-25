var API = typeof API_URL !== "undefined" && API_URL ? API_URL : "http://localhost:8171";
var HOLD = typeof HOLD_MS !== "undefined" && HOLD_MS ? parseInt(HOLD_MS, 10) : 0;
var res = http.post(API + "/v1/dev/outage", {
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ seconds: parseInt(SECONDS, 10), run: output.run, holdMs: HOLD }),
});
if (res.status !== 204)
    throw new Error("The outage route returned " + res.status + ": " + res.body);
