const assert = require('assert');
const fs = require('fs');
const path = require('path');

suite('Discoverability without unsupported debugger claims', () => {
  const repo = path.join(__dirname, '..');
  const pkg = JSON.parse(fs.readFileSync(path.join(repo,'package.json'),'utf8'));
  const readme = fs.readFileSync(path.join(repo,'README.md'),'utf8');
  const landing = fs.readFileSync(path.join(repo,'micropython-live-debugger.html'),'utf8');
  const sitemap = fs.readFileSync(path.join(repo,'sitemap.xml'),'utf8');

  test('Marketplace metadata focuses on the tested live debugger', () => {
    assert.strictEqual(pkg.publisher, 'niwantha33');
    assert.strictEqual(pkg.name, 'micropython-studio');
    assert.ok(pkg.categories.includes('Debuggers'));
    assert.ok(pkg.keywords.includes('micropython debugger'));
    assert.ok(pkg.description.includes('Pico 2 W'));
    assert.ok(!pkg.description.toLowerCase().includes('first ever'));
  });
  test('README includes real video and separate experimental firmware caveat', () => {
    assert.ok(readme.includes('https://www.youtube.com/watch?v=or_aG-Rhnb8'));
    assert.ok(readme.includes('hardware qualification'));
    assert.ok(readme.includes('ESP32-C3 debugger has **not** been released'));
    assert.ok(readme.includes('Experimental debugger firmware — for debugging and testing your own code ONLY. NOT FOR PRODUCTION USE.'));
    assert.ok(readme.includes('not to an approved, board-specific stable release'));
    assert.ok(readme.includes('does **not** automatically flash the board or overwrite `boot.py`'));
    assert.ok(readme.includes('### Debugger USB connections'));
    assert.ok(readme.includes('| Pico / Pico W / Pico 2 / Pico 2 W (frozen UF2 candidate) | CDC0 COM | CDC1 COM | One |'));
    assert.ok(readme.includes('| ESP32-S3 test candidate | Physical Serial/JTAG COM | Physical native-USB debugger COM | Two |'));
    assert.ok(!readme.includes('## Frozen debugger firmware — Pico and ESP32-S3 (development branches)'));
    assert.ok(!readme.includes('## Next phase — reliable REPL and device connection cleanup'));
    assert.ok(!readme.includes('feature/esp32-c3-feasibility-v1'));
    assert.ok(!readme.includes("the user's photographed"));
  });
  test('automatic public release requires tag from main with matching version', () => {
    const workflow = fs.readFileSync(path.join(repo,'.github','workflows','ci.yml'),'utf8');
    assert.ok(workflow.includes("name: Verify owner-approved candidate and exact VSIX"));
    assert.ok(workflow.includes('git rev-parse origin/main'));
    assert.ok(workflow.includes('test "${GITHUB_REF_NAME}" = "v$package_version"'));
    assert.ok(workflow.includes('secrets.MPS_RELEASE_APPROVAL'));
    assert.strictEqual((workflow.match(/needs: \[verify-release\]/g)||[]).length,2);
    assert.strictEqual((workflow.match(/name: approved-vsix/g)||[]).length,3);
  });
  test('public landing page is canonical, indexable and installation-linked', () => {
    assert.ok(landing.includes('micropython-live-debugger.html'));
    assert.ok(landing.includes('rel="canonical"'));
    assert.ok(landing.includes('application/ld+json'));
    assert.ok(landing.includes('itemName=niwantha33.micropython-studio'));
    assert.ok(landing.includes('full stability checks are pending'));
    assert.ok(sitemap.includes('micropython-live-debugger.html'));
  });
});
