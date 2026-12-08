const { redact, redactJson } = require("D:/stm32-vibe/dist/core/redaction.js");

const cases = [
  '{"api_key":"supersecretvalue12345"}',
  '{"password":"hunter2secret"}',
  '{"secret":"abcdef1234567890"}',
  '{"token":"abcdef1234567890"}',
  '{"access_key":"abcdef1234567890"}',
  '{"apiKey":"abcdef1234567890"}',
  'api_key: supersecretvalue12345',
  'api_key: supersecretvalue123',
  '{"api_key":"short12"}',
  "sk-abcdefghijklmnop",
  "sk-abcdefghijklmno",
  '{"password":"hunter2"}',
  '{"sk-abcdefghijklmnop":"x"}',
];

for (const c of cases) {
  const r = redact(c);
  console.log((r === c ? "PASS-THROUGH" : "MASKED    "), JSON.stringify(c), "=>", JSON.stringify(r));
}

console.log("--- redactJson ---");
console.log(JSON.stringify(redactJson({ api_key: "supersecretvalue12345" })));
console.log(JSON.stringify(redactJson({ password: "hunter2secret" })));
console.log(JSON.stringify(redactJson({ nested: { token: "abcdef1234567890" } })));
console.log(JSON.stringify(redactJson({ ok: true, api_key: "supersecretvalue12345" })));
