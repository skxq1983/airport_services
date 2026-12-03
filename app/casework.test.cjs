'use strict';

const { test } = require('node:test');
const { cases } = require('./case-scenarios.cjs');

for (const [id, requirements, name, run] of cases) {
  test(id + ' ' + requirements + ' ' + name, run);
}
