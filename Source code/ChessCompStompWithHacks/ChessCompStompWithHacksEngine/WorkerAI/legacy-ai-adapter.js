(function () {
	"use strict";

	var originalDefine = Bridge.define;
	if (!originalDefine)
		return;

	Bridge.define = function (name, definition) {
		if (name === "ChessCompStompWithHacksEngine.CompositeAI") {
			definition.ctors.ctor = function (gameState, timer, random, logger, useDebugAI) {
				this.$initialize();
				this.startTimeMicroSeconds = timer.DTLibrary$ITimer$GetNumberOfMicroSeconds();
				this.underlyingAI = window.ChessAIWorkerHost.createAI(gameState, timer, random, logger, useDebugAI);
			};
		} else if (name === "ChessCompStompWithHacksEngine.AIPondering") {
			definition.methods.GetAIForGameState = function (gameState) {
				return new window.ChessCompStompWithHacksEngine.CompositeAI(
					gameState,
					this.timer,
					this.random,
					this.ponderingLogger,
					this.useDebugAI);
			};
			definition.methods.CalculateBestMove = function () {};
		}

		return originalDefine.apply(this, arguments);
	};
})();
