// Plain-text phone delivery must expose link destinations without breaking URLs at message boundaries.
import { test } from "node:test";
import assert from "node:assert/strict";
import { phoneText, phoneTextParts } from "../app/dist/src/runtime/phoneText.js";

test("phone prose removes emphasis and renders headings and lists as readable plain text", () => {
  assert.equal(phoneText("## **Update**\n- **Ready** and *waiting*\n* __Confirmed__ with _notes_\n> ~~Old~~ ***New***"),
    "Update\n• Ready and waiting\n• Confirmed with notes\nOld New");
  assert.equal(phoneText("**A** __B__ *C* _D_ ~~E~~"), "A B C D E");
});

test("formatting preserves code, literal markers, identifiers and URL punctuation", () => {
  const code = "`**literal**`\n```js\nconst glob = '**/*.js';\n```";
  assert.equal(phoneText(code), code);
  assert.equal(phoneText("file_name_here \\*literal\\* **unfinished 2 * 3"), "file_name_here *literal* **unfinished 2 * 3");
  assert.equal(phoneText("**[Report](https://example.com/a_b_c?x=1&y=2)**"), "Report: https://example.com/a_b_c?x=1&y=2");
});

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
