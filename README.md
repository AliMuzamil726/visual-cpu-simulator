# Visual CPU — Live Data Flow Simulator

[![CI](https://github.com/AliMuzamil726/visual-cpu-simulator/actions/workflows/ci.yml/badge.svg)](https://github.com/AliMuzamil726/visual-cpu-simulator/actions/workflows/ci.yml)

**Live demo:** <https://alimuzamil726.github.io/visual-cpu-simulator/> — runs in the browser; for the full FastAPI-backed version use the Quick Start below.

## Demo & proof

- **Try it now:** open the [live demo](https://alimuzamil726.github.io/visual-cpu-simulator/)
  and click **Next Step** — the preloaded program (`MOV R1, 10` …) executes
  one instruction at a time: registers, PC/IR, pipeline stages, L1 cache
  hit/miss, RAM and CPI all update, with a plain-English explanation of
  each step. Built-in examples (Addition, Fibonacci, Bubble Sort, Pipeline
  Hazard, Cache Hit/Miss) load from the Examples panel.
- **Hosted vs local, honestly:** the GitHub Pages demo is the browser build,
  so it works with no install. The full version — React frontend calling the
  Python/FastAPI backend (`POST /api/execute-step`, one real instruction per
  call) — runs locally via `START_VISUAL_CPU.bat` (Quick Start below); the
  backend is not hosted.
- **Verified by CI:** the badge above runs on pushes to `main` — frontend build
  plus a FastAPI health/reset smoke test (see `.github/workflows/ci.yml`).

## Architecture

```mermaid
flowchart LR
    UI[React + Vite UI<br/>Dashboard / CPU / Registers / Cache / RAM views] -->|POST /api/execute-step<br/>state + program| API[FastAPI backend<br/>backend/main.py]
    API --> CU[Control Unit<br/>PC, IR, MAR, MDR, signals]
    CU --> ALU[ALU + flags]
    CU --> REG[8 x 16-bit registers]
    CU --> CACHE[L1 cache<br/>4 lines, direct-mapped]
    CACHE -->|miss: +4 cycles| RAM[RAM<br/>16 words]
    API -->|next state + explanation<br/>+ animation path| UI
```

The frontend never computes CPU results itself: it sends the current state
and program, the Python backend executes exactly one instruction, and the UI
animates the returned data path (`from -> to` with the value).

**Developed by Ammar Hassan — Frontend + Backend**

A world-class educational web app that shows students how a CPU actually
works inside — in real time. Click **Next Step** and watch data packets
travel on the buses: Register → ALU → Cache → RAM.

- **Frontend:** React + Vite + JavaScript + Tailwind CSS + Framer Motion
- **Backend:** Python + FastAPI — all CPU simulation logic is real Python code
- **Design:** clean white professional theme, motherboard-style map with
  layered cards, labelled **Data Bus** / **Address Bus**, orange data
  packets showing `value → destination` (e.g. `30 → RAM[1]`)
- **Views (side navigation):** Dashboard (whole system), CPU (ALU / Control
  Unit / PC explained), Registers (types + purpose), Cache (hit/miss),
  RAM (random access). Each view explains the component visually.
- **Value Journey:** type a value + RAM address, click *Load in RAM &
  Fetch*, and watch the directed journey automatically: RAM to Cache to Register to ALU and back to RAM, pausing at each labelled stop.
- **Controls:** Next Step, **Step Back** (undo one executed step), Auto Play
  at 0.25x / 0.5x / 1x / 2x, Reset, subtle **sound effects** for step /
  cache HIT / cache MISS / completion with a mute toggle, and an
  **Execution Report** button that downloads an HTML report of every
  executed step (instruction, explanation, registers, cache result, cycles,
  CPI summary).

---

## Quick Start (Windows — easiest)

1. Install [Python](https://www.python.org/downloads/) (tick
   *"Add python.exe to PATH"*) and [Node.js LTS](https://nodejs.org/).
2. Double-click **`START_VISUAL_CPU.bat`**.
   It creates the backend virtual environment, installs all libraries,
   starts both servers and opens the browser automatically.
3. The app opens at <http://127.0.0.1:5173>

To stop: close the two minimized server windows in the taskbar.

## Manual Setup

### Backend (FastAPI, port 8000)

```bash
cd backend
python -m venv .venv
# Windows:  .venv\Scripts\activate
# Linux/Mac: source .venv/bin/activate
pip install -r requirements.txt
uvicorn main:app --host 127.0.0.1 --port 8000
```

Check it: <http://127.0.0.1:8000/api/health> → `{"status":"ok",...}`

### Frontend (React + Vite, port 5173)

```bash
cd frontend
npm install
npm run dev
```

Open <http://127.0.0.1:5173>. Vite proxies `/api` calls to the backend.

---

## What the simulator models (all real, in `backend/main.py`)

| Component | Model |
|---|---|
| Registers | 8 × 16-bit registers R0–R7, decimal + binary + hex display |
| ALU | ADD, SUB, MUL, DIV, INC, DEC, CMP with real Zero / Negative / Carry flags |
| Control Unit | PC, IR, MAR, MDR, control signals per instruction, jumps (JMP/JZ/JNZ/JGT/JLT), HALT |
| L1 Cache | 4 lines, **direct-mapped** (`line = address % 4`, `tag = address // 4`), write-through + write-allocate |
| RAM | 16 words, addresses 0–15 |
| Pipeline | FETCH → DECODE → EXECUTE → WRITEBACK visualizer |
| Timing | 1 cycle per instruction, **4 cycles on a cache miss** (RAM penalty) → real CPI |

### Instruction set

```
MOV R1, 10          ; immediate        MOV R2, R1     ; register copy
ADD R3, R1, R2      ; also SUB, MUL, DIV, INC, DEC
LOAD R5, [0]        ; RAM -> cache -> register (HIT/MISS shown)
STORE R3, [1]       ; register -> cache -> RAM
LOAD R1, [R0]       ; register-indirect addressing (used by Bubble Sort)
CMP R1, R3          ; compare, sets flags
JGT swap            ; conditional jumps with labels: JMP JZ JNZ JGT JLT
HALT
```

### API

- `GET  /api/health` — server status
- `POST /api/reset` — fresh CPU state (optional initial RAM contents)
- `POST /api/execute-step` — body `{state, program}`; executes **one**
  instruction and returns the full next state: registers, cache, memory,
  pipeline, a plain-English explanation, instruction breakdown, control signals, flags, and the **animation path**
  (`from → to` with the data value) that the frontend animates.
  The frontend never computes CPU results itself.

### Built-in examples

1. **Addition Example** — MOV/ADD/SUB/LOAD/STORE basics
2. **Fibonacci Series** — loop storing 0,1,1,2,3,5,8,13 into RAM
3. **Bubble Sort** — sorts RAM `[40,10,30,5,20]` → `[5,10,20,30,40]`
4. **Cache Hit/Miss Demo** — same address = HIT, conflicting address = MISS

---

## How to present in class (5-minute demo script)

1. **Addition Example → Next Step slowly.** Point at the orange packet:
   *"This packet is the value 10, moving from the Control Unit into register R1."*
   On `ADD`, show both packets entering the ALU and `10 + 20 = 30` coming out.
2. **Cache Hit/Miss Demo.** First `LOAD R1,[0]` → red **CACHE MISS**, packet
   travels RAM → Cache → CPU and cycles jump by 4. Second `LOAD R2,[0]` →
   green **CACHE HIT**, instant, 1 cycle. *"This is why cache makes the CPU
   faster."* Then `LOAD R3,[4]` shows a conflict miss (same cache line).
3. **Pipeline bar (top).** Show four instructions overlapping:
   FETCH/DECODE/EXECUTE/WRITEBACK - *"The CPU works on four instructions at
   the same time."*
4. **Fibonacci or Bubble Sort on Auto Play (2x).** Watch RAM fill/sort live
   and read the explanation panel aloud — every step is explained in simple,
   clear English.
5. **Footer stats:** point at Clock Cycles, Instructions and **CPI** —
   cache misses raise CPI, hits keep it near 1.

**Teacher Q&A ready answers**

- *Cache mapping?* Direct-mapped: address 0 and 4 both map to line 0
  (`addr % 4`), tag (`addr // 4`) tells them apart.
- *Write policy?* Write-through + write-allocate: STORE updates cache and
  RAM together.
- *Where is the logic?* `backend/main.py` — `execute_one()` runs one
  instruction; `cache_access()` implements hit/miss. Frontend is only
  visualization (React + Framer Motion packets follow the backend's
  animation path).

---

## Project structure

```
visual-cpu/
├── START_VISUAL_CPU.bat     # one-click Windows launcher
├── README.md
├── backend/
│   ├── main.py              # FastAPI + complete CPU simulation logic
│   └── requirements.txt
└── frontend/
    ├── package.json
    ├── vite.config.js       # dev server + /api proxy to port 8000
    ├── tailwind.config.js   # Tailwind theme
    ├── index.html
    └── src/
        ├── main.jsx
        ├── App.jsx          # side-nav views, motherboard map, packets, pipeline
        ├── examples.js      # 4 pre-loaded programs
        └── index.css        # white theme, motherboard board, bus styles
```


## Advanced features (v2)

- Pipeline hazard detection: load-use RAW hazard inserts a 1-cycle stall
  bubble; ALU RAW dependencies are resolved by forwarding (no stall).
- Cache dirty bit, hit = 1 cycle, miss = 4 cycles (3-cycle penalty),
  AMAT (average memory access time) shown in the cache panel.
- Flags Z / N / C / V (V = signed overflow) with PC / IR / MAR / MDR.
- Micro-operation trace log: cycle-by-cycle FETCH / DECODE / EXECUTE /
  WRITEBACK signals for every executed instruction.
- Metrics: clock cycles, instructions retired, CPI, cache hit/miss rate,
  pipeline stalls (also included in the downloadable execution report).
- Speed slider (0.25x-2x) and editor breakpoints: click a line number,
  auto play pauses when the PC reaches that line.
- Try the "Pipeline Hazard Demo" example to see a stall and forwarding.

## Deep 3D motherboard visual (v3)

- White PCB motherboard with perspective, solder-via dot pattern, circuit
  traces, silk-screen labels, board screws and status LEDs.
- CPU socket with gold contact fingers and a layered heat-spreader (IHS)
  plate with laser-etched markings and a subtle iridescent reflection.
- RAM shown as a DIMM module with memory chips and gold contacts; L1 cache
  uses a stepped ceramic-package look.
- Orthogonal data/address bus traces with solder pads and glowing animated
  packets; hovering the board applies a shallow 3D tilt while keeping all
  labels readable for presentation.

