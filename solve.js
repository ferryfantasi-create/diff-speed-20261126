// A faster drop-in for makefun-diff 1.0.0.
//
// The same answer on every input: make.fun's own patch of { old, new }.
// Lines are cut after every "\n" (a "\r" is part of its line); a last line
// with no "\n" is a line too. The edit script is Myers's greedy search
// after the common prefix and suffix: on each diagonal the furthest
// reaching path wins, a deletion wins a tie over an insertion, no move
// steps past the end of either text, and every run of equal lines is
// followed as far as it goes. The patch lists the change runs with up to
// three kept lines of context, hunks at most six kept lines apart.
//
// Speed comes from doing that search on line ids instead of on the
// reference's per-path objects: each distinct line gets one small integer
// (its content, plus one bit for whether the line ends with "\n"), the
// search runs on Int32Array rows, and only the rows are kept so the path
// can be walked back. Nothing is cached between cases: every call builds
// its own ids and its own rows, and the result depends on nothing but
// the two texts it is handed.

const KEEP = 0;
const DEL = 1;
const INS = 2;

/** A text's lines as ids, plus the parts they came from for the patch. */
function tokenizeIds(text, ids) {
  const parts = text.split('\n');
  const last = parts.length - 1;
  const n = last + (parts[last] !== '' ? 1 : 0);
  const arr = new Int32Array(n);
  for (let i = 0; i < n; i++) {
    const content = parts[i];
    let cid = ids.get(content);
    if (cid === undefined) {
      cid = ids.size;
      ids.set(content, cid);
    }
    // Two lines are equal only when their content matches and their
    // "\n" (or its absence) matches, so the id carries both.
    arr[i] = cid * 2 + (i < last ? 1 : 0);
  }
  return { parts, last, n, ids: arr };
}

/**
 * The edit script's runs [{ kind, count }] of the id arrays a into b,
 * exactly as the reference's greedy search finds them.
 */
function myersRuns(a, b) {
  const n = a.length;
  const m = b.length;
  let prefix = 0;
  while (prefix < n && prefix < m && a[prefix] === b[prefix]) prefix++;
  let suffix = 0;
  while (suffix < n - prefix && suffix < m - prefix && a[n - 1 - suffix] === b[m - 1 - suffix]) suffix++;
  const na = n - prefix - suffix;
  const nb = m - prefix - suffix;
  const mid = [];
  if (na > 0 || nb > 0) {
    const A = a.subarray(prefix, n - suffix);
    const B = b.subarray(prefix, m - suffix);
    const N = na;
    const M = nb;
    // trace[d] is the row of furthest x reached on each diagonal after d
    // edits (diagonal k at index k + d), -1 where no path reaches it.
    const trace = [];
    let row = new Int32Array(1);
    let x = 0;
    while (x < N && x < M && A[x] === B[x]) x++;
    row[0] = x;
    trace.push(row);
    let D = -1;
    let kEnd = 0;
    if (x === N && x === M) {
      D = 0;
    } else {
      outer: for (let d = 1; d <= N + M; d++) {
        const prev = trace[d - 1];
        const plen = prev.length;
        const cur = new Int32Array(2 * d + 1);
        // prev[j] is the insertion candidate of cell j and the deletion
        // candidate of cell j + 2, so carry it along instead of reading twice.
        let prevVal = -1;
        for (let j = 0; j <= 2 * d; j += 2) {
          const k = j - d;
          const xm1 = prevVal;
          const xp1 = j < plen ? prev[j] : -1;
          let xDel = -1;
          let xIns = -1;
          if (xm1 >= 0 && xm1 < N) xDel = xm1 + 1;
          if (xp1 >= 0 && xp1 <= M + k) xIns = xp1;
          if (xDel < 0 && xIns < 0) {
            cur[j] = -1;
            prevVal = xp1;
            continue;
          }
          // The deletion's landing point against the insertion's: the
          // further into the old text wins, and the deletion on a tie.
          let xx = xDel >= 0 && (xIns < 0 || xDel >= xIns) ? xDel : xIns;
          let y = xx - k;
          while (xx < N && y < M && A[xx] === B[y]) {
            xx++;
            y++;
          }
          cur[j] = xx;
          prevVal = xp1;
          if (xx === N && y === M) {
            D = d;
            kEnd = k;
            trace.push(cur);
            break outer;
          }
        }
        trace.push(cur);
      }
    }
    if (D < 0) throw new Error('search failed');
    // Walk the rows back: at each level the move is recomputed from the
    // row below, which names the same move the forward pass took.
    const rev = [];
    let k = kEnd;
    let bx = N;
    for (let d = D; d >= 1; d--) {
      const prev = trace[d - 1];
      const j = k + d;
      const xm1 = j >= 2 ? prev[j - 2] : -1;
      const xp1 = j < prev.length ? prev[j] : -1;
      let xDel = -1;
      let xIns = -1;
      if (xm1 >= 0 && xm1 < N) xDel = xm1 + 1;
      if (xp1 >= 0 && xp1 <= M + k) xIns = xp1;
      const isDel = xDel >= 0 && (xIns < 0 || xDel >= xIns);
      const xMove = isDel ? xDel : xIns;
      const snake = bx - xMove;
      if (snake > 0) rev.push({ kind: KEEP, count: snake });
      rev.push({ kind: isDel ? DEL : INS, count: 1 });
      if (isDel) {
        k = k - 1;
        bx = xm1;
      } else {
        k = k + 1;
        bx = xp1;
      }
    }
    if (bx > 0) rev.push({ kind: KEEP, count: bx });
    rev.reverse();
    for (const r of rev) {
      const last = mid[mid.length - 1];
      if (last !== undefined && last.kind === r.kind) last.count += r.count;
      else mid.push({ kind: r.kind, count: r.count });
    }
  }
  const runs = [];
  if (prefix > 0) runs.push({ kind: KEEP, count: prefix });
  for (const r of mid) {
    const last = runs[runs.length - 1];
    if (last !== undefined && last.kind === r.kind) last.count += r.count;
    else runs.push({ kind: r.kind, count: r.count });
  }
  if (suffix > 0) {
    const last = runs[runs.length - 1];
    if (last !== undefined && last.kind === KEEP) last.count += suffix;
    else runs.push({ kind: KEEP, count: suffix });
  }
  return runs;
}

