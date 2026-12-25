namespace ChessCompStompWithHacksEngine
{
	using Bridge;
	using DTLibrary;
	using System;
	using System.Text;

	public class TypeScriptWorkerAI : IChessAI
	{
		private static int nextWorkerId;

		private readonly int workerId;
		private readonly long startTimeMicroSeconds;
		private readonly IDTLogger logger;
		private string lastLoggedMove;

		public TypeScriptWorkerAI(GameState gameState, ITimer timer, IDTRandom random, IDTLogger logger, bool useDebugAI)
		{
			this.startTimeMicroSeconds = timer.GetNumberOfMicroSeconds();
			this.logger = logger;
			this.workerId = nextWorkerId++;

			if (!Script.Eval<bool>("window.ChessAIWorkerHost && window.ChessAIWorkerHost.isAvailable()"))
				throw new Exception("The TypeScript chess AI worker is unavailable.");

			int seed = random.NextInt(int.MaxValue);
			string stateJson = SerializeGameState(gameState);
			string startCall = "window.ChessAIWorkerHost.start(" + this.workerId.ToStringCultureInvariant()
				+ ", " + QuoteJavaScriptString(stateJson)
				+ ", " + seed.ToStringCultureInvariant()
				+ ", " + (useDebugAI ? "true" : "false") + ")";

			if (!Script.Eval<bool>(startCall))
				throw new Exception("The TypeScript chess AI worker could not start a search.");
		}

		public long GetStartTimeMicroSeconds()
		{
			return this.startTimeMicroSeconds;
		}

		public Move GetBestMoveFoundSoFar()
		{
			this.ThrowIfWorkerFailed();

			if (!Script.Eval<bool>(this.GetHostCall("hasMove")))
				throw new Exception("The TypeScript chess AI worker has not produced a move.");

			bool isNuke = Script.Eval<bool>(this.GetMoveCall("isNuke"));
			int endingFile = Script.Eval<int>(this.GetMoveCall("endingFile"));
			int endingRank = Script.Eval<int>(this.GetMoveCall("endingRank"));
			Move move;

			if (isNuke)
			{
				move = Move.TacticalNukeMove(file: endingFile, rank: endingRank);
			}
			else
			{
				int startingFile = Script.Eval<int>(this.GetMoveCall("startingFile"));
				int startingRank = Script.Eval<int>(this.GetMoveCall("startingRank"));
				if (Script.Eval<bool>(this.GetMoveCall("hasPromotion")))
				{
					int promotion = Script.Eval<int>(this.GetMoveCall("promotion"));
					move = Move.PromotionMove(
						startingFile: startingFile,
						startingRank: startingRank,
						endingFile: endingFile,
						endingRank: endingRank,
						promotion: (Move.PromotionType)promotion);
				}
				else
				{
					move = Move.NormalMove(
						startingFile: startingFile,
						startingRank: startingRank,
						endingFile: endingFile,
						endingRank: endingRank);
				}
			}

			string moveKey = Script.Eval<string>(this.GetHostCall("getMoveKey"));
			if (moveKey != this.lastLoggedMove)
			{
				this.lastLoggedMove = moveKey;
				int depth = this.GetDepthOfBestMoveFoundSoFar();
				this.logger.WriteLine("TypeScript worker found a move at depth " + depth.ToStringCultureInvariant() + ".");
			}

			return move;
		}

		public int GetDepthOfBestMoveFoundSoFar()
		{
			this.ThrowIfWorkerFailed();
			return Script.Eval<int>(this.GetHostCall("getDepth"));
		}

		public bool HasFinishedCalculation()
		{
			this.ThrowIfWorkerFailed();
			return Script.Eval<bool>(this.GetHostCall("isComplete"));
		}

		public void CalculateBestMove(int millisecondsToThink)
		{
			// The worker searches independently while the main thread continues rendering.
		}

		public void Release()
		{
			Script.Eval<bool>("window.ChessAIWorkerHost.release(" + this.workerId.ToStringCultureInvariant() + "); true");
		}

		private void ThrowIfWorkerFailed()
		{
			string error = Script.Eval<string>(this.GetHostCall("getError"));
			if (error != null)
				throw new Exception("The TypeScript chess AI worker failed: " + error);
		}

		private string GetHostCall(string method)
		{
			return "window.ChessAIWorkerHost." + method + "(" + this.workerId.ToStringCultureInvariant() + ")";
		}

		private string GetMoveCall(string property)
		{
			return "window.ChessAIWorkerHost.getMoveProperty(" + this.workerId.ToStringCultureInvariant() + ", '" + property + "')";
		}

		private static string QuoteJavaScriptString(string value)
		{
			return "'" + value.Replace("\\", "\\\\").Replace("'", "\\'").Replace("\r", "\\r").Replace("\n", "\\n") + "'";
		}

		private static string SerializeGameState(GameState gameState)
		{
			StringBuilder json = new StringBuilder();
			json.Append("{\"board\":[");
			for (int file = 0; file < 8; file++)
			{
				if (file > 0)
					json.Append(',');
				json.Append('[');
				for (int rank = 0; rank < 8; rank++)
				{
					if (rank > 0)
						json.Append(',');
					json.Append(((int)gameState.Board.GetPiece(file, rank)).ToStringCultureInvariant());
				}
				json.Append(']');
			}

			json.Append("],\"unmovedPawns\":[");
			for (int file = 0; file < 8; file++)
			{
				if (file > 0)
					json.Append(',');
				json.Append('[');
				for (int rank = 0; rank < 8; rank++)
				{
					if (rank > 0)
						json.Append(',');
					json.Append(gameState.UnmovedPawns.HasUnmovedPawn(file, rank) ? "true" : "false");
				}
				json.Append(']');
			}

			json.Append("],\"turnCount\":").Append(gameState.TurnCount.ToStringCultureInvariant())
				.Append(",\"hasUsedNuke\":").Append(gameState.HasUsedNuke ? "true" : "false")
				.Append(",\"isPlayerWhite\":").Append(gameState.IsPlayerWhite ? "true" : "false")
				.Append(",\"isWhiteTurn\":").Append(gameState.IsWhiteTurn ? "true" : "false")
				.Append(",\"previousPawnMoveFileForEnPassant\":");
			AppendNullableInt(json, gameState.PreviousPawnMoveFileForEnPassant);
			json.Append(",\"previousPawnMoveRankForEnPassant\":");
			AppendNullableInt(json, gameState.PreviousPawnMoveRankForEnPassant);

			GameState.CastlingRights castling = gameState.Castling;
			json.Append(",\"castling\":{\"canWhiteCastleKingside\":").Append(castling.CanWhiteCastleKingside ? "true" : "false")
				.Append(",\"canWhiteCastleQueenside\":").Append(castling.CanWhiteCastleQueenside ? "true" : "false")
				.Append(",\"canBlackCastleKingside\":").Append(castling.CanBlackCastleKingside ? "true" : "false")
				.Append(",\"canBlackCastleQueenside\":").Append(castling.CanBlackCastleQueenside ? "true" : "false")
				.Append("},\"abilities\":{");

			GameState.PlayerAbilities abilities = gameState.Abilities;
			json.Append("\"canPawnsMoveThreeSpacesInitially\":").Append(abilities.CanPawnsMoveThreeSpacesInitially ? "true" : "false")
				.Append(",\"canSuperEnPassant\":").Append(abilities.CanSuperEnPassant ? "true" : "false")
				.Append(",\"canRooksMoveLikeBishops\":").Append(abilities.CanRooksMoveLikeBishops ? "true" : "false")
				.Append(",\"canSuperCastle\":").Append(abilities.CanSuperCastle ? "true" : "false")
				.Append(",\"canRooksCaptureLikeCannons\":").Append(abilities.CanRooksCaptureLikeCannons ? "true" : "false")
				.Append(",\"canKnightsMakeLargeKnightsMove\":").Append(abilities.CanKnightsMakeLargeKnightsMove ? "true" : "false")
				.Append(",\"canQueensMoveLikeKnights\":").Append(abilities.CanQueensMoveLikeKnights ? "true" : "false")
				.Append(",\"hasTacticalNuke\":").Append(abilities.HasTacticalNuke ? "true" : "false")
				.Append(",\"hasAnyPieceCanPromote\":").Append(abilities.HasAnyPieceCanPromote ? "true" : "false")
				.Append(",\"hasStalemateIsVictory\":").Append(abilities.HasStalemateIsVictory ? "true" : "false")
				.Append(",\"hasOpponentMustCaptureWhenPossible\":").Append(abilities.HasOpponentMustCaptureWhenPossible ? "true" : "false")
				.Append(",\"hasPawnsDestroyCapturingPiece\":").Append(abilities.HasPawnsDestroyCapturingPiece ? "true" : "false")
				.Append("}}");

			return json.ToString();
		}

		private static void AppendNullableInt(StringBuilder json, int? value)
		{
			if (value.HasValue)
				json.Append(value.Value.ToStringCultureInvariant());
			else
				json.Append("null");
		}
	}
}
