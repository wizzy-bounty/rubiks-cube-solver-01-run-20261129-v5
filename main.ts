import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

// Fresh Rubik's Cube solver for make.fun rubiks-cube-solver-01-run-20261129.
// Approach: Kociemba-style coordinates derived from cube geometry, then a
// total-length target search. Phase 1 enumerates paths into the G1 subgroup
// ordered by admissible heuristics; phase 2 is solved optimally with IDA*,
// transposition caches, and a meet-in-the-middle table. All cutoffs are node
// budgets, never clocks, so repeated runs agree byte for byte.

export const FACES = 'URFDLB';
export const MOVE_NAMES = [];
for (const f of FACES) for (const s of ['', '2', "'"]) MOVE_NAMES.push(f + s);
const FACE_OF = (m) => (m / 3) | 0;
const AXIS_OF = (m) => FACE_OF(m) % 3;
const INV_MOVE = (m) => FACE_OF(m) * 3 + (m % 3 === 1 ? 1 : 2 - (m % 3));

// ---------- geometry: facelets as (position, normal) ----------
const NORMALS = [[0, 1, 0], [1, 0, 0], [0, 0, 1], [0, -1, 0], [-1, 0, 0], [0, 0, -1]];
function faceletPos(face, r, c) {
  switch (face) {
    case 0: return [c - 1, 1, r - 1];       // U: F at bottom of picture
    case 1: return [1, 1 - r, 1 - c];       // R: F at left
    case 2: return [c - 1, 1 - r, 1];       // F
    case 3: return [c - 1, -1, 1 - r];      // D: F at top of picture
    case 4: return [-1, 1 - r, c - 1];      // L: B at left
    default: return [1 - c, 1 - r, -1];     // B: R at left
  }
}
const FACELET_POS = [];
const FACELET_NORM = [];
const faceletIndexByKey = new Map();
for (let face = 0; face < 6; face++) {
  for (let r = 0; r < 3; r++) for (let c = 0; c < 3; c++) {
    const idx = face * 9 + r * 3 + c;
    const p = faceletPos(face, r, c);
    FACELET_POS[idx] = p;
    FACELET_NORM[idx] = NORMALS[face];
    faceletIndexByKey.set(p.join(',') + '|' + NORMALS[face].join(','), idx);
  }
}
function rotateVec(face, v) {
  const [x, y, z] = v;
  switch (face) {
    case 0: return [-z, y, x];   // U clockwise from above
    case 3: return [z, y, -x];   // D clockwise from below
    case 1: return [x, z, -y];   // R clockwise from right
    case 4: return [x, -z, y];   // L clockwise from left
    case 2: return [y, -x, z];   // F clockwise from front
    default: return [-y, x, z];  // B clockwise from back
  }
}
function layerCoord(face, p) {
  const axis = face % 3; // 0:y(U/D) 1:x(R/L) 2:z(F/B)
  const coord = axis === 0 ? p[1] : axis === 1 ? p[0] : p[2];
  return face < 3 ? coord === 1 : coord === -1;
}
// FACELET_PERM[m][dest] = source facelet index after move m.
const FACELET_PERM = [];
for (let face = 0; face < 6; face++) {
  let perm = Array.from({ length: 54 }, (_, i) => i);
  for (let power = 0; power < 3; power++) {
    const next = new Array(54);
    for (let src = 0; src < 54; src++) {
      const p = FACELET_POS[src];
      if (!layerCoord(face, p)) { next[src] = perm[src]; continue; }
      const rp = rotateVec(face, p);
      const rn = rotateVec(face, FACELET_NORM[src]);
      const dest = faceletIndexByKey.get(rp.join(',') + '|' + rn.join(','));
      next[dest] = perm[src];
    }
    perm = next;
    FACELET_PERM[face * 3 + power] = perm.slice();
  }
}
export function applyFaceletMoves(facelets, moves) {
  let cur = facelets.slice();
  for (const m of moves) {
    const perm = FACELET_PERM[m];
    const nxt = new Array(54);
    for (let i = 0; i < 54; i++) nxt[i] = cur[perm[i]];
    cur = nxt;
  }
  return cur;
}
export const SOLVED_FACELETS = 'UUUUUUUUURRRRRRRRRFFFFFFFFFDDDDDDDDDLLLLLLLLLBBBBBBBBB'.split('');

// ---------- cubies ----------
const CORNER_POS = [[1,1,1],[-1,1,1],[-1,1,-1],[1,1,-1],[1,-1,1],[-1,-1,1],[-1,-1,-1],[1,-1,-1]];
const CORNER_SLOT_FACES = [[0,1,2],[0,2,4],[0,4,5],[0,5,1],[3,2,1],[3,4,2],[3,5,4],[3,1,5]];
const EDGE_POS = [[1,1,0],[0,1,1],[-1,1,0],[0,1,-1],[1,-1,0],[0,-1,1],[-1,-1,0],[0,-1,-1],[1,0,1],[-1,0,1],[-1,0,-1],[1,0,-1]];
const EDGE_SLOT_FACES = [[0,1],[0,2],[0,4],[0,5],[3,1],[3,2],[3,4],[3,5],[2,1],[2,4],[5,4],[5,1]];
function faceletAt(pos, face) {
  return faceletIndexByKey.get(pos.join(',') + '|' + NORMALS[face].join(','));
}
const CORNER_FACELET = CORNER_POS.map((p, i) => CORNER_SLOT_FACES[i].map((f) => faceletAt(p, f)));
const EDGE_FACELET = EDGE_POS.map((p, i) => EDGE_SLOT_FACES[i].map((f) => faceletAt(p, f)));
const CORNER_COLORS = CORNER_SLOT_FACES.map((fs) => fs.map((f) => FACES[f]).join(''));
const EDGE_COLORS = EDGE_SLOT_FACES.map((fs) => fs.map((f) => FACES[f]).join(''));

