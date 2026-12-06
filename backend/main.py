"""
Visual CPU - Live Data Flow Simulator (backend)

Real CPU simulation logic lives here, in Python. The React frontend only
visualizes the state this API returns - it never computes CPU results itself.

Simulated machine
-----------------
- 8 general purpose registers: R0..R7 (16-bit values, wrap-around)
- Program Counter (PC) + Zero flag (set by CMP / arithmetic)
- ALU: ADD, SUB, MUL, DIV
- L1 cache: 4 lines, direct-mapped (line = address % 4, tag = address // 4),
  write-through + write-allocate on STORE
- Main memory (RAM): 16 words, addresses 0..15
- 4-stage pipeline view: FETCH -> DECODE -> EXECUTE -> WRITEBACK

Instruction set (assembly)
--------------------------
  MOV   Rd, imm|Rs        Rd = value
  ADD   Rd, Ra, Rb|imm    Rd = Ra + Rb
  SUB   Rd, Ra, Rb|imm    Rd = Ra - Rb
  MUL   Rd, Ra, Rb|imm    Rd = Ra * Rb
  DIV   Rd, Ra, Rb|imm    Rd = Ra // Rb   (division by zero -> 0, flagged)
  INC   Rd                Rd = Rd + 1
  DEC   Rd                Rd = Rd - 1
  LOAD  Rd, [addr|Ra]     Rd = RAM[addr]        (through L1 cache)
  STORE Rs, [addr|Ra]     RAM[addr] = Rs        (through L1 cache)
  CMP   Ra, Rb|imm        set Zero flag / comparison result
  JMP   label|line        unconditional jump
  JZ    label|line        jump if Zero flag set
  JNZ   label|line        jump if Zero flag clear
  JGT   label|line        jump if last CMP was greater-than
  JLT   label|line        jump if last CMP was less-than
  HALT                    stop the program
  label:                  jump target (may prefix an instruction)

API
---
  GET  /api/health        -> {"status": "ok", ...}
  POST /api/reset         -> fresh CPU state (optional initial memory)
  POST /api/execute-step  -> execute ONE instruction, return full next state
                             + explanation + animation path for the frontend
"""

import re
from copy import deepcopy
from typing import Any, Optional

from fastapi import FastAPI
from fastapi.middleware.cors import CORSMiddleware
from pydantic import BaseModel, Field

# --------------------------------------------------------------------------
# Machine constants
# --------------------------------------------------------------------------
NUM_REGISTERS = 8
MEMORY_SIZE = 16
CACHE_LINES = 4
WORD_MASK = 0xFFFF  # 16-bit words

app = FastAPI(title="Visual CPU Simulator API", version="1.0.0")

# The Vite dev server runs on a different port, so allow it (and any local
# origin - this is a classroom tool, not a public service).
app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_methods=["*"],
    allow_headers=["*"],
)


# --------------------------------------------------------------------------
# Request models
# --------------------------------------------------------------------------
class ResetRequest(BaseModel):
    memory: Optional[list[int]] = None  # optional initial RAM contents


class ExecuteRequest(BaseModel):
    state: dict[str, Any]
    program: list[str] = Field(default_factory=list)


