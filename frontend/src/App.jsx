import { useCallback, useEffect, useRef, useState } from 'react';
import { AnimatePresence, animate, motion } from 'framer-motion';
import { EXAMPLES } from './examples.js';
import { executeStepLocal, resetLocal } from './cpuSimulator.js';

// ---------------------------------------------------------------------------
// Visual CPU - Live Data Flow Simulator (white professional theme)
// Backend (Python/FastAPI) owns the simulation logic when it is running
// (local START_VISUAL_CPU.bat flow). When the backend is unreachable -
// e.g. the built frontend hosted as a static site on GitHub Pages - the
// identical logic runs client-side via cpuSimulator.js, a faithful port
// of backend/main.py. Frontend renders the state + animation path
// returned per step, like a motherboard map.
// Views: Dashboard | CPU | Registers | Cache | RAM
// ---------------------------------------------------------------------------

// Once the backend proves unreachable, stop probing it on every step
// (avoids a failed request + console noise per instruction on static
// hosting). A page reload re-checks, so starting the backend later and
// refreshing returns to the API flow.
let backendUnreachable = false;

function localFallback(path, body) {
  if (path === '/api/reset') return resetLocal(body);
  if (path === '/api/execute-step') return executeStepLocal(body);
  throw new Error(`Unknown API path ${path}`);
}

async function apiPost(path, body) {
  if (backendUnreachable) return localFallback(path, body);
  let res;
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 3000);
    try {
      res = await fetch(path, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body),
        signal: controller.signal,
      });
    } finally {
      clearTimeout(timer);
    }
  } catch {
    // Network error / timeout / abort: no backend behind this page.
    backendUnreachable = true;
    return localFallback(path, body);
  }
  if (res.ok) {
    try {
      return await res.json();
    } catch {
      // 200 but not JSON (static host SPA fallback serving index.html).
      backendUnreachable = true;
      return localFallback(path, body);
    }
  }
  if ([404, 405, 501].includes(res.status)) {
    // Static hosting (e.g. GitHub Pages) has no /api routes.
    backendUnreachable = true;
    return localFallback(path, body);
  }
  throw new Error(`Backend error ${res.status}`);
}

function AnimatedNumber({ value }) {
  const [display, setDisplay] = useState(value);
  const prev = useRef(value);
  useEffect(() => {
    const controls = animate(prev.current, value, {
      duration: 0.45, ease: 'easeOut',
      onUpdate: (v) => setDisplay(Math.round(v)),
    });
    prev.current = value;
    return () => controls.stop();
  }, [value]);
  return <span>{display}</span>;
}

