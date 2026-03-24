'use strict';

// ── CONSTANTS ─────────────────────────────────────────────────────────────────
const GS           = 32;
const GENOME       = 8;
const NTYPES       = 8;
const ESRC_N       = 30;
const OBS_N        = 12;
const MAX_EVENTS   = 60;
const DRAIN_BASE   = 0.000035;
const ENERGY_GAIN  = 0.00055;
const REPRO_INTERVAL = 14;
const T_MAX_AGE    = [420, 360, 300, 340, 480, 320, 260, 240];
const T_NAMES      = ['Primordial','Rad-Bloom','Rad-Scorpion','Brahmini',
                      'Mirelurk','Bloatfly','Stingwing','Gulper'];
// Optimal temperature (0=cold, 1=hot) per species — drives thermal selection pressure
// Primordial:neutral  Rad-Bloom:warm  Rad-Scorpion:cool  Brahmini:neutral
// Mirelurk:cold       Bloatfly:warm   Stingwing:hot      Gulper:cold
const T_OPT_TEMP   = [0.50, 0.70, 0.35, 0.50, 0.20, 0.65, 0.85, 0.20];
const TEMP_STRESS  = 1.8;  // drain multiplier at maximum thermal deviation
const TEMP_KINETIC = 0.7;  // velocity scale coefficient from temperature
const CHART_CAP    = 300;

// ── SAB LAYOUT (must mirror index.html exactly) ───────────────────────────────
function makeSabLayout(mp) {
  const C    = 32;
  const PX   = C;
  const PY   = PX  + mp * 4;
  const PVX  = PY  + mp * 4;
  const PVY  = PVX + mp * 4;
  const PEN  = PVY + mp * 4;
  const PTY  = PEN + mp * 4;
  const PAL  = PTY + mp;
  const PGE  = PAL + mp;
  const PAG  = PGE + mp * GENOME;
  const ALIVE = PAG  + mp * 4;
  const EPOS  = ALIVE + mp * 4;
  const ESTR  = EPOS  + ESRC_N * 2 * 4;
  const TEMP  = ESTR  + ESRC_N * 4;       // Float32[GS*GS] temperature field
  const SIZE  = TEMP  + GS * GS * 4;
  return { PX, PY, PVX, PVY, PEN, PTY, PAL, PGE, PAG, ALIVE, EPOS, ESTR, TEMP, SIZE };
}

// ── PRNG ──────────────────────────────────────────────────────────────────────
let _seed = 0;
function seedRand(s) { _seed = (s | 0) ^ 0x12345678; }
function rand() {
  _seed += 0x6D2B79F5;
  let t = _seed;
  t = Math.imul(t ^ (t >>> 15), t | 1);
  t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
  return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
}
function ri(n)    { return (rand() * n) | 0; }
function rf(a, b) { return a + rand() * (b - a); }
function clamp(v, a, b) { return v < a ? a : v > b ? b : v; }

// ── TOROIDAL MATH ─────────────────────────────────────────────────────────────
function wrap(v) { return v < 0 ? v + 1 : v >= 1 ? v - 1 : v; }
function tdelta(a, b) { let d = a - b; if (d > 0.5) d -= 1; if (d < -0.5) d += 1; return d; }
function tdist2(ax, ay, bx, by) {
  const dx = tdelta(bx, ax), dy = tdelta(by, ay); return dx*dx + dy*dy;
}

// ── SAB VIEWS (set in onmessage init) ─────────────────────────────────────────
let ctrl, px, py, pvx, pvy, pen, pty, pal, pge, pag, sabAliveList;
let sabESrcPos, sabESrcStr, tempField;

// ── GENOME ACCESSORS ──────────────────────────────────────────────────────────
function gg(i, g)        { return pge[i * GENOME + g]; }
function sg(i, g, v)     { pge[i * GENOME + g] = v & 0xff; }
function gAffinity(i, tj){ return (gg(i, 0) >> tj) & 1; }
function gAttack(i)      { return gg(i, 1) / 255; }
function gEfficiency(i)  { return 0.5 + gg(i, 2) / 510; }
function gReproThr(i)    { return 0.55 + gg(i, 3) / 637; }
function gSpeed(i)       { return 0.0012 + gg(i, 4) / 127000; }
function gRadius(i)      { return 0.018 + gg(i, 5) / 5500; }
function gMutRate(i)     { return gg(i, 6) / 5000; }

