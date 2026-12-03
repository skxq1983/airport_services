'use strict';
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const root = path.resolve(__dirname, '..');
const manifest = JSON.parse(fs.readFileSync(path.join(root, 'manifest.json'), 'utf8'));
async function check() {
  const errors = [];
  for (const item of manifest.files) {
    if (
      path.isAbsolute(item.path) ||
      item.path.split(/[\\/]/).some((x) => x === '..' || x === '.')
    ) {
      errors.push('invalid manifest path');
      continue;
    }
    const file = path.join(root, ...item.path.split('/'));
    try {
      const hash = crypto.createHash('sha256');
      for await (const chunk of fs.createReadStream(file)) hash.update(chunk);
      if (hash.digest('hex') !== item.sha256 || fs.statSync(file).size !== item.bytes)
        errors.push(item.path);
    } catch {
      errors.push(item.path);
    }
  }
  process.stdout.write(
    JSON.stringify({ checked: manifest.files.length, failed: errors }, null, 2) + '\n'
  );
  if (errors.length) process.exitCode = 1;
}
check().catch((e) => {
  process.stderr.write(e.message + '\n');
  process.exitCode = 1;
});
