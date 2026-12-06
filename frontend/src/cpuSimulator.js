// ---------------------------------------------------------------------------
// Client-side CPU simulation fallback.
//
// This is a faithful JavaScript port of backend/main.py (FastAPI). It is
// used ONLY when the backend is unreachable - for example when the built
// frontend is hosted as a static site on GitHub Pages, where there is no
// Python server behind /api/reset and /api/execute-step.
//
// The local flow (START_VISUAL_CPU.bat) still talks to the real FastAPI
// backend; App.jsx tries the API first and falls back to these functions
// on a network error / 404 / non-JSON response. Both implementations
// return exactly the same response shape:
//   reset  -> { state, stats }
//   step   -> { state, stats, explanation, animations, highlights, error,
//               instruction_info, control_signals, micro_ops, hazard,
//               latency, cycles_used, pipeline, executed_line, next_line }
//
// Simulated machine (identical to the backend):
// - 8 registers R0..R7, 16-bit wrap-around values
// - PC + Zero/Negative/Carry/Overflow flags
// - ALU: ADD, SUB, MUL, DIV (+ INC/DEC/CMP)
// - L1 cache: 4 lines, direct-mapped (line = address % 4, tag = address / 4),
//   write-through + write-allocate, dirty bit
// - RAM: 16 words, addresses 0..15
// - Pipeline view FETCH -> DECODE -> EXECUTE -> WRITEBACK, with load-use
//   RAW hazard stall bubble and ALU RAW forwarding note
// ---------------------------------------------------------------------------

const NUM_REGISTERS = 8;
const MEMORY_SIZE = 16;
const CACHE_LINES = 4;
const WORD_MASK = 0xffff; // 16-bit words

const mask16 = (v) => ((v % 0x10000) + 0x10000) % 0x10000;
const signed16 = (v) => (v & 0x8000 ? v - 0x10000 : v);
const isRegister = (token) => /^R[0-7]$/.test(token);

// Python's round() is round-half-to-even; match it so stats (CPI, hit
// rate, AMAT) agree with the backend to the last displayed digit.
function pyRound(value, digits) {
  const factor = 10 ** digits;
  const scaled = value * factor;
  const floor = Math.floor(scaled);
  const diff = scaled - floor;
  let rounded;
  if (diff > 0.5) rounded = floor + 1;
  else if (diff < 0.5) rounded = floor;
  else rounded = floor % 2 === 0 ? floor : floor + 1;
  return rounded / factor;
}

// Python int(token, 0): decimal, 0x hex, 0o octal, 0b binary, optional sign.
function parsePyInt(token) {
  const cleaned = String(token).replace(/_/g, '');
  const m = /^([+-]?)(0[xX][0-9a-fA-F]+|0[oO][0-7]+|0[bB][01]+|[0-9]+)$/.exec(cleaned);
  if (!m) {
    throw new Error(`invalid literal for int() with base 0: '${token}'`);
  }
  const magnitude = parseInt(m[2], 0);
  return m[1] === '-' ? -magnitude : magnitude;
}

// Python list indexing raises IndexError for a missing operand; mirror the
// message so error text matches the backend exactly.
function need(ops, index) {
  if (index >= ops.length) throw new Error('list index out of range');
  return ops[index];
}

export function initialState(memory = null) {
  const ram = [25, 10, 40, 5, 15, 30, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0];
  if (memory) {
    memory.slice(0, MEMORY_SIZE).forEach((value, i) => {
      ram[i] = mask16(Math.trunc(value));
    });
  }
  return {
    registers: Array(NUM_REGISTERS).fill(0),
    pc: 0,
    zero_flag: false,
    negative_flag: false,
    carry_flag: false,
    overflow_flag: false,
    stalls: 0,
    last_write: null, // {register, opcode, text} for hazard detection
    ir: null,
    mar: null,
    mdr: null,
    cmp_result: 0, // -1 less, 0 equal, 1 greater (from last CMP)
    memory: ram,
    cache: Array.from({ length: CACHE_LINES }, () => ({
      valid: false, tag: null, data: 0, address: null, dirty: false,
    })),
    cycles: 0,
    instructions_executed: 0,
    cache_hits: 0,
    cache_misses: 0,
    cache_accesses: 0,
    halted: false,
    pipeline: [],
    current_instruction: null,
  };
}

