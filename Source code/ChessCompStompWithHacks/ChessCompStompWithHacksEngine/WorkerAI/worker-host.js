(function () {
	"use strict";

	var scriptUrl = document.currentScript.src;
	var workerUrl = new URL("chess-ai-worker.js", scriptUrl);
	var worker = null;
	var results = Object.create(null);
	var errors = Object.create(null);
	var active = Object.create(null);
	var nextAdapterId = 0;

	function ensureWorker() {
		if (worker)
			return worker;

		worker = new Worker(workerUrl);
		worker.addEventListener("message", function (event) {
		var message = event.data;
		if (!message || typeof message.id !== "number")
			return;

		if (message.type === "error") {
			errors[message.id] = message.message || "Unknown worker error.";
			return;
		}

		if (message.type === "result")
			results[message.id] = message;
		});

		worker.addEventListener("error", function (event) {
			var message = event.message || "The worker could not run.";
			Object.keys(active).forEach(function (id) {
				errors[id] = message;
			});
		});
		return worker;
	}

	window.ChessAIWorkerHost = {
		isAvailable: function () {
			return typeof Worker !== "undefined";
		},
		start: function (id, serializedState, seed, debug) {
			try {
				active[id] = true;
				ensureWorker().postMessage({
					type: "search",
					id: id,
					state: JSON.parse(serializedState),
					seed: seed,
					debug: debug
				});
				return true;
			} catch (error) {
				errors[id] = error.message || String(error);
				return false;
			}
		},
		hasMove: function (id) {
			return !!(results[id] && results[id].move);
		},
		getDepth: function (id) {
			return results[id] ? results[id].depth : 0;
		},
		isComplete: function (id) {
			return !!(results[id] && results[id].complete);
		},
		getError: function (id) {
			return errors[id] || null;
		},
		getMoveProperty: function (id, property) {
			var move = results[id] && results[id].move;
			if (!move)
				return property === "hasPromotion" ? false : null;
			if (property === "hasPromotion")
				return move.promotion !== null && move.promotion !== undefined;
			return move[property];
		},
		getMoveKey: function (id) {
			var move = results[id] && results[id].move;
			return move ? JSON.stringify(move) : null;
		},
		release: function (id) {
			delete active[id];
			delete errors[id];
			delete results[id];
		},
		createAI: function (gameState, timer, random, logger, debug) {
			var id = nextAdapterId++;
			var startTime = timer.DTLibrary$ITimer$GetNumberOfMicroSeconds();
			var board = [], unmovedPawns = [];

			for (var file = 0; file < 8; file++) {
				board[file] = [];
				unmovedPawns[file] = [];
				for (var rank = 0; rank < 8; rank++) {
					board[file][rank] = gameState.Board.GetPiece$1(file, rank);
					unmovedPawns[file][rank] = gameState.UnmovedPawns.HasUnmovedPawn(file, rank);
				}
			}

			var castling = gameState.Castling;
			var abilities = gameState.Abilities;
			var state = {
				board: board,
				unmovedPawns: unmovedPawns,
				turnCount: gameState.TurnCount,
				hasUsedNuke: gameState.HasUsedNuke,
				isPlayerWhite: gameState.IsPlayerWhite,
				isWhiteTurn: gameState.IsWhiteTurn,
				previousPawnMoveFileForEnPassant: gameState.PreviousPawnMoveFileForEnPassant,
				previousPawnMoveRankForEnPassant: gameState.PreviousPawnMoveRankForEnPassant,
				castling: {
					canWhiteCastleKingside: castling.CanWhiteCastleKingside,
					canWhiteCastleQueenside: castling.CanWhiteCastleQueenside,
					canBlackCastleKingside: castling.CanBlackCastleKingside,
					canBlackCastleQueenside: castling.CanBlackCastleQueenside
				},
				abilities: {
					canPawnsMoveThreeSpacesInitially: abilities.CanPawnsMoveThreeSpacesInitially,
					canSuperEnPassant: abilities.CanSuperEnPassant,
					canRooksMoveLikeBishops: abilities.CanRooksMoveLikeBishops,
					canSuperCastle: abilities.CanSuperCastle,
					canRooksCaptureLikeCannons: abilities.CanRooksCaptureLikeCannons,
					canKnightsMakeLargeKnightsMove: abilities.CanKnightsMakeLargeKnightsMove,
					canQueensMoveLikeKnights: abilities.CanQueensMoveLikeKnights,
					hasTacticalNuke: abilities.HasTacticalNuke,
					hasAnyPieceCanPromote: abilities.HasAnyPieceCanPromote,
					hasStalemateIsVictory: abilities.HasStalemateIsVictory,
					hasOpponentMustCaptureWhenPossible: abilities.HasOpponentMustCaptureWhenPossible,
					hasPawnsDestroyCapturingPiece: abilities.HasPawnsDestroyCapturingPiece
				}
			};

			if (!this.start(id, JSON.stringify(state), Date.now(), debug))
				throw new Error("The TypeScript chess AI worker could not start a search.");

			function throwIfFailed() {
				var error = window.ChessAIWorkerHost.getError(id);
				if (error)
					throw new Error("The TypeScript chess AI worker failed: " + error);
			}

			function getMove() {
				throwIfFailed();
				if (!window.ChessAIWorkerHost.hasMove(id))
					throw new Error("The TypeScript chess AI worker has not produced a move.");

				var isNuke = window.ChessAIWorkerHost.getMoveProperty(id, "isNuke");
				var endingFile = window.ChessAIWorkerHost.getMoveProperty(id, "endingFile");
				var endingRank = window.ChessAIWorkerHost.getMoveProperty(id, "endingRank");
				var move;
				if (isNuke) {
					move = ChessCompStompWithHacksEngine.Move.TacticalNukeMove(endingFile, endingRank);
				} else {
					var startingFile = window.ChessAIWorkerHost.getMoveProperty(id, "startingFile");
					var startingRank = window.ChessAIWorkerHost.getMoveProperty(id, "startingRank");
					var promotion = window.ChessAIWorkerHost.getMoveProperty(id, "promotion");
					move = promotion === null || promotion === undefined
						? ChessCompStompWithHacksEngine.Move.NormalMove(startingFile, startingRank, endingFile, endingRank)
						: ChessCompStompWithHacksEngine.Move.PromotionMove(startingFile, startingRank, endingFile, endingRank, promotion);
				}

				var moveKey = window.ChessAIWorkerHost.getMoveKey(id);
				if (moveKey !== lastLoggedMove) {
					lastLoggedMove = moveKey;
					logger.DTLibrary$IDTLogger$WriteLine$1(
						"TypeScript worker found a move at depth " + window.ChessAIWorkerHost.getDepth(id) + ".");
				}
				return move;
			}

			var lastLoggedMove = null;
			var ai = {
				GetStartTimeMicroSeconds: function () { return startTime; },
				GetBestMoveFoundSoFar: function () {
					var move = getMove();
					window.ChessAIWorkerHost.release(id);
					return move;
				},
				GetDepthOfBestMoveFoundSoFar: function () {
					throwIfFailed();
					return window.ChessAIWorkerHost.getDepth(id);
				},
				HasFinishedCalculation: function () {
					throwIfFailed();
					return window.ChessAIWorkerHost.isComplete(id);
				},
				CalculateBestMove: function () {},
				Release: function () { window.ChessAIWorkerHost.release(id); }
			};
			ai["ChessCompStompWithHacksEngine$IChessAI$GetStartTimeMicroSeconds"] = ai.GetStartTimeMicroSeconds;
			ai["ChessCompStompWithHacksEngine$IChessAI$GetBestMoveFoundSoFar"] = ai.GetBestMoveFoundSoFar;
			ai["ChessCompStompWithHacksEngine$IChessAI$GetDepthOfBestMoveFoundSoFar"] = ai.GetDepthOfBestMoveFoundSoFar;
			ai["ChessCompStompWithHacksEngine$IChessAI$HasFinishedCalculation"] = ai.HasFinishedCalculation;
			ai["ChessCompStompWithHacksEngine$IChessAI$CalculateBestMove"] = ai.CalculateBestMove;
			return ai;
		}
	};
})();
