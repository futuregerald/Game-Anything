import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createServer } from 'node:http';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { after, before, test } from 'node:test';
import { copySuite } from '../lib/copy.mjs';
import { conceptProblems, passes, passesForMode } from '../lib/flow.mjs';
import { serveScopedPreview } from '../lib/preview-origin.mjs';
import { DEEP_SKILL_EXEMPT_SUITES, DEEP_SKILL_SKIP_REASON, suiteApplicability } from '../lib/registry.mjs';
import { loadPackage, openBrowser, serve, UsageError } from '../../core/runtime.mjs';
import { discoverTemplates } from '../../../modes/guided/templates/registry.mjs';
import { materializeTemplate } from '../../../modes/guided/templates/build.mjs';

const schema = JSON.parse(readFileSync(new URL('../../core/schemas/ga.schema.json', import.meta.url), 'utf8'));
const fixtures = new URL('./fixtures/', import.meta.url);

let browser;
before(async () => { browser = await openBrowser(); });
after(async () => browser?.close());

function makeTempDir(t, prefix) {
  const dir = mkdtempSync(path.join(os.tmpdir(), prefix));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function baseManifest(extra = {}) {
  return {
    id: 'workshop-sample',
    title: 'Workshop Sample',
    genre: 'Code workshop',
    entry: 'game/index.html',
    version: '1.0.0',
    knowledgeGoal: 'Drive a live stage with real compiled code.',
    ...extra,
  };
}

test('ga.schema.json and loadPackage validate arcade, deep-skill, pedagogy and loopback runners', (t) => {
  assert.deepEqual(schema.properties.mode.enum, ['arcade', 'deep-skill']);
  assert.deepEqual(Object.keys(schema.properties.pedagogy.properties).sort(),
    ['maxNewConceptsPerBeat', 'progressiveUnlock', 'witnessCommand']);
  assert.equal(schema.properties.runners.additionalProperties.required[0], 'upstream');

  const arcadeDir = makeTempDir(t, 'ga-arcade-manifest-');
  writeFileSync(path.join(arcadeDir, 'ga.json'), JSON.stringify(baseManifest()));
  assert.equal(loadPackage(arcadeDir).manifest.mode, undefined);

  const deepDir = makeTempDir(t, 'ga-deep-manifest-');
  const deepManifest = baseManifest({
    mode: 'deep-skill',
    pedagogy: { progressiveUnlock: true, witnessCommand: 'node --test', maxNewConceptsPerBeat: 2 },
    runners: { compiler: { upstream: 'http://127.0.0.1:4310/run', timeoutMs: 12000 } },
  });
  writeFileSync(path.join(deepDir, 'ga.json'), JSON.stringify(deepManifest));
  const loaded = loadPackage(deepDir);
  assert.equal(loaded.manifest.mode, 'deep-skill');
  assert.equal(loaded.manifest.runners.compiler.upstream, 'http://127.0.0.1:4310/run');

  for (const [label, bad] of [
    ['invalid mode', { mode: 'tutorial' }],
    ['non-loopback SSRF IP', { runners: { compiler: { upstream: 'http://169.254.169.254:80/latest/meta-data' } } }],
    ['remote HTTPS host', { runners: { compiler: { upstream: 'https://example.com:443/run' } } }],
    ['missing explicit port', { runners: { compiler: { upstream: 'http://127.0.0.1/run' } } }],
    ['excessive timeout', { runners: { compiler: { upstream: 'http://localhost:8080/run', timeoutMs: 60000 } } }],
    ['invalid maxNewConceptsPerBeat', { pedagogy: { maxNewConceptsPerBeat: 9 } }],
  ]) {
    const dir = makeTempDir(t, 'ga-bad-manifest-');
    writeFileSync(path.join(dir, 'ga.json'), JSON.stringify(baseManifest(bad)));
    assert.throws(() => loadPackage(dir), UsageError, label);
  }
});

test('registry auto-discovers code-workshop and separates deep-skill vs arcade suite applicability', (t) => {
  const templates = discoverTemplates();
  const workshop = templates.find(({ id }) => id === 'code-workshop');
  assert.ok(workshop, 'code-workshop template should be discovered');
  assert.equal(workshop.mode, 'deep-skill');
  assert.equal(workshop.workshop.stageViewportMinPct, 54);
  assert.deepEqual(workshop.workshop.codeTrayPct, [46, 58]);
  assert.equal(workshop.workshop.progressiveUnlock, true);
  assert.equal(workshop.workshop.extremeValueComedy, true);

  const out = path.join(makeTempDir(t, 'ga-workshop-mat-'), 'clockwork');
  materializeTemplate('code-workshop', out);
  const pkg = loadPackage(out);
  assert.equal(pkg.manifest.mode, 'deep-skill');
  assert.equal(pkg.manifest.template, 'code-workshop');

  const keepActive = ['launch', 'render', 'input', 'controls', 'restart', 'art', 'anim',
    'feel', 'world', 'life', 'a11y', 'readability', 'i18n', 'assets', 'audio', 'copy'];

  for (const suite of DEEP_SKILL_EXEMPT_SUITES) {
    assert.equal(suiteApplicability({}, suite), undefined, `arcade keeps ${suite}`);
    const byManifest = suiteApplicability({ mode: 'deep-skill' }, suite);
    assert.equal(byManifest?.status, 'NOT_APPLICABLE', `manifest deep-skill exempts ${suite}`);
    assert.equal(byManifest?.summary, DEEP_SKILL_SKIP_REASON);
    const byProfile = suiteApplicability({}, suite, { profile: 'deep-skill' });
    assert.equal(byProfile?.status, 'NOT_APPLICABLE', `profile deep-skill exempts ${suite}`);
    assert.equal(byProfile?.summary, DEEP_SKILL_SKIP_REASON);
  }

  for (const suite of keepActive) {
    assert.equal(suiteApplicability({ mode: 'deep-skill' }, suite), undefined, `deep-skill keeps ${suite}`);
    assert.equal(suiteApplicability({}, suite, { profile: 'deep-skill' }), undefined, `profile deep-skill keeps ${suite}`);
  }
});

test('copySuite preserves arcade limits by default and relaxes beginner explanation caps in deep-skill mode', async (t) => {
  async function runCopy(mutate, extraCtx = {}) {
    const root = makeTempDir(t, 'ga-deep-copy-');
    cpSync(fileURLToPath(new URL('firstlook-clear/', fixtures)), root, { recursive: true });
    mutate(root);
    const pkg = loadPackage(root);
    const server = await serve(root);
    try {
      return await copySuite({ browser, pkg, base: server.base, ...extraCtx });
    } finally {
      await server.close();
    }
  }

  const mutateRichExplanation = (mode) => (root) => {
    const manifestFile = path.join(root, 'ga.json');
    const manifest = JSON.parse(readFileSync(manifestFile, 'utf8'));
    if (mode) manifest.mode = mode;
    manifest.copy = {
      terms: {
        en: ['pointer', 'slice', 'struct', 'allocator', 'frame'],
        'zh-CN': ['指针', '切片', '结构体', '分配器', '帧'],
      },
    };
    writeFileSync(manifestFile, JSON.stringify(manifest));
    const enFile = path.join(root, 'game/i18n/en.json');
    const en = JSON.parse(readFileSync(enFile, 'utf8'));
    en.hint = 'Change the bench dial value and press Run so the live clockwork stage updates right away, showing how each number changes the gears before you move on to the next unlocked workshop tool.';
    writeFileSync(enFile, JSON.stringify(en));
  };

  const arcade = await runCopy(mutateRichExplanation(undefined));
  assert.equal(arcade.status, 'FAIL');
  assert.match(arcade.details.problems.join('\n'), /at most 3 distinct term strings/);
  assert.match(arcade.details.problems.join('\n'), /sentence exceeds 25 words/);

  const deepByManifest = await runCopy(mutateRichExplanation('deep-skill'));
  assert.equal(deepByManifest.status, 'PASS', deepByManifest.summary);

  const deepByProfile = await runCopy(mutateRichExplanation(undefined), { profile: 'deep-skill' });
  assert.equal(deepByProfile.status, 'PASS', deepByProfile.summary);

  const brokenSubtitle = await runCopy((root) => {
    mutateRichExplanation('deep-skill')(root);
    const enFile = path.join(root, 'game/i18n/en.json');
    const en = JSON.parse(readFileSync(enFile, 'utf8'));
    en.subtitle = '';
    writeFileSync(enFile, JSON.stringify(en));
  });
  assert.equal(brokenSubtitle.status, 'FAIL');
  assert.match(brokenSubtitle.details.problems.join('\n'), /nonempty "subtitle"/);
});

test('flow concept checks keep arcade forced-move veto and allow deep-skill toy discovery while rejecting dry tutorials', (t) => {
  assert.equal(passes([2, 2, 1, 2, 2, 2, 2, 2]), false);
  assert.equal(passesForMode([2, 2, 1, 2, 2, 2, 2, 2], { deepSkill: true }), true);
  assert.equal(passesForMode([2, 2, 1, 1, 2, 2, 2, 2], { deepSkill: true }), false);

  function setupConcept(mode, { dryTutorial = false } = {}) {
    const root = makeTempDir(t, 'ga-deep-flow-');
    mkdirSync(path.join(root, 'design'), { recursive: true });
    if (mode) writeFileSync(path.join(root, 'ga.json'), JSON.stringify(baseManifest({ mode })));
    const conceptMd = [
      '# Concepts',
      '1. Experience target: Wake the brass automaton by wiring one live variable to its gears.',
      '2. Dynamics chain: Changing the variable value spins the main crank and tilts the pressure gauge.',
      '3. Real decisions: Every other button is disabled on beat one while the player experiments with any numeric value.',
      '4. Knowledge in the rules: Real compiler telemetry drives the exact crank speed and flags overflow.',
      '5. Feedback and first minute: Pressing Run immediately animates the automaton arm and dial needle.',
      '6. Place, cast and screenshot: A warm brass workbench with an expressive automaton mascot on stage.',
      '7. Fun to watch: Setting speed to 99999 pops springs off the dial while the automaton ducks for cover.',
      '8. Replay: Unlocked tools combine into a playable mini-cartridge in the capstone beat.',
    ].join('\n');
    writeFileSync(path.join(root, 'design/concept.md'), conceptMd);
    const digest = createHash('sha256').update(conceptMd).digest('hex');
    const evidence = [
      'Wake the brass automaton by wiring one live variable to its gears.',
      'Changing the variable value spins the main crank and tilts the pressure gauge.',
      'Every other button is disabled on beat one while the player experiments with any numeric value.',
      'Real compiler telemetry drives the exact crank speed and flags overflow.',
      'Pressing Run immediately animates the automaton arm and dial needle.',
      'A warm brass workbench with an expressive automaton mascot on stage.',
      'Setting speed to 99999 pops springs off the dial while the automaton ducks for cover.',
      'Unlocked tools combine into a playable mini-cartridge in the capstone beat.',
    ];
    const makeConcept = (id) => ({
      id,
      title: `Concept ${id}`,
      reviewer: 'fresh-reviewer-session',
      scores: [2, 2, 1, 2, 2, 2, 2, 2],
      evidence,
      card: {
        role: 'Workshop apprentice tuning an automaton',
        decision: 'Pick numeric values and inspect live compiler telemetry',
        firstScreenshot: dryTutorial ? 'Static tutorial webpage with text paragraphs and a quiz button' : 'Brass workshop stage occupying 56% viewport beside code tray',
        best10s: dryTutorial ? 'Read the static tutorial webpage and click Next' : 'Entering 99999 sends clockwork springs flying across the brass stage',
      },
      toyConsequence: {
        toy: 'Brass crank dial',
        worldReaction: 'Pressing Run immediately animates the automaton arm and dial needle.',
        extremeReaction: 'Setting speed to 99999 pops springs off the dial while the automaton ducks for cover.',
      },
    });
    writeFileSync(path.join(root, 'design/concept-scores.json'), JSON.stringify({
      conceptDigest: digest,
      calibration: { design: 'A static tutorial webpage with prose and a Next button.', scores: [1, 0, 0, 1, 0, 0, 0, 0] },
      concepts: [makeConcept('bench-a'), makeConcept('bench-b'), { ...makeConcept('bench-c'), scores: [1, 1, 0, 1, 1, 1, 1, 1] }],
      recommended: 'bench-a',
    }, null, 2));
    return root;
  }

  const arcadeProblems = conceptProblems(setupConcept('arcade'));
  assert.ok(arcadeProblems.some((p) => p.includes('no concept passes')), arcadeProblems.join('\n'));

  const deepProblems = conceptProblems(setupConcept('deep-skill'));
  assert.deepEqual(deepProblems, []);

  const dryProblems = conceptProblems(setupConcept('deep-skill', { dryTutorial: true }));
  assert.ok(dryProblems.some((p) => p.includes('real in-world toy consequences')), dryProblems.join('\n'));
});

test('runtime serve proxies POST /_ga-runner/<id> to loopback upstream and enforces security limits', async (t) => {
  const upstream = createServer(async (req, res) => {
    const chunks = [];
    for await (const chunk of req) chunks.push(chunk);
    const body = JSON.parse(Buffer.concat(chunks).toString('utf8'));
    if (body.slow) {
      await new Promise((resolve) => setTimeout(resolve, 400));
    }
    const payload = Buffer.from(JSON.stringify({ ok: true, echo: body, path: req.url }));
    res.writeHead(200, { 'content-type': 'application/json', 'content-length': payload.length });
    res.end(payload);
  });
  await new Promise((resolve) => upstream.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise((resolve) => upstream.close(resolve)));
  const upstreamPort = upstream.address().port;

  // 1. Package WITHOUT runners preserves 405 Method Not Allowed identically.
  const plainDir = makeTempDir(t, 'ga-no-runner-');
  mkdirSync(path.join(plainDir, 'game'));
  writeFileSync(path.join(plainDir, 'ga.json'), JSON.stringify(baseManifest()));
  writeFileSync(path.join(plainDir, 'game/index.html'), '<!doctype html><title>Plain</title>');
  const plainServer = await serve(plainDir);
  t.after(() => plainServer.close());
  const plainPost = await fetch(`${plainServer.base}/_ga-runner/compiler`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ code: 'x = 1' }),
  });
  assert.equal(plainPost.status, 405);
  assert.equal(plainPost.headers.get('allow'), 'GET, HEAD');

  // 2. Package WITH loopback runner proxies JSON cleanly and enforces all guards.
  const runnerDir = makeTempDir(t, 'ga-with-runner-');
  mkdirSync(path.join(runnerDir, 'game'));
  const runners = {
    compiler: { upstream: `http://127.0.0.1:${upstreamPort}/compile`, timeoutMs: 200 },
  };
  writeFileSync(path.join(runnerDir, 'ga.json'), JSON.stringify(baseManifest({ mode: 'deep-skill', runners })));
  writeFileSync(path.join(runnerDir, 'game/index.html'), '<!doctype html><title>Runner</title>');
  const runnerServer = await serve(runnerDir);
  t.after(() => runnerServer.close());

  const okRes = await fetch(`${runnerServer.base}/_ga-runner/compiler`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'sec-fetch-site': 'same-origin' },
    body: JSON.stringify({ code: 'speed = 42' }),
  });
  assert.equal(okRes.status, 200);
  assert.deepEqual(await okRes.json(), { ok: true, echo: { code: 'speed = 42' }, path: '/compile' });

  // Scoped preview preserves CSP connect-src 'self' AND proxies the configured runner.
  const scopedServer = await serveScopedPreview(runnerDir, { scope: 'game', runners });
  t.after(() => scopedServer.close());
  const scopedRes = await fetch(`${scopedServer.base}/_ga-runner/compiler`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'sec-fetch-site': 'same-origin' },
    body: JSON.stringify({ code: 'speed = 7' }),
  });
  assert.equal(scopedRes.status, 200);
  assert.match(scopedRes.headers.get('content-security-policy') || '', /connect-src 'self'/);
  assert.deepEqual(await scopedRes.json(), { ok: true, echo: { code: 'speed = 7' }, path: '/compile' });

  // Cross-site request blocked with 403.
  const crossSite = await fetch(`${runnerServer.base}/_ga-runner/compiler`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'sec-fetch-site': 'cross-site' },
    body: JSON.stringify({ code: 'x' }),
  });
  assert.equal(crossSite.status, 403);

  // Non-JSON content-type blocked with 415.
  const badType = await fetch(`${runnerServer.base}/_ga-runner/compiler`, {
    method: 'POST',
    headers: { 'content-type': 'text/plain' },
    body: 'speed = 42',
  });
  assert.equal(badType.status, 415);

  // Body > 128 KiB blocked with 413.
  const hugeBody = JSON.stringify({ pad: 'a'.repeat(128 * 1024 + 64) });
  const tooBig = await fetch(`${runnerServer.base}/_ga-runner/compiler`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: hugeBody,
  });
  assert.equal(tooBig.status, 413);

  // Upstream timeout returns 504.
  const timedOut = await fetch(`${runnerServer.base}/_ga-runner/compiler`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ slow: true }),
  });
  assert.equal(timedOut.status, 504);

  // Unknown runner returns 404, non-runner POST still returns 405.
  const unknown = await fetch(`${runnerServer.base}/_ga-runner/missing`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: '{}',
  });
  assert.equal(unknown.status, 404);
  const nonRunner = await fetch(`${runnerServer.base}/game/index.html`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: '{}',
  });
  assert.equal(nonRunner.status, 405);

  // SSRF non-loopback upstream URLs rejected at serve() startup.
  await assert.rejects(
    serve(plainDir, { runners: { evil: { upstream: 'http://169.254.169.254:80/latest/meta-data' } } }),
    UsageError,
  );
  await assert.rejects(
    serve(plainDir, { runners: { evil: { upstream: 'https://example.com:443/run' } } }),
    UsageError,
  );
  await assert.rejects(
    serve(plainDir, { runners: { evil: { upstream: 'http://0.0.0.0:9000/run' } } }),
    UsageError,
  );
});