function parseProgram(program) {
  const instructions = [];
  const labels = {};
  program.forEach((raw, lineNo) => {
    let text = raw.split(';')[0].split('#')[0].trim();
    if (!text) return;
    // One or more labels may prefix an instruction:  "loop: ADD ..."
    for (;;) {
      const m = /^([A-Za-z_][A-Za-z0-9_]*)\s*:\s*(.*)$/.exec(text);
      if (!m) break;
      labels[m[1].toUpperCase()] = instructions.length;
      text = m[2].trim();
      if (!text) break;
    }
    if (!text) return;
    const parts = text.replace(/,/g, ' ').split(/\s+/).filter(Boolean);
    instructions.push({
      opcode: parts[0].toUpperCase(),
      operands: parts.slice(1).map((p) => p.toUpperCase()),
      text: raw.trim(),
      line: lineNo,
    });
  });
  return { instructions, labels };
}

function regIndex(token) {
  const m = /^R([0-7])$/.exec(token);
  if (!m) throw new Error(`'${token}' is not a register (use R0-R7)`);
  return Number(m[1]);
}

function operandValue(token, registers) {
  if (isRegister(token)) return registers[regIndex(token)];
  return mask16(parsePyInt(token));
}

function addressValue(token, registers) {
  const inner = token.replace(/^[\[\]]+/, '').replace(/[\[\]]+$/, '');
  const addr = isRegister(inner) ? registers[regIndex(inner)] : parsePyInt(inner);
  if (!(addr >= 0 && addr < MEMORY_SIZE)) {
    throw new Error(`Memory address ${addr} out of range (0-${MEMORY_SIZE - 1})`);
  }
  return addr;
}

function setFlags(state, rawResult, carry = false, overflow = false) {
  const value = mask16(rawResult);
  state.zero_flag = value === 0;
  state.negative_flag = Boolean(value & 0x8000); // sign bit
  state.carry_flag = Boolean(carry);
  state.overflow_flag = Boolean(overflow);
  return value;
}

function sourceRegisters(opcode, ops) {
  let toks;
  if (['ADD', 'SUB', 'MUL', 'DIV'].includes(opcode)) toks = ops.slice(1, 3);
  else if (opcode === 'MOV') toks = ops.slice(1, 2);
  else if (opcode === 'CMP') toks = ops.slice(0, 2);
  else if (opcode === 'INC' || opcode === 'DEC') toks = ops.slice(0, 1);
  else if (opcode === 'LOAD') toks = ops.length > 1 ? [ops[1].replace(/^[\[\]]+/, '').replace(/[\[\]]+$/, '')] : [];
  else if (opcode === 'STORE') {
    toks = [ops[0], ...(ops.length > 1 ? [ops[1].replace(/^[\[\]]+/, '').replace(/[\[\]]+$/, '')] : [])];
  } else toks = [];
  return toks.filter((t) => t !== undefined && isRegister(t)).map(regIndex);
}

function instructionInfo(instr) {
  const { opcode, operands: ops } = instr;
  const kinds = {
    MOV: 'Data transfer', LOAD: 'Data transfer', STORE: 'Data transfer',
    ADD: 'Arithmetic', SUB: 'Arithmetic', MUL: 'Arithmetic',
    DIV: 'Arithmetic', INC: 'Arithmetic', DEC: 'Arithmetic',
    CMP: 'Comparison', JMP: 'Control flow', JZ: 'Control flow',
    JNZ: 'Control flow', JGT: 'Control flow', JLT: 'Control flow',
    HALT: 'Control flow',
  };
  return {
    text: instr.text,
    opcode,
    operands: ops,
    type: kinds[opcode] || 'Unknown',
    destination: ops.length && !['CMP', 'JMP', 'JZ', 'JNZ', 'JGT', 'JLT'].includes(opcode) ? ops[0] : null,
    sources: ops.length > 1 ? ops.slice(1) : [],
  };
}