# --------------------------------------------------------------------------
# State helpers
# --------------------------------------------------------------------------
def initial_state(memory: Optional[list[int]] = None) -> dict[str, Any]:
    """Create a fresh CPU state. Default RAM has some demo values so LOAD
    shows real data immediately."""
    ram = [25, 10, 40, 5, 15, 30, 0, 0, 0, 0, 0, 0, 0, 0, 0, 0]
    if memory:
        for i, value in enumerate(memory[:MEMORY_SIZE]):
            ram[i] = int(value) & WORD_MASK
    return {
        "registers": [0] * NUM_REGISTERS,
        "pc": 0,
        "zero_flag": False,
        "negative_flag": False,
        "carry_flag": False,
        "overflow_flag": False,
        "stalls": 0,
        "last_write": None,  # {register, opcode, text} for hazard detection
        "ir": None,        # Instruction Register: instruction being executed
        "mar": None,       # Memory Address Register: last RAM address used
        "mdr": None,       # Memory Data Register: last value transferred to/from RAM
        "cmp_result": 0,  # -1 less, 0 equal, 1 greater (from last CMP)
        "memory": ram,
        "cache": [
            {"valid": False, "tag": None, "data": 0, "address": None, "dirty": False}
            for _ in range(CACHE_LINES)
        ],
        "cycles": 0,
        "instructions_executed": 0,
        "cache_hits": 0,
        "cache_misses": 0,
        "cache_accesses": 0,
        "halted": False,
        "pipeline": [],  # last instructions with their pipeline stage
        "current_instruction": None,
    }


def parse_program(program: list[str]) -> tuple[list[dict[str, Any]], dict[str, int]]:
    """Turn raw editor lines into executable instructions + label table.

    Blank lines and comments (';' or '#') are skipped but original line
    numbers are kept so the frontend can highlight the right editor line.
    """
    instructions: list[dict[str, Any]] = []
    labels: dict[str, int] = {}
    for line_no, raw in enumerate(program):
        text = raw.split(";")[0].split("#")[0].strip()
        if not text:
            continue
        # One or more labels may prefix an instruction:  "loop: ADD ..."
        while True:
            m = re.match(r"^([A-Za-z_][A-Za-z0-9_]*)\s*:\s*(.*)$", text)
            if not m:
                break
            labels[m.group(1).upper()] = len(instructions)
            text = m.group(2).strip()
            if not text:
                break
        if not text:
            continue
        parts = text.replace(",", " ").split()
        instructions.append(
            {
                "opcode": parts[0].upper(),
                "operands": [p.upper() for p in parts[1:]],
                "text": raw.strip(),
                "line": line_no,
            }
        )
    return instructions, labels


def reg_index(token: str) -> int:
    m = re.fullmatch(r"R([0-7])", token)
    if not m:
        raise ValueError(f"'{token}' is not a register (use R0-R7)")
    return int(m.group(1))


def operand_value(token: str, registers: list[int]) -> int:
    """Register or immediate value."""
    if re.fullmatch(r"R[0-7]", token):
        return registers[reg_index(token)]
    return int(token, 0) & WORD_MASK


def address_value(token: str, registers: list[int]) -> int:
    """Memory operand: [5] direct or [R2] register-indirect."""
    inner = token.strip("[]")
    if re.fullmatch(r"R[0-7]", inner):
        addr = registers[reg_index(inner)]
    else:
        addr = int(inner, 0)
    if not 0 <= addr < MEMORY_SIZE:
        raise ValueError(f"Memory address {addr} out of range (0-{MEMORY_SIZE - 1})")
    return addr


def set_flags(state, raw_result, carry=False, overflow=False):
    """Set Zero / Negative / Carry / Overflow flags (16-bit two's complement)."""
    value = raw_result & WORD_MASK
    state["zero_flag"] = value == 0
    state["negative_flag"] = bool(value & 0x8000)  # sign bit
    state["carry_flag"] = bool(carry)
    state["overflow_flag"] = bool(overflow)
    return value


def signed16(v):
    return v - 0x10000 if v & 0x8000 else v


def source_registers(opcode, ops):
    """Registers this instruction reads (for RAW hazard detection)."""
    if opcode in ("ADD", "SUB", "MUL", "DIV"):
        toks = ops[1:3]
    elif opcode == "MOV":
        toks = ops[1:2]
    elif opcode in ("INC", "DEC", "CMP"):
        toks = ops[:2] if opcode == "CMP" else ops[:1]
    elif opcode == "LOAD":
        toks = [ops[1].strip("[]")] if len(ops) > 1 else []
    elif opcode == "STORE":
        toks = [ops[0]] + ([ops[1].strip("[]")] if len(ops) > 1 else [])
    else:
        toks = []
    return [reg_index(t) for t in toks if re.fullmatch(r"R[0-7]", t)]