// ── FLAT SPATIAL HASH ─────────────────────────────────────────────────────────
const HASH_SLOTS = GS * GS * 32;
const N_BUF      = new Int32Array(2048);
let   nBufCount  = 0;
let   hashFlat   = new Int32Array(HASH_SLOTS);
let   hashCount  = new Int32Array(GS * GS);
let   hashStart  = new Int32Array(GS * GS);

function buildHash() {
  hashCount.fill(0);
  aliveList.length = 0;
  aliveCount = 0;

  for (let i = 0; i < MAX_P; i++) {
    if (!pal[i]) continue;
    aliveList.push(i);
    aliveCount++;
    const gx = Math.min((px[i] * GS) | 0, GS - 1);
    const gy = Math.min((py[i] * GS) | 0, GS - 1);
    hashCount[gy * GS + gx]++;
  }

  // Prefix sum
  let off = 0;
  for (let c = 0; c < GS * GS; c++) { hashStart[c] = off; off += hashCount[c]; }

  // Fill (reset counts as write cursors)
  hashCount.fill(0);
  for (let ai = 0; ai < aliveList.length; ai++) {
    const i  = aliveList[ai];
    const gx = Math.min((px[i] * GS) | 0, GS - 1);
    const gy = Math.min((py[i] * GS) | 0, GS - 1);
    const c  = gy * GS + gx;
    hashFlat[hashStart[c] + hashCount[c]++] = i;
  }
}

function fillNeighbors(x, y, radius) {
  nBufCount = 0;
  const cR  = ((radius * GS) | 0) + 1;
  const gx0 = (x * GS) | 0;
  const gy0 = (y * GS) | 0;
  for (let dy = -cR; dy <= cR; dy++) {
    for (let dx = -cR; dx <= cR; dx++) {
      const gx  = ((gx0 + dx) % GS + GS) % GS;
      const gy  = ((gy0 + dy) % GS + GS) % GS;
      const c   = gy * GS + gx;
      const cnt = hashCount[c];
      const st  = hashStart[c];
      for (let k = 0; k < cnt && nBufCount < 2048; k++) {
        N_BUF[nBufCount++] = hashFlat[st + k];
      }
    }
  }
}

// ── WORKER STATE ──────────────────────────────────────────────────────────────
let MAX_P, cfg;
let eSrc, eObs;
let freeList  = [];
let aliveList = [];
let aliveCount = 0;
let tick = 0, totBirths = 0, totDeaths = 0, totMuts = 0;
let paused = false;
let evQueue = [];

// ── EVENTS ────────────────────────────────────────────────────────────────────
function addEv(type, msg, cls) {
  evQueue.push({ type, msg, cls, t: tick });
}

// ── PARTICLE LIFECYCLE ────────────────────────────────────────────────────────
let toKill = [], toRepro = [];

function spawn(parent) {
  if (!freeList.length) return -1;
  const i = freeList.pop();
  pal[i] = 1; pag[i] = 0;

  if (parent >= 0 && pal[parent]) {
    px[i]  = wrap(px[parent] + rf(-0.005, 0.005));
    py[i]  = wrap(py[parent] + rf(-0.005, 0.005));
    pvx[i] = pvx[parent] * 0.5 + rf(-0.002, 0.002);
    pvy[i] = pvy[parent] * 0.5 + rf(-0.002, 0.002);
    pen[i] = pen[parent] * 0.42;
    pen[parent] *= 0.46;
    pty[i] = pty[parent];

    const mr = gMutRate(parent) + cfg.mutBase;
    let mutated = false;
    for (let g = 0; g < GENOME; g++) {
      let v = gg(parent, g);
      if (rand() < mr)        { v ^= (1 << ri(8)); mutated = true; totMuts++; }
      if (rand() < mr * 0.08) { v = ri(256);       mutated = true; totMuts++; }
      if (rand() < mr * 0.04) { v = gg(parent, ri(GENOME)); mutated = true; totMuts++; }
      sg(i, g, v);
    }
    if (rand() < mr * 2.5) {
      const r     = rand();
      const delta = r < 0.70 ? 1 : (r < 0.90 ? -1 : 0);
      pty[i]  = (pty[parent] + delta + NTYPES) % NTYPES;
      mutated = true;
    }
    if (mutated && rand() < 0.05) addEv('mutation', `${T_NAMES[pty[i]]} evolved`, 'mutation');
    totBirths++;
    if (rand() < 0.03) addEv('birth', `${T_NAMES[pty[i]]} born`, 'birth');
  } else {
    px[i]  = rand(); py[i]  = rand();
    pvx[i] = rf(-0.003, 0.003);
    pvy[i] = rf(-0.003, 0.003);
    pen[i] = rf(0.3, 0.72);
    pty[i] = ri(NTYPES);
    for (let g = 0; g < GENOME; g++) sg(i, g, ri(256));
    sg(i, 2, 80 + ri(120));
    sg(i, 3, 80 + ri(100));
    sg(i, 4, 70 + ri(120));
  }
  return i;
}