export function cubieFromFacelets(facelets) {
  const s = typeof facelets === 'string' ? facelets.split('') : facelets;
  const cp = new Array(8), co = new Array(8), ep = new Array(12), eo = new Array(12);
  const usedC = new Set(), usedE = new Set();
  for (let i = 0; i < 8; i++) {
    const cols = CORNER_FACELET[i].map((fi) => s[fi]);
    let ori = cols.findIndex((ch) => ch === 'U' || ch === 'D');
    if (ori < 0) return null;
    const key = cols[ori] + cols[(ori + 1) % 3] + cols[(ori + 2) % 3];
    const j = CORNER_COLORS.indexOf(key);
    if (j < 0 || usedC.has(j)) return null;
    usedC.add(j); cp[i] = j; co[i] = ori;
  }
  for (let i = 0; i < 12; i++) {
    const a = s[EDGE_FACELET[i][0]], b = s[EDGE_FACELET[i][1]];
    let j = EDGE_COLORS.indexOf(a + b), o = 0;
    if (j < 0) { j = EDGE_COLORS.indexOf(b + a); o = 1; }
    if (j < 0 || usedE.has(j)) return null;
    usedE.add(j); ep[i] = j; eo[i] = o;
  }
  return { cp, co, ep, eo };
}
export function cubieToFacelets(c) {
  const out = new Array(54);
  for (let f = 0; f < 6; f++) out[f * 9 + 4] = FACES[f];
  for (let i = 0; i < 8; i++) for (let n = 0; n < 3; n++) out[CORNER_FACELET[i][(n + c.co[i]) % 3]] = CORNER_COLORS[c.cp[i]][n];
  for (let i = 0; i < 12; i++) for (let n = 0; n < 2; n++) out[EDGE_FACELET[i][(n + c.eo[i]) % 2]] = EDGE_COLORS[c.ep[i]][n];
  return out.join('');
}
function solvedCubie() {
  return { cp: [0,1,2,3,4,5,6,7], co: [0,0,0,0,0,0,0,0], ep: [0,1,2,3,4,5,6,7,8,9,10,11], eo: [0,0,0,0,0,0,0,0,0,0,0,0] };
}
export function applyCubieMove(c, m) {
  const mv = CUBIE_MOVES[m];
  const cp = new Array(8), co = new Array(8), ep = new Array(12), eo = new Array(12);
  for (let to = 0; to < 8; to++) { const from = mv.cp[to]; cp[to] = c.cp[from]; co[to] = (c.co[from] + mv.co[to]) % 3; }
  for (let to = 0; to < 12; to++) { const from = mv.ep[to]; ep[to] = c.ep[from]; eo[to] = (c.eo[from] + mv.eo[to]) % 2; }
  return { cp, co, ep, eo };
}
export function isSolvedCubie(c) {
  for (let i = 0; i < 8; i++) if (c.cp[i] !== i || c.co[i] !== 0) return false;
  for (let i = 0; i < 12; i++) if (c.ep[i] !== i || c.eo[i] !== 0) return false;
  return true;
}
export function multiplyCubie(a, b) {
  const cp = new Array(8), co = new Array(8), ep = new Array(12), eo = new Array(12);
  for (let to = 0; to < 8; to++) { const from = b.cp[to]; cp[to] = a.cp[from]; co[to] = (a.co[from] + b.co[to]) % 3; }
  for (let to = 0; to < 12; to++) { const from = b.ep[to]; ep[to] = a.ep[from]; eo[to] = (a.eo[from] + b.eo[to]) % 2; }
  return { cp, co, ep, eo };
}
export function invertCubie(c) {
  const cp = new Array(8), co = new Array(8), ep = new Array(12), eo = new Array(12);
  for (let i = 0; i < 8; i++) { cp[c.cp[i]] = i; co[c.cp[i]] = (3 - c.co[i]) % 3; }
  for (let i = 0; i < 12; i++) { ep[c.ep[i]] = i; eo[c.ep[i]] = c.eo[i]; }
  return { cp, co, ep, eo };
}
const CUBIE_MOVES = [];
for (let m = 0; m < 18; m++) {
  CUBIE_MOVES[m] = cubieFromFacelets(applyFaceletMoves(SOLVED_FACELETS, [m]));
}

// Whole-cube rotations used as solver views (conjugation): rotate positions and
// normals, then rename colours so centres return to standard. A move on face f
// in the rotated view is a move on face invMap[f] in the original cube.
function rotateAxisVec(axis, v) {
  const [x, y, z] = v;
  return axis === 0 ? [x, -z, y] : [-y, x, z]; // axis 0: about x (U->F); axis 1: about z (R->U)
}
const ROTATIONS = [{ perm: null, colorMap: [0, 1, 2, 3, 4, 5], invMap: [0, 1, 2, 3, 4, 5] }];
for (const axis of [0, 1]) {
  const perm = new Array(54);
  for (let src = 0; src < 54; src++) {
    const rp = rotateAxisVec(axis, FACELET_POS[src]);
    const rn = rotateAxisVec(axis, FACELET_NORM[src]);
    perm[faceletIndexByKey.get(rp.join(',') + '|' + rn.join(','))] = src;
  }
  const colorMap = NORMALS.map((n) => NORMALS.findIndex((m) => m.join(',') === rotateAxisVec(axis, n).join(',')));
  const invMap = new Array(6);
  colorMap.forEach((f, i) => { invMap[f] = i; });
  ROTATIONS.push({ perm, colorMap, invMap });
}
function rotateCubie(cubie, rot) {
  if (!rot.perm) return cubie;
  const facelets = cubieToFacelets(cubie).split('');
  const out = new Array(54);
  for (let dest = 0; dest < 54; dest++) out[dest] = FACES[rot.colorMap[FACES.indexOf(facelets[rot.perm[dest]])]];
  return cubieFromFacelets(out);
}
const remapMoves = (moves, invMap) => moves.map((m) => invMap[FACE_OF(m)] * 3 + (m % 3));

// ---------- coordinates ----------
const FACT = [1, 1, 2, 6, 24, 120, 720, 5040, 40320];
const BINOM = [];
for (let n = 0; n < 13; n++) { BINOM[n] = []; for (let k = 0; k < 13; k++) BINOM[n][k] = (k < 0 || k > n) ? 0 : (k === 0 || k === n) ? 1 : BINOM[n - 1][k - 1] + BINOM[n - 1][k]; }
function permRank(p) {
  let r = 0;
  for (let i = 0; i < p.length; i++) { let c = 0; for (let j = i + 1; j < p.length; j++) if (p[j] < p[i]) c++; r += c * FACT[p.length - 1 - i]; }
  return r;
}
function permUnrank(r, n) {
  const avail = Array.from({ length: n }, (_, i) => i);
  const out = new Array(n);
  for (let i = 0; i < n; i++) { const f = FACT[n - 1 - i]; const k = (r / f) | 0; r -= k * f; out[i] = avail.splice(k, 1)[0]; }
  return out;
}
const twistOf = (co) => { let t = 0; for (let i = 0; i < 7; i++) t = t * 3 + co[i]; return t; };
const flipOf = (eo) => { let t = 0; for (let i = 0; i < 11; i++) t = t * 2 + eo[i]; return t; };
function sliceOf(ep) {
  let rank = 0, sel = 0;
  for (let pos = 0; pos < 12; pos++) if (ep[pos] >= 8) { sel++; rank += BINOM[pos][sel]; }
  return 494 - rank;
}
const cornerPermOf = (cp) => permRank(cp);
const edgeUDPermOf = (ep) => permRank(ep.slice(0, 8));
const slicePermOf = (ep) => permRank(ep.slice(8).map((x) => x - 8));