/** One patch line: its op, the line, and "%" when the line had no "\n". */
function written(op, parts, i, last) {
  const line = i < last ? parts[i] + '\n' : parts[i];
  return line.endsWith('\n') ? `${op}${line}` : `${op}${line}\n%\n`;
}

/** makefun-diff 1.0.0's answer for one case's input, faster. */
export function run(input) {
  if (input === null || typeof input !== 'object' || typeof input.old !== 'string' || typeof input.new !== 'string') {
    throw new TypeError('makefun-diff: the input is { old, new }, two strings');
  }
  const ids = new Map();
  const A = tokenizeIds(input.old, ids);
  const B = tokenizeIds(input.new, ids);
  const n = A.n;
  const m = B.n;
  const runs = myersRuns(A.ids, B.ids);

  // The change runs: stretches of deletions and insertions between keeps.
  const changes = [];
  let o = 0;
  let p = 0;
  let deleted = 0;
  let inserted = 0;
  for (const r of runs) {
    if (r.kind === KEEP) {
      o += r.count;
      p += r.count;
      continue;
    }
    let c = changes[changes.length - 1];
    if (c === undefined || c.o + c.dels !== o || c.p + c.ins !== p) {
      c = { o, p, dels: 0, ins: 0 };
      changes.push(c);
    }
    if (r.kind === DEL) {
      c.dels += r.count;
      o += r.count;
      deleted += r.count;
    } else {
      c.ins += r.count;
      p += r.count;
      inserted += r.count;
    }
  }

  // The hunks: change runs at most six kept lines apart share one.
  const hunks = [];
  for (const c of changes) {
    const h = hunks[hunks.length - 1];
    const prev = h !== undefined ? h[h.length - 1] : undefined;
    if (prev !== undefined && c.o - (prev.o + prev.dels) <= 6) h.push(c);
    else hunks.push([c]);
  }
  const out = [`makefun-diff/1 old=${n} new=${m} hunks=${hunks.length} deleted=${deleted} inserted=${inserted}\n`];
  for (const h of hunks) {
    const first = h[0];
    const last = h[h.length - 1];
    const oldStart = Math.max(0, first.o - 3);
    const newStart = first.p - (first.o - oldStart);
    const after = Math.min(3, n - (last.o + last.dels));
    const oldEnd = last.o + last.dels + after;
    const newEnd = last.p + last.ins + after;
    out.push(`@ ${oldStart + 1} ${oldEnd - oldStart} ${newStart + 1} ${newEnd - newStart}\n`);
    let at = oldStart;
    for (const c of h) {
      for (; at < c.o; at++) out.push(written('=', A.parts, at, A.last));
      for (let i = 0; i < c.dels; i++) out.push(written('-', A.parts, c.o + i, A.last));
      for (let i = 0; i < c.ins; i++) out.push(written('+', B.parts, c.p + i, B.last));
      at = c.o + c.dels;
    }
    for (; at < oldEnd; at++) out.push(written('=', A.parts, at, A.last));
  }
  return out.join('');
}
