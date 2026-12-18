const list = JSON.parse(
    http.get(`http://localhost:8176/api/v1/search?query=${encodeURIComponent(`to:${EMAIL}`)}`).body,
);
const id = list.messages[0].ID;
const message = JSON.parse(http.get(`http://localhost:8176/api/v1/message/${id}`).body);
output.code = message.Text.match(/\b\d{6}\b/)[0];
output.wrong = String((Number(output.code) + 1) % 1000000).padStart(6, "0");