// move tables
const TWIST_N = 2187, FLIP_N = 2048, SLICE_N = 495, CORNER_N = 40320;
const twistMove = new Int32Array(TWIST_N * 18);
const flipMove = new Int32Array(FLIP_N * 18);
const sliceMove = new Int32Array(SLICE_N * 18);
const cornerMove = new Int32Array(CORNER_N * 18);
const P2_MOVES = [0, 1, 2, 9, 10, 11, 4, 7, 13, 16]; // U U2 U' D D2 D' R2 F2 L2 B2
const P2_INDEX = new Int32Array(18).fill(-1);
P2_MOVES.forEach((m, i) => { P2_INDEX[m] = i; });
const edgeUDMove = new Int32Array(CORNER_N * 10);
const slicePermMove = new Int32Array(24 * 10);

function buildMoveTables() {
  for (let t = 0; t < TWIST_N; t++) {
    const co = new Array(8).fill(0); let x = t, sum = 0;
    for (let i = 6; i >= 0; i--) { co[i] = x % 3; sum += co[i]; x = (x / 3) | 0; }
    co[7] = (3 - (sum % 3)) % 3;
    const base = solvedCubie(); base.co = co;
    for (let m = 0; m < 18; m++) twistMove[t * 18 + m] = twistOf(applyCubieMove(base, m).co);
  }
  for (let t = 0; t < FLIP_N; t++) {
    const eo = new Array(12).fill(0); let sum = 0;
    for (let i = 0; i < 11; i++) { eo[i] = (t >> (10 - i)) & 1; sum += eo[i]; }
    eo[11] = sum % 2;
    const base = solvedCubie(); base.eo = eo;
    for (let m = 0; m < 18; m++) flipMove[t * 18 + m] = flipOf(applyCubieMove(base, m).eo);
  }
  for (let s = 0; s < SLICE_N; s++) {
    let rank = 494 - s;
    const pos = [];
    for (let k = 4; k >= 1; k--) { let p = k - 1; while (BINOM[p + 1][k] <= rank) p++; pos[k - 1] = p; rank -= BINOM[p][k]; }
    const ep = new Array(12); let ud = 0;
    for (let i = 0; i < 12; i++) ep[i] = pos.includes(i) ? 8 + pos.indexOf(i) : ud++;
    const base = solvedCubie(); base.ep = ep;
    for (let m = 0; m < 18; m++) sliceMove[s * 18 + m] = sliceOf(applyCubieMove(base, m).ep);
  }
  for (let c = 0; c < CORNER_N; c++) {
    const base = solvedCubie(); base.cp = permUnrank(c, 8);
    for (let m = 0; m < 18; m++) cornerMove[c * 18 + m] = cornerPermOf(applyCubieMove(base, m).cp);
  }
  for (let e = 0; e < CORNER_N; e++) {
    const base = solvedCubie(); base.ep = permUnrank(e, 8).concat([8, 9, 10, 11]);
    for (let i = 0; i < 10; i++) edgeUDMove[e * 10 + i] = edgeUDPermOf(applyCubieMove(base, P2_MOVES[i]).ep);
  }
  for (let s = 0; s < 24; s++) {
    const base = solvedCubie(); base.ep = [0,1,2,3,4,5,6,7].concat(permUnrank(s, 4).map((x) => x + 8));
    for (let i = 0; i < 10; i++) slicePermMove[s * 10 + i] = slicePermOf(applyCubieMove(base, P2_MOVES[i]).ep);
  }
}

// pruning tables (BFS)
function bfsPair(sizeA, sizeB, moveA, moveB, moves, moveStrideA, moveStrideB) {
  const dist = new Uint8Array(sizeA * sizeB).fill(255);
  const queue = new Int32Array(sizeA * sizeB);
  let head = 0, tail = 0;
  dist[0] = 0; queue[tail++] = 0;
  while (head < tail) {
    const key = queue[head++];
    const a = (key / sizeB) | 0, b = key % sizeB;
    const d = dist[key] + 1;
    for (const m of moves) {
      const na = moveA[a * moveStrideA + m], nb = moveB[b * moveStrideB + m];
      const nk = na * sizeB + nb;
      if (dist[nk] === 255) { dist[nk] = d; queue[tail++] = nk; }
    }
  }
  return dist;
}
function bfsSingle(size, move, moves) {
  const dist = new Uint8Array(size).fill(255);
  const queue = new Int32Array(size);
  let head = 0, tail = 0;
  dist[0] = 0; queue[tail++] = 0;
  while (head < tail) {
    const a = queue[head++]; const d = dist[a] + 1;
    for (const m of moves) { const na = move[a * 18 + m]; if (dist[na] === 255) { dist[na] = d; queue[tail++] = na; } }
  }
  return dist;
}
let pruneTS, pruneFS, pruneCS, pruneES, cornerDist, pruneTF, pruneCornerSliceAll;
const ALL_MOVES = Array.from({ length: 18 }, (_, i) => i);

// phase-2 meet in the middle: key -> path (P2 indices) from solved to state
const MITM_DEPTH = 7;
const mitm = new Map();
const p2Key = (c, e, sp) => (c * CORNER_N + e) * 24 + sp;
function buildMitm() {
  mitm.set(0, []);
  let frontier = [[0, 0, 0, []]];
  for (let d = 1; d <= MITM_DEPTH; d++) {
    const next = [];
    for (const [c, e, sp, path] of frontier) {
      for (let i = 0; i < 10; i++) {
        const m = P2_MOVES[i];
        const nc = cornerMove[c * 18 + m], ne = edgeUDMove[e * 10 + i], nsp = slicePermMove[sp * 10 + i];
        const key = p2Key(nc, ne, nsp);
        if (!mitm.has(key)) { const np = path.concat(i); mitm.set(key, np); next.push([nc, ne, nsp, np]); }
      }
    }
    frontier = next;
  }
}