def instruction_info(instr):
    """Break the current instruction into opcode / operands for the UI."""
    opcode, ops = instr["opcode"], instr["operands"]
    kinds = {
        "MOV": "Data transfer", "LOAD": "Data transfer", "STORE": "Data transfer",
        "ADD": "Arithmetic", "SUB": "Arithmetic", "MUL": "Arithmetic",
        "DIV": "Arithmetic", "INC": "Arithmetic", "DEC": "Arithmetic",
        "CMP": "Comparison", "JMP": "Control flow", "JZ": "Control flow",
        "JNZ": "Control flow", "JGT": "Control flow", "JLT": "Control flow",
        "HALT": "Control flow",
    }
    return {
        "text": instr["text"], "opcode": opcode, "operands": ops,
        "type": kinds.get(opcode, "Unknown"),
        "destination": ops[0] if ops and opcode not in ("CMP", "JMP", "JZ", "JNZ", "JGT", "JLT") else None,
        "sources": ops[1:] if len(ops) > 1 else [],
    }


# --------------------------------------------------------------------------
# Cache (direct-mapped, write-through, write-allocate)
# --------------------------------------------------------------------------
def cache_access(state: dict[str, Any], address: int, write_value: Optional[int]):
    """Access the L1 cache. Returns (hit, value, line_index).

    LOAD  (write_value=None): hit -> data from cache; miss -> fetch from RAM
                               and fill the cache line.
    STORE (write_value set) : always writes RAM (write-through) and updates /
                               allocates the cache line.
    """
    line_index = address % CACHE_LINES
    tag = address // CACHE_LINES
    line = state["cache"][line_index]
    hit = bool(line["valid"] and line["tag"] == tag)

    state["cache_accesses"] += 1
    if hit:
        state["cache_hits"] += 1
    else:
        state["cache_misses"] += 1

    if write_value is not None:  # STORE
        state["memory"][address] = write_value & WORD_MASK
        value = write_value & WORD_MASK
    elif hit:  # LOAD hit
        value = line["data"]
    else:  # LOAD miss -> fetch from RAM
        value = state["memory"][address]

    # Fill / update the cache line either way. Dirty = modified by a STORE
    # since the line was filled (write-through also updates RAM immediately).
    line.update(valid=True, tag=tag, data=value, address=address,
                dirty=(write_value is not None) or (hit and line.get('dirty', False)))
    return hit, value, line_index


# --------------------------------------------------------------------------
# Pipeline view: keep the last 4 instructions, oldest in WRITEBACK.
# --------------------------------------------------------------------------
STAGES = ["FETCH", "DECODE", "EXECUTE", "WRITEBACK"]


def make_pipeline(instructions, current_index, next_pc, previous_text):
    """Pipeline snapshot for the UI, in stage order.

    WRITEBACK holds the previous instruction, EXECUTE the one that just ran,
    DECODE the next one and FETCH the one after that - exactly how a real
    pipelined CPU overlaps four instructions at once.
    """
    def text_at(index):
        return instructions[index]["text"] if 0 <= index < len(instructions) else "—"
    return [
        {"stage": "FETCH", "instruction": text_at(next_pc + 1)},
        {"stage": "DECODE", "instruction": text_at(next_pc)},
        {"stage": "EXECUTE", "instruction": text_at(current_index)},
        {"stage": "WRITEBACK", "instruction": previous_text or "—"},
    ]


