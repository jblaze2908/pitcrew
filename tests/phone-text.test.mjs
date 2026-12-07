// Plain-text phone delivery must expose link destinations without breaking URLs at message boundaries.
import { test } from "node:test";
import assert from "node:assert/strict";
import { phoneText, phoneTextParts } from "../app/dist/src/runtime/phoneText.js";

test("phone links expose their actual destination, including balanced parentheses and query strings", () => {
  assert.equal(phoneText("Read [the report](https://example.com/a_(b)?x=1&y=2) and [notes](<https://example.com/notes> \"Notes\")."),
    "Read the report: https://example.com/a_(b)?x=1&y=2 and notes: https://example.com/notes.");
  assert.equal(phoneText("[https://example.com](https://example.com) <https://example.com/next>"), "https://example.com https://example.com/next");
  assert.equal(phoneText("[Report \\[draft\\]](https://example.com/a\\(b\\))"), "Report [draft]: https://example.com/a(b)");
});

test("literal examples, incomplete links and non-web destinations remain unchanged", () => {
  const text = "`[code](https://example.com)`\n```md\n[example](https://example.com)\n```\n[unfinished](https://example.com\n[file](/bot/work/report.pdf) [script](javascript:alert(1))";
  assert.equal(phoneText(text), text);
  assert.equal(phoneText("A [normal](https://example.com) after `code`"), "A normal: https://example.com after `code`");
});

test("long phone replies preserve a URL across parts and count emoji as code points", () => {
  const url = "https://example.com/report?item=42", text = `${"👋 ".repeat(18)}[Report](${url})\nDone`;
  const parts = phoneTextParts(text, 40);
  assert.equal(parts.join(""), phoneText(text));
  assert.ok(parts.some(part => part.includes(url)));
  assert.ok(parts.every(part => Array.from(part).length <= 40));
  assert.equal(phoneTextParts("x".repeat(100), 40).join(""), "x".repeat(100));
});