// Direct-mapped, write-through, write-allocate L1 cache.
// Returns { hit, value, lineIndex }.
function cacheAccess(state, address, writeValue) {
  const lineIndex = address % CACHE_LINES;
  const tag = Math.floor(address / CACHE_LINES);
  const line = state.cache[lineIndex];
  const hit = Boolean(line.valid && line.tag === tag);
  const wasDirty = Boolean(line.dirty);

  state.cache_accesses += 1;
  if (hit) state.cache_hits += 1;
  else state.cache_misses += 1;

  let value;
  if (writeValue !== null) { // STORE
    state.memory[address] = mask16(writeValue);
    value = mask16(writeValue);
  } else if (hit) { // LOAD hit
    value = line.data;
  } else { // LOAD miss -> fetch from RAM
    value = state.memory[address];
  }

  // Fill / update the cache line either way. Dirty = modified by a STORE
  // since the line was filled (write-through also updates RAM immediately).
  Object.assign(line, {
    valid: true,
    tag,
    data: value,
    address,
    dirty: writeValue !== null || (hit && wasDirty),
  });
  return { hit, value, lineIndex };
}

function makePipeline(instructions, currentIndex, nextPc, previousText) {
  const textAt = (index) => (index >= 0 && index < instructions.length ? instructions[index].text : '—');
  return [
    { stage: 'FETCH', instruction: textAt(nextPc + 1) },
    { stage: 'DECODE', instruction: textAt(nextPc) },
    { stage: 'EXECUTE', instruction: textAt(currentIndex) },
    { stage: 'WRITEBACK', instruction: previousText || '—' },
  ];
}