// Edge-subset pattern databases: 5 chosen edges, permutation + orientation.
const EDGE_SUBSETS = [[0, 1, 2, 3, 4], [5, 6, 7, 8, 9]];
const SUB_PERM_N = 95040; // P(12,5)
const subPermMove = [], subFlipMask = [], subDist = [], subGoalPerm = [];
const movePos = []; // movePos[m][p] = destination position of cubie at p
for (let m = 0; m < 18; m++) {
  const arr = new Int32Array(12);
  for (let q = 0; q < 12; q++) arr[CUBIE_MOVES[m].ep[q]] = q;
  movePos.push(arr);
}
function subPermRank(pos) {
  let rank = 0;
  const used = new Array(12).fill(false);
  for (let i = 0; i < 5; i++) {
    let c = 0;
    for (let p = 0; p < pos[i]; p++) if (!used[p]) c++;
    let mult = 1;
    for (let k = 0; k < 4 - i; k++) mult *= (11 - i - k);
    rank += c * mult;
    used[pos[i]] = true;
  }
  return rank;
}
function subPermUnrank(rank) {
  const avail = Array.from({ length: 12 }, (_, i) => i);
  const pos = new Array(5);
  for (let i = 0; i < 5; i++) {
    let mult = 1;
    for (let k = 0; k < 4 - i; k++) mult *= (11 - i - k);
    const c = (rank / mult) | 0;
    rank -= c * mult;
    pos[i] = avail.splice(c, 1)[0];
  }
  return pos;
}
function buildEdgePdb(si) {
  const subset = EDGE_SUBSETS[si];
  const permMove = new Int32Array(SUB_PERM_N * 18);
  const flipMask = new Uint8Array(SUB_PERM_N * 18);
  for (let r = 0; r < SUB_PERM_N; r++) {
    const pos = subPermUnrank(r);
    for (let m = 0; m < 18; m++) {
      const np = pos.map((p) => movePos[m][p]);
      permMove[r * 18 + m] = subPermRank(np);
      let mask = 0;
      for (let i = 0; i < 5; i++) if (CUBIE_MOVES[m].eo[np[i]]) mask |= (1 << i);
      flipMask[r * 18 + m] = mask;
    }
  }
  subPermMove[si] = permMove;
  subFlipMask[si] = flipMask;
  const goalPerm = subPermRank(subset.slice());
  subGoalPerm[si] = goalPerm;
  const dist = new Uint8Array(SUB_PERM_N * 32).fill(255);
  const queue = new Int32Array(SUB_PERM_N * 32);
  let head = 0, tail = 0;
  const start = goalPerm * 32;
  dist[start] = 0; queue[tail++] = start;
  while (head < tail) {
    const key = queue[head++];
    const perm = (key / 32) | 0, ori = key % 32;
    const d = dist[key] + 1;
    for (let m = 0; m < 18; m++) {
      const nk = permMove[perm * 18 + m] * 32 + (ori ^ flipMask[perm * 18 + m]);
      if (dist[nk] === 255) { dist[nk] = d; queue[tail++] = nk; }
    }
  }
  subDist[si] = dist;
}
function subCoordOf(cubie, si) {
  const subset = EDGE_SUBSETS[si];
  const pos = new Array(5);
  for (let p = 0; p < 12; p++) { const i = subset.indexOf(cubie.ep[p]); if (i >= 0) pos[i] = p; }
  let ori = 0;
  for (let i = 0; i < 5; i++) if (cubie.eo[pos[i]]) ori |= (1 << i);
  return subPermRank(pos) * 32 + ori;
}
const subChild = (si, key, m) => {
  const perm = (key / 32) | 0, ori = key % 32;
  return subPermMove[si][perm * 18 + m] * 32 + (ori ^ subFlipMask[si][perm * 18 + m]);
};

let tablesReady = false;
export const mitmSize = () => mitm.size;
export function initTables() {
  if (tablesReady) return;
  buildMoveTables();
  pruneTS = bfsPair(TWIST_N, SLICE_N, twistMove, sliceMove, ALL_MOVES, 18, 18);
  pruneFS = bfsPair(FLIP_N, SLICE_N, flipMove, sliceMove, ALL_MOVES, 18, 18);
  pruneTF = bfsPair(TWIST_N, FLIP_N, twistMove, flipMove, ALL_MOVES, 18, 18);
  const p2idx = Array.from({ length: 10 }, (_, i) => i);
  // corner+sliceperm and edgeUD+sliceperm over phase2 moves: adapt move tables via wrapper arrays
  const cornerMove2 = new Int32Array(CORNER_N * 10);
  for (let c = 0; c < CORNER_N; c++) for (let i = 0; i < 10; i++) cornerMove2[c * 10 + i] = cornerMove[c * 18 + P2_MOVES[i]];
  pruneCS = bfsPair(CORNER_N, 24, cornerMove2, slicePermMove, p2idx, 10, 10);
  pruneES = bfsPair(CORNER_N, 24, edgeUDMove, slicePermMove, p2idx, 10, 10);
  cornerDist = bfsSingle(CORNER_N, cornerMove, ALL_MOVES);
  buildEdgePdb(0);
  buildEdgePdb(1);
  buildMitm();
  tablesReady = true;
}

const h1Of = (tw, fl, sl) => Math.max(pruneTS[tw * SLICE_N + sl], pruneFS[fl * SLICE_N + sl], pruneTF[tw * FLIP_N + fl]);
const totalLbOf = (tw, fl, sl, cp) => Math.max(h1Of(tw, fl, sl), cornerDist[cp]);
const lb2Of = (c, e, sp) => Math.max(pruneCS[c * 24 + sp], pruneES[e * 24 + sp]);

// ---------- phase 2 ----------
export const STAT = { p1Nodes: 0, p2Nodes: 0, p2Calls: 0, leaves: 0 };
const p2Exact = new Map(); // key -> packed moves (P2 indices) solving state
const p2Lb = new Map();    // key -> proven lower bound
let budgetEndNodes = Infinity, p2Aborted = false;
const p2Path = new Int32Array(20);
const nodesUsed = () => STAT.p1Nodes + STAT.p2Nodes;

const p2ChildI = [], p2ChildC = [], p2ChildE = [], p2ChildS = [], p2ChildL = [];
for (let d = 0; d < 24; d++) {
  p2ChildI.push(new Int32Array(10)); p2ChildC.push(new Int32Array(10));
  p2ChildE.push(new Int32Array(10)); p2ChildS.push(new Int32Array(10)); p2ChildL.push(new Int32Array(10));
}
function p2Dfs(c, e, sp, remaining, lastMove, depth) {
  if (p2Aborted) return -1;
  STAT.p2Nodes++;
  if (nodesUsed() > budgetEndNodes) { p2Aborted = true; return -1; }
  if (c === 0 && e === 0 && sp === 0) return depth;
  if (remaining <= 0) return -1;
  if (lb2Of(c, e, sp) > remaining) return -1;
  if (remaining <= MITM_DEPTH) {
    const hit = mitm.get(p2Key(c, e, sp));
    if (hit === undefined || hit.length > remaining) return -1;
    for (let i = 0; i < hit.length; i++) p2Path[depth + i] = P2_INDEX[INV_MOVE(P2_MOVES[hit[hit.length - 1 - i]])];
    return depth + hit.length;
  }
  const ci = p2ChildI[depth], cc = p2ChildC[depth], ce = p2ChildE[depth], cs = p2ChildS[depth], cl = p2ChildL[depth];
  let n = 0;
  for (let i = 0; i < 10; i++) {
    const m = P2_MOVES[i];
    if (lastMove >= 0) {
      if (FACE_OF(m) === FACE_OF(lastMove)) continue;
      if (AXIS_OF(m) === AXIS_OF(lastMove) && FACE_OF(m) < FACE_OF(lastMove)) continue;
    }
    const nc = cornerMove[c * 18 + m], ne = edgeUDMove[e * 10 + i], nsp = slicePermMove[sp * 10 + i];
    const lb = lb2Of(nc, ne, nsp);
    if (lb > remaining - 1) continue;
    // insertion sort by lb
    let j = n++;
    while (j > 0 && cl[j - 1] > lb) { ci[j] = ci[j - 1]; cc[j] = cc[j - 1]; ce[j] = ce[j - 1]; cs[j] = cs[j - 1]; cl[j] = cl[j - 1]; j--; }
    ci[j] = i; cc[j] = nc; ce[j] = ne; cs[j] = nsp; cl[j] = lb;
  }
  for (let k = 0; k < n; k++) {
    p2Path[depth] = ci[k];
    const r = p2Dfs(cc[k], ce[k], cs[k], remaining - 1, P2_MOVES[ci[k]], depth + 1);
    if (r >= 0) return r;
    if (p2Aborted) return -1;
  }
  return -1;
}

