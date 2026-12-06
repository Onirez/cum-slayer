'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const scratch = fs.mkdtempSync(path.join(os.tmpdir(), 'deploy-fly-test-'));
const fakeCli = path.join(scratch, 'fake-flyctl');
const calls = path.join(scratch, 'calls');
const script = path.join(__dirname, '../deploy/fly/deploy-fly.sh');

const mock = String.raw`#!/usr/bin/env bash
set -eu
printf '%s\n' "$*" >> "$FLY_TEST_CALLS"
case "$1 $2" in
  "auth whoami") ;;
  "status -a") echo started ;;
  "volumes list") echo '[{"Name":"bridge_data"}]' ;;
  "releases -a") echo '[{"Version":1}]' ;;
  "deploy "*) echo Remote builder fly-builder-current ready ;;
  "apps list")
    [[ "$*" == "apps list --org mock-org --json" ]] || exit 2
    [[ "$FLY_TEST_INVENTORY" == ok ]] || exit 3
    echo '[{"Name":"fly-builder-existing"},{"Name":"fly-builder-current"},{"Name":"other-app"}]' ;;
  "machines list") echo '[{"id":"machine"}]' ;;
  *) exit 99 ;;
esac
`;

function deploy(inventory) {
  fs.writeFileSync(calls, '');
  const run = spawnSync('bash', [script, '--deploy'], {
    encoding: 'utf8',
    timeout: 10_000,
    env: { ...process.env, FLYCTL_BIN: fakeCli, FLY_APP: 'mock-app', FLY_ORG: 'mock-org',
      FLY_VOLUME: 'bridge_data', FLY_TEST_CALLS: calls, FLY_TEST_INVENTORY: inventory },
  });
  assert.equal(run.status, 0, run.stderr || run.error);
  const commands = fs.readFileSync(calls, 'utf8').trim().split('\n');
  assert.ok(commands.some((line) => line.startsWith('deploy ') && line.includes('--ha=false')));
  assert.deepEqual(commands.filter((line) => line.startsWith('apps ')), ['apps list --org mock-org --json']);
  return run.stdout;
}

try {
  fs.writeFileSync(fakeCli, mock, { mode: 0o700 });
  const output = deploy('ok');
  assert.match(output, /fly-builder-existing/);
  assert.match(output, /fly-builder-current/);
  assert.doesNotMatch(output, /other-app/);
  assert.match(deploy('unavailable'), /Could not check remote builders/);
  console.log('deploy fly tests passed');
} finally {
  fs.rmSync(fakeCli, { force: true });
  fs.rmSync(calls, { force: true });
  fs.rmdirSync(scratch);
}