function kill(i) {
  if (!pal[i]) return;
  pal[i] = 0; pen[i] = 0;
  freeList.push(i);
  totDeaths++;
  if (rand() < 0.015) addEv('death', `${T_NAMES[pty[i]]} died (age ${pag[i]})`, 'death');
}

// ── TEMPERATURE FIELD ─────────────────────────────────────────────────────────
let tempDiffuseTick = 0;

function diffuseTemp() {
  const ambient = cfg.tempLevel;
  // Diffusion: 78% self + 5.5% each cardinal neighbour + 5% pull to ambient
  for (let cy = 0; cy < GS; cy++) {
    for (let cx = 0; cx < GS; cx++) {
      const i  = cy * GS + cx;
      const n  = ((cy - 1 + GS) % GS) * GS + cx;
      const s  = ((cy + 1)      % GS) * GS + cx;
      const w  = cy * GS + (cx - 1 + GS) % GS;
      const e  = cy * GS + (cx + 1)      % GS;
      tempField[i] = tempField[i] * 0.78
        + (tempField[n] + tempField[s] + tempField[w] + tempField[e]) * 0.045
        + ambient * 0.04;
    }
  }
  // Energy sources radiate heat outward; obstacles are thermal sinks
  for (let si = 0; si < eSrc.length; si++) {
    const cx = Math.min(GS - 1, (eSrc[si].x * GS) | 0);
    const cy = Math.min(GS - 1, (eSrc[si].y * GS) | 0);
    for (let dy = -2; dy <= 2; dy++) {
      for (let dx = -2; dx <= 2; dx++) {
        const gx = ((cx + dx) % GS + GS) % GS;
        const gy = ((cy + dy) % GS + GS) % GS;
        const dist = Math.max(1, Math.abs(dx) + Math.abs(dy));
        tempField[gy * GS + gx] = clamp(
          tempField[gy * GS + gx] + eSrc[si].str * 0.018 / dist, 0, 1);
      }
    }
  }
  for (let oi = 0; oi < eObs.length; oi++) {
    const cx = Math.min(GS - 1, (eObs[oi].x * GS) | 0);
    const cy = Math.min(GS - 1, (eObs[oi].y * GS) | 0);
    tempField[cy * GS + cx] = clamp(tempField[cy * GS + cx] - 0.04, 0, 1);
  }
  // Add tiny fluctuation noise every few diffuse passes
  if ((tempDiffuseTick & 7) === 0) {
    for (let k = 0; k < 12; k++) {
      const ci = (rand() * GS * GS) | 0;
      tempField[ci] = clamp(tempField[ci] + (rand() - 0.5) * 0.06, 0, 1);
    }
  }
  tempDiffuseTick++;
}

function initTempField() {
  const ambient = cfg.tempLevel;
  for (let cy = 0; cy < GS; cy++) {
    for (let cx = 0; cx < GS; cx++) {
      // Sinusoidal base gradient + random variation
      const baseT = ambient
        + Math.sin(cx / GS * Math.PI) * Math.sin(cy / GS * Math.PI) * 0.28
        + (rand() - 0.5) * 0.15;
      tempField[cy * GS + cx] = clamp(baseT, 0.02, 0.98);
    }
  }
  // Warm up energy source zones immediately
  for (let si = 0; si < eSrc.length; si++) {
    const cx = Math.min(GS - 1, (eSrc[si].x * GS) | 0);
    const cy = Math.min(GS - 1, (eSrc[si].y * GS) | 0);
    tempField[cy * GS + cx] = clamp(tempField[cy * GS + cx] + eSrc[si].str * 0.5, 0, 1);
  }
  // Seed cold pockets at obstacles
  for (let oi = 0; oi < eObs.length; oi++) {
    const cx = Math.min(GS - 1, (eObs[oi].x * GS) | 0);
    const cy = Math.min(GS - 1, (eObs[oi].y * GS) | 0);
    tempField[cy * GS + cx] = clamp(tempField[cy * GS + cx] - 0.3, 0, 1);
  }
}