function solvePhase2(c, e, sp, bound) {
  STAT.p2Calls++;
  p2Aborted = false;
  const key = p2Key(c, e, sp);
  const exact = p2Exact.get(key);
  if (exact !== undefined) {
    return exact.length <= bound ? exact.map((i) => P2_MOVES[i]) : null;
  }
  p2Aborted = false;
  const lb = Math.max(lb2Of(c, e, sp), p2Lb.get(key) ?? 0);
  if (lb > bound) return null;
  for (let b = lb; b <= bound; b++) {
    const r = p2Dfs(c, e, sp, b, -1, 0);
    if (p2Aborted) return null;
    if (r >= 0) {
      const moves = Array.from(p2Path.slice(0, r));
      p2Exact.set(key, moves);
      return moves.map((i) => P2_MOVES[i]);
    }
    p2Lb.set(key, b + 1);
  }
  return null;
}

// ---------- phase 1 / target search ----------
function coordsOf(cubie) {
  return {
    tw: twistOf(cubie.co), fl: flipOf(cubie.eo), sl: sliceOf(cubie.ep), cp: cornerPermOf(cubie.cp),
  };
}
function epAfterPath(ep0, path, len) {
  let ep = ep0.slice();
  for (let i = 0; i < len; i++) {
    const mv = CUBIE_MOVES[path[i]];
    const nxt = new Array(12);
    for (let to = 0; to < 12; to++) nxt[to] = ep[mv.ep[to]];
    ep = nxt;
  }
  return ep;
}

// Enumerate phase1 paths of exactly d1 moves into G1. onLeaf(cp, pathArray)
// returns true to stop. Children are ordered by admissible heuristics so good
// leaves tend to appear early. state.aborted marks budget exhaustion.
const p1ChildM = [], p1ChildTw = [], p1ChildFl = [], p1ChildSl = [], p1ChildCp = [], p1ChildKey = [];
for (let d = 0; d < 24; d++) {
  p1ChildM.push(new Int32Array(18)); p1ChildTw.push(new Int32Array(18)); p1ChildFl.push(new Int32Array(18));
  p1ChildSl.push(new Int32Array(18)); p1ChildCp.push(new Int32Array(18)); p1ChildKey.push(new Int32Array(18));
}
function enumeratePhase1(cubie, coords, d1, state, onLeaf, maxTotal = Infinity) {
  const path = new Int32Array(24);
  let stop = false;
  function dfs(g, tw, fl, sl, cp, s0, s1, lastMove) {
    if (stop || state.aborted) return;
    STAT.p1Nodes++;
    if (nodesUsed() > budgetEndNodes) { state.aborted = true; return; }
    const h = h1Of(tw, fl, sl);
    if (g + h > d1) return;
    if (g + Math.max(h, cornerDist[cp], subDist[0][s0], subDist[1][s1]) > maxTotal) return;
    if (g === d1) {
      if (tw === 0 && fl === 0 && sl === 0) {
        STAT.leaves++;
        if (onLeaf(cp, path)) stop = true;
      }
      return;
    }
    const cm = p1ChildM[g], ctw = p1ChildTw[g], cfl = p1ChildFl[g], csl = p1ChildSl[g], ccp = p1ChildCp[g], ckey = p1ChildKey[g];
    const c0 = totChildS0[g], c1 = totChildS1[g];
    let n = 0;
    for (let m = 0; m < 18; m++) {
      if (lastMove >= 0) {
        if (FACE_OF(m) === FACE_OF(lastMove)) continue;
        if (AXIS_OF(m) === AXIS_OF(lastMove) && FACE_OF(m) < FACE_OF(lastMove)) continue;
      }
      const ntw = twistMove[tw * 18 + m], nfl = flipMove[fl * 18 + m], nsl = sliceMove[sl * 18 + m], ncp = cornerMove[cp * 18 + m];
      const nh = h1Of(ntw, nfl, nsl);
      if (g + 1 + nh > d1) continue;
      const ns0 = subChild(0, s0, m), ns1 = subChild(1, s1, m);
      const cd = Math.max(nh, cornerDist[ncp], subDist[0][ns0], subDist[1][ns1]);
      if (g + 1 + cd > maxTotal) continue;
      const key = (cd << 8) | (nh << 4) | cornerDist[ncp];
      let j = n++;
      while (j > 0 && ckey[j - 1] > key) {
        cm[j] = cm[j - 1]; ctw[j] = ctw[j - 1]; cfl[j] = cfl[j - 1]; csl[j] = csl[j - 1]; ccp[j] = ccp[j - 1]; c0[j] = c0[j - 1]; c1[j] = c1[j - 1]; ckey[j] = ckey[j - 1]; j--;
      }
      cm[j] = m; ctw[j] = ntw; cfl[j] = nfl; csl[j] = nsl; ccp[j] = ncp; c0[j] = ns0; c1[j] = ns1; ckey[j] = key;
    }
    for (let k = 0; k < n; k++) {
      path[g] = cm[k];
      dfs(g + 1, ctw[k], cfl[k], csl[k], ccp[k], c0[k], c1[k], cm[k]);
      if (stop || state.aborted) return;
    }
  }
  dfs(0, coords.tw, coords.fl, coords.sl, coords.cp, subCoordOf(cubie, 0), subCoordOf(cubie, 1), -1);
}

function leafPhase2(cubie, cp, path, d1, bound) {
  const ep = epAfterPath(cubie.ep, path, d1);
  const e = edgeUDPermOf(ep), sp = slicePermOf(ep);
  if (lb2Of(cp, e, sp) > bound) return null;
  return solvePhase2(cp, e, sp, bound);
}

const lbAllOf = (tw, fl, sl, cp, s0, s1) => Math.max(totalLbOf(tw, fl, sl, cp), subDist[0][s0], subDist[1][s1]);
const totChildS0 = [], totChildS1 = [];
for (let d = 0; d < 24; d++) { totChildS0.push(new Int32Array(18)); totChildS1.push(new Int32Array(18)); }

