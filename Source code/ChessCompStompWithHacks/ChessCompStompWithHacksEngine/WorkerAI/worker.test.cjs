"use strict";

const assert = require("node:assert/strict");
const test = require("node:test");
const vm = require("node:vm");
const fs = require("node:fs");
const path = require("node:path");
const engine = require("./chess-ai-worker.js");

const emptyBoard = () => Array.from({ length: 8 }, () => Array(8).fill(12));
function state() {
  const board = emptyBoard();
  const row = [3, 1, 2, 4, 5, 2, 1, 3];
  for (let f = 0; f < 8; f++) {
    board[f][0] = row[f] + 6;
    board[f][1] = 6;
    board[f][6] = 0;
    board[f][7] = row[f];
  }
  const unmovedPawns = Array.from({ length: 8 }, () => Array(8).fill(false));
  for (let f = 0; f < 8; f++) unmovedPawns[f][1] = unmovedPawns[f][6] = true;
  return {
    board, unmovedPawns, turnCount: 1, hasUsedNuke: false,
    isPlayerWhite: true, isWhiteTurn: true,
    previousPawnMoveFileForEnPassant: null, previousPawnMoveRankForEnPassant: null,
    castling: {
      canWhiteCastleKingside: true, canWhiteCastleQueenside: true,
      canBlackCastleKingside: true, canBlackCastleQueenside: true
    },
    abilities: {}
  };
}

test("generates standard opening's 20 legal moves", () => {
  assert.equal(engine.generateMoves(engine.normalizeState(state())).length, 20);
});

test("supports a pawn's initial three-square hack", () => {
  const s = state();
  s.board[0][0] = 11;
  s.board[7][7] = 5;
  for (let f = 1; f < 8; f++) { s.board[f][0] = 12; s.board[f][7] = 12; }
  s.board[0][1] = 6;
  s.abilities = { canPawnsMoveThreeSpacesInitially: true };
  const moves = engine.generateMoves(engine.normalizeState(s));
  assert(moves.some(m => m.startingFile === 0 && m.startingRank === 1 && m.endingRank === 4));
});

test("promotion enum 3 applies a queen promotion", () => {
  const s = state();
  s.board = emptyBoard();
  s.board[0][0] = 11;
  s.board[7][7] = 5;
  s.board[3][6] = 6;
  const next = engine.applyMove(engine.normalizeState(s), {
    isNuke: false, startingFile: 3, startingRank: 6, endingFile: 3, endingRank: 7, promotion: 3
  });
  assert.equal(next.board[3][7], 10);
});

test("supports tracked en passant and applies the captured-pawn removal", () => {
  const s = state();
  s.board = emptyBoard();
  s.board[0][0] = 11;
  s.board[7][7] = 5;
  s.board[4][4] = 6;
  s.board[3][4] = 0;
  s.previousPawnMoveFileForEnPassant = 3;
  s.previousPawnMoveRankForEnPassant = 4;
  const normalized = engine.normalizeState(s);
  const ep = engine.generateMoves(normalized).find(m => m.startingFile === 4 && m.startingRank === 4 &&
    m.endingFile === 3 && m.endingRank === 5);
  assert(ep);
  const next = engine.applyMove(normalized, ep);
  assert.equal(next.board[3][5], 6);
  assert.equal(next.board[3][4], 12);
});

test("normal castling relocates both king and rook", () => {
  const s = state();
  s.board = emptyBoard();
  s.board[4][0] = 11;
  s.board[7][0] = 9;
  s.board[4][7] = 5;
  const normalized = engine.normalizeState(s);
  const castle = engine.generateMoves(normalized).find(m => m.startingFile === 4 && m.startingRank === 0 &&
    m.endingFile === 6 && m.endingRank === 0);
  assert(castle);
  const next = engine.applyMove(normalized, castle);
  assert.equal(next.board[6][0], 11);
  assert.equal(next.board[5][0], 9);
});

test("super-castling near the edge ignores destinations outside the board", () => {
  const s = state();
  s.board = emptyBoard();
  s.board[6][1] = 11;
  s.board[7][1] = 9;
  s.board[0][7] = 5;
  s.castling.canWhiteCastleKingside = false;
  s.castling.canWhiteCastleQueenside = false;
  s.abilities = { canSuperCastle: true };

  const moves = engine.generateMoves(engine.normalizeState(s));
  assert(moves.every(m => m.endingFile >= 0 && m.endingFile < 8 && m.endingRank >= 0 && m.endingRank < 8));
  assert(!moves.some(m => m.startingFile === 6 && m.startingRank === 1 && m.endingFile === 8));
});

test("nukes use the game's cross-shaped blast area", () => {
  const area = engine.nukedSquares(3, 3);
  assert.equal(area.length, 25);
  assert(area.some(([f, r]) => f === 0 && r === 3));
  assert(!area.some(([f, r]) => f === 0 && r === 0));
});

test("cannon rooks attack through exactly one intervening piece", () => {
  const s = state();
  s.board = emptyBoard();
  s.board[4][0] = 11;
  s.board[0][7] = 5;
  s.board[4][5] = 3;
  s.board[4][2] = 6;
  s.isPlayerWhite = false;
  s.isWhiteTurn = false;
  s.abilities = { canRooksCaptureLikeCannons: true };
  const normalized = engine.normalizeState(s);

  assert(engine.threatened(normalized.board, normalized, true, 4, 0));
  normalized.board[4][4] = 7;
  assert(!engine.threatened(normalized.board, normalized, true, 4, 0));
});

test("worker posts result messages with the requested id and move shape", async () => {
  const messages = [];
  const self = { postMessage: value => messages.push(value) };
  const context = { self, module: undefined, globalThis: self, setTimeout };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, "chess-ai-worker.js"), "utf8"), context);
  await self.onmessage({ data: { type: "search", id: "request-7", state: state(), seed: 7, debug: true } });
  const response = messages.find(m => m.type === "result");
  assert(response);
  assert.equal(response.id, "request-7");
  assert.equal(typeof response.move.isNuke, "boolean");
  assert.equal(response.complete, true);
});

test("search reports a usable fallback before completing deeper search", async () => {
  const messages = [];
  const self = { postMessage: value => messages.push(value) };
  const context = { self, module: undefined, globalThis: self, setTimeout };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, "chess-ai-worker.js"), "utf8"), context);
  const s = state();
  s.turnCount = 5;
  s.isWhiteTurn = false;
  const pending = self.onmessage({ data: { type: "search", id: 8, state: s, seed: 11, debug: false } });
  assert.equal(messages.length, 1);
  assert.equal(messages[0].complete, false);
  assert(messages[0].move);
  await pending;
  assert.equal(messages.at(-1).complete, true);
  assert.equal(messages.at(-1).id, 8);
});

test("worker reports malformed state through the error contract", async () => {
  const messages = [];
  const self = { postMessage: value => messages.push(value) };
  const context = { self, module: undefined, globalThis: self, setTimeout };
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, "chess-ai-worker.js"), "utf8"), context);
  await self.onmessage({ data: { type: "search", id: 9, state: {}, seed: 1, debug: false } });
  assert.equal(messages[0].type, "error");
  assert.equal(messages[0].id, 9);
  assert.match(messages[0].message, /8x8/);
});
