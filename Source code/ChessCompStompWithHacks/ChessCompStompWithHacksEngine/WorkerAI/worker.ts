declare const module: any;

interface WorkerMove {
  isNuke: boolean;
  startingFile: number | null;
  startingRank: number | null;
  endingFile: number;
  endingRank: number;
  promotion: number | null;
}

interface SearchRequest {
  type: "search";
  id: string | number;
  state: {
    board: number[][];
    unmovedPawns: boolean[][];
    turnCount: number;
    hasUsedNuke: boolean;
    isPlayerWhite: boolean;
    isWhiteTurn: boolean;
    previousPawnMoveFileForEnPassant: number | null;
    previousPawnMoveRankForEnPassant: number | null;
    castling: Record<string, boolean>;
    abilities: Record<string, boolean>;
  };
  seed: number;
  debug: boolean;
}

/**
 * Standalone TypeScript-compatible worker port of ChessCompStompWithHacks.
 * This file is the browser runtime built from worker.ts.
 *
 * State boards and unmoved-pawn flags use the engine's [file][rank] layout.
 * Piece values: black P/N/B/R/Q/K = 0..5, white P/N/B/R/Q/K = 6..11, empty = 12.
 * @typedef {{isNuke:boolean, startingFile:number|null, startingRank:number|null,
 *   endingFile:number, endingRank:number, promotion:number|null}} WorkerMove
 * @typedef {{type:"search", id:any, state:Object, seed:number, debug:boolean}} SearchRequest
 */