// Bounded total search from a cubie state (any state, typically a G1 leaf):
// IDA* over all moves with pattern-database lower bounds; phase2 solver is a
// shortcut at G1 states but the search may also leave G1 again.
function totalSearchFrom(cubie, bound, state) {
  const coords = coordsOf(cubie);
  const s0 = subCoordOf(cubie, 0), s1 = subCoordOf(cubie, 1);
  const lb0 = lbAllOf(coords.tw, coords.fl, coords.sl, coords.cp, s0, s1);
  if (lb0 > bound) return null;
  const path = new Int32Array(24);
  let found = null;
  const goal0 = subGoalPerm[0] * 32, goal1 = subGoalPerm[1] * 32;
  function dfs(g, tw, fl, sl, cp, cs0, cs1, lastMove, b) {
    if (found || state.aborted) return;
    STAT.p1Nodes++;
    if (nodesUsed() > budgetEndNodes) { state.aborted = true; return; }
    if (g + lbAllOf(tw, fl, sl, cp, cs0, cs1) > b) return;
    if (tw === 0 && fl === 0 && sl === 0) {
      if (cp === 0 && cs0 === goal0 && cs1 === goal1) { found = Array.from(path.slice(0, g)); return; }
      const ep = epAfterPath(cubie.ep, path, g);
      const p2 = solvePhase2(cp, edgeUDPermOf(ep), slicePermOf(ep), b - g);
      if (p2) { found = Array.from(path.slice(0, g)).concat(p2); return; }
      if (p2Aborted) { state.aborted = true; return; }
    }
    if (g >= b) return;
    const cm = p1ChildM[g], ctw = p1ChildTw[g], cfl = p1ChildFl[g], csl = p1ChildSl[g], ccp = p1ChildCp[g], ckey = p1ChildKey[g];
    const c0 = totChildS0[g], c1 = totChildS1[g];
    let n = 0;
    for (let m = 0; m < 18; m++) {
      if (lastMove >= 0) {
        if (FACE_OF(m) === FACE_OF(lastMove)) continue;
        if (AXIS_OF(m) === AXIS_OF(lastMove) && FACE_OF(m) < FACE_OF(lastMove)) continue;
      }
      const ntw = twistMove[tw * 18 + m], nfl = flipMove[fl * 18 + m], nsl = sliceMove[sl * 18 + m], ncp = cornerMove[cp * 18 + m];
      const ns0 = subChild(0, cs0, m), ns1 = subChild(1, cs1, m);
      const lb = lbAllOf(ntw, nfl, nsl, ncp, ns0, ns1);
      if (g + 1 + lb > b) continue;
      let j = n++;
      while (j > 0 && ckey[j - 1] > lb) {
        cm[j] = cm[j - 1]; ctw[j] = ctw[j - 1]; cfl[j] = cfl[j - 1]; csl[j] = csl[j - 1]; ccp[j] = ccp[j - 1]; c0[j] = c0[j - 1]; c1[j] = c1[j - 1]; ckey[j] = ckey[j - 1]; j--;
      }
      cm[j] = m; ctw[j] = ntw; cfl[j] = nfl; csl[j] = nsl; ccp[j] = ncp; c0[j] = ns0; c1[j] = ns1; ckey[j] = lb;
    }
    for (let k = 0; k < n; k++) {
      path[g] = cm[k];
      dfs(g + 1, ctw[k], cfl[k], csl[k], ccp[k], c0[k], c1[k], cm[k], b);
      if (found || state.aborted) return;
    }
  }
  for (let b = lb0; b <= bound; b++) {
    dfs(0, coords.tw, coords.fl, coords.sl, coords.cp, s0, s1, -1, b);
    if (found || state.aborted) break;
  }
  return found;
}

function initialSolution(cubie) {
  p2Aborted = false;
  const coords = coordsOf(cubie);
  const state = { aborted: false };
  const h = h1Of(coords.tw, coords.fl, coords.sl);
  let best = null;
  let firstD1 = -1;
  for (let d1 = h; d1 <= 12; d1++) {
    let leavesSeen = 0;
    enumeratePhase1(cubie, coords, d1, state, (cp, path) => {
      leavesSeen++;
      if (firstD1 < 0) firstD1 = d1;
      const ep = epAfterPath(cubie.ep, path, d1);
      const e = edgeUDPermOf(ep), sp = slicePermOf(ep);
      const bound = best ? best.length - d1 - 1 : 20;
      if (lb2Of(cp, e, sp) <= bound) {
        const p2 = solvePhase2(cp, e, sp, bound);
        if (p2) {
          const total = Array.from(path.slice(0, d1)).concat(p2);
          if (!best || total.length < best.length) best = total;
        }
      }
      return leavesSeen >= 300 || p2Aborted;
    });
    if (state.aborted || p2Aborted) break;
    if (firstD1 >= 0 && d1 >= firstD1 + 2) break;
  }
  return best;
}

// Search for a full solution of length <= T via exact phase1 depths.
// Returns moves or null; state.aborted marks an inconclusive budget stop.
function searchTarget(cubie, T, state) {
  const coords = coordsOf(cubie);
  const h = h1Of(coords.tw, coords.fl, coords.sl);
  const d1Max = Math.min(12, T);
  for (let d1 = h; d1 <= d1Max; d1++) {
    const bound = T - d1;
    const leaves = [];
    enumeratePhase1(cubie, coords, d1, state, (cp, path) => {
      const ep = epAfterPath(cubie.ep, path, d1);
      const e = edgeUDPermOf(ep), sp = slicePermOf(ep);
      const lb2 = lb2Of(cp, e, sp);
      if (lb2 <= bound) leaves.push({ cp, e, sp, lb2, path: Array.from(path.slice(0, d1)) });
      return false;
    }, T);
    if (state.aborted) return null;
    leaves.sort((a, b) => a.lb2 - b.lb2);
    for (const leaf of leaves) {
      const p2 = solvePhase2(leaf.cp, leaf.e, leaf.sp, bound);
      if (p2) return leaf.path.concat(p2);
      if (p2Aborted) { state.aborted = true; return null; }
    }
  }
  return null;
}

function mergeMoves(moves) {
  const out = [];
  for (const m of moves) {
    if (out.length && FACE_OF(out[out.length - 1]) === FACE_OF(m)) {
      const p = ((out[out.length - 1] % 3) + 1 + (m % 3) + 1) % 4;
      out.pop();
      if (p !== 0) out.push(FACE_OF(m) * 3 + (p - 1));
    } else out.push(m);
  }
  return out;
}
const invertMoves = (moves) => moves.slice().reverse().map(INV_MOVE);

