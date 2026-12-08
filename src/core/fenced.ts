const FENCE_RE = /^ {0,3}(`{3,}|~{3,})(.*?)\r?$/gm;

export function codeFenceRanges(text: string): Array<[number, number]> {
  const ranges: Array<[number, number]> = [];
  let opening: { start: number; fence: string } | null = null;
  const rx = new RegExp(FENCE_RE.source, "gm");
  let m: RegExpExecArray | null;
  while ((m = rx.exec(text)) !== null) {
    const fence = m[1];
    const info = m[2];
    if (opening === null) {
      if (fence[0] === "`" && info.includes("`")) {
        continue; // not a CommonMark fence opener
      }
      opening = { start: m.index, fence };
    } else if (fence[0] === opening.fence[0] && fence.length >= opening.fence.length && !info.trim()) {
      ranges.push([opening.start, m.index + m[0].length]);
      opening = null;
    }
  }
  return ranges;
}

function inRanges(pos: number, ranges: Array<[number, number]>): boolean {
  return ranges.some(([s, e]) => s <= pos && pos < e);
}

export function searchOutside(
  pattern: string,
  text: string,
  pos: number,
  fences: Array<[number, number]>,
): { start: number; end: number } | null {
  const rx = new RegExp(pattern, "gm");
  rx.lastIndex = pos;
  while (true) {
    const m = rx.exec(text);
    if (!m) return null;
    if (!inRanges(m.index, fences)) {
      return { start: m.index, end: m.index + m[0].length };
    }
    rx.lastIndex = m.index + m[0].length;
  }
}

export function newlineOf(text: string): string {
  return text.includes("\r\n") ? "\r\n" : "\n";
}

export function replaceFencedSpans(
  text: string,
  spans: Array<[number, number]>,
  replacement: string,
): string {
  if (spans.length === 0) {
    return text;
  }
  const [s0, e0] = spans[0];
  let out = text.slice(0, s0) + replacement;
  let cursor = e0;
  for (const [s, e] of spans.slice(1)) {
    out += text.slice(cursor, s);
    cursor = e;
    if (text.startsWith("\r\n", cursor)) {
      cursor += 2;
    } else if (text.startsWith("\n", cursor)) {
      cursor += 1;
    }
  }
  out += text.slice(cursor);
  return out;
}
