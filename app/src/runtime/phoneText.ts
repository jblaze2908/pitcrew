// Messages transports accept plain text. Expose Markdown destinations without changing stored conversation text.
const unescape = (text: string) => text.replace(/\\([\\`*{}\[\]()<>!_])/g, "$1");
function links(text: string) {
  let out = "";
  for (let i = 0; i < text.length;) {
    if (text[i] === "\\" && i + 1 < text.length) { out += text.slice(i, i + 2); i += 2; continue; }
    if (text[i] !== "[" || text[i - 1] === "!") { out += text[i++]; continue; }
    const start = i; let end = i + 1, depth = 1;
    for (; end < text.length && depth; end++) {
      if (text[end] === "\\") { end++; continue; }
      if (text[end] === "[") depth++;
      if (text[end] === "]") depth--;
    }
    if (depth || text[end] !== "(") { out += text[i++]; continue; }
    let close = end + 1; depth = 1;
    for (; close < text.length && depth; close++) {
      if (text[close] === "\\") { close++; continue; }
      if (text[close] === "(") depth++;
      if (text[close] === ")") depth--;
    }
    if (depth) { out += text[i++]; continue; }
    const destination = text.slice(end + 1, close - 1).trim();
    const match = /^(?:<([^<>\n]+)>|(\S+?))(?:\s+["'][^\n]*["'])?$/.exec(destination);
    const url = unescape(match?.[1] || match?.[2] || ""), label = unescape(text.slice(start + 1, end - 1));
    if (!/^https?:\/\/[^\s<>]+$/i.test(url)) { out += text.slice(start, close); i = close; continue; }
    out += label && label !== url ? `${label}: ${url}` : url;
    i = close;
  }
  return out.replace(/<(https?:\/\/[^<>\s]+)>/gi, "$1");
}
export function phoneText(text: string) {
  // Code examples are literal; only prose links should become tappable destinations.
  return text.split(/(```[\s\S]*?```|`[^`\n]+`)/g).map((part, i) => i % 2 ? part : links(part)).join("");
}
export function phoneTextParts(text: string, limit: number) {
  const chars = Array.from(phoneText(text)), parts: string[] = [];
  for (let start = 0; start < chars.length;) {
    let end = Math.min(start + limit, chars.length);
    // Prefer a word boundary, so a URL that fits in one message is never cut in half.
    if (end < chars.length && !/\s/.test(chars[end]) && !/\s/.test(chars[end - 1])) {
      let boundary = end;
      while (boundary > start && !/\s/.test(chars[boundary - 1])) boundary--;
      if (boundary > start) end = boundary;
    }
    parts.push(chars.slice(start, end).join("")); start = end;
  }
  return parts;
}