// Solve one cubie under a total node budget (phase1+phase2 nodes).
// Returns {moves, optimal, lb}; optimal means the target search below the
// best length completed exhaustively for both views.
export function solveCubie(cubie, budget, seedBest = null, startD1 = 0) {
  initTables();
  const coords = coordsOf(cubie);
  const lb = totalLbOf(coords.tw, coords.fl, coords.sl, coords.cp);
  let best = null;
  p2Aborted = false;
  const startNodes = nodesUsed();
  budgetEndNodes = startNodes + Math.floor(budget * 0.7);
  const views = [];
  for (const rot of ROTATIONS) {
    const rc = rotateCubie(cubie, rot);
    views.push({ cubie: rc, inv: false, rot });
    views.push({ cubie: invertCubie(rc), inv: true, rot });
  }
  const toOriginal = (view, sol) => mergeMoves(remapMoves(view.inv ? invertMoves(sol) : sol, view.rot.invMap));
  if (seedBest) best = seedBest.slice();
  else for (const view of views) {
    const sol = initialSolution(view.cubie);
    if (sol) {
      const cand = toOriginal(view, sol);
      if (!best || cand.length < best.length) best = cand;
    }
    if (nodesUsed() > budgetEndNodes) break;
  }
  if (!best) return { moves: null, optimal: false, lb };
  // Improvement enumeration: one pass per view and phase1 depth, leaves sorted
  // by phase2 lower bound, phase2 solved only when it can beat the incumbent.
  let exhaustive = true;
  const viewInfo = views.map((view) => {
    const coords = coordsOf(view.cubie);
    return { view, coords, h: h1Of(coords.tw, coords.fl, coords.sl) };
  });
  for (let d1 = startD1; d1 <= 16 && best.length > lb; d1++) {
    for (const { view, coords, h } of viewInfo) {
      if (d1 < h || d1 >= best.length) continue;
      const state = { aborted: false };
      const leaves = [];
      let capped = false;
      enumeratePhase1(view.cubie, coords, d1, state, (cp, path) => {
        const ep = epAfterPath(view.cubie.ep, path, d1);
        const e = edgeUDPermOf(ep), sp = slicePermOf(ep);
        const lb2 = lb2Of(cp, e, sp);
        if (d1 + lb2 < best.length) {
          const hit = mitm.get(cp * 992256 + e * 24 + sp);
          leaves.push({ cp, e, sp, lb2, key2: hit ? hit.length : lb2 + 3, path: Array.from(path.slice(0, d1)) });
        }
        if (leaves.length >= 60000) { capped = true; return true; }
        return false;
      }, best.length - 1);
      if (capped) exhaustive = false;
      leaves.sort((a, b) => a.key2 - b.key2);
      for (const leaf of leaves) {
        if (d1 + leaf.lb2 >= best.length) continue;
        const p2 = solvePhase2(leaf.cp, leaf.e, leaf.sp, best.length - d1 - 1);
        if (p2) {
          const cand = toOriginal(view, leaf.path.concat(p2));
          if (cand.length < best.length) best = cand;
        }
        if (p2Aborted) break;
      }
      if (state.aborted || p2Aborted || nodesUsed() > budgetEndNodes) { exhaustive = false; break; }
    }
    if (nodesUsed() > budgetEndNodes || best.length <= lb) break;
  }
  // Sandwich stage: from G1 leaves, a bounded total search may leave G1 again,
  // which pure phase2 cannot do; this closes the two-phase optimality gap.
  if (nodesUsed() <= budgetEndNodes && best.length > lb) {
    for (const view of views) {
      const coords = coordsOf(view.cubie);
      const h = h1Of(coords.tw, coords.fl, coords.sl);
      for (let d1 = Math.max(h, 13); d1 <= 14 && best.length > lb; d1++) {
        if (d1 >= best.length) break;
        const state = { aborted: false };
        const leaves = [];
        const savedEnd = budgetEndNodes;
        budgetEndNodes = Math.min(savedEnd, nodesUsed() + 400000);
        enumeratePhase1(view.cubie, coords, d1, state, (cp, path) => {
          let lc = view.cubie;
          for (let i = 0; i < d1; i++) lc = applyCubieMove(lc, path[i]);
          const lbAll = lbAllOf(0, 0, 0, cp, subCoordOf(lc, 0), subCoordOf(lc, 1));
          if (d1 + lbAll < best.length) leaves.push({ lc, lbAll, path: Array.from(path.slice(0, d1)) });
          return leaves.length >= 4000;
        }, best.length - 1);
        budgetEndNodes = savedEnd;
        state.aborted = false;
        leaves.sort((a, b) => a.lbAll - b.lbAll);
        for (const leaf of leaves) {
          if (d1 + leaf.lbAll >= best.length) continue;
          const rest = totalSearchFrom(leaf.lc, best.length - d1 - 1, state);
          if (rest) {
            const cand = toOriginal(view, leaf.path.concat(rest));
            if (cand.length < best.length) best = cand;
          }
          if (state.aborted || nodesUsed() > budgetEndNodes) break;
        }
        if (state.aborted || nodesUsed() > budgetEndNodes) break;
      }
      if (nodesUsed() > budgetEndNodes || best.length <= lb) break;
    }
  }
  budgetEndNodes = startNodes + budget;
  if (best.length > lb) {
    const state = { aborted: false };
    best = segmentOptimize(cubie, best, state);
  }
  return { moves: best, optimal: exhaustive && best.length <= lb, lb };
}

// Segment optimizer: replace subsegments of a solution by shorter paths.
export function segmentOptimize(cubie, moves, state) {
  let best = mergeMoves(moves.slice());
  let improved = true;
  while (improved && !state.aborted) {
    improved = false;
    const states = [cubie];
    for (const m of best) states.push(applyCubieMove(states[states.length - 1], m));
    outer:
    for (let L = Math.min(14, best.length); L >= 4; L--) {
      for (let i = 0; i + L <= best.length; i++) {
        const j = i + L;
        const seg = multiplyCubie(invertCubie(states[j]), states[i]);
        const coords = coordsOf(seg);
        if (lbAllOf(coords.tw, coords.fl, coords.sl, coords.cp, subCoordOf(seg, 0), subCoordOf(seg, 1)) > L - 1) continue;
        const savedEnd = budgetEndNodes;
        budgetEndNodes = Math.min(savedEnd, nodesUsed() + 200000);
        const rest = totalSearchFrom(seg, L - 1, state);
        budgetEndNodes = savedEnd;
        if (nodesUsed() <= savedEnd) state.aborted = false;
        if (rest && rest.length < L) {
          best = mergeMoves(best.slice(0, i).concat(rest, best.slice(j)));
          improved = true;
          break outer;
        }
        if (state.aborted) break outer;
      }
    }
  }
  return best;
}