// ── ENVIRONMENT ───────────────────────────────────────────────────────────────
function tickEnv() {
  for (let i = 0; i < eSrc.length; i++) {
    const s = eSrc[i];
    s.x   = wrap(s.x + s.dvx);
    s.y   = wrap(s.y + s.dvy);
    s.str = clamp(s.str + rf(-0.0008, 0.0008), 0.1, 1.0);
    if (rand() < 0.002) { s.dvx = rf(-0.0002, 0.0002); s.dvy = rf(-0.0002, 0.0002); }
    sabESrcPos[i * 2]     = s.x;
    sabESrcPos[i * 2 + 1] = s.y;
    sabESrcStr[i]          = s.str;
  }
  diffuseTemp();
}

// ── SIMULATION STEP ───────────────────────────────────────────────────────────
function simStep() {
  buildHash();
  tickEnv();

  toKill.length  = 0;
  toRepro.length = 0;

  const flux    = cfg.energyFlux;
  const spMult  = cfg.speedMult;
  const aliveN  = aliveList.length;

  for (let idx = 0; idx < aliveN; idx++) {
    const i = aliveList[idx];
    pag[i]++;

    const maxAge = T_MAX_AGE[pty[i]];
    if (pag[i] >= maxAge) { toKill.push(i); continue; }

    // Sample local temperature at this particle's grid cell
    const gx = Math.min((px[i] * GS) | 0, GS - 1);
    const gy = Math.min((py[i] * GS) | 0, GS - 1);
    const cellT = tempField[gy * GS + gx];

    // Thermal stress: deviation from species optimal temp increases drain
    const optT    = T_OPT_TEMP[pty[i]];
    const thermalDev = Math.abs(cellT - optT);
    const thermalStressFactor = 1 + thermalDev * TEMP_STRESS;

    const senFrac = pag[i] > maxAge * 0.7
      ? 1 + ((pag[i] - maxAge * 0.7) / (maxAge * 0.3)) * 1.5
      : 1;
    pen[i] -= DRAIN_BASE * flux * senFrac * thermalStressFactor;

    // Kinetic energy from temperature: hot zones make particles move faster
    const kineticMult = 1 + (cellT - 0.5) * TEMP_KINETIC;
    const spd = gSpeed(i) * spMult * 18 * kineticMult;
    px[i]  = wrap(px[i]  + pvx[i] * spd);
    py[i]  = wrap(py[i]  + pvy[i] * spd);
    // Random thermal jitter proportional to local temperature
    const thermalJitter = 0.0012 + cellT * 0.0018;
    pvx[i] = pvx[i] * 0.96 + (rand() - 0.5) * thermalJitter * 2;
    pvy[i] = pvy[i] * 0.96 + (rand() - 0.5) * thermalJitter * 2;
    const vl = pvx[i]*pvx[i] + pvy[i]*pvy[i];
    if (vl > 0.012) { const inv = 0.11 / Math.sqrt(vl); pvx[i] *= inv; pvy[i] *= inv; }

    for (let si = 0; si < eSrc.length; si++) {
      const s  = eSrc[si];
      const d2 = tdist2(px[i], py[i], s.x, s.y);
      const r2 = s.r * s.r;
      if (d2 < r2) {
        const ratio = 1 - Math.sqrt(d2) / s.r;
        const gain  = ENERGY_GAIN * s.str * gEfficiency(i) * ratio * flux;
        pen[i] = Math.min(1, pen[i] + gain * (pty[i] === 1 ? 4.0 : 1));
      }
    }

    if (pty[i] === 1 && pen[i] < 0.75) {
      let bestD2 = Infinity, bdx = 0, bdy = 0;
      for (let si = 0; si < eSrc.length; si++) {
        const sd2 = tdist2(px[i], py[i], eSrc[si].x, eSrc[si].y);
        if (sd2 < bestD2) {
          bestD2 = sd2;
          bdx = tdelta(eSrc[si].x, px[i]);
          bdy = tdelta(eSrc[si].y, py[i]);
        }
      }
      const sd = Math.sqrt(bestD2) + 0.001;
      pvx[i] += bdx / sd * 0.0025;
      pvy[i] += bdy / sd * 0.0025;
    }

    for (let oi = 0; oi < eObs.length; oi++) {
      const o  = eObs[oi];
      const d2 = tdist2(px[i], py[i], o.x, o.y);
      if (d2 < o.r * o.r) {
        const dx = tdelta(o.x, px[i]), dy = tdelta(o.y, py[i]);
        const d  = Math.sqrt(d2) || 0.001;
        pvx[i] += dx / d * 0.012;
        pvy[i] += dy / d * 0.012;
      }
    }

    const iR  = gRadius(i);
    const iR2 = iR * iR;
    fillNeighbors(px[i], py[i], iR);
    const ti = pty[i];
    let parasiteNeighborCount = 0, drainableNeighborCount = 0;
    let predatorNeighborCount = 0, huntableNeighborCount  = 0;
    let symbiontNeighborCount = 0, catalystNeighborCount  = 0;

    for (let ni = 0; ni < nBufCount; ni++) {
      const j = N_BUF[ni];
      if (j === i || !pal[j]) continue;
      const d2 = tdist2(px[i], py[i], px[j], py[j]);
      if (d2 > iR2 || d2 < 1e-8) continue;
      const d   = Math.sqrt(d2);
      const dx  = tdelta(px[j], px[i]);
      const dy  = tdelta(py[j], py[i]);
      const inv = 1 / (d + 0.001);

      const attr = gAffinity(i, pty[j]);
      const frc  = (attr ? 1 : -1) * (1 - d / iR) * 0.004;
      pvx[i] += dx * inv * frc;
      pvy[i] += dy * inv * frc;

      const tj = pty[j];

      if (ti === 2 && tj !== 2) {
        pvx[i] += dx * inv * 0.003;
        pvy[i] += dy * inv * 0.003;
        if (tj === 0 || tj === 3 || tj === 6 || tj === 7) {
          const atk   = gAttack(i) * 0.00045;
          const bonus = tj === 7 ? 1.8 : 1.0;
          pen[i] = Math.min(1, pen[i] + atk * bonus);
          pen[j] -= atk * 1.6 * bonus;
          huntableNeighborCount++;
        }
      }
      if (ti === 2 && tj === 2) predatorNeighborCount++;

      if (ti === 3 && tj === 1) {
        pen[i] = Math.min(1, pen[i] + 0.00035);
        pen[j] -= 0.00035;
        pvx[i] += dx * inv * 0.005;
        pvy[i] += dy * inv * 0.005;
      }
      if (ti === 3 && tj === 4) {
        pen[i] = Math.min(1, pen[i] + 0.00025);
        pen[j] -= 0.00025;
        pvx[i] += dx * inv * 0.004;
        pvy[i] += dy * inv * 0.004;
      }
      if (ti === 7 && tj !== 2 && tj !== 7) {
        const bonus = tj === 5 ? 1.5 : 1.0;
        const drain = 0.00006 * bonus;
        pen[i] = Math.min(1, pen[i] + drain);
        pen[j] -= drain;
        drainableNeighborCount++;
      }
      if (ti === 7 && tj === 7) parasiteNeighborCount++;
      if (ti === 5 && tj === 5) {
        pen[i] = Math.min(1, pen[i] + 0.00025);
        symbiontNeighborCount++;
      }
      if (ti === 5 && tj === 1) {
        pen[i] = Math.min(1, pen[i] + 0.00010);
        pen[j] = Math.min(1, pen[j] + 0.00010);
      }
      if (ti === 6 && d < iR * 0.5 && pen[j] > 0.4) {
        pen[j] = Math.min(1, pen[j] + 0.00008);
        pen[i] = Math.min(1, pen[i] + 0.000024);
      }
      if (ti === 6 && tj === 6) catalystNeighborCount++;
      if (ti === 4 && pen[j] < 0.30) {
        const scavenge = pen[j] < 0.12 ? 0.00030 : 0.00012;
        pen[i] = Math.min(1, pen[i] + scavenge);
        pen[j] -= scavenge * 0.5;
      }
      if (ti === 4 && tj === 1) {
        pen[j] = Math.min(1, pen[j] + 0.00004);
      }
      if (ti === 0 && tj === 2) {
        pvx[i] -= dx * inv * 0.008;
        pvy[i] -= dy * inv * 0.008;
      }
      if (ti === 7 && tj === 1) {
        pvx[i] -= dx * inv * 0.007;
        pvy[i] -= dy * inv * 0.007;
      }
    }

    if (ti === 7 && parasiteNeighborCount > 3)
      pen[i] -= (parasiteNeighborCount - 3) * 0.00012;
    if (ti === 7 && drainableNeighborCount === 0 && nBufCount > 0)
      pen[i] -= 0.00018;
    if (ti === 2 && predatorNeighborCount > 4)
      pen[i] -= (predatorNeighborCount - 4) * 0.00010;
    if (ti === 2 && huntableNeighborCount === 0 && nBufCount > 0)
      pen[i] -= 0.00015;
    if (ti === 5 && symbiontNeighborCount > 5)
      pen[i] -= (symbiontNeighborCount - 5) * 0.00010;
    if (ti === 6 && catalystNeighborCount > 4)
      pen[i] -= (catalystNeighborCount - 4) * 0.00009;

    if (pen[i] <= 0) { toKill.push(i); continue; }

    if (pag[i] % REPRO_INTERVAL === 0 && freeList.length > 0) {
      let thr = gReproThr(i);
      // Temperature modulates reproduction: optimal temp lowers threshold, deviation raises it
      const thermalReproDev = Math.abs(cellT - T_OPT_TEMP[pty[i]]);
      thr += thermalReproDev * 0.18;   // thermally stressed = harder to reproduce
      if (pty[i] === 1) {
        for (let si = 0; si < eSrc.length; si++) {
          if (tdist2(px[i], py[i], eSrc[si].x, eSrc[si].y) < 0.0144) { thr *= 0.6; break; }
        }
      }
      if (pen[i] > thr && aliveCount + toRepro.length < MAX_P - 1) {
        toRepro.push(i);
      }
    }
  }

  for (let k = 0; k < toKill.length; k++)  kill(toKill[k]);
  for (let k = 0; k < toRepro.length; k++) {
    if (pal[toRepro[k]] && freeList.length > 0) spawn(toRepro[k]);
  }

  if (aliveCount < 80 && freeList.length > 0) {
    for (let n = 0; n < 30 && freeList.length > 0; n++) spawn(-1);
    addEv('evo', '◆ VAULT ALERT — mass emergence, population stabilized', 'evo');
  }

  tick++;
}

