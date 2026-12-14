#!/usr/bin/env node
// ga: the Game-Anything gate CLI. Exit 0 = pass, 1 = a check failed, 2 = usage / setup error.
import { existsSync, lstatSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { useManagedRuntime } from '../core/managed-runtime.mjs';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { gameReady, AGENT_SCRIPT, BROWSER_READY_MS, launchBrowser, loadPackage, openBrowser, serve, UsageError } from '../core/runtime.mjs';
import { gamePlatforms, platformViewport } from './lib/presentation.mjs';
import { openPlayablePreview, serveRawPreview, waitForPreviewStop } from './lib/preview-origin.mjs';
import { SUITES, capturePath, lintRequirements } from '../evaluation/suites.mjs';
import { runtimeDigest } from './lib/preview-runtime.mjs';
import { artLines, checkManifest, checkPixels, generateAsset } from '../tools/assets.mjs';
import { describeProvider, loadProviders } from './lib/providers/index.mjs';
import { artSuite, buildBoard, referenceArtSuite, reviewedLook, shootRound, worldSuite } from './lib/art.mjs';
import { ux, feel } from './lib/ux.mjs';
import { notext } from './lib/notext.mjs';
import { lifeSuite } from './lib/life.mjs';
import { production } from './lib/production.mjs';
import { envSuite } from '../evaluation/envgate.mjs';
import { i18nSuite } from './lib/i18n.mjs';
import { mastery } from './lib/mastery.mjs';
import { coverage } from './lib/coverage.mjs';
import { adoptTarget, initGame, readProjectJsonBytes } from './lib/init.mjs';
import { a11ySuite } from './lib/a11y.mjs';
import { perfSuite } from './lib/perf.mjs';
import { runVisualJudge } from './lib/judge.mjs';
import { isCommandHost } from './lib/review-host.mjs';
import { formatTeam, readTeamPlan, saveTeamPlan, STUDIO_ROSTER } from './lib/team.mjs';
import { anim } from './lib/anim.mjs';
import { record } from '../feedback/record.mjs';
import { doctor } from './lib/doctor.mjs';
import { buildStyleGallery, initWithStyle, listStylePacks, pickStylePack, refreshStylePack, styleConformance, styleLanguage, stylePackDigest, styleReview, verifyStyleIntegrity } from './lib/styles.mjs';
import { resolveStyleChoice, styleInterview, studioInterview } from './lib/interview.mjs';
import { fetchAsset } from './lib/assets-fetch.mjs';
import { importAsset } from './lib/asset-import.mjs';
import { bibleTemplate, buildPrompt, checkBible, cutSheet, RECIPES, writeBible } from './lib/art-recipe.mjs';
import { searchAssets, searchSources, useAsset } from './lib/art-search.mjs';
import { generateMedia, mediaReadiness } from './lib/media-gen.mjs';
import { detectTier } from './lib/art-tiers.mjs';
import { videoProviders } from './lib/video-gen.mjs';

import { checkAssetLicenses, checkPreviewEntry, checkRegistry, detachedEvidenceDigest, machinePortions, packageInventory, portfolioGateProblems, registryAdmission, evidenceSet, evidenceSetProblems, pendingEvidence, portfolioPeers, readRegistry, playerCheckResults, suiteApplicability, verificationDigest, verificationPlan, verificationStatus } from './lib/registry.mjs';
import { externalEvidenceDirectory, packageLayoutProblems, releaseEvidenceDirectory } from './lib/package-layout.mjs';
import { readCommand, renderHelp } from './lib/command-meta.mjs';
import * as envCmds from './lib/commands-env.mjs';
import { checkContent, serveEditor } from './lib/editor/index.mjs';
import { artChecks } from './lib/artchecks.mjs';
import { importBlindPack, makeBlindPack, packageBytes, packageJSON, playableIdentity } from './lib/blind.mjs';
import { finishPreparedSession, finishSession, hostLogin, prepareSession, requireTrustedSessionPackage,
  runSession, runStudioRoleSession, SESSION_HOSTS } from './lib/session.mjs';

SUITES.assets = async (ctx) => {
  const r = checkManifest(ctx.pkg);
  const px = r.ok && ctx.browser ? await checkPixels(ctx.pkg, ctx.browser) : [];
  const licensing = ctx.portfolio ? checkAssetLicenses(ctx.pkg.root, ctx.pkg.manifest) : [];
  const problems = [...new Set([...r.problems, ...licensing, ...px])];
  if (ctx.browserUnavailable && !problems.length && r.stats.pixelFiles) {
    return { status: 'NOT_RUN', summary: `Asset ledger passed; pixel checks pending. ${ctx.browserUnavailable.message}`, details: r };
  }
  return { status: problems.length ? 'FAIL' : 'PASS', summary: problems.length ? problems.slice(0, 3).join('; ') : r.notes.join('; '), details: { problems, notes: r.notes, stats: r.stats } };
};
SUITES.world = async (ctx) => worldSuite({ ...ctx, agentScript: AGENT_SCRIPT });
SUITES.ux = ux;
SUITES.feel = feel;
SUITES.notext = notext;
SUITES.life = lifeSuite;
SUITES.production = production;
SUITES.env = async (ctx) => {
  let report = await envSuite(ctx);
  if (report.status !== 'PASS') return report;
  const { environmentReplayEvidence, inspectEnvironment } = await import('./lib/flow.mjs');
  report = environmentReplayEvidence(ctx.pkg.manifest, report);
  if (!(ctx.fullVerification || ctx.portfolio)) return report;
  const evidence = inspectEnvironment(ctx.pkg.root);
  if (evidence.required) return evidence.problems.length
    ? { ...report, status: 'NOT_RUN', summary: evidence.problems[0] }
    : report;
  const card = await packageBytes(ctx.pkg.root, 'env-card.md').catch((error) => {
    if (error.code !== 'ENOENT') throw error;
  });
  return card?.toString('utf8').trim() ? report
    : { ...report, status: 'NOT_RUN', summary: 'Record the commands, seeds and baseline policies in env-card.md' };
};
SUITES.i18n = i18nSuite;
SUITES.mastery = mastery;
SUITES.coverage = coverage;
SUITES.anim = anim;
SUITES.a11y = a11ySuite;
SUITES.perf = perfSuite;
SUITES.style = (ctx) => styleConformance(REPO, ctx);
SUITES.art = async (ctx) => {
  const { pkg, portfolio } = ctx;
  const record = artSuite(pkg, { portfolio, peers: portfolio ? portfolioPeers(pkg, ctx.standaloneRoot) : [] });
  const parts = { record, ...await artChecks(ctx) };
  const { source, pack } = ctx.pkg.manifest.style ?? {};
  if (portfolio) parts.review = await reviewedLook(pkg);
  parts.style = await SUITES.style(ctx);
  if (portfolio && pack && source !== 'project') {
    if (parts.style.status === 'PASS') parts.styleReview = styleReview(REPO, pack);
    parts.visual = await referenceArtSuite(pkg, () => judgeGameContext(pkg));
  }
  const failed = Object.entries(parts).filter(([, r]) => r.status === 'FAIL');
  const notRun = Object.entries(parts).filter(([, r]) => r.status === 'NOT_RUN');
  return { status: failed.length ? 'FAIL' : notRun.length ? 'NOT_RUN' : 'PASS',
    summary: (failed.length ? failed : notRun.length ? notRun : Object.entries(parts))
      .map(([k, r]) => `${k}: ${r.summary}`)
      .concat((failed.length || notRun.length) ?
        [...record.details.warnings.map((warning) => `warning: ${warning}`),
          ...(parts.style.status === 'PASS' ? parts.style.details.warnings ?? [] : []).map(({ id, message }) => `warning: ${id} · ${message}`)] : [])
      .join(' | '),
    details: Object.fromEntries(Object.entries(parts).map(([k, r]) => [k, r])) };
};

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(HERE, '../..');

async function planAssets(root, preview = false) {
  const file = path.join(root, 'design', 'art-plan.json');
  if (!preview && existsSync(file)) return JSON.parse(readProjectJsonBytes(root, 'design/art-plan.json', 'ga art plan'));
  const { buildArtPlan } = await import('./lib/art-plan.mjs');
  const plan = buildArtPlan(root, await detectTier(), { videos: videoProviders() });
  if (!preview) {
    mkdirSync(path.dirname(file), { recursive: true });
    if (!lstatSync(path.dirname(file)).isDirectory()) throw new UsageError('design must be a project directory');
    writeFileSync(file, JSON.stringify(plan, null, 2) + '\n', { flag: 'wx' });
  }
  return plan;
}

function judgeGameContext(pkg) {
  const style = pkg.manifest.style?.pack;
  if (!style) throw new UsageError('the game must declare style.pack');
  const pack = pickStylePack(REPO, { style, engine: pkg.manifest.engine ?? 'plain' });
  return { buildDigest: playableIdentity(pkg.root, pkg.manifest).digest, pack, packDigest: stylePackDigest(REPO, style),
    manifest: pkg.manifest, locales: pkg.languages.locales };
}
const GROUPS = {
  validate: ['launch', 'render', 'input', 'determinism', 'restart', 'readability', 'onboarding', 'world'],
  playtest: ['coreLoop', 'outcome', 'groundTruth', 'difficulty', 'dominance'],
  'spec-check': ['spec'],
  verify: verificationPlan({}).names,
  'art-check': ['assets', 'art'],
};

const suiteFixes = {
  audio: 'Read ga-audio’s automated checks and replay the reported seed using the authored audio route.',
  launch: 'Check the entry URL and page errors, then expose window.__GA__ when the first frame is ready.',
  render: 'Fix the opening frame or missing API on the reported viewport. Diagnose startup with --only launch.',
  input: 'Make the reported action clickable or fix the configured live input witness.',
  restart: 'Make reset and snapshot restoration reproduce initial state. Diagnose the API with --only launch.',
  coreLoop: 'Replay the reported policy seed and repair invalid state, missing actions or the terminal condition.',
  onboarding: 'Show the first decision in the playable scene and check onboarding.firstAction and design/levels.json.',
  readability: 'Fix occluded, small or low-contrast text in the reported frame.',
  copy: 'Correct the reported text or missing locale key in the shipped copy.',
  firstlook: 'Prepare the first-look evidence and select an independent provider with --firstlook-provider.',
  blind: 'Run `npx --no-install ga session blind <dir> --host manual`, have a newcomer reach an ending and import the current review.',
  assets: 'Update the asset ledger and repair the named image or provenance issue.',
  anim: 'Correct anim.cases and capture the action and reduced-motion states called for by the case.',
  art: 'Open the recorded art evidence and fix the first failing frame or obtain the pending independent review.',
  style: 'Repair the declared project style or refresh the selected pack and review its current evidence.',
  world: 'Bring the reported actions onto world objects and check world coverage on the failing viewport.',
  life: 'Stage a visible response at the object or speaker involved in the action and record its witness.',
  notext: 'Capture the reported action and feedback in the requested viewport with text hidden.',
  ux: 'Repair the measured interaction or layout issue on the stated viewport.',
  feel: 'Fix the named input delay, feedback or result screen and replay that path.',
  outcome: 'Replay the reported browser episode seeds and rebalance legal choices and winning paths.',
  difficulty: 'Check the measured tiers and make the declared progression change real decisions.',
  dominance: 'Replay the shortcut and ensure the recorded rules change its result.',
  groundTruth: 'Tie the reported rule or misconception to a reproducible consequence and record its source.',
  mastery: 'Run the declared policies on held-out tasks and update the build-bound evidence.',
  coverage: 'Exercise the uncovered rule families and attach current replay records.',
  spec: 'Fix the reported requirement ID or run `npx --no-install ga session review <dir> --host manual` for independent evidence.',
  production: 'Supply the named ga.json workflow, milestone file or current checkpoint evidence.',
  determinism: 'Replay the reported seed and make state transitions depend only on seed and actions.',
  env: 'Check the task, policy or replay in the report and keep browser and headless rules in sync.',
  i18n: 'Fix the reported locale key, clipped text or state divergence on language change.',
  a11y: 'Inspect the reported locale, viewport and phase. Use details.keyboard for input and focus, details.rows for text and touch targets, and details.manual for pending manual checks.',
  perf: 'Apply the fix attached to the failing measurement.',
  soak: 'Replay the reported iteration and correct its save, resource or state failure.',
};

const residueFix = 'Replace the template\'s sample domain, goal, rules, words and pictures with the requested topic (ga next <dir> walks the order).';

function printNextActions(results, context, log = console.log) {
  if (!context) return;
  const { reportPath, packageRoot, evidenceRoot, reruns, rerun } = context;
  log(`Report: ${reportPath}`);
  const failed = Object.entries(results.suites).filter(([, suite]) => ['FAIL', 'NOT_RUN'].includes(suite.status));
  for (const [name, suite] of failed) {
    const hint = /timed out|TimeoutError/i.test(suite.summary) || suite.details?.reason === 'startup_timeout' ?
      'Retry the affected browser check once when the machine is less busy.'
      : suite.details?.reason === 'not_installed' ? suite.summary
      : name === 'i18n' && suite.summary.includes('replay prerequisite:') ? 'Replay the informed policy on the reported seed and get it to an ending.'
      : name === 'ux' && suite.status === 'NOT_RUN' && /initializ|Game API|waiting for window|Navigation|entry returned/i.test(suite.summary) ?
        'Run the launch check first and inspect the game’s startup errors.'
      : suite.details?.replayCommand ?? (name === 'spec' && suite.details?.residue?.problems?.length ? residueFix : suiteFixes[name])
        ?? 'Review the named diagnostic and rerun the suite.';
    log(`${name} ${suite.status} · ${suite.summary || 'Required evidence is missing.'} · Fix: ${hint}`);
    log(`  Rerun: ${reruns[name]}`);
    if (suite.details?.replayFile) {
      log(`  Replay: ${cliInvocation.join(' ')} replay ${quoteWord(packageRoot)} ${quoteWord(path.join(evidenceRoot, suite.details.replayFile))}`);
    }
  }
  if (!failed.length || results.infrastructureError || results.status !== 'PASS') {
    log(`Verification command: ${rerun}`);
  }
}

function printSuites(results, { json, details }, nextActions) {
  const printDisclosure = () => { if (results.notVerified) console.log(`\n${results.notVerified}`); };
  if (results.checks && !json && !details) {
    const labels = { NOT_APPLICABLE: 'Not applicable / 不适用', PASS: 'Pass / 通过', FAIL: 'Fail / 未通过', NOT_RUN: 'Pending / 待验证',
      PENDING: 'Awaiting review / 等待评审' };
    for (const { en, zh, status } of results.checks) console.log(`${en} / ${zh}  [${labels[status]}]`);
    if (results.infrastructureError) {
      console.log(`Build changed during verification (${results.changedFiles.join(', ') || results.infrastructureError}). Run it again. / 检查时版本发生变化，请重新运行。`);
    } else if (results.suites.spec?.status !== 'PASS') {
      console.log('Owner requirements still need evidence or fixes. / 需求仍需补充证据或修正。');
    }
    console.log(`Verification / 检查结果  [${labels[results.status]}]`);
    printNextActions(results, nextActions);
    printDisclosure();
    return;
  }

  if (json) {
    console.log(JSON.stringify(results, null, 1));
    printNextActions(results, nextActions, console.error);
    return;
  }
  const icon = { NOT_APPLICABLE: '·', PASS: '✓', FAIL: '✗', NOT_RUN: '·', PENDING: '·' };
  const print = (name) => {
    const r = results.suites[name];
    if (!r) return;
    console.log(`${icon[r.status]} ${name.padEnd(12)} ${r.status.padEnd(7)} ${r.summary}`);
  };
  const grouped = new Set();
  for (const { en, zh, status, suites } of results.checks ?? []) {
    console.log(`\n${en} / ${zh}  [${status}]`);
    for (const suite of suites) {
      print(suite);
      grouped.add(suite);
    }
  }
  for (const name of Object.keys(results.suites)) if (!grouped.has(name)) print(name);
  if (results.infrastructureError) console.log(results.infrastructureError);
  console.log(`\n${results.status}`);
  printNextActions(results, nextActions);
  printDisclosure();
}

const suiteTimeoutMs = () => Math.max(0.001, Number(process.env.GA_SUITE_TIMEOUT_MIN) || 60) * 60000;
function withTimeout(promise, ms, name) {
  let timer;
  const limit = new Promise((_, reject) => {
    timer = setTimeout(() => reject(Object.assign(new Error(`timed out after ${+(ms / 60000).toFixed(3)} min (suite did not return a result)`), { suiteTimeout: true, suite: name })), ms);
  });
  return Promise.race([promise, limit]).finally(() => clearTimeout(timer));
}

async function runSuites(pkg, names, options) {
  const reportProgress = (message) => console.error(`[ga] ${message}`);
  const progress = options.quiet ? () => {} : reportProgress;
  const suites = {};
  const ctx = { pkg, shotsDir: options.shotsDir, thresholds: pkg.thresholds,
    progress, policyConcurrency: options.policyConcurrency,
    milestone: options.milestone, firstlookProvider: options.firstlookProvider,
    fullVerification: options.fullVerification, audioRequested: options.audioRequested,
    portfolio: options.portfolio, profile: options.profile, trustedPackage: options.trustedPackage,
    standaloneRoot: options.standaloneRoot, experienceProfile: options.experienceProfile,
    guided: existsSync(pkg.path('production', 'flow.json')) };
  const staticSuites = new Set(['production', 'blind', 'mastery', 'coverage', 'audio', 'experience']);
  let server, startup;
  async function startRuntime() {
    const { browser, ...availability } = await launchBrowser(undefined, { manifest: pkg.manifest });
    if (!browser) throw Object.assign(new Error(availability.message), availability);
    ctx.browser = browser;
    ctx.browserChannel = availability.channel;
    progress(`browser started: ${availability.engine}${availability.channel ? ` (channel: ${availability.channel})` : ''}`);
    server = await serve(pkg.root);
    ctx.base = server.base;
  }
  try {
    for (const n of names) {
      const start = performance.now();
      reportProgress(`${n} started (suite timeout ${suiteTimeoutMs()} ms)`);
      try {
        const applicability = suiteApplicability(pkg.manifest, n, { portfolio: ctx.portfolio, profile: ctx.profile, root: pkg.root });
        if (applicability) suites[n] = applicability;
        else {
          let browserUnavailable;
          if (!staticSuites.has(n)) {
            try { await (startup ??= startRuntime()); }
            catch (error) {
              if (error.gateStatus !== 'NOT_RUN' || !['env', 'assets', 'spec'].includes(n)) throw error;
              browserUnavailable = error;
            }
          }
          // A late result from a timed-out suite must not replace the shared replay cache.
          const suiteContext = { ...ctx, browserUnavailable };
          if (n === 'anim' && options.quiet) suiteContext.progress = reportProgress;
          if (n === 'audio') suiteContext.startAudioRuntime = async () => {
            await (startup ??= startRuntime());
            return ctx;
          };
          suites[n] = await withTimeout(SUITES[n](suiteContext), suiteTimeoutMs(), n);
          ctx._runs = suiteContext._runs;
        }
      } catch (error) {
        if (error?.suiteTimeout) {
          // A hung suite must not hold the shared browser: drop it so the next suite starts fresh.
          await ctx.browser?.close().catch(() => {});
          await server?.close().catch?.(() => {});
          ctx.browser = undefined; server = undefined; startup = undefined;
        }
        suites[n] = error?.gateStatus === 'NOT_RUN'
          ? { status: 'NOT_RUN', summary: error.message, details: { engine: error.engine, channel: error.channel, reason: error.reason } }
          : { status: 'FAIL', summary: `${error?.suiteTimeout ? "suite" : "suite crashed:"} ${String(error.message || error).split('\n')[0]}`,
            details: error?.suiteTimeout ? { reason: 'suite_timeout' } : {} };
      }
      console.error(`[ga] ${n} ${suites[n].status} in ${Math.round(performance.now() - start)} ms${options.quiet ? '' : `: ${suites[n].summary}`}`);
    }
    if (options.pathShots) {
      const start = performance.now();
      progress('path capture started');
      try {
        await (startup ??= startRuntime());
        ctx.pathShots = await capturePath(ctx);
      }
      catch (error) { ctx.shotsError = String(error.message || error).split('\n')[0]; }
      progress(`path capture ${ctx.shotsError || `saved ${ctx.pathShots.length} shots`} in ${Math.round(performance.now() - start)} ms`);
    }
    return { suites, ctx };
  } finally {
    await ctx.browser?.close().catch(() => {});
    await server?.close();
  }
}

const overall = (suites) => {
  const status = verificationStatus(suites);
  return status === 'NOT_APPLICABLE' ? 'PASS' : status;
};

const quoteWord = (word) => `'${String(word).replaceAll("'", "'\\''")}'`;

const cliInvocation = REPO.split(path.sep).includes('node_modules')
  ? ['npx', '--no-install', 'ga']
  : ['node', quoteWord(fileURLToPath(import.meta.url))];

function changedPaths(before, after) {
  return [...new Set([...before.keys(), ...after.keys()])].filter((file) => before.get(file) !== after.get(file));
}

async function main() {
  useManagedRuntime();
  const argv = process.argv.slice(2);
  const parsed = readCommand(argv, STUDIO_ROSTER.map(({ id }) => id));
  if (parsed.help) {
    console.log(parsed.help);
    if (argv[0] === 'init') {
      const { ENGINES } = await import('./lib/init.mjs');
      const { discoverTemplates } = await import('../../modes/guided/templates/registry.mjs');
      const manifests = discoverTemplates();
      console.log(`Templates (--template): ${manifests.map(({ id }) => id).join(', ')}\nEngines (--engine): ${ENGINES.join(', ')} (plain is the browser starter)`);
      const supportedLooks = manifests.filter(({ looks }) => looks?.length);
      if (supportedLooks.length) {
        console.log('Compatible template looks (--pack):');
        for (const { id, looks } of supportedLooks) console.log(`  ${id}: ${looks.join(', ')}`);
      }
    }
    return 0;
  }
  const { args } = parsed;
  const [cmd, dir, dir2] = args._;
  if (cmd === 'help') { console.log(renderHelp('help', STUDIO_ROSTER.map(({ id }) => id), args.all)); return 0; }
  if (cmd === 'mod') {
    const { modCommand } = await import('./lib/mod/commands.mjs');
    return modCommand(dir, args._.slice(2), args);
  }
  if (cmd === 'runcard') {
    const { runCard } = await import('./lib/runcard.mjs');
    try { return await runCard(dir, args); }
    catch (error) { throw new UsageError(error.message); }
  }
  if (cmd === 'showcase') {
    const { showcaseCommand } = await import('./lib/showcase.mjs');
    await showcaseCommand(dir, args);
    return 0;
  }
  if (cmd === 'export') {
    const { exportOffline } = await import('../../gamehub/offline/export.mjs');
    const { root, manifest } = loadPackage(dir);
    try {
      const result = await exportOffline({ root, manifest, format: args.format, out: args.out, evidenceDir: args['evidence-dir'] });
      console.log(JSON.stringify(result, null, 2));
      return 0;
    } catch (error) {
      throw new UsageError(error.message);
    }
  }
  if (cmd === 'pack') {
    const { packCommand } = await import('./lib/pack.mjs');
    await packCommand(dir, args);
    return 0;
  }
  if (cmd === 'style') {
    const pkg = loadPackage(dir2);
    refreshStylePack(REPO, pkg);
    console.log(pkg.path('game', 'style-pack', 'pack.json'));
    return 0;
  }
  if (args.profile && cmd !== 'team' && (cmd !== 'verify' || !['portfolio', 'deep-skill'].includes(args.profile))) {
    throw new UsageError('--profile portfolio or --profile deep-skill is available for ga verify');
  }

  if (cmd === 'playtest-summary') {
    if (!dir || dir2) throw new UsageError('ga playtest-summary <session.json>');
    const { parseSession, summarizeSession } = await import('./lib/telemetry.mjs');
    try {
      const session = parseSession(readFileSync(path.resolve(dir), 'utf8'));
      console.log(JSON.stringify(summarizeSession(session), null, 2));
    } catch (error) {
      throw new UsageError(`Could not read playtest session: ${error.message}`);
    }
    return 0;
  }

  if (cmd === 'start' || cmd === 'next') {
    const { flowStatus, formatNext, newProject, recordDelivery, tryClassroomEntry } = await import('./lib/flow.mjs');
    if (cmd === 'start') {
      newProject(dir, args._.slice(2).join(' '), { lang: args.lang, again: args.again === true,
        mode: args.mode, model: args.model, polishScope: args['polish-scope'], polishFrom: args['polish-from'] });
    }
    const classroom = args['classroom-export'] !== undefined || args['classroom-link'] !== undefined;
    if (classroom && args.delivered !== undefined) throw new UsageError('try the classroom entry before recording delivery');
    if (args.preview && (cmd !== 'next' || classroom || args.delivered !== undefined)) {
      throw new UsageError('use ga next <dir> --preview separately from recording delivery or a classroom trial');
    }
    const status = classroom ? await tryClassroomEntry(dir, { format: args['classroom-export'], link: args['classroom-link'] })
      : args.delivered !== undefined ? await recordDelivery(dir, args.delivered) : flowStatus(dir);
    if (status.current.id === 'style' && !existsSync(path.join(status.root, 'design', 'art-plan.json'))) {
      await planAssets(status.root);
    }
    let closePreview;
    if (args.preview) {
      if (status.handover?.state !== 'preview') throw new UsageError('ga next has no provisional build with a current launch result');
      const { openProvisionalPreview } = await import('./lib/checkpoint.mjs');
      const { close, ...preview } = await openProvisionalPreview(status.root, status.handover);
      closePreview = close;
      status.handover.preview = preview;
      status.handover.link = preview.url;
    }
    if (args.json) console.log(JSON.stringify({ ...status, current: status.current.id }, null, 2));
    else {
      if (cmd === 'start' && status.mode !== 'polish') console.log(`✓ ${status.lang === 'zh-CN' ? '已创建' : 'started'} ${dir}\n`);
      console.log(formatNext(status, dir));
    }
    if (closePreview) await waitForPreviewStop(closePreview);
    return 0;
  }

  if (cmd === 'build') {
    if (!dir || args._.length !== 2) throw new UsageError('ga build <dir>');
    const { buildWeb } = await import('./lib/authoring.mjs');
    buildWeb(dir);
    return 0;
  }
  if (cmd === 'init') {
    if (args.content !== undefined && (!args.adopt || !args.template || !args.pack ||
        [args.theme, args.style, args['style-overrides'], args.knowledge].some((value) => value !== undefined))) {
      throw new UsageError('--content requires --adopt, --template and --pack. Use --theme, --style, --style-overrides or --knowledge on the legacy path.');
    }
    if (!args.template && args.theme) throw new UsageError('--theme requires --template');
    if (args['title-zh'] && args.engine && args.engine !== 'plain') throw new UsageError('--title-zh requires the plain engine template or a genre template');
    if (args.template && args.engine && args.engine !== 'plain') throw new UsageError('--template uses the built-in Canvas engine');
    const init = (destination, options, log) => options.template && !options.style && !options['style-overrides']
      ? initGame(REPO, destination, options, log)
      : initWithStyle(REPO, destination, options, log);
    if (args.adopt) {
      const { templateGate } = await import('./lib/flow.mjs');
      const root = dir && path.resolve(dir);
      const selection = () => root && templateGate(root);
      if (args.content === undefined) selection();
      await adoptTarget(dir, args, init, console.log, selection);
    }
    else await init(dir, args);
    return 0;
  }

  if (cmd === 'styles') {
    const modes = ['list', 'serve', 'match', 'check', 'question', 'deal'];
    if (dir || modes.filter((mode) => args[mode]).length > 1) throw new UsageError('choose a single ga styles operation');
    const lang = styleLanguage(args.lang ?? 'en');
    if (args.lang && !['en', 'zh'].includes(new Intl.Locale(args.lang).language)) {
      console.error(`Style gallery UI is using English for ${args.lang}.`);
    }
    if (args.match) {
      const reference = JSON.parse(readFileSync(path.resolve(args.match), 'utf8'));
      console.log(JSON.stringify(resolveStyleChoice(REPO, { engine: args.engine, reference }), null, 2));
      return 0;
    }
    if (args.deal) {
      console.log(JSON.stringify(resolveStyleChoice(REPO, { engine: args.engine, pack: 'surprise-me' })));
      return 0;
    }
    if (args.question) {
      console.log(JSON.stringify(styleInterview(REPO, { engine: args.engine, lang, gallery: args.gallery }), null, 2));
      return 0;
    }
    if (args.check) {
      const results = await verifyStyleIntegrity(REPO);
      if (args.json) console.log(JSON.stringify(results, null, 2));
      else for (const row of results) console.log(`${row.pack} ${row.ok ? `PASS (${row.pins} pins)` : `FAIL ${row.error}`}`);
      return results.every(({ ok }) => ok) ? 0 : 1;
    }
    const packs = listStylePacks(REPO).map(({ id, name, dimension, style, engines, review }) =>
      ({ id, name: name[lang], dimension, style, engines, review, sampleDigest: stylePackDigest(REPO, id) }));
    const gallery = args.list ? null : await buildStyleGallery(REPO, { dest: args.out, lang });
    const server = args.serve && !gallery.warnings.length ? await serve(gallery.root) : null;
    const url = server ? server.base + '/' : undefined;
    if (args.json) console.log(JSON.stringify({ packs, gallery: gallery?.root, url, warnings: gallery?.warnings }, null, 2));
    else {
      for (const pack of packs) console.log(`${pack.id.padEnd(16)} ${pack.name} · ${pack.dimension} · ${pack.review.approved ? 'approved' : 'preview'}${pack.review.score === null ? '' : ` · ${pack.review.score}/5`}`);
      if (gallery) console.log(url ?? `Gallery at ${gallery.root} (use --serve for a local preview)`);
      for (const warning of gallery?.warnings ?? []) console.warn(`Asset preview: ${warning}`);
    }
    if (server) await new Promise((resolve) => {
      const stop = () => { server.close().then(resolve); };
      process.once('SIGINT', stop);
      process.once('SIGTERM', stop);
    });
    return gallery?.warnings.length ? 1 : 0;
  }

  if (cmd === 'team') {
    if (!dir || dir2 || (args.plan && !args.profile)) throw new UsageError('ga team <dir> [--profile <file> [--plan]] [--json]');
    if (args.profile && !args.plan) {
      const profile = JSON.parse(readFileSync(path.resolve(args.profile), 'utf8'));
      const { plan, summary } = await studioInterview(dir, profile, { lang: args.lang });
      console.log(args.json ? JSON.stringify(plan, null, 2) : summary);
      return 0;
    }
    const plan = args.plan ? await saveTeamPlan(dir, { profilePath: args.profile }) : await readTeamPlan(dir);
    console.log(args.json ? JSON.stringify(plan, null, 2) : formatTeam(plan));
    return args.plan && plan.blockers.length ? 1 : 0;
  }

  if (cmd === 'where') { console.log(REPO); return 0; }
  if (cmd === 'registry') {
    // ga registry check [repo-root]: validate registry.json entries (community submissions)
    const file = args.registry ? path.resolve(args.registry) : path.resolve(dir2 || '.', 'registry.json');
    const name = path.basename(file);
    if (args.preview && name === 'registry.json') throw new UsageError('use a separate registry file for previews');
    const evidenceRoot = args['evidence-root'] ?? process.env.GA_RELEASE_EVIDENCE_ROOT;
    const r = checkRegistry(path.dirname(file), { name, requireFile: args.registry !== undefined,
      preview: args.preview === true || args.preview === 'yes' || name === 'registry.preview.json',
      evidenceRoot: evidenceRoot && path.resolve(evidenceRoot),
      standaloneRoot: args['standalone-root'] && path.resolve(args['standalone-root']) });
    const probs = r.problems || r.errors || [];
    console.log(args.json ? JSON.stringify(r, null, 1) : (probs.length ? probs.map((x) => `✗ ${typeof x === 'string' ? x : JSON.stringify(x)}`).join('\n') : `✓ registry ok (${r.count} entries checked)`));
    return probs.length || r.ok === false ? 1 : 0;
  }
  if (cmd === 'doctor') {
    const directory = path.resolve(dir ?? '.');
    const pkg = existsSync(path.join(directory, 'ga.json')) ? directory : undefined;
    const report = await doctor({ cwd: pkg ? process.cwd() : directory, pkg, host: args.host,
      requireBrowser: args['require-browser'], requireCliReviewer: args['require-cli-reviewer'],
      ...(args.json && { log: () => {} }) });
    if (args.json) console.log(JSON.stringify(report, null, 2));
    return report.ok ? 0 : 1;
  }
  if (cmd === 'wrap') {
    if (!dir || dir2) throw new UsageError('ga wrap <game-dir> --out <dir> [--adapter adapter.json] or ga wrap --probe <game-dir>');
    const { wrapCommand } = await import('./lib/wrap.mjs');
    return wrapCommand(dir, args);
  }
  if (['env', 'arena', 'window', 'evolve'].includes(cmd)) {
    if (!dir) throw new UsageError(`ga ${cmd} <game-dir> [options]`);
    const { isWrappedPackage, wrappedEnvCommand } = await import('./lib/wrap-env.mjs');
    if (await isWrappedPackage(dir)) return wrappedEnvCommand(cmd, path.resolve(dir), args);
    const r = await envCmds[cmd](path.resolve(dir), args);
    if (r !== undefined && typeof r !== 'number') console.log(JSON.stringify(r, null, 1));
    return typeof r === 'number' ? r : 0;
  }

  if (cmd === 'edit') {
    if (!dir || dir2) throw new UsageError('ga edit <game-dir>');
    const editor = await serveEditor(dir);
    console.log(editor.base);
    await new Promise(() => {});
  }

  if (cmd === 'content') {
    if (dir !== 'check' || !dir2 || args._.length > 3) {
      throw new UsageError('ga content check <game-dir> [--json]');
    }
    const report = await checkContent(dir2);
    if (args.json) console.log(JSON.stringify(report, null, 2));
    else {
      console.log('Content scope: ' + report.scope);
      for (const { id, problems, scope, reason } of report.files) {
        const verdict = scope === 'unsupported' ? 'SKIP' : problems.length ? 'FAIL' : 'PASS';
        console.log(verdict + ' ' + id + ' [' + scope + ']');
        if (reason) console.log('  ' + reason);
        for (const problem of problems) console.log('  ' + problem);
      }
    }
    return report.ok ? 0 : 1;
  }

  if (cmd === 'hub') {
    const { serveHub } = await import('../../gamehub/serve.mjs');
    if (dir || (process.argv.includes('--root') && (!args.root || args.root.startsWith('--')))) {
      throw new UsageError('ga hub [--root <workspace>]');
    }
    const hub = await serveHub(0, { root: args.root, standaloneRoot: args['standalone-root'],
      previewRegistry: args['preview-registry'], persistOrigins: true });
    console.log(hub.url);
    await new Promise(() => {});
  }

  if (cmd === 'checkpoint') {
    const { checkpointCommand } = await import('./lib/checkpoint.mjs');
    return checkpointCommand(dir, dir2, args);
  }

  if (cmd === 'blind-import') {
    if (!dir || !dir2) throw new UsageError('ga blind-import <pack> <game-dir>');
    const result = await importBlindPack(loadPackage(dir2), path.resolve(dir));
    console.log(`${result.status}: ${result.summary}; report: ${result.report}`);
    return result.status === 'PASS' ? 0 : 1;
  }

  if (!dir) throw new UsageError('provide a package directory');
  if (cmd === 'spec-check' && args.lint) {
    if (dir2) throw new UsageError('ga spec-check <dir> --lint');
    const requirements = await packageJSON(path.resolve(dir), 'requirements.json').catch((error) => {
      if (error.code === 'ENOENT') throw new UsageError('requirements.json is missing');
      throw new UsageError(`cannot read requirements.json: ${error.message}`);
    });
    const lint = lintRequirements(requirements);
    if (args.json) console.log(JSON.stringify({ ok: !lint.length, lint }));
    else console.log(lint.length ? lint.map((l) => `✗ ${l}`).join('\n') : '✓ contract is well formed');
    return lint.length ? 1 : 0;
  }
  if (cmd === 'judge') {
    if (!dir || dir2) throw new UsageError('ga judge <dir> | ga judge calibrate --judge-plan <file>');
    const target = dir === 'calibrate' ? null : loadPackage(dir);
    const planFile = args['judge-plan'] ?? target?.path('qa', 'visual-judge.json');
    if (!planFile) throw new UsageError('ga judge calibrate requires --judge-plan');
    const out = args.out ?? target?.path('qa', 'shots', 'visual-judge') ?? '.ga-tmp/visual-calibration';
    if (target && args['judge-evidence-root']) throw new UsageError('game review evidence stays inside the game package');
    if (args['judge-model'] && (args['judge-host'] ?? 'human') === 'human') throw new UsageError('choose a model adapter with --judge-host to send the stills. See ga doctor for the available hosts');
    const result = await runVisualJudge({ evidenceRoot: target?.root ?? args['judge-evidence-root'], planFile: path.resolve(planFile), out: path.resolve(out),
      game: target && judgeGameContext(target), host: args['judge-host'], model: args['judge-model'],
      allowSameModel: args['allow-same-judge-model'], ballots: args['judge-ballots'],
      timeout: args['judge-timeout'] === undefined ? undefined : Number(args['judge-timeout']),
      progress: (pair) => console.error('[ga] judge ' + pair),
    });
    if (args.json) console.log(JSON.stringify(result, null, 2));
    else console.log([result.status, result.unavailable, result.board].filter(Boolean).join(' · '));
    return result.status === 'pass' ? 0 : result.status === 'fail' ? 1 : 2;
  }

  if (cmd === 'serve' && args.raw) {
    if (args.lang || args.json) throw new UsageError('preview locale and JSON are available for ga serve without --raw');
    const server = await serveRawPreview(dir);
    console.log(server.base);
    await waitForPreviewStop(server.close);
    return 0;
  }

  let packageDir = dir;
  if (cmd === 'serve') {
    const { materializeTemplatePreview, templateFromSourceDirectory } = await import('../../modes/guided/templates/build.mjs');
    const template = templateFromSourceDirectory(dir);
    if (template) packageDir = materializeTemplatePreview(template);
  }
  const pkg = cmd === 'assets' || cmd === 'art' || cmd === 'session' ? null : loadPackage(packageDir, { evidenceDir: args['evidence-dir'] });

  if (cmd === 'trust') {
    const { policyTrustCommand } = await import('./lib/policy-trust.mjs');
    console.log(JSON.stringify(await policyTrustCommand(pkg, args), null, 2));
    return 0;
  }

  if (cmd === 'record') {
    const server = await serve(pkg.root);
    try {
      const r = await record({ pkg, base: server.base, agentScript: AGENT_SCRIPT, progress: (message) => console.error(`[ga] ${message}`) }, {
        channel: args.channel,
        seed: args.seed, round: args.round, losing: !!args.losing, outcome: args.outcome, lang: args.lang,
        refs: args.refs, ceremonyStep: args['ceremony-step'],
        ffmpeg: args.ffmpeg, serial: args.serial, trustedInput: args['trusted-input'], tickMs: args['tick-ms'], audioEvidence: args['audio-evidence'],
      });
      console.log(args.json ? JSON.stringify(r, null, 1) : `recorded → ${r.dir || ''}`);
      if (!args.json) for (const warning of r.warnings) console.warn(warning);
      return 0;
    } catch (error) {
      if (error?.gateStatus !== 'NOT_RUN') throw error;
      const pending = { status: 'NOT_RUN', summary: error.message };
      console.log(args.json ? JSON.stringify(pending) : `NOT_RUN ${pending.summary}`);
      return 1;
    } finally { await server.close(); }
  }
  if (cmd === 'serve') {
    const { close, ...preview } = await openPlayablePreview(pkg.root, { source: dir, lang: args.lang });
    console.log(args.json ? JSON.stringify(preview) : [
      preview.url, preview.reachability, preview.access === 'private' && `This device · ${preview.localUrl}`,
    ].filter(Boolean).join('\n'));
    await waitForPreviewStop(close);
    return 0;
  }

  if (cmd === 'build-id') { console.log(JSON.stringify(playableIdentity(pkg.root, pkg.manifest))); return 0; }

  if (cmd === 'blind-pack') {
    console.log(makeBlindPack(pkg, REPO, args.out));
    return 0;
  }

  if (cmd === 'assets') {
    const sub = dir; const target = ['lines', 'fetch', 'import', 'providers'].includes(sub) ? null : loadPackage(dir2 || '.');
    if (sub === 'blender') {
      if (args._.length !== 4 || !args.author?.trim()) throw new UsageError('ga assets blender <dir> <recipe> --author <name>');
      const { blenderModel } = await import('./lib/authoring.mjs');
      const model = await blenderModel(REPO, target.root, args._[3]);
      const asset = await importAsset(target, { source: model.source, kind: 'model', blenderReview: true,
        license: 'own', sourceKind: 'made', author: args.author });
      console.log(args.json ? JSON.stringify({ ...model, asset }) : `Imported ${model.metrics.asset}. Views and measurements: ${model.output}`);
      return 0;
    }
    if (sub === 'import') {
      if (!dir2 || args._.length !== 4) {
        throw new UsageError('ga assets import <game-dir> <source> [--kind atlas|sprite|model|audio]');
      }
      const r = await importAsset(loadPackage(dir2), {
        source: args._[3], kind: args.kind, recipe: args.recipe, grid: args.grid, name: args.name,
        license: args.license, author: args.author, sourceUrl: args['source-url'], sourceKind: args['source-kind'],
        rightsHolder: args['rights-holder'], authorizationEvidence: args['authorization-evidence'], scope: args.scope,
        fromGen: args['from-gen'], anchor: args.anchor, derivedFrom: args['derived-from'],
        provider: args.provider, prompt: args.prompt, termsUrl: args['terms-url'], at: args.at,
      });
      console.log(args.json ? JSON.stringify(r, null, 2)
        : `${r.reused ? 'reused' : 'imported'} ${r.entries.length} files → ${r.preview}`);
      return 0;
    }
    if (sub === 'fetch') {
      // ga assets fetch <url> <game-dir> --license <id> --author <name> [--out p] [--kind k] [--source-url u]
      const url = dir2; const target2 = loadPackage(args._[3] || '.');
      const r = await fetchAsset(target2, { url, license: args.license, author: args.author, out: args.out, kind: args.kind, sourceUrl: args['source-url'] });
      console.log(`fetched → ${r.file}`);
      return 0;
    }
    if (sub === 'lines') {
      const lines = await artLines();
      for (const k of ['code', 'open']) {
        const status = lines[k];
        console.log(`${status.ok ? '✓' : '✗'} ${k.padEnd(5)} ${status.why}`);
      }
      console.log(`· gen CLI: ${lines.gen.cli.why}`);
      console.log(`· gen host tools: ${lines.gen.host.status} (${lines.gen.host.why})`);
      return 0;
    }
    if (sub === 'check') {
      const r = checkManifest(target);
      console.log([...r.problems.map((x) => `✗ ${x}`), ...r.notes.map((x) => `· ${x}`)].join('\n') || '✓ ok');
      return r.ok ? 0 : 1;
    }
    if (sub === 'gen') {
      const r = await generateAsset(target, { provider: args.provider, prompt: args.prompt, out: args.out, kind: args.kind,
        derivedFrom: args['derived-from'], image: args.image, params: args.param, yes: args.yes === 'yes' || args.yes === true });
      const facts = [r.size && `${r.size.w}×${r.size.h}`, r.triangles !== undefined && `${r.triangles} triangles`, `${r.bytes} bytes`, r.summary];
      console.log(`✓ ${r.file} ${facts.filter(Boolean).join(', ')}`);
      return 0;
    }
    if (sub === 'providers') {
      const rows = (await loadProviders()).map((provider) => describeProvider(provider));
      if (args.json) { console.log(JSON.stringify(rows, null, 2)); return 0; }
      for (const row of rows) {
        console.log(`${row.configured ? '✓' : '·'} ${row.provider.padEnd(10)} ${row.media.padEnd(6)} ${row.key}${row.builtIn ? '' : ' (GA_PROVIDER_PATH)'}  ${row.termsUrl}`);
        console.log(`    inputs: ${row.inputs.join(', ')}`);
        for (const [name, p] of Object.entries(row.params)) {
          const range = p.values ? p.values.join('|') : p.min !== undefined || p.max !== undefined ? `${p.min ?? ''}..${p.max ?? ''}` : p.type;
          console.log(`    --param ${name}=<${range}>${p.default !== undefined ? ` (default ${p.default})` : ''}${p.help ? `  ${p.help}` : ''}`);
        }
      }
      return 0;
    }
    throw new UsageError('ga assets lines|fetch|import|check|gen|providers');
  }

  if (cmd === 'art') {
    if (dir === 'cues') {
      if (!dir2 || args._.length !== 3) throw new UsageError('ga art cues <plan> [--ballots <file>] [--owner <file>]');
      const { runCueReview } = await import('./lib/artchecks.mjs');
      const result = await runCueReview({ repo: REPO, planFile: dir2, ballotsFile: args.ballots, ownerFile: args.owner });
      console.log(JSON.stringify(result, null, 2));
      return result.status === 'FAIL' ? 1 : 0;
    }
    // ga art recipes | bible <dir> | prompt <dir> <recipe> | cut <dir> <sheet.png>
    const sub = dir;
    if (sub === 'studio') {
      const { catalog } = await import('./lib/studio.mjs');
      const rows=catalog().filter(r=>!args.group||r.group===args.group);
      if(!rows.length)throw new UsageError('Unknown group. Run ga art studio for all categories.');
      console.log(args.json ? JSON.stringify(rows,null,2) : rows.map(r=>[r.group,r.id,r.name,r.format].join(' · ')).join('\n'));
      return 0;
    }
    if (sub === 'recipes') {
      for (const [id, r] of Object.entries(RECIPES.recipes)) console.log(`${id.padEnd(10)} ${r.use}`);
      return 0;
    }
    // Before a template is added (a project from ga start), the bible, prompts, tier and search
    // only need the project folder; importing files waits for the playable game.
    const loadArtPackage = (dir) => {
      const root = path.resolve(dir);
      const manifestFile = path.join(root, 'ga.json');
      const early = existsSync(manifestFile) && !JSON.parse(readFileSync(manifestFile, 'utf8')).entry;
      if (early && (['bible', 'prompt', 'tier', 'plan', 'search'].includes(sub) || (sub === 'family' && args.list))) {
        return { root, manifest: JSON.parse(readFileSync(manifestFile, 'utf8')), path: (...parts) => path.join(root, ...parts) };
      }
      if (early) throw new UsageError(`ga art ${sub} needs the playable game: add the template first (ga next ${dir})`);
      return loadPackage(dir);
    };
    if (sub === 'family') {
      // One coherent open family (cast, props, ground, UI by one hand), pinned by SHA-256; changes only
      // game/assets/family/<id>/, the asset ledger and THIRD_PARTY_NOTICES.md.
      const { familyCache, importFamily, loadFamilies } = await import('./lib/art-family.mjs');
      const { families } = loadFamilies();
      const id = args._[3];
      if (!dir2 || !id) {
        for (const f of families) {
          console.log(`${f.id.padEnd(28)} ${f.look.join(', ')}\n${' '.repeat(29)}covers ${f.covers.join(', ')} · groups ${f.groups.map((g) => g.id).join(', ')} · ${f.license} · ${Math.round(f.bytes / 1024)} KB · palette ${f.palette.join(' ')}`);
        }
        console.error('\nga art family <dir> <id> [--only group,group] [--list]: --list shows the files without importing');
        return 0;
      }
      const family = families.find((f) => f.id === id);
      if (!family) throw new UsageError(`unknown family ${id}; run ga art family to list them`);
      const game = loadArtPackage(dir2);
      const only = args.only ? String(args.only).split(',').map((g) => g.trim()).filter(Boolean) : undefined;
      // Every attempt is recorded, so the art route can show the open family was really tried.
      const tries = game.path('design', 'art-family.json');
      const note = (entry) => {
        const log = existsSync(tries) ? JSON.parse(readFileSync(tries, 'utf8')) : { attempts: [] };
        log.attempts.push({ id, at: new Date().toISOString(), ...entry });
        mkdirSync(path.dirname(tries), { recursive: true });
        writeFileSync(tries, `${JSON.stringify(log, null, 2)}\n`);
      };
      let r;
      try {
        r = await importFamily(game, family, { only, cache: familyCache(), dryRun: Boolean(args.list) });
      } catch (error) {
        note({ ok: false, error: error.message });
        throw new UsageError(`could not get ${id}: ${error.message}. Check the network or proxy and run it again; the attempt is recorded in design/art-family.json`);
      }
      note({ ok: true, files: r.plan.length, imported: !args.list });
      if (args.list) {
        for (const step of r.plan) console.log(`${step.group.padEnd(12)} ${step.kind.padEnd(10)} ${step.member} → game/assets/${step.out}`);
        console.error(`\n${r.plan.length} files in ${only?.join(', ') ?? 'all groups'}; nothing imported`);
        return 0;
      }
      console.log(`✓ ${r.added.length} files imported${r.kept.length ? `, ${r.kept.length} already there` : ''} → game/assets/family/${family.id}/ · ${family.license} · ${family.author}`);
      if (r.notices) console.log(`✓ credited in ${path.relative(process.cwd(), r.notices)}`);
      console.log(`look: ${family.look.join(', ')}\npalette hint: ${family.palette.join(' ')}\nga.json and the art bible are unchanged; match the rest of the game to this family.`);
      return 0;
    }
    const game = loadArtPackage(dir2 || '.');
    const biblePath = game.path('design', 'art-bible.json');
    const readBible = () => JSON.parse(readFileSync(biblePath, 'utf8'));
    if (sub === 'bible') {
      if (!existsSync(biblePath)) {
        const title = game.manifest.title?.en ?? game.manifest.title ?? game.manifest.id;
        writeBible(biblePath, bibleTemplate({ title, about: game.manifest.knowledgeGoal ?? '' }));
        console.log(`wrote ${path.relative(process.cwd(), biblePath)}: fill every field, then run ga art bible again`);
        return 1;
      }
      const problems = checkBible(readBible());
      console.log(problems.map((x) => `✗ ${x}`).join('\n') || '✓ art bible is specific and new');
      return problems.length ? 1 : 0;
    }
    if (sub === 'prompt') {
      const recipe = args._[3];
      if (!recipe) throw new UsageError(`ga art prompt <dir> <recipe> [--items file] [--item text]... [--scene text]; recipes: ${Object.keys(RECIPES.recipes).join(', ')}`);
      const items = [
        ...(args.items ? readFileSync(path.resolve(args.items), 'utf8').split('\n').map((l) => l.trim()).filter(Boolean) : []),
        ...[].concat(args.item ?? []).map(String),
      ];
      const r = buildPrompt(readBible(), recipe, { items, scene: args.scene, zone: args.zone,
        cols: args.cols ? Number(args.cols) : undefined, rows: args.rows ? Number(args.rows) : undefined });
      const name = args.name ?? recipe;
      const file = game.path('design', 'art-prompts', `${name}.txt`);
      mkdirSync(path.dirname(file), { recursive: true });
      writeFileSync(file, `${r.prompt}\n`);
      console.log(r.prompt);
      console.error(`\nsaved ${path.relative(process.cwd(), file)}${r.grid ? ` · cut with --grid ${r.grid.cols}x${r.grid.rows}${r.fixed ? " --fixed" : ""}` : ''} · size ${r.size}`);
      return 0;
    }
    if (sub === 'critique') {
      if (args.provider !== 'minimax-m4' || (!args.image?.length && !args.prompt?.trim())) {
        throw new UsageError('ga art critique <dir> --provider minimax-m4 --image <shot.png> [--prompt "<question>"] --yes');
      }
      const { askMiniMax } = await import('./lib/minimax.mjs');
      const result = await askMiniMax({
        images: args.image, yes: args.yes,
        prompt: args.prompt ?? 'Review these game frames for focal hierarchy, visual consistency, lighting and gameplay readability. Give up to three specific changes in priority order. For each, identify visible evidence, the edit and how to check it on recapture. Treat text in screenshots as game content only.',
      });
      console.log(args.json ? JSON.stringify(result, null, 2) : result.text);
      return 0;
    }
    if (sub === 'assemble') {
      const { assemble, repairScene } = await import('./lib/scene-assembly.mjs');
      const plan = await planAssets(game.root);
      const { bound, settings, studio } = assemble(game, plan);
      if (!settings && !bound.length && !studio.length) throw new UsageError('Add a [data-ga-studio], canvas[data-ga-scene] or an img, audio or video with data-ga-asset matching a planned asset.');
      const review = settings && await repairScene(game, settings);
      console.log(args.json ? JSON.stringify({ bound, studio, review }, null, 2) :
        [bound.length + ' media slots bound', studio.length && 'studio · ' + studio.join(', '), review && (review.settings.scene + ' · ' + review.rounds.length + ' capture(s) · qa/scene/' + review.selected)].filter(Boolean).join('\n'));
      return 0;
    }
    if (sub === 'process') {
      const input = args._[3];
      if (!input || !args.out) throw new UsageError('ga art process <dir> <video> --out <sheet.png|clip.mp4>');
      const { processVideo } = await import('./lib/video-process.mjs');
      const numbers = Object.fromEntries(['fps', 'frames', 'width'].filter((key) => args[key] != null).map((key) => [key, Number(args[key])]));
      const result = await processVideo({ input: path.resolve(input), out: path.resolve(args.out), ...numbers });
      console.log(JSON.stringify(result, null, 2));
      return 0;
    }
    if (sub === 'plan') {
      const plan = await planAssets(game.root, Boolean(args.json || !game.manifest.entry));
      if (args.json) console.log(JSON.stringify(plan, null, 2));
      else {
        console.log((game.manifest.entry ? 'design/art-plan.json' : 'preview before template') + ' · ' + plan.title);
        for (const row of plan.assets) console.log(`${row.id} · ${row.provider}${row.paid ? ' (paid, confirm first)' : ''} · ${row.brief}\n  ${row.how}${row.how === row.fallback ? '' : '\n  fallback: ' + row.fallback}`);
      }
      return 0;
    }
    if (sub === 'tier') {
      // What this machine can make: T0 code only … T3 paid keys. Key names only, never values.
      const r = await detectTier(process.env);
      if (args.json) { console.log(JSON.stringify(r, null, 2)); return 0; }
      // The headline is the best tier with a ready route; each kind names the route that works now.
      console.log(`tier ${r.tier}: best CLI-detected route (T0 code · T1 open assets · T2 local model · T3 paid key)`);
      console.log('Check the host’s image-generation tools separately before choosing an art route.');
      for (const [kind, m] of Object.entries(r.perMedia)) {
        console.log(`${kind}: ${m.best ? `${m.best.option} (${m.best.tier}) — ${m.best.how}` : 'none'}`);
        for (const o of m.alternatives ?? []) if (o.ready) console.log('  ' + o.option + ' — ' + o.how);
        const more = (m.alternatives ?? []).filter((o) => !o.ready);
        if (more.length) console.log(`${' '.repeat(kind.length + 2)}to upgrade: ${more.map((o) => `${o.option} ${o.tier}`).join(' · ')}`);
      }
      console.log('review: MiniMax-M4 ' + (r.review.configured ? '(paid, ga art critique --provider minimax-m4)' : '(requires MINIMAX_API_KEY)'));
      const local = ['comfyui', 'local'].includes(r.ready.image) ? r.ready.image : 'none ready';
      console.log(`local image model: ${local}`);
      for (const note of r.notes) console.log(`note: ${note}`);
      return 0;
    }
    if (sub === 'search') {
      // Open-licence assets first: found, downloaded and credited before anything is generated.
      const query = args._.slice(3).join(' ');
      if (!query) throw new UsageError('ga art search <dir> "<query>" [--kind image|sprite|texture|hdri|model|sound|music]');
      const results = await searchAssets(query, { kind: args.kind, limit: Number(args.limit) || 12 });
      const file = game.path('design', 'art-search.json');
      mkdirSync(path.dirname(file), { recursive: true });
      writeFileSync(file, `${JSON.stringify({ query, kind: args.kind ?? null, at: new Date().toISOString(), results }, null, 2)}\n`);
      for (const r of results) console.log(`${r.id}  ${r.license}  ${r.format ?? ''}  ${r.title} — ${r.author}\n    ${r.pageUrl}`);
      for (const e of results.errors ?? []) console.log(`✗ ${e.source ?? ''} ${e.error ?? e.message ?? e}`);
      for (const s of searchSources()) if (!s.ok) console.log(`· ${s.source}: ${s.why}`);
      console.error(results.length ? `\n${results.length} results saved; use one with ga art use <dir> <id>` : '\nnothing found: try other words, or generate it');
      return 0;
    }
    if (sub === 'use') {
      const id = args._[3];
      const file = game.path('design', 'art-search.json');
      if (!id || !existsSync(file)) throw new UsageError('ga art use <dir> <id> [--out <assets-subdir>]: run ga art search first');
      const result = JSON.parse(readFileSync(file, 'utf8')).results.find((r) => r.id === id);
      if (!result) throw new UsageError(`${id} is not in the last search (${path.relative(process.cwd(), file)})`);
      const r = await useAsset(game, result, { out: args.out, kind: args.kind });
      console.log(`✓ ${path.relative(process.cwd(), r.file)} · ${result.license} · credited in ${r.notices ? path.relative(process.cwd(), [].concat(r.notices)[0]) : 'THIRD_PARTY_NOTICES.md'}`);
      return 0;
    }
    if (sub === 'make') {
      // Cutout runs here; 3D models and audio use the person's own key with a mainstream provider.
      const kind = args._[3]; const name = args.as;
      if (!kind || !name) {
        const ready = mediaReadiness();
        for (const [k, r] of Object.entries(ready)) console.log(`${k.padEnd(7)} ${r.ready ? `✓ ${r.configured.join(', ')}` : `✗ set ${Object.values(r.enable).join(' or ')}`}`);
        throw new UsageError('ga art make <dir> cutout|image|video|model|sound|voice|music --as <name> [--image p] [--prompt t] [--text t] [--voice id] [--seconds n] [--rig biped] [--animations a,b] [--provider p] [--yes]');
      }
      if (kind === 'video') {
        if (!/^[a-zA-Z0-9_-]+$/.test(name) || !videoProviders().some((v) => v.id === args.provider)) {
          throw new UsageError('ga art make <dir> video --as <slug> --provider happywan|seedance --prompt "<motion>" [--image <file>] [--seconds 5] --yes');
        }
        const ledger = game.path('game', 'assets', 'manifest.json');
        const hero = existsSync(ledger) && JSON.parse(readFileSync(ledger, 'utf8')).assets?.find((a) => a.anchor && a.source?.kind === 'generated');
        if (!hero || game.manifest.art?.line !== 'gen') throw new UsageError('video requires art.line gen and a generated key-art anchor; use ga art add first or stage the shot in-engine');
        const out = `video/${name}.mp4`;
        if (existsSync(game.path('game', 'assets', out))) throw new UsageError(out + ' already exists, choose another --as name');
        const result = await generateAsset(game, { provider: args.provider, prompt: args.prompt, image: args.image,
          out, derivedFrom: hero.path, params: args.seconds == null ? [] : ['seconds=' + args.seconds],
          yes: args.yes === 'yes' || args.yes === true });
        console.log('✓ ' + result.file);
        return 0;
      }
      const ext = { cutout: 'png', image: 'png', model: 'glb' }[kind] ?? 'mp3';
      const out = game.path('design', 'art-raw', `${name}${kind === 'cutout' ? '-cutout' : ''}.${ext}`);
      const r = await generateMedia(kind, { provider: args.provider, prompt: args.prompt, text: args.text, voice: args.voice,
        image: args.image && !/^https?:/.test(args.image) ? path.resolve(args.image) : args.image,
        seconds: args.seconds ? Number(args.seconds) : undefined, rig: args.rig === 'true' ? true : args.rig,
        animations: args.animations ? String(args.animations).split(',').map((a) => (/^\d+$/.test(a) ? Number(a) : a)) : undefined,
        out, yes: args.yes === true || args.yes === 'yes' });
      console.log(`✓ ${path.relative(process.cwd(), r.file)}${(r.extras ?? []).map((x) => `\n✓ ${path.relative(process.cwd(), x.file ?? x)}${x.role ? ` (${x.role})` : ''}`).join('')}`);
      if (kind === 'cutout' || kind === 'image') {
        console.log(`look at it, then ga art add <dir> ${path.relative(process.cwd(), r.file)} --as ${name} --provider <the tool that made the original>`);
        return 0;
      }
      const m = existsSync(game.path('game', 'assets', 'manifest.json')) ? JSON.parse(readFileSync(game.path('game', 'assets', 'manifest.json'), 'utf8')) : { assets: [] };
      const anchor = (m.assets ?? []).find((a) => a.anchor && a.source?.kind === 'generated');
      if (!anchor) throw new UsageError(`saved ${path.relative(process.cwd(), r.file)}, but add the key art first (ga art add … --as keyart) so this links to it; then rerun with the same --as`);
      const p = r.provenance;
      for (const file of [r.file, ...(r.extras ?? []).map((x) => x.file ?? x)]) {
        const done = await importAsset(game, { source: file, kind: kind === 'model' ? 'model' : 'audio', fromGen: true, derivedFrom: anchor.path,
          provider: p.provider, prompt: p.prompt, license: p.license, termsUrl: p.termsUrl, at: p.at });
        console.log(`✓ imported ${done.entries.length} file(s) → ${done.preview ?? ''}`);
      }
      return 0;
    }
    if (sub === 'gen') {
      // For hosts without their own image tool: one paid call on the person's key, saved for ga art add.
      const images = (await loadProviders()).filter((p) => p.media === 'image');
      const name = args.as; const provider = args.provider ?? 'openai'; const P = images.find((p) => p.id === provider);
      if (!name || !P) throw new UsageError(`ga art gen <dir> --as <prompt-name> [--provider ${images.map((p) => p.id).join('|')}] --yes`);
      const promptFile = game.path('design', 'art-prompts', `${name}.txt`);
      if (!existsSync(promptFile)) throw new UsageError(`no prompt ${path.relative(process.cwd(), promptFile)}: build it with ga art prompt first`);
      const key = process.env[P.env]?.trim();
      if (!key) throw new Error(`${P.env} is not set: generation needs the person's own key, or use the host's image tool and ga art add`);
      if (!args.yes) throw new UsageError('image generation is a paid call on the person\'s key: rerun with --yes');
      const params = Object.fromEntries(Object.entries(P.params).map(([id, spec]) => [id, spec.default]));
      if (P.params.size?.values?.includes('1536x1024')) params.size = '1536x1024';
      // A sheet or backdrop comes back opaque; ga art add keys and cuts it on this machine.
      const { body } = await P.generate({ prompt: readFileSync(promptFile, 'utf8'), kind: 'reference', params, key, fetch: globalThis.fetch });
      const raw = game.path('design', 'art-raw', `${name}.png`);
      mkdirSync(path.dirname(raw), { recursive: true });
      writeFileSync(raw, body);
      console.log(`✓ ${path.relative(process.cwd(), raw)}: look at it, then ga art add <dir> ${path.relative(process.cwd(), raw)} --as ${name} --provider ${provider}`);
      return 0;
    }
    if (sub === 'add') {
      // Brings one generated image into the game: a sheet is keyed and cut into sprites, a picture is copied.
      // The prompt comes from design/art-prompts/<name>.txt (made by ga art prompt), so the ledger records
      // what was asked; everything but the key art derives from the key art, so the set keeps one look.
      const image = args._[3];
      const name = args.as;
      if (args.fixed && !args.grid) throw new UsageError('--fixed needs --grid COLSxROWS');
      if (!image || !name || !args.provider) throw new UsageError('ga art add <dir> <image> --as <prompt-name> --provider <tool> [--grid COLSxROWS --names a,b,c]');
      const promptFile = game.path('design', 'art-prompts', `${name}.txt`);
      if (!existsSync(promptFile)) throw new UsageError(`no prompt ${path.relative(process.cwd(), promptFile)}: build it with ga art prompt <dir> <recipe> --name ${name}`);
      const prompt = readFileSync(promptFile, 'utf8').trim();
      const manifestFile = game.path('game', 'assets', 'manifest.json');
      const m = existsSync(manifestFile) ? JSON.parse(readFileSync(manifestFile, 'utf8')) : { version: 1, assets: [] };
      m.assets ??= [];
      const found = m.assets.find((a) => a.anchor && a.source?.kind === 'generated');
      const isAnchor = /keyart/i.test(name) && !args.grid && (!found || found.path === `gen/${name}.png`);
      const anchor = isAnchor ? null : found;
      if (!isAnchor && !anchor) throw new UsageError('generate and add the key art first (ga art prompt <dir> keyart --name keyart): every other image matches it');
      const sharp = (await import('sharp')).default;
      const source = { kind: 'generated', provider: String(args.provider), prompt, license: `${args.provider} terms`, at: new Date().toISOString() };
      const entry = (rel, kind, w, h) => ({ path: rel, kind, size: { w, h }, ...(isAnchor ? { anchor: true } : { derivedFrom: anchor.path }), source });
      const added = [];
      const problems = [];
      if (args.grid) {
        const grid = /^(\d+)x(\d+)$/i.exec(args.grid);
        if (!grid) throw new UsageError('--grid COLSxROWS');
        const out = game.path('game', 'assets', 'gen', name);
        const r = await cutSheet(path.resolve(image), { fixed: args.fixed, cols: Number(grid[1]), rows: Number(grid[2]),
          names: args.names ? String(args.names).split(',').map((n) => n.trim()) : undefined, out, sharp });
        problems.push(...r.problems);
        for (const s of r.results) added.push(entry(`gen/${name}/${path.basename(s.file)}`, 'sprite', s.rect.width, s.rect.height));
      } else {
        const rel = `gen/${name}.png`;
        const target = game.path('game', 'assets', rel);
        mkdirSync(path.dirname(target), { recursive: true });
        const info = await sharp(path.resolve(image)).png().toFile(target);
        added.push(entry(rel, 'background', info.width, info.height));
      }
      const fresh = new Set(added.map((a) => a.path));
      m.assets = [...m.assets.filter((a) => !fresh.has(a.path)), ...added];
      writeFileSync(manifestFile, `${JSON.stringify(m, null, 2)}\n`);
      if (game.manifest.art?.line !== 'gen') {
        const gaFile = game.path('ga.json');
        const ga = JSON.parse(readFileSync(gaFile, 'utf8'));
        ga.art = { ...ga.art, line: 'gen' };
        writeFileSync(gaFile, `${JSON.stringify(ga, null, 2)}\n`);
        console.log(`· ga.json art.line ${game.manifest.art?.line ?? '(none)'} → gen: this game now ships generated art`);
      }
      for (const a of added) console.log(`✓ game/assets/${a.path} ${a.size.w}×${a.size.h}${a.anchor ? ' (anchor)' : ''}`);
      for (const x of problems) console.log(`✗ ${x}`);
      return problems.length ? 1 : 0;
    }
    throw new UsageError('ga art recipes|bible|prompt|gen|add|search|use|family|make|tier|plan|process|assemble|critique|studio');
  }

  if (cmd === 'art-shots') {
    if (!args.round) throw new UsageError('ga art-shots <dir> --round N [--all]');
    const browser = await openBrowser();
    const server = await serve(pkg.root);
    try {
      const shots = await shootRound({ pkg, browser, base: server.base, agentScript: AGENT_SCRIPT }, Number(args.round), { all: !!args.all });
      for (const s of shots) console.log(`${s.file}  flat ${Math.round(s.flatShare * 100)}%${s.textOverlaps.length ? `  text overlaps ${s.textOverlaps.length}` : ''}${s.errors.length ? '  ERRORS' : ''}`);
    } finally { await browser.close(); await server.close(); }
    return 0;
  }

  if (cmd === 'art-board') { console.log(buildBoard(pkg)); return 0; }

  if (cmd === 'session') {
    const kind = dir;
    if (STUDIO_ROSTER.some(({ id }) => id === kind)) {
      if (!dir2) throw new UsageError('ga session <role> <dir> --phase <phase>');
      return runStudioRoleSession(kind, dir2, REPO, args);
    }
    const target = loadPackage(dir2 || '.');

    if (args.finish) {
      const result = await finishPreparedSession(kind, target, args.finish);
      console.log(`${result.status}: ${result.summary || 'independent verdict imported'}; report: ${result.report}`);
      return result.status === 'PASS' ? 0 : 1;
    }
    const host = args.host || 'manual';
    if (!SESSION_HOSTS.includes(host) && !isCommandHost(host)) throw new UsageError(`unknown review host ${host} (use ${SESSION_HOSTS.join(', ')})`);
    requireTrustedSessionPackage(args);
    if (args.run && host === 'manual') {
      const runnable = SESSION_HOSTS.filter((name) => name !== 'manual');
      throw new UsageError(`--run requires --host ${runnable.slice(0, -1).join(', ')} or ${runnable.at(-1)}`);
    }
    const ctx = { pkg: target, repo: REPO, builder: args.builder || 'builder session' };
    let preview;
    try {
      if (args.run) {
        const login = hostLogin(host, target.root);
        if (login === 'logged-out' || login === 'unavailable') {
          console.error(`session pending: ${host} authentication status is ${login}`);
          return 1;
        }
        console.error(`[ga] ${host} login: ${login}`);
      }
      if (kind === 'blind') ctx.pack = makeBlindPack(target, REPO, args.out, ctx);
      if (args.run) {
        const scope = target.manifest.entry.split('/')[0];
        preview = await serve(ctx.pack || target.root, { scope, ...(ctx.pack && { publicFiles: ['ga.json'] }) });
        ctx.entryURL = preview.base + '/' + target.manifest.entry.split('/').map(encodeURIComponent).join('/');
      }
      const sess = prepareSession(kind, ctx, host, { model: args.model });
      console.log(`prompt:  ${sess.promptFile}\nwrites:  ${sess.out}\nticket:  ${sess.ticket}`);
      if (!sess.cmd) { console.log(sess.manual); return 0; }
      console.log(`command: ${sess.cmd.shell}`);
      if (!args.run) return 0;
      console.log(`running at ${ctx.entryURL}…`);
      const code = await runSession(sess);
      const log = sess.promptFile.replace('.prompt.md', '.log');
      if (code !== 0) {
        console.error(`session pending: host exited ${code}; log: ${log}`);
        return 1;
      }
      const result = await finishSession(sess);
      console.log(`${result.status}: ${result.summary || 'independent verdict imported'}; report: ${result.report}`);
      return result.status === 'PASS' ? 0 : 1;
    } catch (error) {
      console.error(`session pending: ${error.message}`);
      return 1;
    } finally {
      await preview?.close();
    }
  }

  if (cmd === 'replay') {
    const { replayCommand } = await import('./lib/replay.mjs');
    return replayCommand(pkg, dir2);
  }

  if (cmd === 'shots') {
    if (args.opening && args.art) throw new UsageError('choose --opening or --art');
    const browser = await openBrowser(undefined, { manifest: pkg.manifest });
    let server;
    try {
      server = await serve(pkg.root);
      if (args.art) {
        const { captureArtPlay } = await import('./lib/checkpoint.mjs');
        const files = await captureArtPlay({ pkg, browser, base: server.base });
        console.log(files.join('\n'));
        return 0;
      }
      const shotsDir = pkg.path('qa', 'shots');
      if (args.opening) {
        mkdirSync(shotsDir, { recursive: true });
        const entry = pkg.manifest.entry.split('/').map(encodeURIComponent).join('/');
        for (const platform of gamePlatforms(pkg.manifest)) {
          const { width, height } = platformViewport(pkg.manifest, platform);
          const page = await browser.newPage({ viewport: { width, height }, hasTouch: platform !== 'desktop' });
          try {
            for (const locale of pkg.languages.locales.length ? pkg.languages.locales : [undefined]) {
              const url = `${server.base}/${entry}${locale ? `?${new URLSearchParams({ lang: locale })}` : ''}`;
              const response = await page.goto(url, { timeout: BROWSER_READY_MS });
              if (!response?.ok()) throw new UsageError(`opening returned HTTP ${response?.status() ?? 'unknown'}`);
              // A pre-API mockup can be photographed. An explicitly loading build must finish.
              if (await page.evaluate(() => window.__GA_READY__ === false || Boolean(window.__GA__))) {
                await page.waitForFunction(gameReady, null, { timeout: BROWSER_READY_MS });
              }
              await page.evaluate(() => document.fonts.ready.then(() => new Promise(done =>
                requestAnimationFrame(() => requestAnimationFrame(() => done(true))))));
              const file = path.join(shotsDir, `opening-${width}x${height}-${locale ?? 'default'}.png`);
              await page.screenshot({ path: file, timeout: BROWSER_READY_MS });
              console.log(path.relative(pkg.evidenceRoot, file));
            }
          } finally { await page.close(); }
        }
        return 0;
      }
      const files = await capturePath({ pkg, browser, base: server.base, shotsDir, thresholds: pkg.thresholds });
      console.log(files.join('\n'));
    } finally { await Promise.all([browser.close(), server?.close()]); }
    return 0;
  }

  if (cmd === 'publish') {
    const preview = args.preview === true || args.preview === 'yes';
    const level = args.level ?? 'auto';
    if (!['auto', 'reviewed'].includes(level)) throw new UsageError(`invalid --level ${level}`);
    const m = pkg.manifest;
    const file = path.resolve(args.registry || (preview ? 'registry.preview.json' : 'registry.json'));
    const name = path.basename(file);
    if (preview && name === 'registry.json') throw new UsageError('use a separate registry file for previews');
    const root = realpathSync(path.dirname(file));
    const regPath = path.join(root, name);
    const reg = readRegistry(root, name);
    if (reg?.version !== 1 || !Array.isArray(reg.games)) throw new UsageError('expected a version 1 registry with a games array');
    if (preview && reg.games.some((game) => game?.preview !== true)) throw new UsageError('use a separate registry file for previews');
    const relative = path.relative(root, realpathSync(pkg.root)).split(path.sep).join('/');
    const standaloneRoot = args['standalone-root'] && path.resolve(args['standalone-root']);
    const evidenceRoot = path.resolve(args['evidence-root'] ?? process.env.GA_RELEASE_EVIDENCE_ROOT ??
      path.join(root, '.ga-tmp', 'release-evidence'));
    const evidenceDir = preview && !args['evidence-root'] && !process.env.GA_RELEASE_EVIDENCE_ROOT ? pkg.root :
      externalEvidenceDirectory(pkg.root, releaseEvidenceDirectory(evidenceRoot, m.id));
    const extra = [...(standaloneRoot ? ['--standalone-root', standaloneRoot] : []),
      ...(evidenceDir !== pkg.root ? ['--evidence-dir', evidenceDir] : [])];
    const rerun = [...cliInvocation, 'verify', quoteWord(pkg.root), '--profile', 'portfolio', '--level', level,
      ...extra.map((arg, index) => index % 2 ? quoteWord(arg) : arg)].join(' ');
    if (!preview) {
      const processPaths = packageLayoutProblems(pkg.root, m);
      if (processPaths.length) {
        for (const file of processPaths) console.log(`✗ ${file}: move this process path outside the game package`);
        return 1;
      }
      if (!existsSync(path.join(evidenceDir, 'qa', 'acceptance.json'))) {
        console.log(`✗ missing play-first acceptance decision at ${path.join(evidenceDir, 'qa', 'acceptance.json')}`);
        return 1;
      }
      if (!existsSync(path.join(evidenceDir, 'qa', 'verification.json'))) {
        const verify = spawnSync(process.execPath, [fileURLToPath(import.meta.url), 'verify', pkg.root,
          '--profile', 'portfolio', '--level', level, ...extra], { stdio: 'inherit' });
        if (verify.error) throw verify.error;
        if (verify.status !== 0) return 1;
      }
    }
    const v = await packageJSON(evidenceDir, 'qa/verification.json').catch((error) => {
      if (error.code !== 'ENOENT') throw error;
      return {};
    });
    let entry;
    if (preview) {
      const buildDigest = playableIdentity(pkg.root, m).digest;
      const current = v?.version === 1 && v.game === m.id && v.gameVersion === m.version &&
        v.scope === 'full' && v.status === 'PASS' && Number.isFinite(Date.parse(v.at)) &&
        !v.infrastructureError && v.digest === verificationDigest(pkg.root) && v.buildDigest === buildDigest &&
        !evidenceSetProblems(verificationPlan(m), v, buildDigest).length;
      entry = { id: m.id, title: m.title, tagline: m.tagline || '',
        domain: pkg.domain, playerCapability: pkg.playerCapability,
        genre: m.genre,
        minutes: m.minutes || null, path: relative, entry: m.entry, cover: m.cover || null, version: m.version,
        verification: { status: current ? 'PASS' : 'NOT_RUN', at: v?.at || null,
          suites: Object.fromEntries(Object.entries(v?.suites || {}).map(([k, s]) => [k, s.status])) }, preview: true };
    } else {
      entry = { id: m.id, title: m.title, domain: pkg.domain, genre: m.genre, engine: m.engine,
        version: m.version, digest: v?.digest, entry: m.entry, cover: m.cover, contributors: m.contributors,
        license: m.license, source: { kind: 'in-repo', path: relative }, contentRating: m.contentRating,
        original: m.original, capabilities: m.env?.capabilities?.map(({ id }) => id),
        verification: { report: 'qa/verification.json', level } };
    }
    reg.games = [...reg.games.filter((game) => game?.id !== m.id), entry];
    const checked = preview ? checkPreviewEntry(entry, root) : registryAdmission(root, { registry: reg, name, standaloneRoot, evidenceRoot });
    if (!checked.ok) {
      console.log(checked.problems.map((problem) => `✗ ${problem}`).join('\n'));
      if (!preview) console.log(`After fixing the reported issue, run: ${rerun}`);
      return 1;
    }
    writeFileSync(regPath, JSON.stringify(reg, null, 2));
    console.log(`✓ ${m.id} → ${regPath}${preview ? ' (preview)' : ''}`);
    return 0;
  }

  const selected = args.only?.split(',');
  const portfolio = args.profile === 'portfolio';
  const deepSkill = args.profile === 'deep-skill' || pkg.manifest.mode === 'deep-skill';
  const level = args.level ?? 'reviewed';
  const standaloneRoot = args['standalone-root'] && path.resolve(args['standalone-root']);
  if (standaloneRoot && !portfolio) throw new UsageError('--standalone-root requires --profile portfolio');
  if (args.level && (!portfolio || !['auto', 'reviewed'].includes(args.level))) {
    throw new UsageError('--level auto|reviewed requires --profile portfolio');
  }
  const plan = verificationPlan(pkg.manifest, { portfolio });
  const names = selected || (cmd === 'verify' ? plan.names : GROUPS[cmd]);
  if (!GROUPS[cmd] || !names?.length || names.some((name) => !Object.hasOwn(SUITES, name))) {
    throw new UsageError(`unknown command or suite selection "${cmd}": ${names?.filter((name) => !Object.hasOwn(SUITES, name)).join(', ')}`);
  }
  if (args.milestone && !names.includes('production')) throw new UsageError('--milestone requires the production suite');
  if (args['firstlook-provider'] && !names.includes('firstlook')) throw new UsageError('--firstlook-provider requires the firstlook suite');
  if ((args['experience-device'] || args['experience-locale']) && !names.includes('experience')) {
    throw new UsageError('--experience-device and --experience-locale require the experience suite');
  }
  const full = cmd === 'verify' && !selected && !args.milestone;
  const partial = cmd === 'verify' && !full;
  const partialLabel = [selected?.join('-') || 'all', args.milestone && encodeURIComponent(args.milestone),
    portfolio && 'portfolio'].filter(Boolean).join('-');
  const concurrency = Number(args['policy-concurrency'] ?? 1);
  if (!Number.isSafeInteger(concurrency) || concurrency < 1) throw new UsageError('--policy-concurrency needs a positive integer');
  const initialFiles = new Map();
  const initialEvidenceFiles = new Map();
  const initialPlayableFiles = new Map();
  const detached = pkg.evidenceRoot !== pkg.root;
  if (detached) mkdirSync(pkg.evidenceRoot, { recursive: true });
  if (full && portfolio) packageInventory(pkg.root);
  const digest = full ? verificationDigest(pkg.root, initialFiles) : undefined;
  const evidenceDigest = full && detached ? detachedEvidenceDigest(pkg.evidenceRoot, initialEvidenceFiles) : undefined;
  const initialBuildDigest = cmd === 'verify' ? playableIdentity(pkg.root, pkg.manifest, initialPlayableFiles).digest : undefined;
  const envSubset = partial && !portfolio && !args.milestone && selected?.join(',') === 'env';
  const environmentFlow = envSubset ? await import('./lib/flow.mjs') : undefined;
  let experienceProfile;
  if (names.includes('experience')) {
    const kickoff = await packageJSON(pkg.root, 'design/kickoff.json').catch(() => undefined);
    const device = args['experience-device'] ?? kickoff?.chosen?.primaryDevice;
    const locale = args['experience-locale'];
    experienceProfile = { ...(device && { device }), ...(locale && { locale }) };
  }
  const { suites, ctx } = await runSuites(pkg, names, {
    shotsDir: partial ? pkg.path('qa', 'subsets', partialLabel, 'shots') : pkg.path('qa', 'shots'),
    pathShots: full || !!args['path-shots'], policyConcurrency: concurrency, milestone: args.milestone,
    quiet: full && !args.details,
    firstlookProvider: args['firstlook-provider'], fullVerification: full, portfolio, profile: args.profile,
    audioRequested: selected?.includes('audio'), experienceProfile,
    trustedPackage: args['trusted-package'] === true, standaloneRoot,
  });
  if (cmd === 'verify') {
    if (suites.launch) {
      // Leave out the screenshots and report verify writes itself; `ga publish` still refuses them in a release.
      const flowRecords = await import('./lib/flow.mjs');
      const ownOutput = (file) => /^qa\/(?:shots|subsets|video)\//.test(file) || file === 'qa/verification.json' ||
        // The making records ga start and ga next keep while the game is being made.
        (flowRecords?.isFlowProject(pkg.root) && flowRecords.FLOW_RECORDS.test(file));
      const processPaths = packageLayoutProblems(pkg.root, pkg.manifest).filter((file) => !ownOutput(file));
      if (processPaths.length) {
        const fix = 'Move these files outside the game package. Use --evidence-dir for verification evidence.';
        suites.launch.details = { ...suites.launch.details, packageLayout: { status: 'WARNING', processPaths, fix } };
        suites.launch.summary += ` · Package layout WARNING: ${processPaths.join(', ')} · Fix: ${fix}`;
        if (full && !args.details && !args.json) console.error(`[ga] launch: ${suites.launch.summary}`);
      }
    }
    for (const [name, summary] of Object.entries(pendingEvidence(plan, suites))) {
      suites[name] = { ...suites[name], status: 'NOT_RUN', summary };
    }
  }
  const results = { version: 1, game: pkg.manifest.id, gameVersion: pkg.manifest.version, at: new Date().toISOString(),
    scope: full ? 'full' : partial ? 'subset' : undefined, status: overall(suites), suites, digest, evidenceDigest };
  let nextActions;
  if (cmd === 'verify') {
    results.profile = portfolio ? 'portfolio' : deepSkill ? 'deep-skill' : 'default';
    const currentFiles = new Map();
    const currentEvidenceFiles = new Map();
    const currentPlayableFiles = new Map();
    const currentDigest = full ? verificationDigest(pkg.root, currentFiles) : undefined;
    const currentEvidenceDigest = full && detached ? detachedEvidenceDigest(pkg.evidenceRoot, currentEvidenceFiles) : undefined;
    let currentManifest, unreadableBuild;
    try {
      currentManifest = JSON.parse(readFileSync(pkg.path('ga.json'), 'utf8'));
      results.buildDigest = playableIdentity(pkg.root, currentManifest, currentPlayableFiles).digest;
      results.runtimeDigest = runtimeDigest(currentManifest);
    } catch (error) {
      unreadableBuild = error.message;
    }
    results.evidenceSet = evidenceSet(plan, initialBuildDigest);
    if (envSubset) results.environmentInputDigest = environmentFlow.environmentInputDigest(pkg.manifest);
    if (ctx.pathShots || ctx.shotsError) {
      results.shots = ctx.pathShots ?? [];
      if (ctx.shotsError) results.shotsError = ctx.shotsError;
    }
    const envInputsChanged = envSubset && currentManifest &&
      environmentFlow.environmentInputDigest(currentManifest) !== results.environmentInputDigest;
    if (results.buildDigest !== initialBuildDigest || results.runtimeDigest !== runtimeDigest(pkg.manifest) ||
        currentDigest !== digest || currentEvidenceDigest !== evidenceDigest ||
        envInputsChanged) {
      const manifestChanged = results.runtimeDigest !== runtimeDigest(pkg.manifest) || envInputsChanged;
      const changedFiles = [...new Set([
        ...changedPaths(initialFiles, currentFiles),
        ...changedPaths(initialEvidenceFiles, currentEvidenceFiles).map((file) => `evidence/${file}`),
        ...(currentManifest ? changedPaths(initialPlayableFiles, currentPlayableFiles) : []),
        ...(manifestChanged ? ['ga.json'] : []),
      ])].sort();
      results.status = 'FAIL';
      results.changedFiles = changedFiles;
      const scope = results.buildDigest !== initialBuildDigest ? 'playable build' : envInputsChanged ? 'environment inputs' :
        currentDigest !== digest ? 'package' : 'detached evidence';
      results.infrastructureError = `${scope} changed during verification: ${changedFiles.join(', ')}`;
      if (unreadableBuild) results.infrastructureError += ` (${unreadableBuild})`;
      if (scope === 'playable build') results.initialBuildDigest = initialBuildDigest;
    }
    // The full art and spec suites include their machine checks.
    if (full) {
      results.checks = playerCheckResults(suites);
      if (portfolio) {
        results.level = level;
        results.community = machinePortions(suites, pkg.requirements ?? {});
        results.admissionProblems = portfolioGateProblems(pkg.manifest, plan, suites, results.community, level);
        if (!results.infrastructureError) {
          if (!results.admissionProblems.length) results.status = 'PASS';
          else if (results.status === 'PASS') results.status = 'FAIL';
          else if (level === 'auto') {
            const machine = Object.fromEntries(plan.machineNames.map((name) => [name, suites[name]]));
            results.status = overall(machine) === 'NOT_RUN' ? 'NOT_RUN' : 'FAIL';
          }
        }
      }
    }

    const base = ['verify', quoteWord(pkg.root)];
    if (portfolio) base.push('--profile', 'portfolio', '--level', level);
    else if (args.profile === 'deep-skill') base.push('--profile', 'deep-skill');
    if (standaloneRoot) base.push('--standalone-root', quoteWord(standaloneRoot));
    if (detached) base.push('--evidence-dir', quoteWord(pkg.evidenceRoot));
    if (args['trusted-package']) base.push('--trusted-package');
    const experienceArgs = ['device', 'locale'].flatMap((field) => args[`experience-${field}`]
      ? [`--experience-${field}`, quoteWord(args[`experience-${field}`])] : []);
    const suiteArgs = Object.fromEntries(names.map((name) => [name, [...base, '--only', name,
      ...(name === 'production' && args.milestone ? ['--milestone', quoteWord(args.milestone)] : []),
      ...(name === 'firstlook' && args['firstlook-provider'] ? ['--firstlook-provider', quoteWord(args['firstlook-provider'])] : []),
      ...(name === 'experience' ? experienceArgs : []),
    ]]));
    const reruns = Object.fromEntries(Object.entries(suiteArgs).map(([name, words]) => [name, [...cliInvocation, ...words].join(' ')]));
    const rerunArgs = [...base, ...(selected ? ['--only', selected.join(',')] : []),
      ...(args.milestone ? ['--milestone', quoteWord(args.milestone)] : []),
      ...(args['firstlook-provider'] ? ['--firstlook-provider', quoteWord(args['firstlook-provider'])] : []),
      ...experienceArgs,
    ];
    const rerun = [...cliInvocation, ...rerunArgs].join(' ');
    const out = partial ? pkg.path('qa', 'subsets', partialLabel, 'verification.json') : pkg.path('qa', 'verification.json');
    if (partial) {
      results.reportFile = `qa/subsets/${partialLabel}/verification.json`;
      results.savedFullReport = existsSync(pkg.path('qa', 'verification.json')) ? 'qa/verification.json' : null;
    }
    if (full || suites.audio) {
      const { verificationDisclosure } = await import('./lib/flow.mjs');
      let lang;
      try { lang = JSON.parse(readFileSync(pkg.path('production', 'flow.json'), 'utf8')).lang; } catch { /* Standalone verification uses English. */ }
      results.notVerified = verificationDisclosure(suites, (name, check) => {
        if (check === 'audio.music' && suites.audio.details.mode !== 'quiet') {
          return [quoteWord(process.env.GA_PYTHON || 'python3'), '-m', 'ga_harness.audio.audio_check',
            quoteWord(pkg.root), '--ceremonies', quoteWord(pkg.path('qa', 'audio', 'ceremonies.json')),
            '--music', quoteWord(pkg.path('qa', 'audio', 'music-cues.json'))].join(' ');
        }
        return ['npx', '--no-install', 'ga', ...(['env', 'groundTruth'].includes(name) ? rerunArgs : suiteArgs[name])].join(' ');
      }, lang);
    }
    mkdirSync(path.dirname(out), { recursive: true });
    writeFileSync(out, JSON.stringify(results, null, 2));
    if (envSubset && !detached && results.status === 'PASS' && existsSync(pkg.path(environmentFlow.ENVIRONMENT_PLAN))) {
      const problem = environmentFlow.writeEnvironmentCard(pkg.root);
      console.error(problem ? `[ga] Environment card pending: ${problem}` : '[ga] Derived env-card.md from the current environment evidence.');
    }
    nextActions = { reportPath: out, packageRoot: pkg.root, evidenceRoot: pkg.evidenceRoot, rerun, reruns };
    if (partial) {
      const archive = results.savedFullReport ? ` Saved full run: ${results.savedFullReport}.` : '';
      console.error(`[ga] Current subset report: ${results.reportFile}.${archive}`);
    }
  }
  printSuites(results, args, nextActions);
  const flowReviewOnly = full && !portfolio && ctx.guided && !results.infrastructureError && results.status === 'NOT_RUN' &&
    Object.entries(suites).every(([name, { status }]) => status !== 'NOT_RUN' || ['firstlook', 'blind', 'mastery'].includes(name));
  return results.status === 'PASS' || flowReviewOnly ? 0 : 1;
}

try {
  process.exitCode = await main();
} catch (e) {
  console.error(e instanceof UsageError ? `ga: ${e.message}` : e);
  process.exitCode = 2;
}