let backwardTable = null;
function buildBackwardTable(depth = 5) {
  if (backwardTable) return backwardTable;
  const goal0 = subGoalPerm[0] * 32, goal1 = subGoalPerm[1] * 32;
  const keyOf = (tw, fl, sl, cp, s0, s1) => tw + ',' + fl + ',' + sl + ',' + cp + ',' + s0 + ',' + s1;
  const table = new Map();
  table.set(keyOf(0, 0, 0, 0, goal0, goal1), 0);
  let frontier = [[0, 0, 0, 0, goal0, goal1, 0]];
  for (let d = 1; d <= depth; d++) {
    const next = [];
    for (const [tw, fl, sl, cp, s0, s1, packed] of frontier) {
      for (let m = 0; m < 18; m++) {
        const ntw = twistMove[tw * 18 + m], nfl = flipMove[fl * 18 + m], nsl = sliceMove[sl * 18 + m], ncp = cornerMove[cp * 18 + m];
        const ns0 = subChild(0, s0, m), ns1 = subChild(1, s1, m);
        const k = keyOf(ntw, nfl, nsl, ncp, ns0, ns1);
        if (!table.has(k)) { const p = packed * 18 + m; table.set(k, p); next.push([ntw, nfl, nsl, ncp, ns0, ns1, p]); }
      }
    }
    frontier = next;
  }
  backwardTable = { table, depth, keyOf };
  return backwardTable;
}
function backwardPath(packed, len) {
  const moves = [];
  for (let i = 0; i < len; i++) { moves.push(packed % 18); packed = Math.floor(packed / 18); }
  moves.reverse();
  return invertMoves(moves);
}
export function debugTotalTT(cubie, T, nodeCap = 5000000) {
  initTables();
  const bt = buildBackwardTable(5);
  const coords = coordsOf(cubie);
  const tt = new Map();
  const path = new Int32Array(24);
  let nodes = 0, found = null;
  const goal0 = subGoalPerm[0] * 32, goal1 = subGoalPerm[1] * 32;
  function dfs(g, tw, fl, sl, cp, s0, s1, lastMove) {
    if (found) return;
    if (++nodes > nodeCap) return;
    const lb = lbAllOf(tw, fl, sl, cp, s0, s1);
    if (g + lb > T) return;
    if (tw === 0 && fl === 0 && sl === 0 && cp === 0 && s0 === goal0 && s1 === goal1) { found = Array.from(path.slice(0, g)); return; }
    if (T - g <= bt.depth) {
      const packed = bt.table.get(bt.keyOf(tw, fl, sl, cp, s0, s1));
      if (packed !== undefined) {
        const len = lb; // exact distance <= depth; recover length by trying lengths
        for (let L = 0; L <= bt.depth; L++) {
          const cand = backwardPath(packed, L);
          if (cand.length === L) {
            // verify by coords: apply cand to coords
            let a = tw, b = fl, c = sl, d = cp, e = s0, f = s1;
            for (const m of cand) { a = twistMove[a * 18 + m]; b = flipMove[b * 18 + m]; c = sliceMove[c * 18 + m]; d = cornerMove[d * 18 + m]; e = subChild(0, e, m); f = subChild(1, f, m); }
            if (a === 0 && b === 0 && c === 0 && d === 0 && e === goal0 && f === goal1) { found = Array.from(path.slice(0, g)).concat(cand); return; }
          }
        }
      }
    }
    const key = bt.keyOf(tw, fl, sl, cp, s0, s1);
    if ((tt.get(key) ?? Infinity) <= g) return;
    tt.set(key, g);
    const cm = p1ChildM[g], ctw = p1ChildTw[g], cfl = p1ChildFl[g], csl = p1ChildSl[g], ccp = p1ChildCp[g], c0 = totChildS0[g], c1 = totChildS1[g], ckey = p1ChildKey[g];
    let n = 0;
    for (let m = 0; m < 18; m++) {
      if (lastMove >= 0) {
        if (FACE_OF(m) === FACE_OF(lastMove)) continue;
        if (AXIS_OF(m) === AXIS_OF(lastMove) && FACE_OF(m) < FACE_OF(lastMove)) continue;
      }
      const ntw = twistMove[tw * 18 + m], nfl = flipMove[fl * 18 + m], nsl = sliceMove[sl * 18 + m], ncp = cornerMove[cp * 18 + m];
      const ns0 = subChild(0, s0, m), ns1 = subChild(1, s1, m);
      const cd = lbAllOf(ntw, nfl, nsl, ncp, ns0, ns1);
      if (g + 1 + cd > T) continue;
      let j = n++;
      while (j > 0 && ckey[j - 1] > cd) { cm[j] = cm[j - 1]; ctw[j] = ctw[j - 1]; cfl[j] = cfl[j - 1]; csl[j] = csl[j - 1]; ccp[j] = ccp[j - 1]; c0[j] = c0[j - 1]; c1[j] = c1[j - 1]; ckey[j] = ckey[j - 1]; j--; }
      cm[j] = m; ctw[j] = ntw; cfl[j] = nfl; csl[j] = nsl; ccp[j] = ncp; c0[j] = ns0; c1[j] = ns1; ckey[j] = cd;
    }
    for (let k = 0; k < n; k++) {
      path[g] = cm[k];
      dfs(g + 1, ctw[k], cfl[k], csl[k], ccp[k], c0[k], c1[k], cm[k]);
      if (found || nodes > nodeCap) return;
    }
  }
  dfs(0, coords.tw, coords.fl, coords.sl, coords.cp, subCoordOf(cubie, 0), subCoordOf(cubie, 1), -1);
  return { found, nodes, ttSize: tt.size, btSize: bt.table.size };
}

export function solveSet(cubies, totalBudget) {
  initTables();
  const start = nodesUsed();
  const results = cubies.map((c) => solveCubie(c, 700000));
  const rounds = [
    { d1: 11, budget: 600000 },
    { d1: 12, budget: 900000 },
    { d1: 13, budget: 1400000 },
    { d1: 14, budget: 1400000 },
  ];
  for (const round of rounds) {
    const order = results.map((r, i) => [r.moves.length, i]).sort((a, b) => b[0] - a[0]);
    for (const [len, i] of order) {
      if (len <= 17) continue;
      if (nodesUsed() - start >= totalBudget) break;
      results[i] = solveCubie(cubies[i], round.budget, results[i].moves, round.d1);
    }
    if (nodesUsed() - start >= totalBudget) break;
  }
  return results;
}

export function solveFacelets(facelets, budget = 4000000) {
  const cubie = cubieFromFacelets(facelets);
  if (!cubie) return null;
  const r = solveCubie(cubie, budget);
  return r.moves;
}

// Entry point: solve the ten input cubes with a deterministic node budget.
const INPUT_DIR = process.env.MAKEFUN_INPUT_DIR ?? '/input';
const OUTPUT_DIR = process.env.MAKEFUN_OUTPUT_DIR ?? '/output';
const cubies = [];
for (let i = 1; i <= 10; i++) {
  const id = 'i' + String(i).padStart(3, '0');
  const text = readFileSync(join(INPUT_DIR, id, 'cube.txt'), 'utf8').trim();
  cubies.push(cubieFromFacelets(text));
}
const results = solveSet(cubies, 12000000);
for (let i = 0; i < 10; i++) {
  const id = 'i' + String(i + 1).padStart(3, '0');
  let moves = results[i].moves;
  if (!moves) moves = solveCubie(cubies[i], 3000000).moves ?? [];
  mkdirSync(join(OUTPUT_DIR, id), { recursive: true });
  writeFileSync(join(OUTPUT_DIR, id, 'solution.txt'), moves.map((m) => MOVE_NAMES[m]).join(' ') + '\n');
}