// ── CHART ─────────────────────────────────────────────────────────────────────
const genesisBroadcast = new BroadcastChannel('genesis-metrics');
let chartTickBuf  = new Float32Array(CHART_CAP);
let chartAliveBuf = new Float32Array(CHART_CAP);
let chartBRateBuf = new Float32Array(CHART_CAP);
let chartDRateBuf = new Float32Array(CHART_CAP);
let chartSpecBuf  = Array.from({length: NTYPES}, () => new Float32Array(CHART_CAP));
let chartPtr = 0, chartLen = 0;
let lastChartSampleT = 0, prevChartBirths = 0, prevChartDeaths = 0;

function sampleChart(now) {
  if (now - lastChartSampleT < 500) return;
  const db = totBirths - prevChartBirths;
  const dd = totDeaths - prevChartDeaths;
  prevChartBirths = totBirths; prevChartDeaths = totDeaths;
  chartTickBuf[chartPtr]  = tick;
  chartAliveBuf[chartPtr] = aliveCount;
  chartBRateBuf[chartPtr] = db;
  chartDRateBuf[chartPtr] = dd;
  const sc = new Array(NTYPES).fill(0);
  for (let ai = 0; ai < aliveCount; ai++) sc[pty[aliveList[ai]]]++;
  for (let ti = 0; ti < NTYPES; ti++) chartSpecBuf[ti][chartPtr] = sc[ti];
  chartPtr = (chartPtr + 1) % CHART_CAP;
  if (chartLen < CHART_CAP) chartLen++;
  lastChartSampleT = now;
  genesisBroadcast.postMessage({
    type: 'snapshot',
    tick, alive: aliveCount, births: db, deaths: dd,
    species: sc, cap: cfg.cap, ts: now
  });
}