const bin16 = (v) => v.toString(2).padStart(16, '0').replace(/(.{4})/g, '$1 ').trim();
const hex = (v) => `0x${v.toString(16).toUpperCase().padStart(4, '0')}`;
const escapeHtml = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => (
  { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

// Subtle WebAudio sound effects, generated in the browser (no audio files).
// The AudioContext is only created/resumed from a user click, so nothing
// ever plays before the user interacts with the page.
function tone(ctx, { from, to, duration = 0.12, delay = 0, type = 'sine', volume = 0.05 }) {
  const start = ctx.currentTime + delay;
  const osc = ctx.createOscillator();
  const gain = ctx.createGain();
  osc.type = type;
  osc.frequency.setValueAtTime(from, start);
  if (to) osc.frequency.exponentialRampToValueAtTime(to, start + duration);
  gain.gain.setValueAtTime(0, start);
  gain.gain.linearRampToValueAtTime(volume, start + 0.012);
  gain.gain.exponentialRampToValueAtTime(0.0001, start + duration);
  osc.connect(gain).connect(ctx.destination);
  osc.start(start);
  osc.stop(start + duration + 0.02);
}

const SOUNDS = {
  step: (ctx) => tone(ctx, { from: 540, duration: 0.07, volume: 0.025 }),
  back: (ctx) => tone(ctx, { from: 420, to: 320, duration: 0.09, volume: 0.03 }),
  hit: (ctx) => { // pleasant high blip
    tone(ctx, { from: 880, duration: 0.1, volume: 0.045 });
    tone(ctx, { from: 1318, duration: 0.14, delay: 0.07, volume: 0.045 });
  },
  miss: (ctx) => tone(ctx, { from: 220, to: 165, duration: 0.22, type: 'triangle', volume: 0.06 }),
  done: (ctx) => { // completion chime
    tone(ctx, { from: 659, duration: 0.14, volume: 0.045 });
    tone(ctx, { from: 880, duration: 0.14, delay: 0.12, volume: 0.045 });
    tone(ctx, { from: 1318, duration: 0.24, delay: 0.24, volume: 0.05 });
  },
};

// Professional inline SVG icons (stroke style, currentColor, no emoji).
const iconProps = {
  width: 22, height: 22, viewBox: '0 0 24 24', fill: 'none',
  stroke: 'currentColor', strokeWidth: 1.8, strokeLinecap: 'round', strokeLinejoin: 'round',
  'aria-hidden': true, className: 'shrink-0',
};
const NAV_ICONS = {
  // Dashboard: 2x2 grid of panels
  dashboard: (
    <svg {...iconProps}>
      <rect x="3" y="3" width="8" height="8" rx="1.5" />
      <rect x="13" y="3" width="8" height="8" rx="1.5" />
      <rect x="3" y="13" width="8" height="8" rx="1.5" />
      <rect x="13" y="13" width="8" height="8" rx="1.5" />
    </svg>
  ),
  // CPU: chip with pins
  cpu: (
    <svg {...iconProps}>
      <rect x="7" y="7" width="10" height="10" rx="1.5" />
      <rect x="10.2" y="10.2" width="3.6" height="3.6" rx="0.6" />
      <path d="M9.5 7V3.5M14.5 7V3.5M9.5 20.5V17M14.5 20.5V17M7 9.5H3.5M7 14.5H3.5M20.5 9.5H17M20.5 14.5H17" />
    </svg>
  ),
  // Registers: stacked register rows
  registers: (
    <svg {...iconProps}>
      <rect x="3.5" y="4" width="17" height="4.4" rx="1" />
      <rect x="3.5" y="9.8" width="17" height="4.4" rx="1" />
      <rect x="3.5" y="15.6" width="17" height="4.4" rx="1" />
      <path d="M7 6.2h.01M7 12h.01M7 17.8h.01" strokeWidth="2.6" />
    </svg>
  ),
  // Cache: layered memory
  cache: (
    <svg {...iconProps}>
      <path d="M12 3.5 21 8l-9 4.5L3 8l9-4.5Z" />
      <path d="m3.6 12.4 8.4 4.2 8.4-4.2" />
      <path d="m3.6 16.4 8.4 4.2 8.4-4.2" />
    </svg>
  ),
  // RAM: memory stick with chips and connector pins
  ram: (
    <svg {...iconProps}>
      <rect x="2.5" y="7" width="19" height="8" rx="1.2" />
      <rect x="5" y="9.3" width="3.4" height="3.4" rx="0.5" />
      <rect x="10.3" y="9.3" width="3.4" height="3.4" rx="0.5" />
      <rect x="15.6" y="9.3" width="3.4" height="3.4" rx="0.5" />
      <path d="M5.5 15v3.5M9.5 15v3.5M13.5 15v3.5M17.5 15v3.5" />
    </svg>
  ),
};

const NAV = [
  { id: 'dashboard', label: 'Dashboard', hint: 'The whole system at a glance' },
  { id: 'cpu', label: 'CPU', hint: 'ALU, Control Unit, PC' },
  { id: 'registers', label: 'Registers', hint: 'R0-R7, types and purpose' },
  { id: 'cache', label: 'Cache', hint: 'L1 Cache, hit / miss' },
  { id: 'ram', label: 'RAM', hint: '16 blocks, random access' },
];

const REGISTER_INFO = [
  ['R0', 'Index / counter register', 'Often used as a loop counter and memory index, for example LOAD R1, [R0].'],
  ['R1-R4', 'General purpose registers', 'Hold intermediate calculation results. The ALU reads its operands from these registers.'],
  ['R5-R6', 'General purpose registers', 'Used for extra values, loop limits, and temporary data.'],
  ['R7', 'General purpose register', 'The last register, used for a result or a temporary value.'],
  ['PC', 'Program Counter', 'Holds the number of the next instruction. It advances each step and moves directly to the target on a jump.'],
];

export default function App() {
  const [view, setView] = useState('dashboard');
  const [code, setCode] = useState(EXAMPLES[0].code);
  const [memoryInit, setMemoryInit] = useState(null);
  const [state, setState] = useState(null);
  const [stats, setStats] = useState({ hit_rate: 0, miss_rate: 0, cpi: 0 });
  const [explanation, setExplanation] = useState('The CPU is ready. Press Next Step to execute the first instruction.');
  const [highlights, setHighlights] = useState({});
  const [pipeline, setPipeline] = useState([]);
  const [nextLine, setNextLine] = useState(0);
  const [error, setError] = useState(null);
  const [playing, setPlaying] = useState(false);
  const [speed, setSpeed] = useState(1);
  const [packets, setPackets] = useState([]);
  const [cacheFlash, setCacheFlash] = useState(null);
  const [instructionInfo, setInstructionInfo] = useState(null);
  const [controlSignals, setControlSignals] = useState([]);
  const [activeStop, setActiveStop] = useState(null);
  const [journeyValue, setJourneyValue] = useState(42);
  const [journeyAddr, setJourneyAddr] = useState(3);
  const [muted, setMuted] = useState(false);
  const [history, setHistory] = useState([]); // snapshots for Step Back
  const [report, setReport] = useState([]); // executed steps for the report
  const [hazard, setHazard] = useState(null);
  const [latency, setLatency] = useState(null);
  const [trace, setTrace] = useState([]); // micro-operation trace log
  const [breakpoints, setBreakpoints] = useState(() => new Set());
  // Shallow, presentation-safe board tilt. A few degrees only: the hardware
  // gains depth while every label remains flat enough to read on a projector.
  const [boardTilt, setBoardTilt] = useState({ x: 2.4, y: -1.1 });
  const breakpointsRef = useRef(new Set());
  breakpointsRef.current = breakpoints;

  const boardRef = useRef(null);
  const nodeRefs = useRef({});
  const busyRef = useRef(false);
  const animGenRef = useRef(0); // bumped to cancel in-flight packet animation
  const stateRef = useRef(null);
  stateRef.current = state;
  const audioRef = useRef(null);
  const mutedRef = useRef(false);
  mutedRef.current = muted;
  // Latest full UI snapshot, captured before each step for Step Back.
  const snapshotRef = useRef(null);
  snapshotRef.current = {
    state, stats, explanation, highlights, pipeline, nextLine,
    instructionInfo, controlSignals, activeStop, error, code, hazard, latency, trace,
  };

  const playSound = useCallback((kind) => {
    if (mutedRef.current) return;
    try {
      if (!audioRef.current) {
        const AudioCtx = window.AudioContext || window.webkitAudioContext;
        if (!AudioCtx) return;
        audioRef.current = new AudioCtx();
      }
      const ctx = audioRef.current;
      if (ctx.state === 'suspended') ctx.resume();
      SOUNDS[kind]?.(ctx);
    } catch { /* sound is optional; never break the simulation */ }
  }, []);
  const registerNode = (id) => (el) => { if (el) nodeRefs.current[id] = el; };
  const handleBoardTilt = (event) => {
    const rect = event.currentTarget.getBoundingClientRect();
    const dx = (event.clientX - rect.left) / rect.width - 0.5;
    const dy = (event.clientY - rect.top) / rect.height - 0.5;
    setBoardTilt({ x: 2.4 - dy * 4.4, y: -1.1 + dx * 6.4 });
  };
  const resetBoardTilt = () => setBoardTilt({ x: 2.4, y: -1.1 });
  const boardPlaneStyle = {
    transform: `rotateX(${boardTilt.x}deg) rotateY(${boardTilt.y}deg)`,
  };

  const reset = useCallback(async (memory) => {
    animGenRef.current += 1;
    busyRef.current = false;
    try {
      const data = await apiPost('/api/reset', { memory: memory ?? null });
      setState(data.state); setStats(data.stats); setHighlights({});
      setPipeline([]); setPackets([]); setCacheFlash(null); setError(null);
      setInstructionInfo(null); setControlSignals([]); setActiveStop(null);
      setHistory([]); setReport([]); setHazard(null); setLatency(null); setTrace([]);
      setNextLine(0);
      setExplanation('The CPU is ready. Press Next Step and watch the data travel along the buses.');
    } catch {
      setExplanation('The simulator service is not responding. Please start the project with START_VISUAL_CPU.bat.');
    }
  }, []);

  useEffect(() => { reset(null); }, [reset]);

  const loadExample = (example) => {
    setPlaying(false); setCode(example.code);
    setMemoryInit(example.memory); reset(example.memory);
    setView('dashboard');
  };

  // Value journey: put a value in RAM, then fetch it RAM -> Cache -> Register
  // -> CPU with a real LOAD (cache miss first time), and store it back.
  const startJourney = async () => {
    const value = Math.max(0, Math.min(65535, Number(journeyValue) || 0));
    const addr = Math.max(0, Math.min(15, Number(journeyAddr) || 0));
    const memory = Array(16).fill(0);
    memory[addr] = value;
    setPlaying(false);
    setMemoryInit(memory);
    setCode([
      `LOAD R1, [${addr}]`,
      'MOV R2, 8',
      'ADD R3, R1, R2',
      `STORE R3, [${(addr + 1) % 16}]`,
      `LOAD R4, [${addr}]`,
      'HALT',
    ].join('\n'));
    setView('dashboard');
    await reset(memory);
    setActiveStop(`RAM[${addr}]`);
    setExplanation(`The value ${value} has been loaded into RAM[${addr}]. Watch the journey: RAM to L1 Cache to Register R1 (cache miss), then into the ALU for the calculation, back through the cache to RAM[${(addr + 1) % 16}], and finally a second load that produces a cache hit.`);
    setPlaying(true);
  };

  const playPackets = useCallback(async (animations) => {
    const board = boardRef.current;
    if (!board || !animations?.length) return;
    const centre = (id) => {
      let el = nodeRefs.current[id];
      if (!el) return null;
      // Layout coordinates, not screen coordinates: packets live inside the
      // tilted board plane, so this keeps destinations exact under rotateX/Y.
      let x = el.offsetWidth / 2;
      let y = el.offsetHeight / 2;
      while (el && el !== board) {
        x += el.offsetLeft;
        y += el.offsetTop;
        el = el.offsetParent;
      }
      return el === board ? { x, y } : null;
    };
    // Directed, step-by-step travel: each packet follows an orthogonal
    // bus route (horizontal, then vertical, then into the destination),
    // pauses at the destination while it is highlighted and labelled,
    // and only then does the next packet move.
    const gen = animGenRef.current;
    for (const [i, a] of animations.entries()) {
      if (gen !== animGenRef.current) return; // cancelled by Step Back / Reset
      const from = centre(a.from); const to = centre(a.to);
      if (!from || !to) continue;
      const id = `${Date.now()}-${i}`;
      const dest = a.to === 'RAM' || a.to === 'CACHE' ? a.label.split('→').pop().trim() : a.to;
      const elbowX = Math.abs(from.x - to.x) < 90 ? from.x : (from.x + to.x) / 2;
      const route = {
        x: [from.x, elbowX, elbowX, to.x, to.x],
        y: [from.y, from.y, to.y, to.y, to.y],
      };
      setActiveStop(dest);
      setPackets((p) => [...p, { id, route, text: `${a.value} → ${dest}`, stop: dest }]);
      const travelMs = 1350 / speed;
      // eslint-disable-next-line no-await-in-loop
      await new Promise((r) => setTimeout(r, travelMs + 320 / speed));
      setPackets((p) => p.filter((pkt) => pkt.id !== id));
    }
  }, [speed]);

  const step = useCallback(async () => {
    if (busyRef.current) return;
    if (!stateRef.current || stateRef.current.halted) { setPlaying(false); return; }
    busyRef.current = true;
    const gen = animGenRef.current;
    const prev = JSON.parse(JSON.stringify(snapshotRef.current));
    try {
      const data = await apiPost('/api/execute-step', {
        state: stateRef.current, program: code.split('\n'),
      });
      // Save the pre-step snapshot (Step Back) and log the executed step
      // with its real resulting state (execution report).
      setHistory((h) => [...h, prev]);
      setReport((r) => [...r, {
        step: data.state.instructions_executed,
        instruction: data.instruction_info?.text || data.state.current_instruction || '—',
        explanation: data.explanation,
        registers: [...data.state.registers],
        cache: data.highlights?.cache_result || '—',
        cycles: data.state.cycles,
        cycleDelta: data.state.cycles - (prev.state?.cycles ?? 0),
        cpi: data.stats.cpi,
        stalls: data.state.stalls ?? 0,
        hazard: data.hazard?.type || '—',
        hits: data.state.cache_hits,
        misses: data.state.cache_misses,
        pc: data.state.pc,
      }]);
      if (data.state.halted) playSound('done');
      else if (data.highlights?.cache_result === 'HIT') playSound('hit');
      else if (data.highlights?.cache_result === 'MISS') playSound('miss');
      else playSound('step');
      setState(data.state); setStats(data.stats);
      setHighlights(data.highlights || {}); setPipeline(data.pipeline || []);
      setExplanation(data.explanation); setError(data.error);
      setInstructionInfo(data.instruction_info || null);
      setControlSignals(data.control_signals || []);
      setHazard(data.hazard || null);
      setLatency(data.latency || null);
      if (data.micro_ops?.length) {
        setTrace((t) => [...t.slice(-40), {
          step: data.state.instructions_executed,
          instruction: data.instruction_info?.text || '',
          ops: data.micro_ops,
        }]);
      }
      if (data.next_line != null && breakpointsRef.current.has(data.next_line)) {
        setPlaying(false);
      }
      setNextLine(data.next_line ?? null);
      if (data.highlights?.cache_result) {
        setCacheFlash(data.highlights.cache_result);
        setTimeout(() => setCacheFlash(null), 1400 / speed);
      }
      await playPackets(data.animations);
      if (data.state.halted) setPlaying(false);
    } catch {
      setPlaying(false);
      setExplanation('The simulator service stopped responding. Please restart the project and try again.');
    } finally { if (gen === animGenRef.current) busyRef.current = false; }
  }, [code, playPackets, playSound, speed]);

  // Step Back: restore the exact snapshot taken before the last step.
  const stepBack = useCallback(() => {
    if (history.length === 0) return;
    // Works even while a packet is travelling: cancel that animation.
    animGenRef.current += 1;
    busyRef.current = false;
    setPlaying(false);
    const prev = history[history.length - 1];
    setHistory((h) => h.slice(0, -1));
    setReport((r) => r.slice(0, -1));
    setState(prev.state); setStats(prev.stats);
    setExplanation(prev.explanation); setHighlights(prev.highlights);
    setPipeline(prev.pipeline); setNextLine(prev.nextLine);
    setInstructionInfo(prev.instructionInfo);
    setControlSignals(prev.controlSignals);
    setActiveStop(prev.activeStop); setError(prev.error);
    setHazard(prev.hazard || null); setLatency(prev.latency || null); setTrace(prev.trace || []);
    setCode(prev.code);
    setPackets([]); setCacheFlash(null);
    playSound('back');
  }, [history, playSound]);

  // Download an HTML execution report built from the real executed steps.
  const downloadReport = useCallback(() => {
    if (report.length === 0) return;
    const last = report[report.length - 1];
    const rows = report.map((e) => `<tr>
      <td>${e.step}</td>
      <td class="mono">${escapeHtml(e.instruction)}</td>
      <td>${escapeHtml(e.explanation)}</td>
      <td class="mono">${e.registers.map((v, i) => `R${i}=${v}`).join(' ')}</td>
      <td class="${e.cache === 'HIT' ? 'hit' : e.cache === 'MISS' ? 'miss' : ''}">${e.cache}</td>
      <td>${escapeHtml(e.hazard || '—')}</td>
      <td>${e.cycleDelta}</td><td>${e.cycles}</td><td>${e.cpi}</td>
    </tr>`).join('\n');
    const html = `<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8">
<title>Visual CPU - Execution Report</title>
<style>
  body{font-family:system-ui,Segoe UI,Arial,sans-serif;margin:32px;color:#0f172a}
  h1{font-size:22px;margin:0 0 4px} .sub{color:#64748b;margin:0 0 20px}
  table{border-collapse:collapse;width:100%;font-size:13px}
  th,td{border:1px solid #cbd5e1;padding:6px 8px;text-align:left;vertical-align:top}
  th{background:#1e40af;color:#fff} tr:nth-child(even) td{background:#f8fafc}
  .mono{font-family:Consolas,monospace;white-space:nowrap}
  .hit{color:#15803d;font-weight:700}.miss{color:#dc2626;font-weight:700}
  .summary{display:flex;gap:24px;flex-wrap:wrap;background:#f1f5f9;border:1px solid #cbd5e1;
    border-radius:10px;padding:14px 18px;margin-bottom:20px}
  .summary b{font-size:18px;display:block}.summary span{color:#64748b;font-size:12px}
  pre{background:#f8fafc;border:1px solid #cbd5e1;border-radius:10px;padding:12px 16px}
</style></head><body>
<h1>Visual CPU - Execution Report</h1>
<p class="sub">Generated ${new Date().toLocaleString()} from the actual executed steps in the simulator.</p>
<div class="summary">
  <div><b>${report.length}</b><span>Instructions executed</span></div>
  <div><b>${last.cycles}</b><span>Clock cycles</span></div>
  <div><b>${last.cpi}</b><span>CPI (cycles per instruction)</span></div>
  <div><b>${last.hits}</b><span>Cache hits</span></div>
  <div><b>${last.misses}</b><span>Cache misses</span></div>
  <div><b>${last.stalls ?? 0}</b><span>Pipeline stalls</span></div>
</div>
<table><thead><tr>
  <th>Step</th><th>Instruction</th><th>Explanation</th><th>Registers after</th>
  <th>Cache</th><th>Hazard</th><th>Cycles (step)</th><th>Cycles (total)</th><th>CPI</th>
</tr></thead><tbody>
${rows}
</tbody></table>
<h2>Program</h2>
<pre>${escapeHtml(code)}</pre>
</body></html>`;
    const url = URL.createObjectURL(new Blob([html], { type: 'text/html' }));
    const a = document.createElement('a');
    a.href = url;
    a.download = 'visual-cpu-execution-report.html';
    a.click();
    URL.revokeObjectURL(url);
  }, [report, code]);

  useEffect(() => {
    if (!playing) return undefined;
    const timer = setInterval(step, 2800 / speed);
    return () => clearInterval(timer);
  }, [playing, speed, step]);

  const lines = code.split('\n');
  const readRegs = highlights.read_registers || [];
  const writeReg = highlights.write_register;
  const regs = state?.registers || Array(8).fill(0);
  const memory = state?.memory || Array(16).fill(0);

  // ---------- shared pieces ----------
  const registerCard = (value, i, big = false) => {
    const isRead = readRegs.includes(i); const isWrite = writeReg === i;
    return (
      <motion.div key={i} ref={registerNode(`R${i}`)}
        animate={isWrite ? { scale: [1, 1.07, 1] } : { scale: 1 }}
        transition={{ duration: 0.45 }}
        className={`layer rounded-xl border bg-white p-2 text-center ${isWrite ? 'hl-write' : isRead ? 'hl-read' : 'border-slate-200'}`}>
        <div className="text-xs font-bold tracking-widest text-blue-800">R{i}</div>
        <div className={`${big ? 'text-4xl' : 'text-2xl'} font-extrabold text-slate-900`}>
          <AnimatedNumber value={value} />
        </div>
        <div className="font-mono text-[10px] leading-tight text-slate-500">{bin16(value)}<br />{hex(value)}</div>
        {(isRead || isWrite) && (
          <div className={`text-[10px] font-bold ${isWrite ? 'text-green-700' : 'text-blue-700'}`}>
            {isWrite ? 'WRITE' : 'READ'}
          </div>
        )}
      </motion.div>
    );
  };

  const aluCard = (
    <div ref={registerNode('ALU')}
      className={`layer rounded-xl border bg-white p-3 text-center ${highlights.alu ? 'hl-alu' : 'border-slate-200'}`}>
      <div className="text-xs font-bold tracking-widest text-orange-700">ALU</div>
      {highlights.alu ? (
        <motion.div key={`${highlights.alu.a}-${highlights.alu.op}-${highlights.alu.b}-${state?.cycles}`}
          initial={{ scale: 0.8, opacity: 0 }} animate={{ scale: 1, opacity: 1 }}
          className="font-mono text-lg font-bold text-slate-900">
          {highlights.alu.a} {highlights.alu.op} {highlights.alu.b}
          <span className="text-green-700"> = {highlights.alu.result}</span>
        </motion.div>
      ) : <div className="font-mono text-lg text-slate-400">A ? B = ?</div>}
      <div className="text-[11px] text-slate-500">Arithmetic Logic Unit - performs calculations</div>
    </div>
  );

  const cuCard = (
    <div ref={registerNode('CU')} className="layer rounded-xl border border-slate-200 bg-white p-3 text-center">
      <div className="text-xs font-bold tracking-widest text-blue-800">CONTROL UNIT</div>
      <div className="font-mono text-lg font-bold text-slate-900">{state?.halted ? 'HALTED' : 'RUNNING'}</div>
      <div className="text-[11px] text-slate-500">Coordinates every part of the CPU</div>
    </div>
  );

  const pcCard = (
    <div ref={registerNode('PC')} className="layer rounded-xl border border-slate-200 bg-white p-3 text-center">
      <div className="text-xs font-bold tracking-widest text-blue-800">PROGRAM COUNTER</div>
      <div className="font-mono text-lg font-bold text-slate-900">PC = {state?.pc ?? 0}</div>
      <div className="text-[11px] text-slate-500">Number of the next instruction</div>
    </div>
  );

  const cachePanel = (
    <div ref={registerNode('CACHE')}
      className={`card cache-package relative p-3 ${cacheFlash === 'HIT' ? 'hl-hit' : cacheFlash === 'MISS' ? 'hl-miss' : ''}`}>
      <div className="mb-2 flex items-center justify-between">
        <div className="flex items-center gap-2">
          <span className={`status-led ${cacheFlash === 'HIT' ? 'led-green' : cacheFlash === 'MISS' ? 'led-red' : 'led-blue'}`} aria-hidden="true" />
          <h2 className="whitespace-nowrap text-[13px] font-bold uppercase tracking-wide text-blue-900">L1 Cache (4 lines)</h2>
          <span className="cache-steps" aria-hidden="true"><span /><span /><span /></span>
        </div>
        <AnimatePresence>
          {cacheFlash && (
            <motion.span initial={{ scale: 0.6, opacity: 0 }} animate={{ scale: 1.12, opacity: 1 }} exit={{ opacity: 0 }}
              className={`rounded-full px-3 py-1 font-extrabold text-white ${cacheFlash === 'HIT' ? 'bg-green-600' : 'bg-red-600'}`}>
              CACHE {cacheFlash}!
            </motion.span>
          )}
        </AnimatePresence>
      </div>
      <table className="w-full table-fixed text-center font-mono text-[11px]">
        <thead><tr className="text-slate-500">
          <th className="w-[13%] py-1">Line</th><th className="w-[13%]">Valid</th><th className="w-[13%]">Dirty</th><th className="w-[11%]">Tag</th><th className="w-[13%]">Addr</th><th className="w-[14%]">Data</th><th className="w-[23%] whitespace-nowrap">Maps</th>
        </tr></thead>
        <tbody>
          {(state?.cache || []).map((line, i) => (
            <tr key={i} className={`border-t border-slate-200 ${highlights.cache_line === i ? 'bg-blue-50 font-bold text-slate-900' : 'text-slate-600'}`}>
              <td className="py-1.5 font-bold text-blue-800">L{i}</td>
              <td>{line.valid ? '1' : '0'}</td><td className={line.dirty ? 'font-bold text-orange-600' : ''}>{line.dirty ? '1' : '0'}</td><td>{line.tag ?? '—'}</td>
              <td>{line.address ?? '—'}</td>
              <td className="font-bold text-green-700">{line.valid ? line.data : '—'}</td>
              <td className="whitespace-nowrap text-[10px] text-slate-500">{i}·{i + 4}·{i + 8}·{i + 12}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <div className="mt-3 grid grid-cols-3 gap-2 text-center text-sm">
        <div className="rounded-xl bg-green-50 p-2">
          <div className="text-lg font-extrabold text-green-700">{stats.hit_rate}%</div>
          <div className="text-[11px] text-slate-500">Hit Rate ({state?.cache_hits ?? 0})</div>
        </div>
        <div className="rounded-xl bg-red-50 p-2">
          <div className="text-lg font-extrabold text-red-600">{stats.miss_rate}%</div>
          <div className="text-[11px] text-slate-500">Miss Rate ({state?.cache_misses ?? 0})</div>
        </div>
        <div className="rounded-xl bg-slate-100 p-2">
          <div className="text-lg font-extrabold text-slate-900">{state?.cache_accesses ?? 0}</div>
          <div className="text-[11px] text-slate-500">Total Access</div>
        </div>
      </div>
      <div className="mt-2 rounded-xl border border-slate-200 bg-slate-50 p-2 text-[12px] text-slate-700">
        <span className="font-bold text-slate-900">Access latency:</span>{' '}
        Hit = <b className="text-green-700">1 cycle</b> · Miss = <b className="text-red-600">4 cycles</b> (1 + 3 penalty) ·
        AMAT = <b>{stats.amat ?? 1} cycles</b>
        {latency && <> · Last access: <b className={latency.result === 'HIT' ? 'text-green-700' : 'text-red-600'}>{latency.result} ({latency.access_cycles} cycles)</b></>}
      </div>
    </div>
  );

  const ramPanel = (
    <div ref={registerNode('RAM')} className="card ram-module p-3">
      <div className="mb-2 flex items-center gap-2">
        <span className={`status-led ${highlights.memory_address != null ? 'led-amber' : 'led-green'}`} aria-hidden="true" />
        <h2 className="whitespace-nowrap text-[13px] font-bold uppercase tracking-wide text-blue-900">Main Memory - RAM (16 blocks)</h2>
        <span className="cpu-etch ml-auto whitespace-nowrap text-[8px] font-bold">DIMM · 16×16</span>
      </div>
      <div className="dimm-strip mb-3" aria-hidden="true">
        <span className="dimm-chip" /><span className="dimm-chip" />
        <span className="dimm-chip" /><span className="dimm-chip" />
      </div>
      <div className="grid grid-cols-4 gap-2">
        {memory.map((value, addr) => (
          <motion.div key={addr}
            animate={highlights.memory_address === addr ? { scale: [1, 1.12, 1] } : { scale: 1 }}
            transition={{ duration: 0.45 }}
            className={`ram-cell rounded-xl border bg-white p-2 text-center ${highlights.memory_address === addr ? 'hl-alu' : 'border-slate-200'}`}>
            <div className="font-mono text-[11px] text-slate-500">[{addr}] · 0x{addr.toString(16).toUpperCase()}</div>
            <div className="text-lg font-extrabold text-slate-900">{value}</div>
          </motion.div>
        ))}
      </div>
    </div>
  );

  const controls = (
    <div className="card p-3">
      <h2 className="mb-2 text-sm font-bold uppercase tracking-widest text-blue-900">Controls</h2>
      <div className="flex flex-wrap gap-2">
        <button onClick={step} disabled={!state || state.halted}
          className="rounded-xl bg-green-600 px-4 py-2 font-bold text-white shadow transition hover:bg-green-700 disabled:opacity-40">
          ▶ Next Step
        </button>
        <button onClick={() => { playSound('step'); setPlaying((p) => !p); }} disabled={!state || state.halted}
          className="rounded-xl bg-blue-700 px-4 py-2 font-bold text-white shadow transition hover:bg-blue-800 disabled:opacity-40">
          {playing ? '⏸ Pause' : '⏵ Auto Play'}
        </button>
        <button onClick={() => { setPlaying(false); reset(memoryInit); }}
          className="rounded-xl border border-orange-600 px-4 py-2 font-bold text-orange-700 transition hover:bg-orange-50">
          ↺ Reset
        </button>
        <button onClick={stepBack} disabled={history.length === 0}
          className="rounded-xl border border-slate-400 px-4 py-2 font-bold text-slate-700 transition hover:bg-slate-100 disabled:opacity-40">
          ◀ Step Back
        </button>
        <button onClick={downloadReport} disabled={report.length === 0}
          className="rounded-xl border border-blue-800 px-4 py-2 font-bold text-blue-800 transition hover:bg-blue-50 disabled:opacity-40">
          ⬇ Execution Report
        </button>
        <button onClick={() => setMuted((m) => !m)}
          aria-label={muted ? 'Unmute sound effects' : 'Mute sound effects'}
          title={muted ? 'Sound off - click to unmute' : 'Sound on - click to mute'}
          className="flex items-center gap-1.5 rounded-xl border border-slate-300 px-3 py-2 font-bold text-slate-700 transition hover:bg-slate-100">
          <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor"
            strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
            <path d="M11 5 6.5 9H3v6h3.5L11 19V5Z" />
            {muted
              ? <path d="m15.5 9.5 5 5m0-5-5 5" />
              : <path d="M14.5 9.5a4 4 0 0 1 0 5M17 7a7.5 7.5 0 0 1 0 10" />}
          </svg>
          {muted ? 'Muted' : 'Sound'}
        </button>
      </div>
      <div className="mt-3 flex items-center gap-2 text-sm">
        <span className="text-slate-600">Speed:</span>
        <input type="range" min="0.25" max="2" step="0.25" value={speed}
          onChange={(e) => setSpeed(Number(e.target.value))}
          aria-label="Animation speed slider" className="w-28 accent-blue-800" />
        {[0.25, 0.5, 1, 2].map((s) => (
          <button key={s} onClick={() => setSpeed(s)}
            className={`rounded-lg px-3 py-1 font-bold ${speed === s ? 'bg-blue-700 text-white' : 'border border-slate-300 text-slate-700'}`}>
            {s}x
          </button>
        ))}
      </div>
    </div>
  );

  const editor = (
    <div className="card p-3">
      <h2 className="mb-2 text-sm font-bold uppercase tracking-widest text-blue-900">Assembly Code</h2>
      <div className="relative overflow-hidden rounded-xl border border-slate-300 bg-slate-50 font-mono text-[15px] leading-6">
        <div className="pointer-events-none absolute inset-y-0 left-10 right-2 py-2">
          {lines.map((_, i) => (
            <div key={i} className={`h-6 rounded ${i === nextLine ? 'bg-green-100 shadow-[inset_3px_0_0_#1a7f4b]' : ''}`} />
          ))}
        </div>
        <div className="relative flex">
          <div className="w-10 shrink-0 select-none px-2 py-2 text-right text-slate-400">
            {lines.map((_, i) => (
              <button key={i} type="button" title="Toggle breakpoint"
                onClick={() => setBreakpoints((bp) => { const n = new Set(bp); if (n.has(i)) n.delete(i); else n.add(i); return n; })}
                className="flex h-6 w-full items-center justify-end gap-1">
                {breakpoints.has(i) && <span className="inline-block h-2.5 w-2.5 rounded-full bg-red-600" />}
                <span>{i + 1}</span>
              </button>
            ))}
          </div>
          <textarea className="code-editor h-[260px] min-w-0 flex-1 resize-none bg-transparent px-2 py-2 text-slate-900 outline-none"
            value={code} spellCheck={false}
            onChange={(e) => { setCode(e.target.value); setPlaying(false); }} />
        </div>
      </div>
      <p className="mt-2 text-xs text-slate-500">
        Click a line number to set a breakpoint (auto play pauses there). Instructions: MOV, ADD, SUB, MUL, DIV, INC, DEC, LOAD, STORE, CMP,
        JMP, JZ, JNZ, JGT, JLT, HALT. Labels: <span className="font-mono">loop:</span>
      </p>
    </div>
  );

  const examplesPanel = (
    <div className="card p-3">
      <h2 className="mb-2 text-sm font-bold uppercase tracking-widest text-blue-900">Examples</h2>
      <div className="grid gap-2">
        {EXAMPLES.map((ex) => (
          <button key={ex.id} onClick={() => loadExample(ex)}
            className="rounded-xl border border-slate-200 bg-white px-3 py-2 text-left transition hover:border-green-600 hover:bg-green-50">
            <div className="font-bold text-slate-900">{ex.name}</div>
            <div className="text-xs text-slate-500">{ex.description}</div>
          </button>
        ))}
      </div>
    </div>
  );

  const journeyPanel = (
    <div className="card border-blue-200 p-3">
      <h2 className="mb-1 text-sm font-bold uppercase tracking-widest text-blue-900">Value Journey</h2>
      <p className="mb-2 text-xs text-slate-500">
        Load a value into RAM and watch it travel RAM to Cache to Register to ALU, then back to RAM, step by step.
      </p>
      <div className="mb-3 flex flex-wrap items-center gap-1 text-[12px] font-bold">
        {[`RAM[${journeyAddr}]`, 'L1 Cache', 'Register R1', 'ALU', `RAM[${(Number(journeyAddr) + 1) % 16}]`].map((stop, i, arr) => (
          <span key={stop} className="flex items-center gap-1">
            <span className={`rounded-full border px-2 py-1 ${activeStop === stop || (stop === 'L1 Cache' && activeStop === 'Cache') ? 'border-orange-600 bg-orange-600 text-white' : 'border-slate-300 bg-white text-slate-600'}`}>{stop}</span>
            {i < arr.length - 1 && <span className="text-blue-800">➜</span>}
          </span>
        ))}
      </div>
      <div className="flex flex-wrap items-end gap-2 text-sm">
        <label className="flex flex-col gap-1">
          <span className="text-slate-600">Value</span>
          <input type="number" value={journeyValue} min="0" max="65535"
            onChange={(e) => setJourneyValue(e.target.value)}
            className="w-24 rounded-lg border border-slate-300 px-2 py-1.5 font-mono" />
        </label>
        <label className="flex flex-col gap-1">
          <span className="text-slate-600">RAM Address</span>
          <input type="number" value={journeyAddr} min="0" max="15"
            onChange={(e) => setJourneyAddr(e.target.value)}
            className="w-24 rounded-lg border border-slate-300 px-2 py-1.5 font-mono" />
        </label>
        <button onClick={startJourney}
          className="rounded-xl bg-orange-600 px-4 py-2 font-bold text-white shadow transition hover:bg-orange-700">
          Load in RAM &amp; Fetch
        </button>
      </div>
    </div>
  );


  const flagCell = (name, on, meaning) => (
    <div className={`rounded-xl border p-2 text-center ${on ? 'border-green-600 bg-green-50' : 'border-slate-200 bg-white'}`}>
      <div className="font-mono text-lg font-extrabold text-slate-900">{name} = {on ? 1 : 0}</div>
      <div className="text-[11px] text-slate-500">{meaning}</div>
    </div>
  );

  const detailPanel = (
    <div className="grid gap-4 lg:grid-cols-2">
      <div className="card p-4">
        <h3 className="mb-2 text-sm font-bold uppercase tracking-widest text-blue-900">Instruction Breakdown</h3>
        {instructionInfo ? (
          <table className="w-full text-left text-[15px]">
            <tbody>
              <tr className="border-t border-slate-200"><td className="py-1.5 pr-3 font-semibold text-slate-600">Instruction</td><td className="py-1.5 font-mono font-bold text-slate-900">{instructionInfo.text}</td></tr>
              <tr className="border-t border-slate-200"><td className="py-1.5 pr-3 font-semibold text-slate-600">Opcode</td><td className="py-1.5 font-mono text-slate-900">{instructionInfo.opcode} <span className="text-slate-500">({instructionInfo.type})</span></td></tr>
              <tr className="border-t border-slate-200"><td className="py-1.5 pr-3 font-semibold text-slate-600">Destination</td><td className="py-1.5 font-mono text-slate-900">{instructionInfo.destination || '-'}</td></tr>
              <tr className="border-t border-slate-200"><td className="py-1.5 pr-3 font-semibold text-slate-600">Source operands</td><td className="py-1.5 font-mono text-slate-900">{instructionInfo.sources.length ? instructionInfo.sources.join(', ') : '-'}</td></tr>
            </tbody>
          </table>
        ) : <p className="text-[15px] text-slate-600">Execute a step to see the opcode, destination, and source operands of the instruction.</p>}
        <h4 className="mb-1 mt-4 text-xs font-bold uppercase tracking-widest text-slate-600">Control signals issued</h4>
        {controlSignals.length ? (
          <ol className="list-decimal space-y-0.5 pl-5 font-mono text-[13px] text-slate-800">
            {controlSignals.map((signal) => <li key={signal}>{signal}</li>)}
          </ol>
        ) : <p className="text-sm text-slate-500">No signals yet. The Control Unit issues these signals for every instruction.</p>}
      </div>
      <div className="card p-4">
        <h3 className="mb-2 text-sm font-bold uppercase tracking-widest text-blue-900">Flags and Special Registers</h3>
        <div className="grid grid-cols-4 gap-2">
          {flagCell('Z', state?.zero_flag, 'Zero: last result was 0')}
          {flagCell('N', state?.negative_flag, 'Negative: sign bit set')}
          {flagCell('C', state?.carry_flag, 'Carry / borrow out')}
          {flagCell('V', state?.overflow_flag, 'Overflow: signed range exceeded')}
        </div>
        <table className="mt-3 w-full text-left text-[15px]">
          <tbody>
            <tr className="border-t border-slate-200"><td className="py-1.5 pr-3 font-mono font-bold text-blue-800">PC</td><td className="py-1.5 font-mono text-slate-900">{state?.pc ?? 0}</td><td className="py-1.5 text-slate-600">Program Counter - next instruction</td></tr>
            <tr className="border-t border-slate-200"><td className="py-1.5 pr-3 font-mono font-bold text-blue-800">IR</td><td className="py-1.5 font-mono text-slate-900">{state?.ir || '-'}</td><td className="py-1.5 text-slate-600">Instruction Register - current instruction</td></tr>
            <tr className="border-t border-slate-200"><td className="py-1.5 pr-3 font-mono font-bold text-blue-800">MAR</td><td className="py-1.5 font-mono text-slate-900">{state?.mar ?? '-'}</td><td className="py-1.5 text-slate-600">Memory Address Register - last RAM address</td></tr>
            <tr className="border-t border-slate-200"><td className="py-1.5 pr-3 font-mono font-bold text-blue-800">MDR</td><td className="py-1.5 font-mono text-slate-900">{state?.mdr ?? '-'}</td><td className="py-1.5 text-slate-600">Memory Data Register - last value transferred</td></tr>
          </tbody>
        </table>
        <p className="mt-3 text-sm leading-relaxed text-slate-600">
          Bus specification: the <b>data bus is 16 bits</b> wide, matching the register width.
          The <b>address bus is 4 bits</b> wide, selecting one of 16 RAM locations.
          Cache line = address mod 4; tag = address divided by 4.
          ALU operations: ADD, SUB, MUL, DIV, INC, DEC, CMP.
        </p>
      </div>
    </div>
  );

  // Motherboard map: CPU chip + Cache + RAM with labeled buses between them.
  const motherboard = (
    <section className="board-scene" onMouseMove={handleBoardTilt} onMouseLeave={resetBoardTilt}>
    <div ref={boardRef} className="board relative p-4" style={boardPlaneStyle}>
      <span className="board-screw left-2 top-2" aria-hidden="true" />
      <span className="board-screw right-2 top-2" aria-hidden="true" />
      <span className="board-screw bottom-2 left-2" aria-hidden="true" />
      <span className="board-screw bottom-2 right-2" aria-hidden="true" />
      <span className="silk-label bottom-2 left-8">VCPU-16 · REV 3.0</span>
      <span className="silk-label bottom-2 right-8">DATA 16-BIT · ADDR 4-BIT</span>
      <svg className="pointer-events-none absolute inset-0 h-full w-full" aria-hidden="true">
        <defs>
          <marker id="busArrowBlue" markerWidth="8" markerHeight="8" refX="7" refY="3" orient="auto">
            <path d="M0,0 L8,3 L0,6 Z" fill="#1565c0" />
          </marker>
          <marker id="busArrowOrange" markerWidth="8" markerHeight="8" refX="7" refY="3" orient="auto">
            <path d="M0,0 L8,3 L0,6 Z" fill="#e65100" />
          </marker>
        </defs>
        <line x1="38%" y1="30%" x2="72%" y2="30%" className="bus-trace" />
        <line x1="72%" y1="38%" x2="38%" y2="38%" className="bus-trace" />
        <line x1="72%" y1="48%" x2="72%" y2="72%" className="bus-trace" />
        <line x1="66%" y1="72%" x2="66%" y2="48%" className="bus-trace" />
        <line x1="38%" y1="30%" x2="72%" y2="30%" className="bus-line bus-data" markerEnd="url(#busArrowBlue)" />
        <line x1="72%" y1="38%" x2="38%" y2="38%" className="bus-line bus-addr" markerEnd="url(#busArrowOrange)" />
        <line x1="72%" y1="48%" x2="72%" y2="72%" className="bus-line bus-data" markerEnd="url(#busArrowBlue)" />
        <line x1="66%" y1="72%" x2="66%" y2="48%" className="bus-line bus-addr" markerEnd="url(#busArrowOrange)" />
        <line x1="38%" y1="30%" x2="72%" y2="30%" className="bus-glow bus-glow-data" />
        <line x1="72%" y1="38%" x2="38%" y2="38%" className="bus-glow bus-glow-addr" />
        <line x1="72%" y1="48%" x2="72%" y2="72%" className="bus-glow bus-glow-data" />
        <line x1="66%" y1="72%" x2="66%" y2="48%" className="bus-glow bus-glow-addr" />
        <circle cx="38%" cy="30%" r="4" className="solder-pad" />
        <circle cx="72%" cy="30%" r="4" className="solder-pad" />
        <circle cx="72%" cy="38%" r="4" className="solder-pad" />
        <circle cx="38%" cy="38%" r="4" className="solder-pad" />
        <circle cx="72%" cy="72%" r="4" className="solder-pad" />
        <circle cx="66%" cy="72%" r="4" className="solder-pad" />
      </svg>
      <div className="relative z-20 mb-3 flex flex-wrap gap-2">
        <span className="rounded-full bg-blue-700 px-3 py-1 text-[11px] font-bold text-white shadow">
          DATA BUS - carries values (16-bit)
        </span>
        <span className="rounded-full bg-orange-600 px-3 py-1 text-[11px] font-bold text-white shadow">
          ADDRESS BUS - carries addresses (4-bit)
        </span>
        <span className="flex items-center gap-2 rounded-full bg-white px-3 py-1 text-[11px] font-bold text-slate-600 shadow">
          <span className={`status-led ${state?.halted ? 'led-red' : 'led-green'}`} aria-hidden="true" />
          Motherboard Map: CPU to Cache to RAM
        </span>
        {activeStop && (
          <span className="rounded-full bg-slate-900 px-3 py-1 text-[11px] font-bold text-white shadow">
            Data stop: {activeStop}
          </span>
        )}
      </div>

      <AnimatePresence>
        {packets.map((pkt) => (
          <motion.div key={pkt.id}
            initial={{ x: pkt.route.x[0], y: pkt.route.y[0], opacity: 0, scale: 0.7 }}
            animate={{ x: pkt.route.x, y: pkt.route.y, opacity: 1, scale: 1 }}
            exit={{ opacity: 0, scale: 1.25 }}
            transition={{ duration: 1.35 / speed, times: [0, 0.3, 0.48, 0.82, 1], ease: 'easeInOut' }}
            className="data-packet pointer-events-none absolute left-0 top-0 z-30 -ml-10 -mt-4 whitespace-nowrap rounded-full bg-orange-600 px-3 py-1 font-mono text-[13px] font-extrabold text-white">
            {pkt.text}
          </motion.div>
        ))}
      </AnimatePresence>

      <div className="relative z-10 grid gap-4 lg:grid-cols-[1.35fr_1fr]">
        <div className="chip flex gap-2 p-3">
          <div className="chip-pins" aria-hidden="true" />
          <div className="flex-1">
            <div className="cpu-ihs mb-3 flex items-center justify-between gap-3 px-3 py-2">
              <span className="relative z-10 flex items-center gap-2">
                <span className={`status-led ${state?.halted ? 'led-red' : 'led-green'}`} aria-hidden="true" />
                <span>
                  <span className="block text-lg font-extrabold leading-none tracking-widest text-slate-900">
                    CPU <span className="text-blue-800">CHIP</span>
                  </span>
                  <span className="cpu-etch mt-1 block whitespace-nowrap text-[7px] font-bold">VISUAL CPU · 16-BIT · L1</span>
                </span>
              </span>
              <span className="relative z-10 text-right font-mono text-sm text-slate-600">
                {state?.current_instruction || '—'}
                <span className="cpu-etch block whitespace-nowrap text-[7px] font-bold">SOCKET VCPU-16</span>
              </span>
            </div>
            <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
              {regs.map((value, i) => registerCard(value, i))}
            </div>
            <div className="mt-3 grid gap-2 sm:grid-cols-3">{aluCard}{cuCard}{pcCard}</div>
          </div>
          <div className="chip-pins" aria-hidden="true" />
        </div>
        <div className="flex flex-col gap-4">{cachePanel}{ramPanel}</div>
      </div>
    </div>
    </section>
  );

  const infoCard = (title, children) => (
    <div className="card p-4">
      <h3 className="mb-2 font-bold text-slate-900">{title}</h3>
      <div className="space-y-2 text-[15px] leading-relaxed text-slate-700">{children}</div>
    </div>
  );

  const views = {
    dashboard: (
      <div className="grid gap-4 xl:grid-cols-[340px_1fr]">
        <section className="flex flex-col gap-4">{editor}{controls}{journeyPanel}{examplesPanel}</section>
        <section className="flex flex-col gap-4">{motherboard}{detailPanel}</section>
      </div>
    ),
    cpu: (
      <div className="grid gap-4 xl:grid-cols-[340px_1fr]">
        <section className="flex flex-col gap-4">{editor}{controls}</section>
        <section className="flex flex-col gap-4">
          {motherboard}
          {detailPanel}
          <div className="grid gap-4 md:grid-cols-3">
            {infoCard('ALU - the calculation unit', <p>The Arithmetic Logic Unit performs ADD, SUB, MUL, DIV, INC, DEC, and CMP. Two operand values arrive from the registers, the ALU computes the result, updates the Z/N/C flags, and writes the result back to a register.</p>)}
            {infoCard('Control Unit - the coordinator', <p>The Control Unit decodes each instruction and issues control signals: when to read memory, when to run the ALU, and when to write a register. The live control signals for the last instruction are shown below the dashboard.</p>)}
            {infoCard('PC, IR, MAR and MDR', <p>The Program Counter (PC) points to the next instruction and the Instruction Register (IR) holds the instruction being executed. For memory access, the Memory Address Register (MAR) holds the address and the Memory Data Register (MDR) holds the value transferred.</p>)}
          </div>
        </section>
      </div>
    ),
    registers: (
      <div className="grid gap-4 xl:grid-cols-[340px_1fr]">
        <section className="flex flex-col gap-4">{editor}{controls}</section>
        <section className="flex flex-col gap-4">
          <div className="board-scene" onMouseMove={handleBoardTilt} onMouseLeave={resetBoardTilt}>
          <div ref={boardRef} className="board relative p-4" style={boardPlaneStyle}>
            <span className="board-screw left-2 top-2" aria-hidden="true" />
            <span className="board-screw right-2 top-2" aria-hidden="true" />
            <span className="board-screw bottom-2 left-2" aria-hidden="true" />
            <span className="board-screw bottom-2 right-2" aria-hidden="true" />
            <span className="silk-label bottom-2 left-8">REGISTER FILE · R0-R7</span>
            <span className="silk-label bottom-2 right-8">16-BIT · DEC / BIN / HEX</span>
            <AnimatePresence>
              {packets.map((pkt) => (
                <motion.div key={pkt.id}
                  initial={{ x: pkt.route.x[0], y: pkt.route.y[0], opacity: 0 }}
                  animate={{ x: pkt.route.x, y: pkt.route.y, opacity: 1 }}
                  exit={{ opacity: 0 }}
                  transition={{ duration: 1.35 / speed, times: [0, 0.3, 0.48, 0.82, 1], ease: 'easeInOut' }}
                  className="data-packet pointer-events-none absolute left-0 top-0 z-30 -ml-10 -mt-4 whitespace-nowrap rounded-full bg-orange-600 px-3 py-1 font-mono text-[13px] font-extrabold text-white">
                  {pkt.text}
                </motion.div>
              ))}
            </AnimatePresence>
            <div className="relative">
              <h2 className="mb-3 text-lg font-extrabold text-slate-900">Register File - the fastest storage in the CPU</h2>
              <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
                {regs.map((value, i) => registerCard(value, i, true))}
              </div>
              <div className="mt-3 grid gap-3 sm:grid-cols-3">{aluCard}{cuCard}{pcCard}</div>
              <p className="mt-3 text-sm text-slate-600">
                <span className="font-bold text-blue-700">Blue highlight = READ</span> (the value is being read) -{' '}
                <span className="font-bold text-green-700">Green highlight = WRITE</span> (a new value is being written).
                Every register is shown in decimal, binary, and hexadecimal.
              </p>
            </div>
          </div>
          </div>
          <div className="card p-4">
            <h3 className="mb-2 font-bold text-slate-900">Register types and their purpose</h3>
            <table className="w-full text-left text-[15px]">
              <tbody>
                {REGISTER_INFO.map(([name, type, desc]) => (
                  <tr key={name} className="border-t border-slate-200">
                    <td className="py-2 pr-3 font-mono font-bold text-blue-800">{name}</td>
                    <td className="py-2 pr-3 font-semibold text-slate-800">{type}</td>
                    <td className="py-2 text-slate-600">{desc}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      </div>
    ),
    cache: (
      <div className="grid gap-4 xl:grid-cols-[340px_1fr]">
        <section className="flex flex-col gap-4">{editor}{controls}{journeyPanel}</section>
        <section className="flex flex-col gap-4">
          {motherboard}
          {detailPanel}
          <div className="grid gap-4 md:grid-cols-3">
            {infoCard('Why does cache exist?', <p>RAM is slower than the CPU. The L1 cache is a small, fast memory close to the CPU that keeps recently used values, so the CPU does not need to access RAM again for the same address.</p>)}
            {infoCard('Hit and miss', <p>If the value is found in cache, it is a <b className="text-green-700">CACHE HIT</b> and the data moves straight to the register. If not, it is a <b className="text-red-600">CACHE MISS</b>: the value is fetched from RAM into the cache first, which costs extra clock cycles.</p>)}
            {infoCard('Tag, valid bit, direct mapping', <p>The valid bit shows whether a line holds data, and the tag identifies which address is stored. The line is chosen by address mod 4, which is called direct mapping. Each line below lists the RAM addresses that map to it.</p>)}
          </div>
        </section>
      </div>
    ),
    ram: (
      <div className="grid gap-4 xl:grid-cols-[340px_1fr]">
        <section className="flex flex-col gap-4">{editor}{controls}{journeyPanel}</section>
        <section className="flex flex-col gap-4">
          {motherboard}
          {detailPanel}
          <div className="grid gap-4 md:grid-cols-3">
            {infoCard('What does random access mean?', <p>Any RAM block from [0] to [15] can be read directly by giving its address. The CPU does not need to pass through earlier blocks first, which is why it is called Random Access Memory.</p>)}
            {infoCard('Address bus vs data bus', <p>The CPU first sends the required block number on the <b>Address Bus</b> (4 bits select one of 16 locations). The value itself then travels on the <b>Data Bus</b> (16 bits, matching the register width) to the cache or register. Each packet is labelled with its value and destination.</p>)}
            {infoCard('LOAD and STORE', <p><span className="font-mono">LOAD R1, [3]</span> copies the value at RAM[3] into R1 through the cache. <span className="font-mono">STORE R3, [4]</span> writes the value in R3 to RAM[4]. Try both with the Value Journey panel.</p>)}
          </div>
        </section>
      </div>
    ),
  };

  return (
    <div className="flex min-h-screen bg-[#f4f6f8]">
      {/* ============ Side navigation ============ */}
      <aside className="sticky top-0 flex h-screen w-[210px] shrink-0 flex-col border-r border-slate-200 bg-white px-3 py-4 max-md:w-[76px]">
        <div className="mb-1 flex items-center gap-2 px-1">
          <img src={`${import.meta.env.BASE_URL}logo.jpg`} alt="Visual CPU logo" className="h-10 w-10 shrink-0 rounded-xl object-cover shadow" />
          <div className="max-md:hidden">
            <div className="font-extrabold leading-tight text-slate-900">Visual CPU</div>
            <div className="text-[11px] leading-tight text-slate-500">See Inside The Processor</div>
          </div>
        </div>
        <nav className="mt-4 flex flex-col gap-1.5">
          {NAV.map((item) => (
            <button key={item.id} onClick={() => setView(item.id)}
              className={`flex items-center gap-3 rounded-xl px-3 py-2.5 text-left transition ${
                view === item.id
                  ? 'bg-blue-800 text-white shadow'
                  : 'text-slate-700 hover:bg-slate-100'}`}>
              {NAV_ICONS[item.id]}
              <span className="max-md:hidden">
                <span className="block font-bold leading-tight">{item.label}</span>
                <span className={`block text-[11px] leading-tight ${view === item.id ? 'text-blue-200' : 'text-slate-500'}`}>{item.hint}</span>
              </span>
            </button>
          ))}
        </nav>
      </aside>

      {/* ============ Main ============ */}
      <div className="min-w-0 flex-1">
        <header className="flex items-center gap-3.5 border-b border-slate-200 bg-white px-5 py-3">
          <img src={`${import.meta.env.BASE_URL}logo.jpg`} alt="Visual CPU logo" className="h-12 w-12 shrink-0 rounded-xl object-cover shadow" />
          <div>
            <h1 className="text-2xl font-extrabold text-slate-900">
              Visual CPU <span className="text-blue-800">- See Inside The Processor</span>
            </h1>
            <p className="text-sm text-slate-500">
              Watch data move live between the registers, ALU, L1 cache, and RAM
            </p>
          </div>
        </header>

        {/* Pipeline */}
        <section className="px-5 pt-4">
          <div className="card flex flex-wrap items-stretch gap-2 p-3">
            <div className="flex items-center pr-2 text-sm font-bold uppercase tracking-widest text-slate-600">Pipeline</div>
            {['FETCH', 'DECODE', 'EXECUTE', 'WRITEBACK'].map((stage, i) => {
              const entry = pipeline.find((p) => p.stage === stage);
              const active = stage === 'EXECUTE' && entry && entry.instruction !== '—';
              const isStall = entry?.stall;
              return (
                <div key={stage} className="flex flex-1 items-center gap-2">
                  <motion.div layout
                    className={`min-w-[130px] flex-1 rounded-xl border px-3 py-2 text-center ${
                      isStall ? 'border-red-400 bg-red-50' : active ? 'hl-write bg-green-50' : 'border-slate-200 bg-slate-50'}`}>
                    <div className={`text-xs font-bold tracking-widest ${isStall ? 'text-red-600' : active ? 'text-green-700' : 'text-blue-800'}`}>{stage}{isStall ? ' - STALL' : ''}</div>
                    <div className="truncate font-mono text-sm text-slate-900">{entry?.instruction || '—'}</div>
                  </motion.div>
                  {i < 3 && <div className="text-xl text-blue-800">➜</div>}
                </div>
              );
            })}
          </div>
        </section>

        <main className="px-5 py-4">
          {/* Immediate mount (no exit wait) keeps side-view switching responsive
              even with the layered 3D motherboard shadows. */}
          <motion.div key={view}
            initial={{ opacity: 0, y: 8 }} animate={{ opacity: 1, y: 0 }}
            transition={{ duration: 0.2 }}>
            {views[view]}
          </motion.div>

          {hazard && (
            <div className={`mt-4 rounded-xl border p-3 ${hazard.stall_cycles ? 'border-red-300 bg-red-50' : 'border-amber-300 bg-amber-50'}`}>
              <span className={`mr-2 rounded-full px-2 py-0.5 text-[11px] font-extrabold text-white ${hazard.stall_cycles ? 'bg-red-600' : 'bg-amber-600'}`}>
                {hazard.stall_cycles ? `STALL +${hazard.stall_cycles} cycle` : 'FORWARDED'}
              </span>
              <b className="text-slate-900">{hazard.type} ({hazard.register}):</b>{' '}
              <span className="text-slate-700">{hazard.note}</span>
            </div>
          )}

          {/* Micro-operation trace log */}
          <div className="card mt-4 p-4">
            <h3 className="mb-2 text-sm font-bold uppercase tracking-widest text-blue-900">Micro-Operation Trace</h3>
            {trace.length === 0
              ? <p className="text-sm text-slate-500">Execute a step to see cycle-by-cycle micro-operations (MAR, IR, ALU, writeback).</p>
              : (
                <div className="max-h-56 overflow-y-auto font-mono text-[13px] leading-relaxed">
                  {trace.map((entry) => (
                    <div key={entry.step} className="border-t border-slate-100 py-1.5 first:border-0">
                      <span className="font-bold text-blue-800">#{entry.step} {entry.instruction}</span>
                      {entry.ops.map((op) => (
                        <div key={op} className={`pl-4 ${op.startsWith('STALL') ? 'font-bold text-red-600' : 'text-slate-700'}`}>{op}</div>
                      ))}
                    </div>
                  ))}
                </div>
              )}
          </div>

          {/* Explanation */}
          <div className="card mt-4 border-green-200 bg-green-50/60 p-4">
            <div className="text-xs font-bold uppercase tracking-widest text-green-700">
              What is happening right now?
            </div>
            <AnimatePresence mode="wait">
              <motion.p key={explanation}
                initial={{ opacity: 0, y: 6 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, y: -6 }}
                className="mt-1 text-lg text-slate-900">
                {explanation}
              </motion.p>
            </AnimatePresence>
            {error && <p className="mt-1 font-mono text-sm text-red-600">{error}</p>}
          </div>
        </main>

        <footer className="sticky bottom-0 border-t border-slate-200 bg-white/95 px-5 py-2 backdrop-blur">
          <div className="flex flex-wrap gap-x-8 gap-y-1 font-mono text-sm text-slate-700">
            <span>Clock Cycles: <b className="text-blue-800">{state?.cycles ?? 0}</b></span>
            <span>Instructions: <b className="text-blue-800">{state?.instructions_executed ?? 0}</b></span>
            <span>CPI: <b className="text-green-700">{stats.cpi}</b></span>
            <span>Cache Hits: <b className="text-green-700">{state?.cache_hits ?? 0}</b></span>
            <span>Cache Misses: <b className="text-red-600">{state?.cache_misses ?? 0}</b></span>
            <span>Stalls: <b className="text-red-600">{state?.stalls ?? 0}</b></span>
            <span>Retired: <b className="text-blue-800">{stats.instructions_retired ?? state?.instructions_executed ?? 0}</b></span>
            <span className="ml-auto text-slate-500">Developed by Ammar Hassan - Frontend + Backend</span>
          </div>
        </footer>
      </div>
    </div>
  );
}
