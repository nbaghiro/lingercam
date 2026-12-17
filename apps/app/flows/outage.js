/* global http, SECONDS, API_URL */
// Takes the local API down for SECONDS through its development outage route, or brings it back
// with SECONDS=0. Every other request is dropped meanwhile, as if the API were stopped.
var API = typeof API_URL !== "undefined" && API_URL ? API_URL : "http://localhost:8171";
var res = http.post(API + "/v1/dev/outage", {
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ seconds: parseInt(SECONDS, 10) }),
});
if (res.status !== 204)
    throw new Error("The outage route returned " + res.status + ": " + res.body);