# --------------------------------------------------------------------------
# Core execution: one instruction
# --------------------------------------------------------------------------
def execute_one(state: dict[str, Any], program: list[str]) -> dict[str, Any]:
    instructions, labels = parse_program(program)
    result: dict[str, Any] = {
        "explanation": "",
        "animations": [],  # [{from, to, value, label}] data packets for the UI
        "highlights": {
            "read_registers": [],
            "write_register": None,
            "cache_line": None,
            "memory_address": None,
            "cache_result": None,  # "HIT" | "MISS" | None
            "alu": None,  # {a, b, op, result}
        },
        "error": None,
        "instruction_info": None,
        "control_signals": [],
        "micro_ops": [],
        "hazard": None,  # {type, register, stall_cycles, note}
        "latency": None,  # {result, access_cycles, penalty_cycles}
    }

    if state["halted"]:
        result["explanation"] = "The program has halted. Press Reset to run it again."
        return result
    if state["pc"] >= len(instructions):
        state["halted"] = True
        result["explanation"] = "The program has finished. All instructions have been executed."
        return result

    instr = instructions[state["pc"]]
    opcode, ops = instr["opcode"], instr["operands"]
    regs = state["registers"]
    state["current_instruction"] = instr["text"]
    state["ir"] = instr["text"]
    result["instruction_info"] = instruction_info(instr)
    next_pc = state["pc"] + 1
    # A cache miss costs extra cycles (RAM is slow); everything else 1 cycle
    # in this teaching model (pipeline stages overlap).
    cycles_used = 1
    hl = result["highlights"]
    anim = result["animations"]

    # --- Pipeline hazard detection (RAW dependency on previous instruction)
    # Load-use: data arrives late from cache/RAM -> 1 stall bubble.
    # ALU-use: resolved by forwarding (EX/MEM -> EX), no stall needed.
    prev_write = state.get("last_write")
    hazard_stall = 0
    if prev_write and prev_write["register"] in source_registers(opcode, ops):
        reg_name = f"R{prev_write['register']}"
        if prev_write["opcode"] == "LOAD":
            hazard_stall = 1
            result["hazard"] = {
                "type": "Load-use RAW hazard", "register": reg_name,
                "stall_cycles": 1,
                "note": f"{instr['text']} needs {reg_name} from the previous LOAD before it is ready, so the pipeline inserts 1 stall bubble (forwarding cannot help - the data is still coming from memory).",
            }
        else:
            result["hazard"] = {
                "type": "RAW hazard (forwarded)", "register": reg_name,
                "stall_cycles": 0,
                "note": f"{instr['text']} reads {reg_name} written by '{prev_write['text']}'. Data forwarding (EX/MEM to EX) supplies the value directly, so no stall is needed.",
            }

    try:
        if opcode == "MOV":
            dest = reg_index(ops[0])
            value = operand_value(ops[1], regs)
            if re.fullmatch(r"R[0-7]", ops[1]):
                hl["read_registers"] = [reg_index(ops[1])]
                anim.append({"from": ops[1], "to": ops[0], "value": value,
                             "label": f"{ops[1]} → {ops[0]}"})
                result["explanation"] = f"The value {value} was copied from {ops[1]} into {ops[0]}."
            else:
                anim.append({"from": "CU", "to": ops[0], "value": value,
                             "label": f"{value} → {ops[0]}"})
                result["explanation"] = f"The Control Unit placed the immediate value {value} directly into register {ops[0]}."
            regs[dest] = value & WORD_MASK
            hl["write_register"] = dest
            result["control_signals"] = [f"IR <- {instr['text']}", f"{ops[0]} <- {value}", "PC <- PC + 1"]

        elif opcode in ("ADD", "SUB", "MUL", "DIV"):
            dest = reg_index(ops[0])
            a = operand_value(ops[1], regs)
            b = operand_value(ops[2], regs)
            symbol = {"ADD": "+", "SUB": "-", "MUL": "×", "DIV": "÷"}[opcode]
            if opcode == "ADD":
                value = a + b
            elif opcode == "SUB":
                value = a - b
            elif opcode == "MUL":
                value = a * b
            else:
                value = a // b if b != 0 else 0
            carry = (opcode == "ADD" and value > WORD_MASK) or (opcode == "SUB" and a < b) or (opcode == "MUL" and value > WORD_MASK)
            sa, sb = signed16(a), signed16(b)
            overflow = (opcode == "ADD" and not -32768 <= sa + sb <= 32767) or (opcode == "SUB" and not -32768 <= sa - sb <= 32767)
            value = set_flags(state, value, carry, overflow)
            hl["read_registers"] = [reg_index(o) for o in ops[1:] if re.fullmatch(r"R[0-7]", o)]
            hl["write_register"] = dest
            hl["alu"] = {"a": a, "b": b, "op": symbol, "result": value}
            for o in ops[1:]:
                if re.fullmatch(r"R[0-7]", o):
                    anim.append({"from": o, "to": "ALU", "value": operand_value(o, regs),
                                 "label": f"{o} → ALU"})
            anim.append({"from": "ALU", "to": ops[0], "value": value,
                         "label": f"{a} {symbol} {b} = {value}"})
            regs[dest] = value
            result["control_signals"] = [f"ALU: {a} {symbol} {b}", f"{ops[0]} <- {value}", "Flags Z/N/C/V updated", "PC <- PC + 1"]
            extra = " Division by zero is not possible, so the result was set to 0." if opcode == "DIV" and b == 0 else ""
            result["explanation"] = (
                f"The ALU calculated {a} {symbol} {b} = {value} and stored the result in {ops[0]}.{extra}"
            )

        elif opcode in ("INC", "DEC"):
            dest = reg_index(ops[0])
            delta = 1 if opcode == "INC" else -1
            old_value = regs[dest]
            regs[dest] = set_flags(state, old_value + delta, (delta > 0 and old_value == WORD_MASK) or (delta < 0 and old_value == 0), (delta > 0 and old_value == 0x7FFF) or (delta < 0 and old_value == 0x8000))
            hl["read_registers"] = [dest]
            hl["write_register"] = dest
            hl["alu"] = {"a": old_value, "b": 1,
                         "op": "+" if delta > 0 else "-", "result": regs[dest]}
            anim.append({"from": ops[0], "to": "ALU", "value": old_value,
                         "label": f"{ops[0]} → ALU"})
            anim.append({"from": "ALU", "to": ops[0], "value": regs[dest],
                         "label": f"→ {regs[dest]}"})
            result["control_signals"] = [f"ALU: {old_value} {'+' if delta > 0 else '-'} 1", f"{ops[0]} <- {regs[dest]}", "Flags Z/N/C updated", "PC <- PC + 1"]
            result["explanation"] = f"{ops[0]} was {'incremented' if delta > 0 else 'decremented'} to {regs[dest]}."

        elif opcode == "LOAD":
            dest = reg_index(ops[0])
            address = address_value(ops[1], regs)
            hit, value, line_index = cache_access(state, address, None)
            hl.update(write_register=dest, cache_line=line_index,
                      memory_address=address, cache_result="HIT" if hit else "MISS")
            result["latency"] = {"result": "HIT" if hit else "MISS",
                                 "access_cycles": 1 if hit else 4,
                                 "penalty_cycles": 0 if hit else 3}
            if hit:
                anim.append({"from": "CACHE", "to": ops[0], "value": value,
                             "label": f"Cache → {ops[0]}"})
                result["explanation"] = (
                    f"CACHE HIT. The data at address {address} ({value}) was already in the L1 cache, "
                    f"so it moved straight into {ops[0]} without accessing RAM."
                )
            else:
                cycles_used = 4  # RAM access penalty
                anim.append({"from": "RAM", "to": "CACHE", "value": value,
                             "label": f"RAM[{address}] → Cache"})
                anim.append({"from": "CACHE", "to": ops[0], "value": value,
                             "label": f"Cache → {ops[0]}"})
                result["explanation"] = (
                    f"CACHE MISS. Address {address} was not in the cache, so the value {value} was fetched "
                    f"from RAM, stored in the cache, and then loaded into {ops[0]}. This took extra cycles."
                )
            regs[dest] = value
            state["mar"] = address
            state["mdr"] = value
            result["control_signals"] = [f"MAR <- {address} (Address Bus)", "MEM READ" if not hit else "CACHE READ", f"MDR <- {value} (Data Bus)", f"{ops[0]} <- MDR", "PC <- PC + 1"]

        elif opcode == "STORE":
            src = reg_index(ops[0])
            address = address_value(ops[1], regs)
            value = regs[src]
            hit, _, line_index = cache_access(state, address, value)
            hl.update(read_registers=[src], cache_line=line_index,
                      memory_address=address, cache_result="HIT" if hit else "MISS")
            result["latency"] = {"result": "HIT" if hit else "MISS",
                                 "access_cycles": 1 if hit else 4,
                                 "penalty_cycles": 0 if hit else 3}
            anim.append({"from": ops[0], "to": "CACHE", "value": value,
                         "label": f"{ops[0]} → Cache"})
            anim.append({"from": "CACHE", "to": "RAM", "value": value,
                         "label": f"Cache → RAM[{address}]"})
            result["explanation"] = (
                f"The value {value} from {ops[0]} was written through the cache to RAM address {address} "
                f"({'CACHE HIT' if hit else 'CACHE MISS - a new cache line was allocated'})."
            )
            state["mar"] = address
            state["mdr"] = value
            result["control_signals"] = [f"MAR <- {address} (Address Bus)", f"MDR <- {value} (Data Bus)", "MEM WRITE (write-through)", "PC <- PC + 1"]
            if not hit:
                cycles_used = 4

        elif opcode == "CMP":
            a = operand_value(ops[0], regs)
            b = operand_value(ops[1], regs)
            set_flags(state, a - b, a < b, not -32768 <= signed16(a) - signed16(b) <= 32767)
            state["cmp_result"] = (a > b) - (a < b)
            result["control_signals"] = [f"ALU: {a} - {b} (compare only)", "Flags Z/N/C updated", "PC <- PC + 1"]
            hl["read_registers"] = [reg_index(o) for o in ops if re.fullmatch(r"R[0-7]", o)]
            hl["alu"] = {"a": a, "b": b, "op": "?", "result": state["cmp_result"]}
            for o in ops:
                if re.fullmatch(r"R[0-7]", o):
                    anim.append({"from": o, "to": "ALU", "value": operand_value(o, regs),
                                 "label": f"{o} → ALU"})
            relation = "equal to" if a == b else ("greater than" if a > b else "less than")
            result["explanation"] = f"The ALU compared the operands: {a} is {relation} {b}. The Zero flag is now {int(state['zero_flag'])}."

        elif opcode in ("JMP", "JZ", "JNZ", "JGT", "JLT"):
            target_token = ops[0]
            if target_token in labels:
                target = labels[target_token]
            else:
                target = int(target_token, 0)
            taken = (
                opcode == "JMP"
                or (opcode == "JZ" and state["zero_flag"])
                or (opcode == "JNZ" and not state["zero_flag"])
                or (opcode == "JGT" and state["cmp_result"] > 0)
                or (opcode == "JLT" and state["cmp_result"] < 0)
            )
            anim.append({"from": "CU", "to": "PC", "value": target if taken else next_pc,
                         "label": f"PC → {target if taken else next_pc}"})
            result["control_signals"] = [f"CU checks condition ({opcode})", f"PC <- {target if taken else next_pc}"]
            if taken:
                next_pc = target
                result["explanation"] = f"The jump was taken. The Program Counter now points to instruction {target + 1}."
            else:
                result["explanation"] = "The jump condition was not met, so execution continued with the next instruction."

        elif opcode == "HALT":
            state["halted"] = True
            next_pc = state["pc"]
            result["control_signals"] = ["CU: HALT", "Clock stopped"]
            result["explanation"] = "HALT executed. The CPU has stopped and the program is complete."

        else:
            raise ValueError(f"Unknown instruction '{opcode}'")

    except (ValueError, IndexError) as exc:
        result["error"] = f"Line {instr['line'] + 1}: {exc}  ({instr['text']})"
        result["explanation"] = "This instruction could not be executed. Please check the code."
        state["halted"] = True
        return result

    if hazard_stall:
        cycles_used += hazard_stall
        state["stalls"] = state.get("stalls", 0) + hazard_stall
        result["explanation"] += " Pipeline stall: 1 bubble cycle was inserted for the load-use hazard."
    # Record write-back destination for next instruction's hazard check.
    dest_reg = hl.get("write_register")
    state["last_write"] = (
        {"register": dest_reg, "opcode": opcode, "text": instr["text"]}
        if dest_reg is not None else None
    )
    result["micro_ops"] = [
        f"FETCH: MAR <- PC ({instr['line'] + 1}), IR <- M[MAR]",
        f"DECODE: CU decodes {opcode}" + (f", reads {', '.join('R' + str(r) for r in source_registers(opcode, ops))}" if source_registers(opcode, ops) else ""),
        *[f"EXECUTE: {sig}" for sig in result["control_signals"]],
        (f"WRITEBACK: R{dest_reg} <- {regs[dest_reg]}" if dest_reg is not None else "WRITEBACK: no register write"),
    ]
    if hazard_stall:
        result["micro_ops"].insert(2, "STALL: bubble inserted (load-use hazard)")
    state["pc"] = next_pc
    state["cycles"] += cycles_used
    state["instructions_executed"] += 1
    result["cycles_used"] = cycles_used
    previous = next((p["instruction"] for p in state.get("pipeline", []) if p.get("stage") == "EXECUTE"), None)
    result["pipeline"] = make_pipeline(instructions, state["pc"] if opcode == "HALT" else next_pc - 1 if next_pc else 0, next_pc, previous)
    # Use the instruction that actually ran for EXECUTE (jumps change next_pc).
    result["pipeline"][2]["instruction"] = instr["text"]
    if hazard_stall:
        result["pipeline"][1] = {"stage": "DECODE", "instruction": "STALL (bubble)", "stall": True}
    state["pipeline"] = result["pipeline"]
    result["executed_line"] = instr["line"]
    result["next_line"] = (
        instructions[next_pc]["line"] if next_pc < len(instructions) else None
    )
    return result


