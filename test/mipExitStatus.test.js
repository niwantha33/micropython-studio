const assert = require('assert');
const fs = require('fs');
const path = require('path');

suite('MIP process exit status', () => {
  test('device-side install failure never exits with success', () => {
    const source = fs.readFileSync(path.resolve(__dirname, '..', 'src', 'mps_backend.py'), 'utf8');
    assert.ok(source.includes('if rc == 0 and is_success and not is_network_error and not is_no_mip:'));
    assert.ok(source.includes('if result.returncode != 0 or'));
    assert.ok(source.includes('Staged package upload failed or was not verified'));
    assert.ok(!source.includes('print(f"On-device installation failed.", file=sys.stderr)\n        sys.exit(rc)'));
  });
});