// ── STAGNATION DETECTION ──────────────────────────────────────────────────────
let stagnantFrames = 0, lastPulseBirths = 0, lastPulseDeaths = 0;

function extinctionPulse() {
  let n = 0;
  for (let ai = 0; ai < aliveList.length; ai++) {
    if (rand() < 0.05) { pty[aliveList[ai]] = ri(NTYPES); n++; }
  }
  addEv('evo', `◆ EXTINCTION PULSE — ${n} forced rad-mutations`, 'evo');
}

function checkStagnation() {
  if (totBirths === lastPulseBirths && totDeaths === lastPulseDeaths) {
    if (++stagnantFrames >= 480) { extinctionPulse(); stagnantFrames = 0; }
  } else {
    stagnantFrames = 0;
    lastPulseBirths = totBirths;
    lastPulseDeaths = totDeaths;
  }
}

// ── MESSAGE HANDLER ───────────────────────────────────────────────────────────
self.onmessage = function(e) {
  const msg = e.data;

  if (msg.type === 'init') {
    MAX_P = msg.MAX_P;
    const L = makeSabLayout(MAX_P);

    ctrl         = new Uint32Array(msg.sab, 0, 8);
    px           = new Float32Array(msg.sab, L.PX,  MAX_P);
    py           = new Float32Array(msg.sab, L.PY,  MAX_P);
    pvx          = new Float32Array(msg.sab, L.PVX, MAX_P);
    pvy          = new Float32Array(msg.sab, L.PVY, MAX_P);
    pen          = new Float32Array(msg.sab, L.PEN, MAX_P);
    pty          = new Uint8Array(msg.sab,   L.PTY, MAX_P);
    pal          = new Uint8Array(msg.sab,   L.PAL, MAX_P);
    pge          = new Uint8Array(msg.sab,   L.PGE, MAX_P * GENOME);
    pag          = new Uint32Array(msg.sab,  L.PAG, MAX_P);
    sabAliveList = new Int32Array(msg.sab,   L.ALIVE, MAX_P);
    sabESrcPos   = new Float32Array(msg.sab, L.EPOS, ESRC_N * 2);
    sabESrcStr   = new Float32Array(msg.sab, L.ESTR, ESRC_N);
    tempField    = new Float32Array(msg.sab, L.TEMP, GS * GS);

    cfg       = msg.cfg;
    eSrc      = msg.eSrc;
    eObs      = msg.eObs;
    if (!cfg.tempLevel) cfg.tempLevel = 0.5; // default if not sent
    tempDiffuseTick = 0;
    freeList  = msg.freeList;
    aliveList = msg.aliveList;
    aliveCount = msg.aliveCount;
    tick       = msg.tick;
    totBirths  = msg.totBirths;
    totDeaths  = msg.totDeaths;
    totMuts    = msg.totMuts;
    seedRand(msg.seed);

    chartPtr = 0; chartLen = 0;
    prevChartBirths = 0; prevChartDeaths = 0; lastChartSampleT = 0;
    stagnantFrames = 0; lastPulseBirths = 0; lastPulseDeaths = 0;

    // Initialize temperature field
    initTempField();

    // Publish initial counts
    for (let ai = 0; ai < aliveCount; ai++) sabAliveList[ai] = aliveList[ai];
    Atomics.store(ctrl, 0, 1); // workerReady
    Atomics.store(ctrl, 2, aliveCount);
    Atomics.store(ctrl, 3, tick);
    Atomics.store(ctrl, 4, totBirths);
    Atomics.store(ctrl, 5, totDeaths);
    Atomics.store(ctrl, 6, totMuts);

    runLoop();
    return;
  }

  if (msg.type === 'cfg') {
    Object.assign(cfg, msg.cfg);
    return;
  }

  if (msg.type === 'pause') {
    paused = msg.paused;
    return;
  }
};

// ── RUN LOOP ──────────────────────────────────────────────────────────────────
function runLoop() {
  function step() {
    if (!paused && cfg.speedMult > 0) {
      simStep();

      // Publish alive list to SAB before updating count (release fence)
      const n = aliveCount;
      for (let ai = 0; ai < n; ai++) sabAliveList[ai] = aliveList[ai];
      Atomics.store(ctrl, 2, n);
      Atomics.store(ctrl, 3, tick);
      Atomics.store(ctrl, 4, totBirths);
      Atomics.store(ctrl, 5, totDeaths);
      Atomics.store(ctrl, 6, totMuts);

      checkStagnation();
      sampleChart(Date.now());
    }

    if (evQueue.length > 0) {
      self.postMessage({ type: 'events', events: evQueue.splice(0) });
    }

    setTimeout(step, 0);
  }
  step();
}
