# BIG BANG MACHINE

**A WebGL particle life simulator. Eight species. Temperature gradients. Emergent patterns.**

> You know Conway's Game of Life? Four rules, a dead grid, and it produces gliders and oscillators.
> This is that — but with physics, energy, temperature, and evolution.

**[▶ Live Demo](https://big-bang-machine.up.railway.app)**

---

## What is this?

Big Bang Machine is a real-time particle life engine running entirely in your browser. Up to 20,000 particles across eight species compete for energy and space, governed by a set of simple rules — reproduction thresholds, energy drain, predator/prey dynamics, thermal sensitivity.

Nobody programmed the patterns. The jellyfish, the rotating spirals, the structures that seem to move through a third dimension — those are emergent. They arise from the interactions between the rules, not from the rules themselves.

At a deep enough level of granularity, the creatures in this simulation are as discrete from their environment as we are from ours. They live inside rules they cannot see. They form structures they didn't intend.

---

## Run locally

```bash
git clone https://github.com/skausage-ops/BigBangMachine.git
cd BigBangMachine
npm install
npm start
# open http://localhost:3000
```

Requires Node.js 18+. Chrome or Edge recommended (SharedArrayBuffer required).

---

## Controls

| Control | What it does |
|---|---|
| **TEMPERATURE** | Speed + thermal pressure. Low = slow, structured patterns. High = chaos. Drop it from max to watch order self-assemble. |
| **MUTATION** | Rate of genetic drift. Higher values produce faster species turnover. |
| **RAD FLUX** | Energy density in the environment. Higher = more food, faster population growth. |
| **VAULT CAP** | Maximum particle count. More particles = richer patterns, higher CPU cost. |
| **▶ TIKTOK MODE** | Hides the UI panels and shows only the simulation at 9:16 aspect ratio for screen recording. |
| **📊 METRICS** | Opens a population chart in a second window. |

---

## The demo move

1. Set TEMPERATURE to **INFERNO** (max)
2. Wait 30 seconds — let the chaos establish
3. Drop TEMPERATURE to **COOL** in one smooth move
4. Watch the spirals and jellyfish crystallize out of the noise in real time

---

## Stack

- **Rendering**: WebGL (custom GLSL shaders, interleaved VBO)
- **Simulation**: Web Worker + SharedArrayBuffer + Atomics (lock-free)
- **Spatial hashing**: Flat typed-array hash grid (3-pass prefix sum)
- **Server**: Node.js + Express (static files + COOP/COEP headers for SharedArrayBuffer)
- **Font**: VT323 (Google Fonts)
- Zero dependencies on the frontend. No build step.

---

## License

MIT — fork it, edit it, run your own universe.
