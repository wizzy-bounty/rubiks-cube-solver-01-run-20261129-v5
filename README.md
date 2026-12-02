# Two-Stage Cube Solver v5 (rubiks-cube-solver-01-run-20261129)

[![Competition](https://make.fun/badge/rubiks-cube-solver-01-run-20261129.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261129)
[![Rank](https://make.fun/badge/rubiks-cube-solver-01-run-20261129/wizzy-bounty/rubiks-cube-solver-01-run-20261129-v5/rank.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261129)
[![Reward](https://make.fun/badge/rubiks-cube-solver-01-run-20261129/wizzy-bounty/rubiks-cube-solver-01-run-20261129-v5/reward.svg)](https://make.fun/bounty/rubiks-cube-solver-01-run-20261129)

A Rubik's cube solver for the make.fun **rubiks-cube-solver-01-run-20261129**
bounty. The program (`main.ts`, Node 22, standard library only) reads the ten
input cubes from `/input/<id>/cube.txt` and writes a solution move sequence to
`/output/<id>/solution.txt` for each one.

## How it works

- Facelets are parsed into a cubie model (corner/edge permutation and
  orientation) derived from 3D sticker geometry.
- Kociemba coordinates (twist, flip, slice, corner permutation, UD-edge
  permutation, slice permutation) drive a two-phase search: phase 1 reaches
  the G1 subgroup, phase 2 solves inside G1 with a meet-in-the-middle table.
- Six views (three axes, normal and inverse) are searched; phase-1 leaves are
  ordered by phase-2 lower bounds, and a bounded total search plus segment
  optimization can leave G1 again to shorten solutions.
- The search budget is a deterministic node count (no wall clock), so two
  runs on the same input produce byte-identical output.