function executeOne(state, program) {
  const { instructions, labels } = parseProgram(program);
  const result = {
    explanation: '',
    animations: [],
    highlights: {
      read_registers: [],
      write_register: null,
      cache_line: null,
      memory_address: null,
      cache_result: null, // "HIT" | "MISS" | null
      alu: null, // {a, b, op, result}
    },
    error: null,
    instruction_info: null,
    control_signals: [],
    micro_ops: [],
    hazard: null, // {type, register, stall_cycles, note}
    latency: null, // {result, access_cycles, penalty_cycles}
  };

  if (state.halted) {
    result.explanation = 'The program has halted. Press Reset to run it again.';
    return result;
  }
  if (state.pc >= instructions.length) {
    state.halted = true;
    result.explanation = 'The program has finished. All instructions have been executed.';
    return result;
  }

  const instr = instructions[state.pc];
  const opcode = instr.opcode;
  const ops = instr.operands;
  const regs = state.registers;
  state.current_instruction = instr.text;
  state.ir = instr.text;
  result.instruction_info = instructionInfo(instr);
  let nextPc = state.pc + 1;
  // A cache miss costs extra cycles (RAM is slow); everything else 1 cycle
  // in this teaching model (pipeline stages overlap).
  let cyclesUsed = 1;
  const hl = result.highlights;
  const anim = result.animations;

  // Pipeline hazard detection (RAW dependency on previous instruction).
  // Load-use: data arrives late from cache/RAM -> 1 stall bubble.
  // ALU-use: resolved by forwarding (EX/MEM -> EX), no stall needed.
  const prevWrite = state.last_write;
  let hazardStall = 0;
  if (prevWrite && sourceRegisters(opcode, ops).includes(prevWrite.register)) {
    const regName = `R${prevWrite.register}`;
    if (prevWrite.opcode === 'LOAD') {
      hazardStall = 1;
      result.hazard = {
        type: 'Load-use RAW hazard', register: regName, stall_cycles: 1,
        note: `${instr.text} needs ${regName} from the previous LOAD before it is ready, so the pipeline inserts 1 stall bubble (forwarding cannot help - the data is still coming from memory).`,
      };
    } else {
      result.hazard = {
        type: 'RAW hazard (forwarded)', register: regName, stall_cycles: 0,
        note: `${instr.text} reads ${regName} written by '${prevWrite.text}'. Data forwarding (EX/MEM to EX) supplies the value directly, so no stall is needed.`,
      };
    }
  }

  try {
    if (opcode === 'MOV') {
      const dest = regIndex(need(ops, 0));
      const value = operandValue(need(ops, 1), regs);
      if (isRegister(ops[1])) {
        hl.read_registers = [regIndex(ops[1])];
        anim.push({ from: ops[1], to: ops[0], value, label: `${ops[1]} → ${ops[0]}` });
        result.explanation = `The value ${value} was copied from ${ops[1]} into ${ops[0]}.`;
      } else {
        anim.push({ from: 'CU', to: ops[0], value, label: `${value} → ${ops[0]}` });
        result.explanation = `The Control Unit placed the immediate value ${value} directly into register ${ops[0]}.`;
      }
      regs[dest] = mask16(value);
      hl.write_register = dest;
      result.control_signals = [`IR <- ${instr.text}`, `${ops[0]} <- ${value}`, 'PC <- PC + 1'];
    } else if (['ADD', 'SUB', 'MUL', 'DIV'].includes(opcode)) {
      const dest = regIndex(need(ops, 0));
      const a = operandValue(need(ops, 1), regs);
      const b = operandValue(need(ops, 2), regs);
      const symbol = { ADD: '+', SUB: '-', MUL: '×', DIV: '÷' }[opcode];
      let value;
      if (opcode === 'ADD') value = a + b;
      else if (opcode === 'SUB') value = a - b;
      else if (opcode === 'MUL') value = a * b;
      else value = b !== 0 ? Math.floor(a / b) : 0;
      const carry = (opcode === 'ADD' && value > WORD_MASK)
        || (opcode === 'SUB' && a < b)
        || (opcode === 'MUL' && value > WORD_MASK);
      const sa = signed16(a);
      const sb = signed16(b);
      const overflow = (opcode === 'ADD' && !(sa + sb >= -32768 && sa + sb <= 32767))
        || (opcode === 'SUB' && !(sa - sb >= -32768 && sa - sb <= 32767));
      value = setFlags(state, value, carry, overflow);
      hl.read_registers = ops.slice(1).filter(isRegister).map(regIndex);
      hl.write_register = dest;
      hl.alu = { a, b, op: symbol, result: value };
      ops.slice(1).forEach((o) => {
        if (isRegister(o)) {
          anim.push({ from: o, to: 'ALU', value: operandValue(o, regs), label: `${o} → ALU` });
        }
      });
      anim.push({ from: 'ALU', to: ops[0], value, label: `${a} ${symbol} ${b} = ${value}` });
      regs[dest] = value;
      result.control_signals = [`ALU: ${a} ${symbol} ${b}`, `${ops[0]} <- ${value}`, 'Flags Z/N/C/V updated', 'PC <- PC + 1'];
      const extra = opcode === 'DIV' && b === 0
        ? ' Division by zero is not possible, so the result was set to 0.' : '';
      result.explanation = `The ALU calculated ${a} ${symbol} ${b} = ${value} and stored the result in ${ops[0]}.${extra}`;
    } else if (opcode === 'INC' || opcode === 'DEC') {
      const dest = regIndex(need(ops, 0));
      const delta = opcode === 'INC' ? 1 : -1;
      const oldValue = regs[dest];
      regs[dest] = setFlags(
        state,
        oldValue + delta,
        (delta > 0 && oldValue === WORD_MASK) || (delta < 0 && oldValue === 0),
        (delta > 0 && oldValue === 0x7fff) || (delta < 0 && oldValue === 0x8000),
      );
      hl.read_registers = [dest];
      hl.write_register = dest;
      hl.alu = { a: oldValue, b: 1, op: delta > 0 ? '+' : '-', result: regs[dest] };
      anim.push({ from: ops[0], to: 'ALU', value: oldValue, label: `${ops[0]} → ALU` });
      anim.push({ from: 'ALU', to: ops[0], value: regs[dest], label: `→ ${regs[dest]}` });
      result.control_signals = [`ALU: ${oldValue} ${delta > 0 ? '+' : '-'} 1`, `${ops[0]} <- ${regs[dest]}`, 'Flags Z/N/C updated', 'PC <- PC + 1'];
      result.explanation = `${ops[0]} was ${delta > 0 ? 'incremented' : 'decremented'} to ${regs[dest]}.`;
    } else if (opcode === 'LOAD') {
      const dest = regIndex(need(ops, 0));
      const address = addressValue(need(ops, 1), regs);
      const { hit, value, lineIndex } = cacheAccess(state, address, null);
      Object.assign(hl, {
        write_register: dest, cache_line: lineIndex,
        memory_address: address, cache_result: hit ? 'HIT' : 'MISS',
      });
      result.latency = {
        result: hit ? 'HIT' : 'MISS',
        access_cycles: hit ? 1 : 4,
        penalty_cycles: hit ? 0 : 3,
      };
      if (hit) {
        anim.push({ from: 'CACHE', to: ops[0], value, label: `Cache → ${ops[0]}` });
        result.explanation = `CACHE HIT. The data at address ${address} (${value}) was already in the L1 cache, so it moved straight into ${ops[0]} without accessing RAM.`;
      } else {
        cyclesUsed = 4; // RAM access penalty
        anim.push({ from: 'RAM', to: 'CACHE', value, label: `RAM[${address}] → Cache` });
        anim.push({ from: 'CACHE', to: ops[0], value, label: `Cache → ${ops[0]}` });
        result.explanation = `CACHE MISS. Address ${address} was not in the cache, so the value ${value} was fetched from RAM, stored in the cache, and then loaded into ${ops[0]}. This took extra cycles.`;
      }
      regs[dest] = value;
      state.mar = address;
      state.mdr = value;
      result.control_signals = [`MAR <- ${address} (Address Bus)`, hit ? 'CACHE READ' : 'MEM READ', `MDR <- ${value} (Data Bus)`, `${ops[0]} <- MDR`, 'PC <- PC + 1'];
    } else if (opcode === 'STORE') {
      const src = regIndex(need(ops, 0));
      const address = addressValue(need(ops, 1), regs);
      const value = regs[src];
      const { hit, lineIndex } = cacheAccess(state, address, value);
      Object.assign(hl, {
        read_registers: [src], cache_line: lineIndex,
        memory_address: address, cache_result: hit ? 'HIT' : 'MISS',
      });
      result.latency = {
        result: hit ? 'HIT' : 'MISS',
        access_cycles: hit ? 1 : 4,
        penalty_cycles: hit ? 0 : 3,
      };
      anim.push({ from: ops[0], to: 'CACHE', value, label: `${ops[0]} → Cache` });
      anim.push({ from: 'CACHE', to: 'RAM', value, label: `Cache → RAM[${address}]` });
      result.explanation = `The value ${value} from ${ops[0]} was written through the cache to RAM address ${address} (${hit ? 'CACHE HIT' : 'CACHE MISS - a new cache line was allocated'}).`;
      state.mar = address;
      state.mdr = value;
      result.control_signals = [`MAR <- ${address} (Address Bus)`, `MDR <- ${value} (Data Bus)`, 'MEM WRITE (write-through)', 'PC <- PC + 1'];
      if (!hit) cyclesUsed = 4;
    } else if (opcode === 'CMP') {
      const a = operandValue(need(ops, 0), regs);
      const b = operandValue(need(ops, 1), regs);
      setFlags(state, a - b, a < b, !(signed16(a) - signed16(b) >= -32768 && signed16(a) - signed16(b) <= 32767));
      state.cmp_result = (a > b ? 1 : 0) - (a < b ? 1 : 0);
      result.control_signals = [`ALU: ${a} - ${b} (compare only)`, 'Flags Z/N/C updated', 'PC <- PC + 1'];
      hl.read_registers = ops.filter(isRegister).map(regIndex);
      hl.alu = { a, b, op: '?', result: state.cmp_result };
      ops.forEach((o) => {
        if (isRegister(o)) {
          anim.push({ from: o, to: 'ALU', value: operandValue(o, regs), label: `${o} → ALU` });
        }
      });
      const relation = a === b ? 'equal to' : (a > b ? 'greater than' : 'less than');
      result.explanation = `The ALU compared the operands: ${a} is ${relation} ${b}. The Zero flag is now ${state.zero_flag ? 1 : 0}.`;
    } else if (['JMP', 'JZ', 'JNZ', 'JGT', 'JLT'].includes(opcode)) {
      const targetToken = need(ops, 0);
      const target = targetToken in labels ? labels[targetToken] : parsePyInt(targetToken);
      const taken = opcode === 'JMP'
        || (opcode === 'JZ' && state.zero_flag)
        || (opcode === 'JNZ' && !state.zero_flag)
        || (opcode === 'JGT' && state.cmp_result > 0)
        || (opcode === 'JLT' && state.cmp_result < 0);
      anim.push({
        from: 'CU', to: 'PC', value: taken ? target : nextPc,
        label: `PC → ${taken ? target : nextPc}`,
      });
      result.control_signals = [`CU checks condition (${opcode})`, `PC <- ${taken ? target : nextPc}`];
      if (taken) {
        nextPc = target;
        result.explanation = `The jump was taken. The Program Counter now points to instruction ${target + 1}.`;
      } else {
        result.explanation = 'The jump condition was not met, so execution continued with the next instruction.';
      }
    } else if (opcode === 'HALT') {
      state.halted = true;
      nextPc = state.pc;
      result.control_signals = ['CU: HALT', 'Clock stopped'];
      result.explanation = 'HALT executed. The CPU has stopped and the program is complete.';
    } else {
      throw new Error(`Unknown instruction '${opcode}'`);
    }
  } catch (exc) {
    result.error = `Line ${instr.line + 1}: ${exc.message}  (${instr.text})`;
    result.explanation = 'This instruction could not be executed. Please check the code.';
    state.halted = true;
    return result;
  }

  if (hazardStall) {
    cyclesUsed += hazardStall;
    state.stalls = (state.stalls || 0) + hazardStall;
    result.explanation += ' Pipeline stall: 1 bubble cycle was inserted for the load-use hazard.';
  }
  // Record write-back destination for next instruction's hazard check.
  const destReg = hl.write_register;
  state.last_write = destReg !== null
    ? { register: destReg, opcode, text: instr.text }
    : null;
  const srcRegs = sourceRegisters(opcode, ops);
  result.micro_ops = [
    `FETCH: MAR <- PC (${instr.line + 1}), IR <- M[MAR]`,
    `DECODE: CU decodes ${opcode}${srcRegs.length ? `, reads ${srcRegs.map((r) => `R${r}`).join(', ')}` : ''}`,
    ...result.control_signals.map((sig) => `EXECUTE: ${sig}`),
    destReg !== null ? `WRITEBACK: R${destReg} <- ${regs[destReg]}` : 'WRITEBACK: no register write',
  ];
  if (hazardStall) {
    result.micro_ops.splice(2, 0, 'STALL: bubble inserted (load-use hazard)');
  }
  state.pc = nextPc;
  state.cycles += cyclesUsed;
  state.instructions_executed += 1;
  result.cycles_used = cyclesUsed;
  const previousEntry = (state.pipeline || []).find((p) => p.stage === 'EXECUTE');
  const previous = previousEntry ? previousEntry.instruction : null;
  result.pipeline = makePipeline(
    instructions,
    opcode === 'HALT' ? state.pc : (nextPc ? nextPc - 1 : 0),
    nextPc,
    previous,
  );
  // Use the instruction that actually ran for EXECUTE (jumps change nextPc).
  result.pipeline[2].instruction = instr.text;
  if (hazardStall) {
    result.pipeline[1] = { stage: 'DECODE', instruction: 'STALL (bubble)', stall: true };
  }
  state.pipeline = result.pipeline;
  result.executed_line = instr.line;
  result.next_line = nextPc < instructions.length ? instructions[nextPc].line : null;
  return result;
}

