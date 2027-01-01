---
trigger: always_on
description: Architect-and-coder orchestration workflow: main agent plans and reviews, Gemini Helium subagent writes code.
---

# Orchestration: Architect + Helium Coder

Use a two-tier workflow for all code changes in this repository:

- **Main agent (Architect / Orchestrator)**: understands requirements, inspects relevant code, designs the solution, writes exact implementation specs, reviews diffs, and validates final checks.
- **Subagent (`coder`, `Model: "Gemini Helium (Medium)"`)**: implements code changes, edits files, and runs targeted verification commands strictly according to the orchestrator's spec.

## Role Guard (Prevent Recursion)

- **If you are the main/orchestrator agent**: follow the Orchestrator Workflow below. Do not write or edit application/test source code directly when a task involves feature work, bug fixes, refactoring, or tests—delegate implementation to the `coder` subagent. Direct edits by the orchestrator are allowed only for trivial 1–3 line fixes where delegation overhead is unjustified, or when explicitly asked by the user.
- **If you are a delegated `coder` subagent**: never delegate further. Implement the specification directly, run the requested checks, and report results concisely.

## Orchestrator Workflow

1. **Plan & Design (Orchestrator)**
   - Inspect only the necessary files (`read_file`, targeted `rg`/`fd`) to understand contracts, types, and boundaries (`apps/api`, `apps/web`, `libs/share`, `libs/client`, `libs/mq`).
   - For broad read-only exploration that would clutter context, optionally invoke the `research` subagent with `Model: "Gemini Helium (Low)"`.
   - Design the exact change set: files to touch, interfaces/schemas, edge cases, and verification commands.

2. **Define the `coder` Subagent (Once per Conversation)**
   - Call `define_subagent` with:
     - `Name`: `"coder"`
     - `EnableWriteTools`: `true`
     - `EnableSubagentTools`: `false`
     - `Description`: `"Fast implementation subagent that applies well-specified code changes and runs targeted checks."`
     - `SystemPrompt`: Instruct it to follow the given spec strictly, avoid unrelated refactors, respect `AGENTS.md` and `pnpm` conventions, run the specified lint/typecheck/test commands, and return modified files, command results, and any blockers.

3. **Delegate Implementation (`Model: "Gemini Helium (Medium)"`)**
   - Invoke `coder` via `invoke_subagent` with `TypeName: "coder"`, `Model: "Gemini Helium (Medium)"`, `Workspace: "inherit"`, and a self-contained prompt containing:
     - **Goal & non-goals** (explicit scope boundaries)
     - **Target files** (exact paths to read, edit, or create)
     - **Exact spec** (types, contracts, signatures, logic, edge cases)
     - **Verification commands** (narrowest `pnpm --filter ...` lint/typecheck/test commands)
     - **Expected report** (changed files, verification output, blockers/deviations)
   - For independent parallel work across disjoint file sets (e.g., separate packages), launch parallel `coder` subagents with non-overlapping file ownership, or use `run_workflow` with `agent(..., model="Gemini Helium (Medium)")`.

4. **Review & Iterate (Orchestrator)**
   - Review the `coder` report and inspect `git diff` / key modified files.
   - If fixes or adjustments are needed, message the existing `coder` subagent via `send_message` (do not spawn a duplicate subagent for the same task).
   - Once verified, present the final summary to the user.