(function (root) {
  "use strict";

  const P = { BP: 0, BN: 1, BB: 2, BR: 3, BQ: 4, BK: 5, WP: 6, WN: 7, WB: 8, WR: 9, WQ: 10, WK: 11, E: 12 };
  const VALUES = [100, 300, 300, 500, 900, 400, 100, 300, 300, 500, 900, 400, 0];
  const files = [1, -1, 0, 0, 1, 1, -1, -1];
  const ranks = [0, 0, 1, -1, 1, -1, 1, -1];
  const inside = (f, r) => f >= 0 && f < 8 && r >= 0 && r < 8;
  const white = p => p >= P.WP && p <= P.WK;
  const black = p => p >= P.BP && p <= P.BK;
  const pawn = p => p === P.BP || p === P.WP;
  const king = p => p === P.BK || p === P.WK;
  const rook = p => p === P.BR || p === P.WR;
  const bishop = p => p === P.BB || p === P.WB;
  const knight = p => p === P.BN || p === P.WN;
  const queen = p => p === P.BQ || p === P.WQ;
  const belongs = (p, isWhite) => isWhite ? white(p) : black(p);
  const isPlayerTurn = s => s.isPlayerWhite === s.isWhiteTurn;
  const cloneBoard = b => b.map(col => col.slice());
  const pieceFor = (type, isWhite) => (isWhite ? P.WP : P.BP) + type;

  class RNG {
    constructor(seed) { this.x = (Number(seed) >>> 0) || 0x9e3779b9; }
    next() {
      let x = this.x;
      x ^= x << 13; x ^= x >>> 17; x ^= x << 5;
      this.x = x >>> 0;
      return this.x / 0x100000000;
    }
    int(n) { return Math.floor(this.next() * n); }
  }

  function normalizeState(raw) {
    if (!raw || !Array.isArray(raw.board) || raw.board.length !== 8 || raw.board.some(c => !Array.isArray(c) || c.length !== 8))
      throw new Error("state.board must be an 8x8 [file][rank] array");
    const board = raw.board.map(c => c.map(Number));
    if (board.some(c => c.some(p => !Number.isInteger(p) || p < 0 || p > 12)))
      throw new Error("board piece values must be integers 0 through 12");
    const flags = raw.unmovedPawns || Array.from({ length: 8 }, () => Array(8).fill(false));
    if (!Array.isArray(flags) || flags.length !== 8 || flags.some(c => !Array.isArray(c) || c.length !== 8))
      throw new Error("state.unmovedPawns must be an 8x8 [file][rank] array");
    const castling = raw.castling || {};
    const abilities = raw.abilities || {};
    const defaults = {
      canPawnsMoveThreeSpacesInitially: false, canSuperEnPassant: false,
      canRooksMoveLikeBishops: false, canSuperCastle: false,
      canRooksCaptureLikeCannons: false, canKnightsMakeLargeKnightsMove: false,
      canQueensMoveLikeKnights: false, hasTacticalNuke: false,
      hasAnyPieceCanPromote: false, hasStalemateIsVictory: false,
      hasOpponentMustCaptureWhenPossible: false, hasPawnsDestroyCapturingPiece: false
    };
    const getNum = (k, fallback) => raw[k] === undefined || raw[k] === null ? fallback : Number(raw[k]);
    return {
      board, unmovedPawns: flags.map(c => c.map(Boolean)),
      turnCount: getNum("turnCount", 1), hasUsedNuke: !!raw.hasUsedNuke,
      isPlayerWhite: raw.isPlayerWhite !== false, isWhiteTurn: raw.isWhiteTurn !== false,
      previousPawnMoveFileForEnPassant: raw.previousPawnMoveFileForEnPassant == null ? null : Number(raw.previousPawnMoveFileForEnPassant),
      previousPawnMoveRankForEnPassant: raw.previousPawnMoveRankForEnPassant == null ? null : Number(raw.previousPawnMoveRankForEnPassant),
      castling: {
        canWhiteCastleKingside: !!castling.canWhiteCastleKingside,
        canWhiteCastleQueenside: !!castling.canWhiteCastleQueenside,
        canBlackCastleKingside: !!castling.canBlackCastleKingside,
        canBlackCastleQueenside: !!castling.canBlackCastleQueenside
      },
      abilities: Object.fromEntries(Object.keys(defaults).map(k => [k, abilities[k] === undefined ? defaults[k] : !!abilities[k]]))
    };
  }

  function kingSquare(s, color = s.isWhiteTurn) {
    const target = color ? P.WK : P.BK;
    for (let f = 0; f < 8; f++) for (let r = 0; r < 8; r++) if (s.board[f][r] === target) return [f, r];
    throw new Error("king missing from board");
  }

  function threatened(board, s, targetWhite, kf, kr) {
    const a = s.abilities, attackerWhite = !targetWhite;
    const enemyPawn = attackerWhite ? P.WP : P.BP;
    const forward = attackerWhite ? 1 : -1;
    for (const df of [-1, 1]) {
      const f = kf + df, r = kr - forward;
      if (inside(f, r) && board[f][r] === enemyPawn) return true;
    }
    // The player-side Super En Passant may attack an occupied king-adjacent square.
    if (attackerWhite === s.isPlayerWhite && a.canSuperEnPassant) {
      for (const df of [-1, 1]) {
        const f = kf + df, r = kr;
        const landingRank = kr + forward;
        if (inside(f, r) && board[f][r] === enemyPawn && inside(kf, landingRank) &&
            (attackerWhite ? !white(board[kf][landingRank]) : !black(board[kf][landingRank]))) return true;
      }
    }
    const eKing = attackerWhite ? P.WK : P.BK;
    const eRook = attackerWhite ? P.WR : P.BR;
    const eBishop = attackerWhite ? P.WB : P.BB;
    const eQueen = attackerWhite ? P.WQ : P.BQ;
    for (let d = 0; d < 8; d++) {
      let f = kf, r = kr, first = true;
      while (true) {
        f += files[d]; r += ranks[d];
        if (!inside(f, r)) break;
        const p = board[f][r];
        const wasFirst = first;
        first = false;
        if (p === P.E) continue;
        if (wasFirst && p === eKing) return true;
        const diagonal = d >= 4;
        const attackerHasBishopRook = attackerWhite === s.isPlayerWhite && a.canRooksMoveLikeBishops;
        if (diagonal ? (p === eBishop || p === eQueen || (attackerHasBishopRook && p === eRook)) :
          (p === eRook || p === eQueen)) return true;
        // Cannons jump exactly one intervening piece along rank/file rays.
        if (!diagonal && attackerWhite === s.isPlayerWhite && a.canRooksCaptureLikeCannons) {
          let x = f + files[d], y = r + ranks[d];
          while (inside(x, y) && board[x][y] === P.E) {
            x += files[d]; y += ranks[d];
          }
          while (inside(x, y)) {
            if (board[x][y] !== P.E) {
              if (board[x][y] === eRook) return true;
              break;
            }
            x += files[d]; y += ranks[d];
          }
        }
        break;
      }
    }
    const offsets = [[1,2],[1,-2],[-1,2],[-1,-2],[2,1],[2,-1],[-2,1],[-2,-1]];
    if (attackerWhite === s.isPlayerWhite && a.canKnightsMakeLargeKnightsMove)
      offsets.push([1,3],[1,-3],[-1,3],[-1,-3],[3,1],[3,-1],[-3,1],[-3,-1]);
    if (attackerWhite === s.isPlayerWhite && a.canQueensMoveLikeKnights) {
      const q = attackerWhite ? P.WQ : P.BQ;
      for (const [df, dr] of offsets) if (inside(kf + df, kr + dr) && board[kf + df][kr + dr] === q) return true;
    }
    const n = attackerWhite ? P.WN : P.BN;
    for (const [df, dr] of offsets) if (inside(kf + df, kr + dr) && board[kf + df][kr + dr] === n) return true;
    return false;
  }

  function move(isNuke, sf, sr, ef, er, promotion = null) {
    return { isNuke, startingFile: sf, startingRank: sr, endingFile: ef, endingRank: er, promotion };
  }
  function isCastle(m, s) {
    return !m.isNuke && king(s.board[m.startingFile][m.startingRank]) &&
      (Math.abs(m.startingFile - m.endingFile) === 2 || Math.abs(m.startingRank - m.endingRank) === 2);
  }
  function nukedSquares(f, r) {
    const out = [], add = (x, y) => { if (inside(x, y)) out.push([x, y]); };
    add(f - 3, r); add(f + 3, r);
    for (let y = -1; y <= 1; y++) { add(f - 2, r + y); add(f + 2, r + y); }
    for (let y = -2; y <= 2; y++) { add(f - 1, r + y); add(f + 1, r + y); }
    for (let y = -3; y <= 3; y++) add(f, r + y);
    return out;
  }

  function applyMove(s, m) {
    const b = cloneBoard(s.board);
    if (m.isNuke) {
      for (const [f, r] of nukedSquares(m.endingFile, m.endingRank)) b[f][r] = P.E;
    } else {
      const sf = m.startingFile, sr = m.startingRank, ef = m.endingFile, er = m.endingRank;
      const piece = b[sf][sr];
      if (isCastle(m, s)) {
        const df = Math.sign(ef - sf), dr = Math.sign(er - sr);
        let count = 1;
        while (b[sf + df * count][sr + dr * count] !== pieceFor(3, s.isWhiteTurn)) count++;
        b[sf][sr] = P.E;
        const promotionPiece = [3, 1, 2, 4][m.promotion];
        b[sf + df][sr + dr] = m.promotion === null ? pieceFor(3, s.isWhiteTurn) : pieceFor(promotionPiece, s.isWhiteTurn);
        b[sf + 2 * df][sr + 2 * dr] = pieceFor(5, s.isWhiteTurn);
        if (count > 2) b[sf + df * count][sr + dr * count] = P.E;
      } else {
        const pawnDiagonal = pawn(piece) && sf !== ef;
        const dest = b[ef][er];
        const ep = pawnDiagonal && (dest === P.E || (isPlayerTurn(s) && s.abilities.canSuperEnPassant &&
          belongs(b[ef][sr], !s.isWhiteTurn)));
        b[sf][sr] = P.E;
        b[ef][er] = m.promotion === null ? piece : pieceFor([3, 1, 2, 4][m.promotion], s.isWhiteTurn);
        if (!isPlayerTurn(s) && s.abilities.hasPawnsDestroyCapturingPiece &&
            (pawn(dest) || (ep && dest === P.E))) b[ef][er] = P.E;
        if (ep) b[ef][sr] = P.E;
      }
    }
    const unmoved = s.unmovedPawns.map(c => c.slice());
    for (let f = 0; f < 8; f++) for (let r = 0; r < 8; r++)
      if (unmoved[f][r] && b[f][r] !== s.board[f][r]) unmoved[f][r] = false;
    let epf = null, epr = null;
    if (!m.isNuke) {
      const p = s.board[m.startingFile][m.startingRank];
      const two = pawn(p) && m.startingFile === m.endingFile && Math.abs(m.startingRank - m.endingRank) === 2;
      const fromInitialRank = m.startingRank === 1 || m.startingRank === 6;
      if (two && (fromInitialRank || !isPlayerTurn(s))) { epf = m.startingFile; epr = m.endingRank; }
    }
    const c = { ...s.castling };
    c.canWhiteCastleKingside = c.canWhiteCastleKingside && b[4][0] === P.WK && b[7][0] === P.WR;
    c.canWhiteCastleQueenside = c.canWhiteCastleQueenside && b[4][0] === P.WK && b[0][0] === P.WR;
    c.canBlackCastleKingside = c.canBlackCastleKingside && b[4][7] === P.BK && b[7][7] === P.BR;
    c.canBlackCastleQueenside = c.canBlackCastleQueenside && b[4][7] === P.BK && b[0][7] === P.BR;
    return { ...s, board: b, unmovedPawns: unmoved, turnCount: s.turnCount + 1,
      hasUsedNuke: s.hasUsedNuke || m.isNuke, isWhiteTurn: !s.isWhiteTurn,
      previousPawnMoveFileForEnPassant: epf, previousPawnMoveRankForEnPassant: epr, castling: c };
  }

  function generateMoves(s) {
    const [kf, kr] = kingSquare(s), side = s.isWhiteTurn;
    const ownPiece = p => belongs(p, side), opponentPiece = p => belongs(p, !side);
    const out = [], a = s.abilities, playerTurn = isPlayerTurn(s);
    const safeAdd = (sf, sr, ef, er, p, capture = s.board[ef][er] !== P.E, customBoard = null) => {
      const b = customBoard || cloneBoard(s.board);
      if (!customBoard) { b[ef][er] = (!playerTurn && a.hasPawnsDestroyCapturingPiece && pawn(b[ef][er])) ? P.E : (side ? P.WR : P.BR); b[sf][sr] = P.E; }
      if (threatened(b, s, side, kf === sf && kr === sr ? ef : kf, kf === sf && kr === sr ? er : kr)) return;
      const promotes = (pawn(p) && er === (side ? 7 : 0)) ||
        (playerTurn && a.hasAnyPieceCanPromote && !pawn(p) && !king(p) && er === (side ? 7 : 0));
      if (promotes) for (let pt = 0; pt < 4; pt++) out.push({ move: move(false, sf, sr, ef, er, pt), capture });
      else out.push({ move: move(false, sf, sr, ef, er), capture });
    };
    const pushLeaper = (f, r, sf, sr, p) => {
      if (inside(f, r) && !ownPiece(s.board[f][r]))
        safeAdd(sf, sr, f, r, p);
    };
    const knightOffsets = [[1,2],[1,-2],[-1,2],[-1,-2],[2,1],[2,-1],[-2,1],[-2,-1]];
    const bigKnightOffsets = [[1,3],[1,-3],[-1,3],[-1,-3],[3,1],[3,-1],[-3,1],[-3,-1]];
    for (let f = 0; f < 8; f++) for (let r = 0; r < 8; r++) {
      const p = s.board[f][r];
      if (!ownPiece(p)) continue;
      if (pawn(p)) {
        const dr = side ? 1 : -1, nr = r + dr;
        if (inside(f, nr) && s.board[f][nr] === P.E) {
          safeAdd(f, r, f, nr, p, false);
          const nn = r + 2 * dr, nnn = r + 3 * dr;
          if (s.unmovedPawns[f][r] && inside(f, nn) && s.board[f][nn] === P.E) {
            safeAdd(f, r, f, nn, p, false);
            if (playerTurn && a.canPawnsMoveThreeSpacesInitially && inside(f, nnn) && s.board[f][nnn] === P.E)
              safeAdd(f, r, f, nnn, p, false);
          }
        }
        for (const df of [-1, 1]) {
          const ef = f + df, er = r + dr;
          if (!inside(ef, er)) continue;
          const dest = s.board[ef][er], adjacent = s.board[ef][r];
          if (ownPiece(dest)) continue;
          let takeEP = false, didCapturePawn = pawn(dest);
          if (playerTurn && a.canSuperEnPassant) {
            if (!opponentPiece(dest) && !opponentPiece(adjacent)) continue;
            takeEP = opponentPiece(adjacent);
            didCapturePawn = (takeEP && pawn(adjacent)) || pawn(dest);
          } else if (s.previousPawnMoveFileForEnPassant === ef && s.previousPawnMoveRankForEnPassant === r &&
              pawn(adjacent) && dest === P.E) {
            takeEP = true; didCapturePawn = true;
          } else if (!opponentPiece(dest)) continue;
          const b = cloneBoard(s.board); b[f][r] = P.E;
          if (takeEP) b[ef][r] = P.E;
          b[ef][er] = (!playerTurn && a.hasPawnsDestroyCapturingPiece && didCapturePawn) ? P.E : (side ? P.WR : P.BR);
          if (!threatened(b, s, side, kf, kr)) {
            if (er === (side ? 7 : 0)) for (let pt = 0; pt < 4; pt++) out.push({ move: move(false, f, r, ef, er, pt), capture: true });
            else out.push({ move: move(false, f, r, ef, er), capture: true });
          }
        }
        continue;
      }
      if (king(p)) {
        for (let df = -1; df <= 1; df++) for (let dr = -1; dr <= 1; dr++)
          if (df || dr) pushLeaper(f + df, r + dr, f, r, p);
        if (playerTurn && a.canSuperCastle) {
          for (const [df, dr] of [[1,0],[-1,0],[0,1],[0,-1]]) {
            let x = f, y = r, count = 0;
            while (true) {
              x += df; y += dr; count++;
              if (!inside(x, y)) break;
              if (s.board[x][y] === pieceFor(3, side)) {
                const targetFile = f + 2 * df, targetRank = r + 2 * dr;
                if (inside(targetFile, targetRank) &&
                    (count !== 1 || s.board[targetFile][targetRank] === P.E)) {
                  const ib = cloneBoard(s.board); ib[f][r] = P.E; ib[f + df][r + dr] = pieceFor(5, side);
                  const nb = cloneBoard(s.board); nb[f][r] = P.E; nb[x][y] = P.E;
                  nb[f + df][r + dr] = pieceFor(3, side); nb[targetFile][targetRank] = pieceFor(5, side);
                  if (!threatened(s.board, s, side, f, r) &&
                      !threatened(ib, s, side, f + df, r + dr) &&
                      !threatened(nb, s, side, targetFile, targetRank)) {
                    if (a.hasAnyPieceCanPromote && r === (side ? 7 : 0) && targetRank === r)
                      for (let pt = 0; pt < 4; pt++) out.push({ move: move(false, f, r, targetFile, targetRank, pt), capture: false });
                    else out.push({ move: move(false, f, r, targetFile, targetRank), capture: false });
                  }
                }
                break;
              }
              if (s.board[x][y] !== P.E) break;
            }
          }
        } else {
          const back = side ? 0 : 7, rights = side ? s.castling : {
            canWhiteCastleKingside: s.castling.canBlackCastleKingside, canWhiteCastleQueenside: s.castling.canBlackCastleQueenside
          };
          for (const ks of [true, false]) {
            const allowed = side ? (ks ? rights.canWhiteCastleKingside : rights.canWhiteCastleQueenside) :
              (ks ? s.castling.canBlackCastleKingside : s.castling.canBlackCastleQueenside);
            const rookFile = ks ? 7 : 0, mid = ks ? 5 : 3, end = ks ? 6 : 2;
            if (!allowed || s.board[4][back] !== pieceFor(5, side) || s.board[rookFile][back] !== pieceFor(3, side)) continue;
            const clear = ks ? s.board[5][back] === P.E && s.board[6][back] === P.E :
              s.board[3][back] === P.E && s.board[2][back] === P.E && s.board[1][back] === P.E;
            if (!clear) continue;
            const ib = cloneBoard(s.board); ib[4][back] = P.E; ib[mid][back] = pieceFor(5, side);
            const nb = cloneBoard(s.board); nb[4][back] = P.E; nb[mid][back] = pieceFor(3, side); nb[end][back] = pieceFor(5, side); nb[rookFile][back] = P.E;
            if (!threatened(s.board, s, side, 4, back) && !threatened(ib, s, side, mid, back) && !threatened(nb, s, side, end, back))
              out.push({ move: move(false, f, r, end, back), capture: false });
          }
        }
        continue;
      }
      if (knight(p) || (queen(p) && playerTurn && a.canQueensMoveLikeKnights)) {
        for (const [df, dr] of knightOffsets) pushLeaper(f + df, r + dr, f, r, p);
        if (playerTurn && a.canKnightsMakeLargeKnightsMove)
          for (const [df, dr] of bigKnightOffsets) pushLeaper(f + df, r + dr, f, r, p);
      }
      if (rook(p) || queen(p) || bishop(p)) {
        const dirs = [];
        if (rook(p) || queen(p)) dirs.push([1,0],[-1,0],[0,1],[0,-1]);
        if (bishop(p) || queen(p) || (rook(p) && playerTurn && a.canRooksMoveLikeBishops))
          dirs.push([1,1],[1,-1],[-1,1],[-1,-1]);
        for (const [df, dr] of dirs) {
          let x = f, y = r;
          while (true) {
            x += df; y += dr;
            if (!inside(x, y)) break;
            const d = s.board[x][y];
            if (!ownPiece(d)) {
              safeAdd(f, r, x, y, p);
            }
            if (d !== P.E) {
              if (rook(p) && playerTurn && a.canRooksCaptureLikeCannons && !(df && dr)) {
                let cx = x, cy = y;
                while (true) {
                  cx += df; cy += dr;
                  if (!inside(cx, cy)) break;
                  if (s.board[cx][cy] !== P.E) {
                    if (opponentPiece(s.board[cx][cy])) safeAdd(f, r, cx, cy, p);
                    break;
                  }
                }
              }
              break;
            }
          }
        }
      }
    }
    if (playerTurn && a.hasTacticalNuke && !s.hasUsedNuke && s.turnCount > 10) {
      for (let f = 0; f < 8; f++) for (let r = 0; r < 8; r++) {
        const area = nukedSquares(f, r);
        if (area.some(([x, y]) => king(s.board[x][y]))) continue;
        const b = cloneBoard(s.board);
        for (const [x, y] of area) b[x][y] = P.E;
        if (!threatened(b, s, side, kf, kr)) out.push({ move: move(true, null, null, f, r), capture: false });
      }
    }
    if (!playerTurn && a.hasOpponentMustCaptureWhenPossible && out.some(x => x.capture))
      return out.filter(x => x.capture).map(x => x.move);
    return out.map(x => x.move);
  }

  function status(s, moves) {
    if (moves.length) return 0;
    const [kf, kr] = kingSquare(s);
    if (threatened(s.board, s, s.isWhiteTurn, kf, kr)) return s.isWhiteTurn ? 2 : 1;
    return s.abilities.hasStalemateIsVictory ? (s.isPlayerWhite ? 1 : 2) : 3;
  }

  function evaluate(s, aiWhite, earlyWeights) {
    let ws = 0, bs = 0;
    for (let f = 0; f < 8; f++) for (let r = 0; r < 8; r++) {
      const p = s.board[f][r];
      if (p === P.E) continue;
      let v = earlyWeights ? earlyWeights[p % 6] : VALUES[p];
      if (pawn(p)) v += 10 * (white(p) ? r - 1 : 6 - r);
      if (white(p)) ws += v; else bs += v;
    }
    let score = ws > bs ? Math.trunc(ws * 10000 / bs) : bs > ws ? -Math.trunc(bs * 10000 / ws) : 0;
    return aiWhite ? score : -score;
  }

  async function chooseBestMove(raw, seed = 1, debug = false, progress = () => {}) {
    const s = normalizeState(raw), rng = new RNG(seed);
    const legal = generateMoves(s);
    const st = status(s, legal);
    if (st !== 0) throw new Error(st === 3 ? "No legal moves (stalemate)" : "No legal moves (checkmate)");
    const aiWhite = !s.isPlayerWhite;
    const early = !debug && s.turnCount > 4 && s.turnCount <= 20;
    const pieceWeights = early
      ? [70 + rng.int(61), 200 + rng.int(201), 200 + rng.int(201), 400 + rng.int(201), 800 + rng.int(201), 300 + rng.int(201)]
      : null;
    let best = legal[rng.int(legal.length)], depth = 0;
    if (debug || s.turnCount <= 4 || legal.length === 1) {
      progress(best, depth, true);
      return { move: best, depth, complete: true };
    }
    progress(best, depth, false);
    // Let the worker flush the fallback to the page before starting CPU-bound search.
    await new Promise(resolve => setTimeout(resolve, 0));
    const start = Date.now(), limit = 1300;
    let nodes = 0, aborted = false;
    const negInfinity = -Number.MAX_SAFE_INTEGER;
    function search(node, remaining, alpha, beta, maximizing) {
      if ((++nodes & 31) === 0 && Date.now() - start >= limit) { aborted = true; return evaluate(node, aiWhite, early ? pieceWeights : null); }
      if (remaining <= 0) return evaluate(node, aiWhite, early ? pieceWeights : null);
      const moves = generateMoves(node);
      const stt = status(node, moves);
      if (stt !== 0) {
        if (stt === 1) return aiWhite ? 10000000 + remaining : -10000000 - remaining;
        if (stt === 2) return aiWhite ? -10000000 - remaining : 10000000 + remaining;
        return 0;
      }
      let bestScore = maximizing ? negInfinity : -negInfinity;
      for (const m of moves) {
        const score = search(applyMove(node, m), remaining - 1, alpha, beta, !maximizing);
        if (maximizing) { if (score > bestScore) bestScore = score; alpha = Math.max(alpha, bestScore); }
        else { if (score < bestScore) bestScore = score; beta = Math.min(beta, bestScore); }
        if (beta <= alpha || aborted) break;
      }
      return bestScore;
    }
    // The AI begins the root ply; equal-valued moves retain seeded random order.
    let ordered = legal.slice();
    for (let i = ordered.length - 1; i > 0; i--) { const j = rng.int(i + 1); [ordered[i], ordered[j]] = [ordered[j], ordered[i]]; }
    if (early) {
      ordered = ordered.slice(0, Math.max(1, Math.floor(ordered.length * 3 / 4)));
    } else {
      const priority = [], other = [];
      for (const m of ordered) {
        const isPawnMove = !m.isNuke && pawn(s.board[m.startingFile][m.startingRank]);
        const isCapture = !m.isNuke && !isCastle(m, s) &&
          (s.board[m.endingFile][m.endingRank] !== P.E ||
            (pawn(s.board[m.startingFile][m.startingRank]) && m.startingFile !== m.endingFile));
        (isPawnMove || isCapture ? priority : other).push(m);
      }
      ordered = priority.concat(other);
    }
    const maxDepth = 50;
    for (let d = 2; d <= maxDepth; d += 2) {
      if (Date.now() - start >= limit) break;
      let chosen = best, chosenScore = negInfinity, a = negInfinity, b = -negInfinity;
      aborted = false;
      for (const m of ordered) {
        const v = search(applyMove(s, m), d - 1, a, b, false);
        if (v > chosenScore) { chosenScore = v; chosen = m; }
        a = Math.max(a, chosenScore);
        if (aborted) break;
      }
      if (!aborted) { best = chosen; depth = d; progress(best, depth, false); }
      else break;
    }
    progress(best, depth, true);
    return { move: best, depth, complete: true };
  }

  const api = { normalizeState, generateMoves, applyMove, nukedSquares, threatened, chooseBestMove, pieces: P };
  if (typeof module !== "undefined" && module.exports) module.exports = api;
  if (root && typeof root.postMessage === "function" && typeof root.document === "undefined") {
    root.onmessage = async event => {
      const request = event.data;
      if (!request || request.type !== "search") return;
      const id = request.id;
      try {
        await chooseBestMove(request.state, request.seed, !!request.debug,
          (m, depth, complete) => root.postMessage({ type: "result", id, move: m, depth, complete }));
      } catch (e) {
        root.postMessage({ type: "error", id, message: e && e.message ? e.message : String(e) });
      }
    };
  }
})(typeof self !== "undefined" ? self : globalThis);