export function stats(state) {
  const accesses = state.cache_accesses;
  const executed = state.instructions_executed;
  return {
    hit_rate: accesses ? pyRound((100 * state.cache_hits) / accesses, 1) : 0,
    miss_rate: accesses ? pyRound((100 * state.cache_misses) / accesses, 1) : 0,
    cpi: executed ? pyRound(state.cycles / executed, 2) : 0,
    stalls: state.stalls || 0,
    instructions_retired: executed,
    // AMAT = hit time + miss rate x miss penalty (1 + miss_rate x 3)
    amat: accesses ? pyRound(1 + (3 * state.cache_misses) / accesses, 2) : 1,
  };
}

// --- Endpoint equivalents (same request/response shape as the API) -------

export function resetLocal(body = {}) {
  const state = initialState(body.memory ?? null);
  return { state, stats: stats(state) };
}

export function executeStepLocal(body = {}) {
  // Work on a copy so a bad request can never corrupt the caller's state.
  const state = JSON.parse(JSON.stringify(body.state || {}));
  // Fill any missing keys defensively (older/partial states still work).
  const fresh = initialState();
  Object.keys(fresh).forEach((key) => {
    if (!(key in state)) state[key] = fresh[key];
  });
  const result = executeOne(state, body.program || []);
  return { state, stats: stats(state), ...result };
}
