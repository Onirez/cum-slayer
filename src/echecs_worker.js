'use strict';
// Worker jetable de src/echecs_ai.js : calcule un coup et le renvoie.
const { parentPort, workerData } = require('worker_threads');
const { bestMove } = require('./echecs_ai');

parentPort.postMessage(bestMove(workerData.fen, workerData.level));