def stats(state: dict[str, Any]) -> dict[str, Any]:
    accesses = state["cache_accesses"]
    executed = state["instructions_executed"]
    return {
        "hit_rate": round(100 * state["cache_hits"] / accesses, 1) if accesses else 0,
        "miss_rate": round(100 * state["cache_misses"] / accesses, 1) if accesses else 0,
        "cpi": round(state["cycles"] / executed, 2) if executed else 0,
        "stalls": state.get("stalls", 0),
        "instructions_retired": executed,
        # AMAT = hit time + miss rate x miss penalty (1 + miss_rate x 3)
        "amat": round(1 + 3 * state["cache_misses"] / accesses, 2) if accesses else 1,
    }


# --------------------------------------------------------------------------
# Endpoints
# --------------------------------------------------------------------------
@app.get("/api/health")
def health():
    return {"status": "ok", "service": "Visual CPU Simulator API", "version": "1.0.0"}


@app.post("/api/reset")
def reset(request: ResetRequest):
    state = initial_state(request.memory)
    return {"state": state, "stats": stats(state)}


@app.post("/api/execute-step")
def execute_step(request: ExecuteRequest):
    # Work on a copy so a bad request can never corrupt the caller's state.
    state = deepcopy(request.state)
    # Fill any missing keys defensively (older/partial states still work).
    for key, value in initial_state().items():
        state.setdefault(key, value)
    result = execute_one(state, request.program)
    return {"state": state, "stats": stats(state), **result}


if __name__ == "__main__":
    import uvicorn

    uvicorn.run(app, host="127.0.0.1", port=8000)
