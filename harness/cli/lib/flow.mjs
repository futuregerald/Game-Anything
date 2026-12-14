import { creationMode } from '../../core/mode.mjs';
import { nativeStages } from '../../../modes/native/workflow.mjs';
// The making flow behind `ga start` and `ga next`. A request such as "make a game about bubble sort"
// becomes a project whose next step is always one command away. Each stage names the files it
// expects, checks them, and only then hands out the next step, so a template is never applied
// before the guided design passes.
import { createHash } from 'node:crypto';
import { existsSync, linkSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { inspectBuildSourceReview, inspectSourcePassage, SOURCE_REVIEW, sourceReviewProblem } from '../../evaluation/rule-sources.mjs';
import { checkBible } from './art-recipe.mjs';
import { playableIdentity } from './blind.mjs';
import { checkpointRuntimeDigest, greyboxMotionProblems, motionPlanProblems, sliceArtProblems } from './checkpoint.mjs';
import { experienceGate, experienceSignals } from './experience-gate.mjs';
import { handoffExperienceProblems, PLAY_EXPERIENCE_REPORT } from './play-experience.mjs';
import { BROWSER_READY_MS, loadPackage, openBrowser, openGame, UsageError } from '../../core/runtime.mjs';
import { driveWitness, witnessMatches, witnessObservation } from './live-input.mjs';
import { boundAdoptionProblem, readProjectJsonBytes } from './init.mjs';
import { lintRequirements } from '../../evaluation/suites.mjs';
import { inputProfiles } from './cold-input.mjs';
import { AUDIO_ROUTE } from './audio-suite.mjs';
import { animPlanProblem } from './anim.mjs';
import { canonicalLocale, gamePlatforms, localeConfig, platformViewport, readingUnits, tabletViewports } from './presentation.mjs';
import { topicMatch } from './residue.mjs';
import { evidenceSetProblems, suiteApplicability, verificationDigest, verificationPlan, verificationStatus } from './registry.mjs';

export const FLOW_FILE = 'production/flow.json';
const FLOW_TIMELINE = 'qa/sessions/flow-timeline.json';
// Records the flow writes into the game folder while it is made; `ga publish` still keeps them out of a release.
export const FLOW_RECORDS = /^(?:production\/(?:flow|checkpoints|adoption)\.json|production\/evidence\/.+|design\/(?:kickoff|concept-scores|concept-pick|slice-scores|art-family|art-play|polish-\d+)\.json|design\/sources\/.+|design\/(?:concept|animation)\.md|qa\/audio(?:-route\.json|\/.+)|qa\/(?:environment|offline-route|play-experience|source-review)\.json|qa\/experience\/.+|qa\/sessions\/(?:flow-(?:timeline|delivery-\d+|classroom-\d+)\.json|classroom-[\w-]+\/.+))$/;
export const ENVIRONMENT_REPORT = 'qa/subsets/env/verification.json';
export const ENVIRONMENT_PLAN = 'qa/environment.json';
const ENVIRONMENT_CARD = 'env-card.md';
const PYTHON_RESET = 'https://github.com/HKUDS/Game-Anything/blob/main/README.md#agent-training';
const RUBRIC = ['experience target', 'dynamics chain', 'real decisions', 'knowledge in the rules',
  'feedback and first minute', 'place, cast and screenshot', 'fun to watch', 'replay'];
const PASS_TOTAL = 13;
const DECISIONS = 2; // index of "real decisions" in RUBRIC
const ROUTES = ['gen', 'local', 'open', 'code'];
const SKILLS = fileURLToPath(new URL('../../../modes/guided/skills', import.meta.url));

const read = (root, file) => {
  const full = path.join(root, file);
  if (!existsSync(full)) return undefined;
  try { return JSON.parse(readFileSync(full, 'utf8')); } catch (error) { return { __error: error.message }; }
};
const text = (value) => typeof value === 'string' && value.trim().length > 0;
const delegated = (value) => /^(?:你定|您定|你决定|你来定|听你的|you decide|up to you)[.!。！\s]*$/iu.test(value ?? '');
const total = (scores) => scores.reduce((sum, score) => sum + score, 0);
const json = (value) => `${JSON.stringify(value, null, 2)}\n`;
const cardDigest = ({ id, title, card }) => createHash('sha256').update(json({ id, title, card })).digest('hex');
const currentHandoff = (root) => read(root, FLOW_FILE)?.version >= 4;
const sourceCards = (root) => read(root, FLOW_FILE)?.version >= 6;
const agentSupport = (manifest) => manifest?.claims?.agents !== false;
const knowledgeShapes = new Set(JSON.parse(readFileSync(new URL('../../core/schemas/structure.schema.json', import.meta.url))).$defs.shape.enum);
const DELIVERY_MODES = ['self', 'offline-file', 'classroom-link'];
const DEVICES = ['desktop', 'phone', 'tablet'];
const kickoffChoice = (root) => read(root, 'design/kickoff.json')?.chosen;
const classroomMode = (root) => {
  const mode = kickoffChoice(root)?.deliveryMode;
  return mode === 'offline-file' || mode === 'classroom-link' ? mode : undefined;
};
const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex');
const classroomFile = (flow) => `qa/sessions/flow-classroom-${flow?.round ?? 1}.json`;
const optionLabel = /^[A-Z]$/u;
const shownOption = (row, question) => optionLabel.test(row?.label ?? '') && text(row.rendered) &&
  question?.includes?.(row.rendered) && new RegExp(`(^|[\\s(（\\[【])${row.label}(?=$|[\\s.)）\\]】、:：–—-])`, 'u').test(row.rendered);

/** Problems with one 8-part rubric score list, or [] when it is well formed. */
function scoreShape(scores, label) {
  if (!Array.isArray(scores) || scores.length !== RUBRIC.length || !scores.every((s) => [0, 1, 2].includes(s))) {
    return [`${label}: scores must be ${RUBRIC.length} numbers, each 0, 1 or 2, in this order: ${RUBRIC.join(', ')}`];
  }
  return [];
}
// Evidence is a real quote: long enough to say something, and a different line for each dimension.
const flat = (value) => String(value ?? '').replace(/[*_`#>]/g, '').replace(/\s+/g, ' ').trim().toLowerCase();
const substantiveQuote = (quote) => /\p{Script=Han}/u.test(quote) ? readingUnits(quote, 'zh-CN') >= 8 : flat(quote).length >= 12;
function evidenceProblems(evidence, label, source) {
  if (!Array.isArray(evidence) || evidence.length !== RUBRIC.length || !evidence.every(text)) return [];
  const problems = [];
  if (evidence.some((e) => !substantiveQuote(e))) problems.push(`${label}: each evidence line must quote at least a phrase (12 characters, or 8 Chinese reading units)`);
  if (new Set(evidence.map(flat)).size < evidence.length) problems.push(`${label}: each dimension needs its own evidence line`);
  if (source !== undefined) {
    const missing = evidence.filter((e) => !flat(source).includes(flat(e)));
    if (missing.length) problems.push(`${label}: evidence must be quoted word for word from design/concept.md (not found: "${String(missing[0]).slice(0, 60)}")`);
  }
  return problems;
}
const KNOWLEDGE_RULE = 3; // index of "knowledge in the rules" in RUBRIC
const PLACE_CAST = 5; // index of "place, cast and screenshot" in RUBRIC
export const passes = (scores) => total(scores) >= PASS_TOTAL && !scores.includes(0) && scores[DECISIONS] === 2;
export const passesForMode = (scores, { deepSkill = false } = {}) => deepSkill
  ? total(scores) >= PASS_TOTAL && !scores.includes(0) && scores[DECISIONS] >= 1 && scores[KNOWLEDGE_RULE] === 2 && scores[PLACE_CAST] >= 1
  : passes(scores);
const isDeepSkillProject = (root) => read(root, 'ga.json')?.mode === 'deep-skill' || read(root, FLOW_FILE)?.pedagogyMode === 'deep-skill';
const DRY_TUTORIAL_PATTERN = /\b(?:static tutorial webpage|dry tutorial|quiz webpage|multiple-choice quiz|documentation page|read-only textbook)\b/iu;

function conceptSourceProblems(root, concept, conceptDigest, contract) {
  const { claim, passage, normal, contrast, consequence, shape, fit } = concept.card?.knowledge ?? {};
  if (![claim, consequence, fit, normal?.situation, normal?.outcome, contrast?.situation, contrast?.outcome].every(text) ||
      !knowledgeShapes.has(shape) || !['boundary', 'misconception'].includes(contrast.kind) ||
      flat(normal.situation) === flat(contrast.situation) || flat(normal.outcome) === flat(contrast.outcome)) {
    return ['card.knowledge needs a claim, normal and boundary or misconception examples with different situations and outcomes, a visible consequence, a knowledge shape and how both examples fit the topic'];
  }
  const evidence = inspectSourcePassage(root, contract, passage, { playable: read(root, 'ga.json')?.entry?.split('/')[0] });
  if (evidence.problem) return [`card.knowledge: ${evidence.problem}`];
  const digest = sha256(json([conceptDigest, cardDigest(concept), evidence.digest]));
  const problem = sourceReviewProblem(digest, concept.sourceReview);
  return problem ? [`sourceReview: ${problem}`] : [];
}

const caseFamilies = (value) => Array.isArray(value) ? value : [];
const meaningful = (value) => text(value) && substantiveQuote(value) && !/^(?:x{3}|todo|tbd|dummy|placeholder|sample)(?:[\s.:_-]|$)/iu.test(value.trim());
function agentPlanProblems(plan) {
  const families = caseFamilies(plan?.caseFamilies);
  const fields = [plan?.task, plan?.publicInputs, plan?.legalActions, plan?.shortcut, plan?.terminalWitness];
  if (!text(plan?.capability) || !fields.every(meaningful) ||
      new Set(fields.map(flat)).size !== fields.length ||
      families.length < 2 || !families.every((family) => text(family?.id) && meaningful(family.case)) ||
      new Set(families.map((family) => flat(family.id))).size !== families.length ||
      new Set(families.map((family) => flat(family.case))).size !== families.length) {
    return ['name the capability, task, public inputs, legal actions, shortcut, two distinct case families and terminal witness'];
  }
  return [];
}

export function conceptProblems(root) { return checkConcept(root); }

function checkConcept(root) {
  const problems = [];
  if (!existsSync(path.join(root, 'design', 'concept.md'))) problems.push('design/concept.md is missing');
  const s = read(root, 'design/concept-scores.json');
  if (!s) return [...problems, 'design/concept-scores.json is missing'];
  if (s.__error) return [...problems, `design/concept-scores.json is not JSON: ${s.__error}`];
  const conceptFile = path.join(root, 'design', 'concept.md');
  const conceptText = existsSync(conceptFile) ? readFileSync(conceptFile, 'utf8') : undefined;
  const digest = conceptText !== undefined && createHash('sha256').update(conceptText).digest('hex');
  if (digest && s.conceptDigest !== digest) {
    const missing = s.concepts?.flatMap?.((c) => Array.isArray(c?.evidence) ? c.evidence : [])
      ?.find((quote) => text(quote) && !flat(conceptText).includes(flat(quote)));
    problems.push(`refresh review for this revision: scores must review the current design/concept.md; ${missing
      ? `the prior quote “${missing.slice(0, 60)}” is missing` : 'the recorded concept text digest differs'}; record conceptDigest "${digest}" after review`);
  }
  const deepSkill = isDeepSkillProject(root);
  const cal = s.calibration ?? {};
  if (!text(cal.design)) problems.push('calibration.design: write the obvious design for this topic in a few lines');
  const calShape = scoreShape(cal.scores, 'calibration');
  problems.push(...calShape);
  if (!calShape.length && (passesForMode(cal.scores, { deepSkill }) || (!deepSkill && cal.scores[DECISIONS] !== 0) ||
      (deepSkill && cal.scores[DECISIONS] !== 0 && cal.scores[PLACE_CAST] !== 0))) {
    problems.push(deepSkill
      ? 'calibration: the obvious design (e.g. a dry tutorial webpage) must fail with "real decisions" or "place, cast and screenshot" at 0; if it does not, the scoring is too generous — rescore everything more strictly'
      : 'calibration: the obvious design must fail with "real decisions" at 0; if it does not, the scoring is too generous — rescore everything more strictly');
  }
  const concepts = Array.isArray(s.concepts) ? s.concepts : [];
  const requiresPassage = sourceCards(root);
  const agentCards = read(root, FLOW_FILE)?.version >= 7 && agentSupport(read(root, 'ga.json'));
  const contract = requiresPassage ? read(root, 'requirements.json') : undefined;
  if (concepts.length < 3) problems.push('concepts: draft and score at least three different concepts');
  const ids = new Set();
  for (const [i, c] of concepts.entries()) {
    const label = `concepts[${i}]${c?.id ? ` (${c.id})` : ''}`;
    if (!text(c?.id) || ids.has(c.id)) problems.push(`${label}: needs a unique id`);
    ids.add(c?.id);
    problems.push(...scoreShape(c?.scores, label));
    if (!Array.isArray(c?.evidence) || c.evidence.length !== RUBRIC.length || !c.evidence.every(text)) {
      problems.push(`${label}: evidence must quote the line behind each of the ${RUBRIC.length} scores`);
    } else {
      problems.push(...evidenceProblems(c.evidence, label, conceptText));
      const decision = c.evidence[DECISIONS];
      if (!deepSkill && c.scores?.[DECISIONS] === 2 &&
          /\b(?:every|all) other (?:button|move|action)s? (?:is|are) disabled\b|(?:其余|其他)(?:按键|按钮|操作|动作)(?:都|均)(?:被禁用|不可用)/iu.test(decision)) {
        problems.push(`${label}: the decision quote describes a forced move; cite the actual competing choices and their consequences or revise the score`);
      }
    }
    if (!scoreShape(c?.scores, label).length && passesForMode(c.scores, { deepSkill })) {
      const { options, why, payoff } = c.choiceRationale ?? {};
      const validChoice = Array.isArray(options) && options.length === 2 && text(why) && substantiveQuote(why) && text(payoff) &&
        options.every((option) => text(option?.move) && text(option?.consequence)) &&
        flat(options[0].move) !== flat(options[1].move) &&
        flat(options[0].consequence) !== flat(options[1].consequence) &&
        [...options.flatMap(({ move, consequence }) => [move, consequence]), payoff]
          .every((phrase) => substantiveQuote(phrase) && flat(conceptText).includes(flat(phrase)));
      if (deepSkill) {
        const worldText = [c.card?.firstScreenshot, c.card?.best10s, c.evidence?.[PLACE_CAST]].filter(text).join(' ');
        if (DRY_TUTORIAL_PATTERN.test(worldText) || !substantiveQuote(c.card?.best10s ?? '')) {
          problems.push(`${label}: deep-skill concepts must produce real in-world toy consequences on an animated stage (no dry tutorial webpages)`);
        }
        const { toy, worldReaction, extremeReaction } = c.toyConsequence ?? {};
        const validToy = text(toy) && text(worldReaction) && text(extremeReaction) &&
          [worldReaction, extremeReaction].every((phrase) => substantiveQuote(phrase) && flat(conceptText).includes(flat(phrase)));
        if (!validChoice && !validToy) {
          problems.push(`${label}: deep-skill concepts need either choiceRationale or toyConsequence {toy, worldReaction, extremeReaction} quoted from design/concept.md`);
        }
      } else if (!validChoice) {
        problems.push(`${label}: choiceRationale needs two reachable moves, a distinct observable consequence for each and a payoff quoted from design/concept.md, plus why a player would choose either line`);
      }
      if (requiresPassage) problems.push(...conceptSourceProblems(root, c, digest, contract).map((problem) => `${label}: ${problem}`));
    }
    if (!text(c?.reviewer) || /^(self|me|author|same)$/i.test(c.reviewer.trim())) {
      problems.push(`${label}: reviewer must name the separate reviewer (another session, a fresh agent or a person)`);
    }
    for (const field of ['role', 'decision', 'firstScreenshot', 'best10s']) {
      if (!text(c?.card?.[field])) problems.push(`${label}: card.${field} is missing`);
    }
    if (agentCards) problems.push(...agentPlanProblems(c?.card?.agent).map((problem) => `${label}: card.agent: ${problem}`));
    if (currentHandoff(root)) {
      const { device, object, cue, choice } = c?.card?.opening ?? {};
      const primary = read(root, 'design/kickoff.json')?.chosen?.primaryDevice ??
        (read(root, FLOW_FILE)?.mode === 'polish' ? gamePlatforms(read(root, 'ga.json') ?? {})[0] : undefined);
      if (!['desktop', 'phone', 'tablet'].includes(device) || device !== primary ||
          ![object, cue, choice].every(text)) {
        problems.push(`${label}: card.opening needs the kickoff primaryDevice, the first purposeful object, its cue and the choice that follows`);
      }
    }
  }
  const passing = concepts.filter((c) => !scoreShape(c?.scores, '').length && passesForMode(c.scores, { deepSkill }));
  if (concepts.length && passing.length < 2) {
    problems.push(deepSkill
      ? `${passing.length ? 'only one concept passes' : 'no concept passes'} (at least ${PASS_TOTAL}/16, no zero, "knowledge in the rules" at 2, real in-world toy consequences): revise the weakest dimension or find a new concept`
      : `${passing.length ? 'only one concept passes' : 'no concept passes'} (at least ${PASS_TOTAL}/16, no zero, "real decisions" at 2): the person chooses between at least two, so revise the weakest dimension or find a new concept`);
  }
  if (!passing.some((c) => c.id === s.recommended)) problems.push('recommended must name a passing concept');
  return problems;
}

export function kickoffProblems(root) {
  const k = read(root, 'design/kickoff.json');
  if (!k) return ['design/kickoff.json is missing: send the person the one kickoff message and record their reply'];
  if (k.__error) return [`design/kickoff.json is not JSON: ${k.__error}`];
  const problems = [];
  if (!text(k.question)) problems.push('question: paste the message you sent');
  if (!text(k.answer)) problems.push('answer: paste the person\'s reply verbatim');
  for (const field of ['focus', 'audience', 'length', 'look']) if (!text(k.chosen?.[field])) problems.push(`chosen.${field} is missing`);
  if (!Array.isArray(k.chosen?.musts)) problems.push('chosen.musts: list what the person said the game must or must not have (empty list if none)');
  if (!Array.isArray(k.assumed)) problems.push('assumed: list the choices you made for the person (empty list if none)');
  if (currentHandoff(root)) {
    if (!DEVICES.includes(k.chosen?.primaryDevice)) {
      problems.push('chosen.primaryDevice: record desktop, phone or tablet');
    }
    const fields = ['focus', 'audience', 'primaryDevice', 'length', 'look'];
    if (read(root, FLOW_FILE)?.version >= 5 || k.chosen?.deliveryMode !== undefined) {
      fields.splice(3, 0, 'deliveryMode');
      if (!DELIVERY_MODES.includes(k.chosen?.deliveryMode)) {
        problems.push('chosen.deliveryMode: record self, offline-file or classroom-link from the device question');
      }
      const { devices, network, browserFloor } = k.chosen?.deliveryTarget ?? {};
      if (!Array.isArray(devices) || !devices.includes(k.chosen?.primaryDevice) ||
          devices.some((device) => !DEVICES.includes(device)) || new Set(devices).size !== devices.length ||
          !text(network) || !text(browserFloor)) {
        problems.push('chosen.deliveryTarget: record devices including primaryDevice, school network constraints and the lowest browser/version. Record unknown details as "unknown".');
      }
    }
    if (sourceCards(root)) fields.splice(0, 1, 'domainObject', 'focus', 'learningEvidence');
    const map = k.optionMap;
    if (!Array.isArray(map) || map.some((row) => !fields.includes(row?.field) ||
      !text(row.value) || !shownOption(row, k.question))) {
      problems.push('kickoff.optionMap: save the exact rendered options with field, label, value and rendered text');
    } else {
      const letters = delegated(k.answer) ? [] : (/^[A-Z](?:[A-Z]|[ ,，\/]+[A-Z])*[.!。！]?$/iu.test(k.answer?.trim() ?? '')
        ? k.answer.trim().toUpperCase().match(/[A-Z]/gu) : null);
      if (letters?.length > fields.length) problems.push('kickoff reply has more letters than the rendered options');
      for (const [index, field] of fields.entries()) {
        const rows = map.filter((row) => row.field === field);
        const label = letters?.[index];
        const assumed = Array.isArray(k.assumed) && k.assumed.includes(field);
        const row = label ? rows.find((option) => option.label === label) : rows.find((option) => option.recommended === true);
        if (rows.length < 2 || rows.length > 3 || new Set(rows.map(({ label }) => label)).size !== rows.length ||
            (field === 'deliveryMode' && !DELIVERY_MODES.every((mode) => rows.some(({ value }) => value === mode))) ||
            (field === 'learningEvidence' && (rows.length !== 2 || !['rules-only', 'assess-learning'].every((value) => rows.some((row) => row.value === value)))) ||
            rows.filter((option) => option.recommended === true).length !== 1) {
          problems.push(`kickoff.optionMap: show two or three distinct options for ${field} and mark one recommendation`);
        } else if ((label || assumed || letters) && (row?.value !== k.chosen?.[field] || (!label && !assumed))) {
          problems.push(`kickoff.optionMap: ${field} does not match ${label ? `reply ${label}` : 'the recorded recommendation'}`);
        }
      }
    }
  }
  const req = read(root, 'requirements.json');
  if (sourceCards(root)) {
    if (!text(k.chosen?.domainObject)) problems.push('chosen.domainObject: name the object or situation the player will judge');
    if (!['rules-only', 'assess-learning'].includes(k.chosen?.learningEvidence)) {
      problems.push('chosen.learningEvidence: record rules-only or assess-learning from the kickoff reply');
    } else if (k.chosen.learningEvidence === 'assess-learning' ? !text(req?.learningClaim) : req?.learningClaim !== undefined) {
      problems.push('requirements.json.learningClaim: record the claimed improvement only if the kickoff requests a learning assessment');
    }
  }
  if (!req?.frozen || !Array.isArray(req.requirements) || !req.requirements.length) {
    problems.push('requirements.json: write one requirement per answer (R1, R2, …) and set "frozen": true');
  } else {
    problems.push(...lintRequirements(req).map((issue) => `requirements.json: ${issue}`));
    if (text(k.answer) && !String(req.userWords ?? '').split(/\r?\n/u).some((line) => line === k.answer)
        && !String(req.userWords ?? '').endsWith(`\n${k.answer}`)) {
      problems.push('requirements.json: append the exact kickoff reply on its own line in userWords');
    }
    const user = req.requirements.filter((requirement) => requirement?.source === 'user');
    if (!user.length || (!delegated(k.answer) && !user.some(({ quote }) => text(quote) && String(k.answer ?? '').includes(quote)))) {
      problems.push('requirements.json: map the person’s kickoff reply to user requirements and mark delegated defaults assumed');
    }
    if (delegated(k.answer) && !k.assumed?.length) problems.push('assumed: record the recommendations used for the delegated reply');
  }
  return problems;
}

export function pickProblems(root) {
  const p = read(root, 'design/concept-pick.json');
  if (!p) return ['design/concept-pick.json is missing: show the person the passing concept cards and record their choice'];
  if (p.__error) return [`design/concept-pick.json is not JSON: ${p.__error}`];
  const problems = [];
  if (!text(p.question)) problems.push('question: paste the message with the concept cards you sent');
  if (!text(p.answer)) problems.push('answer: paste the person\'s reply verbatim');
  const scores = read(root, 'design/concept-scores.json');
  const passing = new Map((Array.isArray(scores?.concepts) ? scores.concepts : [])
    .filter((c) => !scoreShape(c?.scores, '').length && passes(c.scores)).map((c) => [c.id, c]));
  if (!passing.has(p.concept)) problems.push('concept must be the id of a passing concept from design/concept-scores.json');
  if (delegated(p.answer) && p.concept !== scores?.recommended) problems.push('a delegated concept pick must use the recommended concept');
  if (currentHandoff(root)) {
    const chosen = passing.get(p.concept);
    const map = p.optionMap;
    if (!Array.isArray(map) || map.length < 2 || map.length > 3 ||
        new Set(map.map((row) => row?.label)).size !== map.length ||
        new Set(map.map((row) => row?.concept)).size !== map.length ||
        map.some((row) => !shownOption(row, p.question) || !passing.has(row.concept))) {
      problems.push('concept-pick.optionMap: save the label, concept ID and exact rendered text for every card shown');
    } else {
      const label = /^([A-Z])[.!。！]?$/iu.exec(p.answer?.trim() ?? '')?.[1]?.toUpperCase();
      if (!map.some(({ concept }) => concept === p.concept) ||
          label && map.find((row) => row.label === label)?.concept !== p.concept) {
        problems.push('concept-pick: the recorded concept does not match the option shown for the reply');
      }
      const changed = map.find((row) => row.cardDigest !== cardDigest(passing.get(row.concept)));
      if (changed) problems.push(`refresh review for this revision: card ${changed.label} (${changed.concept}) changed since it was shown`);
      else {
        const missing = map.find(({ concept, rendered }) => {
          const opening = passing.get(concept).card?.opening;
          return !['object', 'cue', 'choice'].every((key) => text(opening?.[key]) && flat(rendered).includes(flat(opening[key])));
        });
        if (missing) problems.push(`concept-pick.optionMap: show the opening object, cue and choice on card ${missing.label}`);
        if (sourceCards(root)) {
          const omitted = map.find(({ concept, rendered }) => {
            const { normal, contrast, consequence } = passing.get(concept).card?.knowledge ?? {};
            return ![normal?.situation, normal?.outcome, contrast?.situation, contrast?.outcome, consequence]
              .every((line) => text(line) && flat(rendered).includes(flat(line)));
          });
          if (omitted) problems.push(`concept-pick.optionMap: show both cases and the visible consequence on card ${omitted.label}`);
        }
        if (read(root, FLOW_FILE)?.version >= 7 && agentSupport(read(root, 'ga.json'))) {
          const omitted = map.find(({ concept, rendered }) => {
            const task = passing.get(concept).card?.agent?.task;
            return !text(task) || !flat(rendered).includes(flat(task));
          });
          if (omitted) problems.push(`concept-pick.optionMap: show the agent task on card ${omitted.label}`);
        }
      }
    }
    if (chosen && p.cardDigest !== cardDigest(chosen)) {
      problems.push(`refresh review for this revision: record the chosen ${chosen.id} card digest after its review`);
    }
  }
  return problems;
}

/** The latest owner decision for a checkpoint stage ('target' is the style review). */
function lastDecision(root, stage, round) {
  const ledger = read(root, 'production/checkpoints.json');
  return (Array.isArray(ledger?.decisions) ? ledger.decisions : []).findLast((d) => d.stage === stage && (round === undefined || d.round === round));
}

function approved(d, label, how, digest, runtimeDigest) {
  if (!d) return [`the person has not reviewed the ${label} yet: ${how}`];
  if (d.verdict !== 'approve') {
    const shots = Array.isArray(d.shots) ? d.shots.map((shot) => shot.path).filter(text) : [];
    const attachments = shots.length ? `\n    Open each feedback screenshot before fixing:\n${shots.map((shot) => `    ${shot}`).join('\n')}` : '';
    return [`the person asked for changes to the ${label} ("${d.note}"): make them, then open the review again${attachments}`];
  }
  if (digest && (!d.buildDigest || !d.runtimeDigest)) {
    return [`the previous ${label} approval has no build or runtime digest; request review for this revision: ${how}`];
  }
  if (digest && (d.buildDigest !== digest || d.runtimeDigest !== runtimeDigest)) {
    return [`the ${label} approval is for an older build: ${how}`];
  }
  return [];
}

export function artProblems(root) {
  const problems = [];
  if (read(root, FLOW_FILE)?.version >= 3) problems.push(...motionPlanProblems(root));
  const bible = read(root, 'design/art-bible.json');
  if (!bible) problems.push('design/art-bible.json is missing: run ga art bible <dir> and fill it');
  else if (bible.__error) problems.push(`design/art-bible.json is not JSON: ${bible.__error}`);
  else problems.push(...checkBible(bible).map((p) => `art bible: ${p}`));
  const r = read(root, 'design/art-route.json');
  if (!r) return [...problems, 'design/art-route.json is missing'];
  if (r.__error) return [...problems, `design/art-route.json is not JSON: ${r.__error}`];
  if (!ROUTES.includes(r.route)) problems.push(`route must be one of ${ROUTES.join(', ')}`);
  if (!text(r.why)) problems.push('why: say what this machine and host can do (paste the ga art tier lines you used)');
  if (r.route === 'open' && !text(r.family)) problems.push('family: name the one open asset family (ga art family) or search ids the cast and props come from');
  if (r.route === 'open' && text(r.family)) {
    const tried = read(root, 'design/art-family.json')?.attempts;
    const searched = read(root, 'design/art-search.json');
    if (!(Array.isArray(tried) && tried.some((a) => a?.id === r.family && a.ok === true && Number.isInteger(a.files) && a.files > 0)) &&
        !searched?.results?.some?.((asset) => asset?.id === r.family)) {
      problems.push(`family: "${r.family}" has no successful ga art family run recorded (design/art-family.json) and no ga art search record; run ga art family <dir> --list, then ga art family <dir> <id>`);
    }
  }
  return problems;
}

export function styleProblems(root, flow) {
  const route = read(root, 'design/art-route.json');
  const problems = [];
  if (route?.route === 'open') {
    const ledger = read(root, 'game/assets/manifest.json');
    const prefix = `family/${route.family}/`;
    const search = read(root, 'design/art-search.json')?.results;
    const selected = Array.isArray(search) && search.find((asset) => asset?.id === route.family);
    const imported = Array.isArray(ledger?.assets) && ledger.assets.some((asset) =>
      typeof asset?.path === 'string' && (asset.path.startsWith(prefix) || selected?.pageUrl && selected.pageUrl === asset.source?.url) &&
      !asset.path.split('/').some((part) => part === '..') && asset.source?.kind === 'reuse' && text(asset.source.license)
      && lstatSync(path.join(root, 'game/assets', asset.path), { throwIfNoEntry: false })?.isFile());
    if (!imported) problems.push('import the named open family and keep its files and licences in the asset ledger before asking for style approval');
  }
  const round = flow?.mode === 'polish' ? flow.round : undefined;
  const decision = lastDecision(root, 'target', round);
  const how = 'run ga shots <dir> --art, then open ga checkpoint <dir> style --still <key art> and record their verdict';
  if (read(root, FLOW_FILE)?.version >= 2 && decision?.verdict === 'approve' &&
      !/^qa\/shots\/art-[a-f0-9-]{36}\/art\.json$/u.test(decision.artCapture ?? '')) {
    problems.push(`the style approval needs the in-engine first move: ${how}`);
  }
  return problems.length ? problems : approved(decision, 'style', how);
}

function adoptionSelection(root, flow) {
  const id = read(root, 'design/concept-pick.json')?.concept;
  const scores = read(root, 'design/concept-scores.json');
  const chosen = scores?.concepts?.find(({ id: candidate }) => candidate === id);
  return { locale: flow?.lang, concept: { id, digest: scores?.conceptDigest, cardDigest: chosen && cardDigest(chosen) } };
}

function inheritedEnvironment(root, manifest, receipt) {
  if (!agentSupport(manifest) || !manifest?.entry) return;
  const binding = read(root, 'game/data/content-binding.json');
  const knowledge = read(root, 'design/knowledge.json');
  const levelPlan = read(root, 'design/levels.json');
  const structure = receipt?.structure?.id ?? levelPlan?.structure?.id;
  const template = typeof structure === 'string' && /^[a-z0-9-]+$/.test(structure) ?
    read(SKILLS, `ga-game-design/structures/${structure}.json`) : undefined;
  const bindings = Object.entries(binding?.slots ?? knowledge?.slots ?? {}).map(([id, slot]) => ({
    id, shape: slot?.shape, operator: slot?.operator, unit: slot?.unit, claim: slot?.claim, parameters: slot?.parameters,
  }));
  const examples = (template?.examples ?? []).map(({ subject, topic }) => topic ?? subject).filter(text);
  const cases = [...(Array.isArray(knowledge?.ruleCases) ? knowledge.ruleCases : []),
    ...(Array.isArray(levelPlan?.levels) ? levelPlan.levels : [])].map(({ id }) => id).filter(text);
  const toolsDir = localFile(root, 'tools');
  const bundledTools = toolsDir && lstatSync(toolsDir).isDirectory()
    ? readdirSync(toolsDir, { withFileTypes: true }).filter((entry) => entry.isFile()).map(({ name }) => `tools/${name}`)
    : [];
  const tools = [...new Set(['build-rules.mjs', manifest.baselines?.informed, ...bundledTools]
    .filter((file) => localFile(root, file)))];
  return { source: manifest.template ?? manifest.engine, bindingSource: binding ? 'authored' : 'inherited',
    slots: bindings, sampleCases: [...new Set([...examples, ...cases])], tools,
    scenarios: manifest.env?.tasks?.scenarios ?? [], splits: Object.keys(manifest.env?.tasks?.splits ?? {}) };
}

function templateProblems(root, flow) {
  const manifest = read(root, 'ga.json') ?? {};
  const adopted = read(root, 'production/adoption.json');
  if (manifest.contentBindingVersion === 1 || adopted?.version === 2) {
    if (adopted?.version !== 2) return ['the content-bound starter is missing production/adoption.json'];
    const problem = boundAdoptionProblem(root, manifest, adopted, adoptionSelection(root, flow));
    if (problem) return [problem];
  }
  const starter = [1, 2].includes(adopted?.version) && adopted.game === manifest.id && adopted.entry === manifest.entry ||
    // Older projects have no receipt. Their starter rules and authored contract survive adoption.
    existsSync(path.join(root, 'design/levels.json')) &&
      (text(manifest.template) || existsSync(path.join(root, 'game/rules.js')) || ['godot', 'unity'].includes(manifest.engine));
  if (starter && ['godot', 'unity'].includes(manifest.engine) && !existsSync(path.join(root, 'game/web/index.html'))) {
    return ['Web export missing. Build trusted editor sources with ga build <dir>, then run ga verify <dir>.'];
  }
  if (starter) {
    try { playableIdentity(root, manifest); return []; } catch { /* Report the missing adopted entry below. */ }
  }
  return ['the playable starter is missing: add the template or engine starter with ga init --adopt (writing an entry path alone is insufficient)'];
}

function capturedFrame(root, shot, digest, runtime) {
  if (typeof shot !== 'string' || !/^qa\/shots\/[a-f0-9-]{36}\/(?:path|moment)-\d+\.png$/u.test(shot)) return false;
  const file = path.join(root, shot);
  const index = read(root, path.posix.join(path.posix.dirname(shot), 'path.json'));
  if (index?.buildDigest !== digest || (runtime && index.runtimeDigest !== runtime) || !['won', 'lost'].includes(index.status) ||
      !lstatSync(file, { throwIfNoEntry: false })?.isFile()) return false;
  return index.frames?.[shot] === createHash('sha256').update(readFileSync(file)).digest('hex');
}

function sliceBuildProblems(root, round) {
  const s = read(root, 'design/slice-scores.json');
  if (!s) return ['design/slice-scores.json is missing: score the rubric again on the build'];
  if (s.__error) return [`design/slice-scores.json is not JSON: ${s.__error}`];
  const problems = scoreShape(s.scores, 'slice');
  if (round !== undefined && s.round !== round) problems.push(`slice: score polish round ${round} and set "round": ${round} in design/slice-scores.json`);
  // A must that names a phone is checked on the phone screen, so the game has to keep phone as a platform.
  const req = read(root, 'requirements.json');
  const phone = /phone|mobile|手机|移动端/i;
  const tablet = /tablet|ipad|平板/i;
  const manifest = read(root, 'ga.json');
  if (classroomMode(root) && Array.isArray(kickoffChoice(root).deliveryTarget?.devices)) {
    const missing = kickoffChoice(root).deliveryTarget.devices.filter((device) => !gamePlatforms(manifest ?? {}).includes(device));
    if (missing.length) problems.push(`ga.json platforms must include the classroom targets ${missing.join(', ')}`);
  }
  if (Array.isArray(req?.requirements) && req.requirements.some((r) => phone.test(`${r?.text ?? ''} ${r?.quote ?? ''}`)) &&
      Array.isArray(manifest?.platforms) && !manifest.platforms.includes('phone')) {
    problems.push('a requirement asks for a phone, but ga.json platforms leaves out "phone": add it so the phone checks run');
  }
  if (Array.isArray(req?.requirements) && req.requirements.some((r) => tablet.test(`${r?.text ?? ''} ${r?.quote ?? ''}`)) &&
      !(Array.isArray(manifest?.platforms) && manifest.platforms.includes('tablet'))) {
    problems.push('a requirement asks for a tablet, but ga.json platforms leaves out "tablet": add it so the tablet checks run');
  }
  if (read(root, 'production/flow.json') && manifest?.entry) {
    const problem = animPlanProblem(manifest.anim);
    if (problem) problems.push(`animation preflight: ${problem}`);
  }
  if (!Array.isArray(s.evidence) || s.evidence.length !== RUBRIC.length || !s.evidence.every(text)) {
    problems.push(`slice: evidence must quote what is on screen for each of the ${RUBRIC.length} scores`);
  } else problems.push(...evidenceProblems(s.evidence, 'slice'));
  // Scores belong to one build: a changed game is scored again.
  let digest;
  try { digest = playableIdentity(root, manifest ?? {}).digest; } catch { digest = undefined; }
  if (digest && s.buildDigest !== digest) {
    problems.push(`slice: "buildDigest" must be the current build (${digest}, from ga build-id <dir>); a changed build is scored again`);
  }
  const runtime = digest ? checkpointRuntimeDigest(manifest) : undefined;
  if (runtime && s.runtimeDigest !== runtime) {
    problems.push(`slice: re-review the current runtime and record runtimeDigest "${runtime}"; keep the previous owner decision as history`);
  }
  if (!text(s.reviewer) || /^(self|me|author|same)$/i.test(s.reviewer.trim())) {
    problems.push('slice: reviewer must name the separate reviewer who scored the build from the shots (a fresh agent or session, or a person)');
  }
  const shots = Array.isArray(s.shots) ? s.shots : [];
  if (new Set(shots).size < 3) problems.push('slice: shots lists distinct opening, mid-play and result images you looked at');
  if (digest && shots.some((shot) => !capturedFrame(root, shot, digest, runtime))) {
    problems.push('slice: shots must be unchanged frames from a ga shots run of the current build and runtime');
  }
  if (problems.length) return problems;
  const deepSkill = manifest?.mode === 'deep-skill' || read(root, FLOW_FILE)?.pedagogyMode === 'deep-skill';
  if (!passesForMode(s.scores, { deepSkill })) {
    problems.push(deepSkill
      ? `the build scores ${total(s.scores)}/16: it must reach ${PASS_TOTAL}, no zero, "knowledge in the rules" at 2, and real in-world toy consequences`
      : `the build scores ${total(s.scores)}/16: it must reach ${PASS_TOTAL}, no zero, "real decisions" at 2`);
  }
  const scores = read(root, 'design/concept-scores.json');
  const pick = read(root, 'design/concept-pick.json');
  const chosen = (scores?.concepts ?? []).find((c) => c.id === pick?.concept);
  if (chosen) {
    // A first playable may lose one point on a dimension against the concept's promise, never more.
    const dropped = RUBRIC.filter((_, i) => s.scores[i] < chosen.scores[i] - 1);
    if (dropped.length) problems.push(`the build lost more than a point against the concept on: ${dropped.join(', ')}; fix these and score again`);
  }
  return problems;
}

export function sliceProblems(root, flow) {
  flow ??= read(root, FLOW_FILE);
  const round = flow?.mode === 'polish' ? flow.round : undefined;
  const problems = sliceBuildProblems(root, round);
  const environment = !problems.length && flow && inspectEnvironment(root, { flow });
  if (!problems.length) problems.push(...greyboxReviewProblems(root, flow, { environment }));
  const d = lastDecision(root, 'greybox', round);
  const manifest = read(root, 'ga.json');
  const digest = problems.length ? undefined : playableIdentity(root, manifest).digest;
  const runtime = digest && checkpointRuntimeDigest(manifest);
  const legacyApproval = flow?.version === 1 && !d?.artCapture && d?.verdict === 'approve' &&
    d.buildDigest === digest && d.runtimeDigest === runtime;
  const artReview = flow?.version >= 1 && !legacyApproval;
  if (!problems.length && artReview) problems.push(...sliceArtProblems(root, manifest));
  if (!problems.length && artReview && d?.verdict !== 'approve') problems.push(...motionPlanProblems(root));
  if (!problems.length) problems.push(...classroomProblems(root, flow, { firstOnly: true }));
  const how = 'open npx --no-install ga checkpoint <dir> greybox and record their verdict';
  if (!problems.length || d?.verdict === 'revise') {
    problems.push(...approved(d, 'playable build', how, digest, runtime));
    if (!problems.length && artReview && d.artCapture !== read(root, 'design/slice-scores.json').artReview.capture) {
      problems.push(`the playable build approval is for an older build or review: ${how}`);
    }
    if (!problems.length && flow?.version >= 4 && (d.experienceDigest !==
      createHash('sha256').update(readFileSync(path.join(root, 'qa/play-experience.json'))).digest('hex') ||
      !['owner-played', 'owner-delegated'].includes(d.participation?.kind))) {
      problems.push('refresh review for this revision: the owner verdict must use the current independent ticket and identify owner play or delegation');
    }
    if (!problems.length && environment?.required && d.environmentDigest !== environment.digest) {
      problems.push('request review for this revision: the owner verdict must match the current environment evidence');
    }
    if (!problems.length && (d.motionCapture || flow?.version >= 3)) problems.push(...greyboxMotionProblems(root, manifest, d));
  }
  return problems;
}

// Checks a player meets in the first two minutes; they pass before the person is asked to play.
export const QUICK_CHECK = ['launch', 'render', 'input', 'controls', 'onboarding', 'readability', 'ux', 'outcome', 'difficulty', 'groundTruth', 'i18n'];
// Checks that need a person, a model host or `ga trust`; the full run may leave them NOT_RUN.
const WAITS_FOR_OTHERS = new Set(['blind', 'firstlook', 'mastery']);
const statusOf = (suite) => suite?.status ?? suite;
function measuredLearning(suite, buildDigest) {
  const { status, details } = suite?.details?.evidence ?? {};
  if (text(buildDigest) && suite?.status === 'PASS' && status === 'PASS' && details?.origin === 'human' &&
      details.identity?.buildDigest === buildDigest && details.attempts?.length === 5 &&
      details.ablation?.pairs?.length >= 2 && details.transfer?.correct === true) {
    return { attempts: details.attempts.length, ablationPairs: details.ablation.pairs.length };
  }
}

function disclosureRows(suites) {
  const rows = Object.entries(suites).filter(([id, suite]) =>
    ['NOT_RUN', 'PENDING'].includes(statusOf(suite)) || (id === 'experience' && statusOf(suite) === 'FAIL') || (id === 'audio' && statusOf(suite) === 'NOT_APPLICABLE'));
  if (suites.audio) {
    for (const [check, summary] of Object.entries(suites.audio.details?.skipped ?? {})) {
      if (['music', 'loudness'].includes(check) && summary !== suites.audio.summary) {
        rows.push([`audio.${check}`, { status: 'NOT_RUN', summary }]);
      }
    }
  }
  return rows;
}

export function verificationDisclosure(suites, commandFor, lang) {
  const pending = disclosureRows(suites);
  const chinese = lang === 'zh-CN';
  const checks = suites.a11y?.details?.manual?.checks;
  const a11yPending = Array.isArray(checks)
    ? checks.filter((check) => check?.status === 'PENDING' && typeof check.id === 'string').map(({ id }) => id)
    : [];
  return [chinese ? '尚未验证' : 'Not verified', ...pending.map(([id, suite]) =>
    `- ${id} (${statusOf(suite)}) — ${suite.summary || (chinese ? '未记录原因。' : 'No reason recorded.')}\n  ${chinese ? '运行' : 'Run'}: ${commandFor(id.split('.')[0], id)}`),
    ...(a11yPending.length ? [`- a11y (PENDING) — ${chinese ? '人工无障碍检查待完成' : 'Manual accessibility review pending'} (${a11yPending.join(', ')}).`] : []),
    measuredLearning(suites.groundTruth, suites.groundTruth?.details?.evidence?.details?.identity?.buildDigest)
      ? (chinese ? '这些检查未涵盖本次评估范围之外的学习效果、长时间游玩及 ga.json 未声明的设备。'
        : 'Beyond these checks: learning outside the recorded assessment, long play sessions, and devices outside the platforms declared in ga.json.')
      : (chinese ? '这些检查未涵盖真实玩家的学习效果、长时间游玩及 ga.json 未声明的设备。'
        : 'Beyond these checks: real players’ learning, long play sessions, and devices outside the platforms declared in ga.json.')].join('\n');
}

const hasDisclosure = (v) => {
  const block = String(v?.notVerified ?? '');
  const commands = [...block.matchAll(/^  (?:Run|运行): (.+)$/gm)].map((match) => match[1]);
  const pending = disclosureRows(v.suites).length;
  return commands.length === pending && block === verificationDisclosure(v.suites, () => commands.shift(), block.startsWith('尚未验证') ? 'zh-CN' : 'en');
};

const measuredStatuses = new Set(['PASS', 'FAIL', 'NOT_RUN']);
function validReportSuite(manifest, id, suite, root) {
  const applicability = suiteApplicability(manifest, id, { root });
  if (!suite || typeof suite.summary !== 'string' || !suite.details || typeof suite.details !== 'object') return false;
  if (applicability) return suite.status === applicability.status;
  return measuredStatuses.has(suite.status) || (id === 'spec' && suite.status === 'PENDING');
}

function reportContext(root) {
  const manifest = read(root, 'ga.json');
  const { digest: buildDigest } = playableIdentity(root, manifest);
  return { manifest, buildDigest, runtimeDigest: checkpointRuntimeDigest(manifest), plan: verificationPlan(manifest) };
}

function localFile(root, file) {
  if (!text(file)) return;
  const parts = file.split('/');
  if (!parts.every((part) => part && part !== '.' && part !== '..' && !/[\\:\0]/.test(part))) return;
  let current = root;
  for (const [index, part] of parts.entries()) {
    current = path.join(current, part);
    const info = lstatSync(current, { throwIfNoEntry: false });
    if (!info || info.isSymbolicLink() || (index < parts.length - 1 && !info.isDirectory())) return;
  }
  return current;
}

// The runtime digest binds env itself, but not training policies or the playtest budget.
export function environmentInputDigest(manifest) {
  return sha256(json([manifest.baselines, manifest.playtest, manifest.claims?.agents]));
}

function checkedTerminal(result) {
  return typeof result?.success === 'boolean' && text(result.outcome) && Number.isFinite(result.score);
}

function terminalSample(task) {
  return json([task?.split, task?.scenario ?? null, task?.difficulty, task?.seed]);
}

function exactTerminalRoutes(manifest, proof) {
  if (proof?.scope !== 'structured-winning-and-losing-routes' || proof.mismatchAt !== -1) return;
  const routes = ['won', 'lost'].map((kind) => {
    const route = proof.routes?.[kind];
    const declared = manifest.env?.benchmark?.parityRoutes?.[kind];
    return route?.terminal === true && route.mismatchAt === -1 && route.restores > 0 &&
      route.steps > 0 && checkedTerminal(route.outcome) && route.outcome.outcome === kind &&
      route.outcome.success === (kind === 'won') && Number.isSafeInteger(route.descriptor?.seed) &&
      route.steps === declared?.actions?.length && terminalSample(route.descriptor) === terminalSample(declared.task)
      ? { ...route, actions: declared.actions } : undefined;
  });
  if (routes.every(Boolean) && routes.reduce((sum, route) => sum + route.steps, 0) === proof.steps) return routes;
}

// The report index uses a summary for all supported wire versions. Derive it from
// the exact replay before the existing registry checks consume the suite result.
export function environmentReplayEvidence(manifest, suite) {
  const proof = suite.details?.equivalence;
  const routes = suite.status === 'PASS' && exactTerminalRoutes(manifest, proof);
  if (!routes) return suite;
  const actions = routes.flatMap((route) => route.actions);
  return { ...suite, details: { ...suite.details, equivalence: { ...proof,
    descriptor: routes[0].descriptor, terminal: true, continuedAfterRestore: true,
    joint: actions.some((action) => Object.keys(action.moves ?? {}).length > 1),
    structured: actions.some((action) => Object.values(action.moves ?? { action: action.action })
      .some((move) => move && typeof move === 'object' && !Array.isArray(move))),
    clocked: Boolean(manifest.env.clock && actions.some((action) => Number.isSafeInteger(action.tick))),
  } } };
}

function structuredBenchmark(manifest, { equivalence, taskFamilies, leak } = {}) {
  const folds = manifest.env?.benchmark?.familyFolds;
  const cells = taskFamilies?.cells;
  const comparisons = taskFamilies?.familyComparisons;
  if (!Array.isArray(folds?.train) || !folds.train.length || !Array.isArray(folds.heldout) || !folds.heldout.length ||
      !Array.isArray(cells) || !cells.length || !Array.isArray(comparisons) || leak?.pass !== true ||
      !folds.heldout.every((name) => taskFamilies?.familyFolds?.heldout?.includes(name) &&
        taskFamilies.support?.[name]?.distinctTasks > 0 &&
        cells.every((cell) => cell?.openingReplay?.evaluation?.[name]?.reference?.completed > 0) &&
        folds.train.every((train) => comparisons.some(({ right, left, overlap, sharedMechanicsSignatures }) =>
          right === name && left === train && overlap?.distinctTasks === 0 && sharedMechanicsSignatures?.length === 0))) ||
      !exactTerminalRoutes(manifest, equivalence)) return { status: 'not-measured' };
  return { status: 'family-holdout-evaluated', trainFamilies: folds.train.length, heldoutFamilies: folds.heldout.length };
}

function environmentScope(manifest, suite) {
  const { tasks, windows, equivalence, taskFamilies, leak } = suite?.details ?? {};
  const rows = Array.isArray(tasks) ? tasks.filter((row) => checkedTerminal(row?.result) &&
    text(row.split) && Number.isSafeInteger(row.seed) && Number.isSafeInteger(row.difficulty)) : [];
  const passedWindows = Array.isArray(windows) ? windows.filter((row) => row?.pass && row.heldoutEpisodesPerPolicyPerTier > 0 &&
    Array.isArray(row.witnesses) && row.witnesses.every((witness) => Number.isFinite(witness?.rate))) : [];
  return {
    status: suite?.status ?? 'NOT_RUN', summary: suite?.summary, terminalTasks: rows.length,
    splits: [...new Set(rows.map(({ split }) => split))],
    scenarios: [...new Set(rows.map(({ scenario }) => scenario ?? 'default'))],
    difficulties: [...new Set(rows.map(({ difficulty }) => difficulty))].sort((a, b) => a - b),
    parity: equivalence?.mismatchAt === -1 && equivalence.steps > 0
      ? { scope: equivalence.scope, steps: equivalence.steps } : null,
    privacy: leak?.pass === true ? { variants: leak.variants, scope: 'counterfactual' } : null,
    windows: passedWindows.map(({ scenario, witnesses, policySources, heldoutEpisodesPerPolicyPerTier, maxSteps }) =>
      ({ scenario, witnesses, policySources, episodesPerPolicyPerTier: heldoutEpisodesPerPolicyPerTier, maxSteps })),
    taskSupport: [taskFamilies?.support?.heldout?.episodes, taskFamilies?.support?.heldout?.distinctTasks,
      taskFamilies?.sameDistributionOverlap?.distinctTasks].every(Number.isSafeInteger) && {
      sampled: taskFamilies.support.heldout.episodes, distinct: taskFamilies.support.heldout.distinctTasks,
      shared: taskFamilies.sameDistributionOverlap?.distinctTasks,
    },
    benchmark: suite?.status === 'PASS' ? structuredBenchmark(manifest, suite.details) : { status: 'not-measured' },
    learning: 'not-measured', pythonReset: PYTHON_RESET,
  };
}

function measuredMastery(suite) {
  const { comparison, stages, scenario, difficulty } = suite?.details ?? {};
  if (suite?.status !== 'PASS' || !Array.isArray(stages) || stages.length < 2 ||
      !Number.isSafeInteger(comparison?.n) || comparison.n < 1 ||
      !Array.isArray(comparison.interval) || comparison.interval.length !== 2 ||
      !comparison.interval.every(Number.isFinite) || comparison.interval[0] <= 0) return;
  const policies = [stages[0], stages.at(-1)];
  if (!policies.every((stage) => text(stage?.policy) && Number.isFinite(stage.successRate) &&
      stage.runs?.length === comparison.n)) return;
  return { policies: policies.map(({ policy, successRate }) => ({ policy, successRate })),
    pairs: comparison.n, interval: comparison.interval, scenario, difficulty, split: 'heldout' };
}

function currentEnvironmentReport(root, context, since) {
  const file = localFile(root, ENVIRONMENT_REPORT);
  const report = file && lstatSync(file).isFile() && read(root, ENVIRONMENT_REPORT);
  const { manifest, buildDigest, runtimeDigest, plan } = context;
  if (report?.version !== 1 || report.scope !== 'subset' || report.profile !== 'default' ||
      report.reportFile !== ENVIRONMENT_REPORT || report.game !== manifest.id || report.gameVersion !== manifest.version ||
      report.buildDigest !== buildDigest || report.runtimeDigest !== runtimeDigest || report.infrastructureError ||
      report.environmentInputDigest !== environmentInputDigest(manifest) ||
      !Number.isFinite(Date.parse(report.at)) || (since && Date.parse(report.at) < Date.parse(since)) ||
      !validReportSuite(manifest, 'env', report.suites?.env, root) || report.status !== report.suites.env.status ||
      evidenceSetProblems(plan, report, buildDigest).length) return;
  const used = report.suites.env.details.trustedPolicies ?? [];
  if (!Array.isArray(used) || used.some((policy) => !policy?.hashes || Object.entries(policy.hashes).some(([input, digest]) => {
    // A dynamic policy's trust receipt may capture the entire package. Flow records and the
    // derived card change as approvals are collected. They are checked separately from policy code.
    if (input !== policy.file && (input === ENVIRONMENT_CARD || FLOW_RECORDS.test(input))) return false;
    const local = localFile(root, input);
    return !local || !lstatSync(local).isFile() || sha256(readFileSync(local)) !== digest;
  }))) return;
  return report;
}

function environmentCard(context, plan, measured, witnesses) {
  const line = (value) => String(value).replace(/\s+/gu, ' ').trim();
  return [
    '# Environment card', '',
    `Build \`${context.buildDigest}\` · runtime \`${context.runtimeDigest}\` · ${line(context.manifest.id)} ${line(context.manifest.version)}`,
    `Capability · ${line(plan.capability)} · ${line(plan.task)}`,
    `Public inputs · ${line(plan.publicInputs)}`, `Legal actions · ${line(plan.legalActions)}`,
    `Shortcut to defeat · ${line(plan.shortcut)}`,
    ...witnesses.map(({ id, case: description, sample, result }) => `Case family ${line(id)} · ${line(description)} · ${sample.split}/${sample.scenario ?? 'default'}/tier ${sample.difficulty} · ${line(result.outcome)} · success=${result.success} · score=${result.score}`),
    `Terminal witness · ${line(plan.terminalWitness)}`,
    `Measured · ${measured.terminalTasks} terminal tasks · ${measured.splits.join(', ')} · tiers ${measured.difficulties.join(', ')} · ${measured.scenarios.join(', ')}`,
    `Browser parity · ${measured.parity.scope} · ${measured.parity.steps} matching transitions`,
    `Privacy · ${measured.privacy.variants} initial counterfactual variants · sampled task resets`,
    `Task support · ${measured.taskSupport.distinct} distinct held-out tasks in ${measured.taskSupport.sampled} sampled episodes · ${measured.taskSupport.shared} shared with train`,
    ...measured.windows.map(({ scenario, policySources, witnesses: tiers, maxSteps, episodesPerPolicyPerTier }) => {
      const bands = (tiers ?? []).map(({ policy, difficulty, rate }) => `${line(policy)} at tier ${difficulty} (${(rate * 100).toFixed(1)}%)`);
      const sources = Object.entries(policySources ?? {}).map(([id, source]) => `${id} = ${line(source)}`);
      return `Difficulty window · ${scenario ?? 'default'} · ${bands.join(', ')} · ${episodesPerPolicyPerTier} episodes per policy and tier · ${maxSteps} steps max · ${sources.join(', ')}`;
    }),
    `Benchmark scope · ${measured.benchmark.status}`,
    `Limits · ${line(plan.limits)}. Agent learning over checkpoints, sample efficiency and transfer remain unverified.`,
    `[Python reset example](${PYTHON_RESET})`, '',
  ].join('\n');
}

export function inspectEnvironment(root, { flow = read(root, FLOW_FILE), context, readCard = true } = {}) {
  const manifest = context?.manifest ?? read(root, 'ga.json');
  if (!agentSupport(manifest)) return { required: false, problems: [], measured: { status: 'NOT_APPLICABLE' } };
  const authoredFile = localFile(root, ENVIRONMENT_PLAN);
  const authored = authoredFile && lstatSync(authoredFile).isFile() && read(root, ENVIRONMENT_PLAN);
  const required = flow?.version >= 7 || Boolean(authored);
  const problems = [];
  try { context ??= reportContext(root); } catch { return { required, problems: ['identify the playable build before measuring the environment'] }; }
  const report = currentEnvironmentReport(root, context, flow?.mode === 'polish' ? flow.startedAt : undefined);
  const suite = report?.suites?.env;
  const measured = environmentScope(manifest, suite);
  const how = 'run npx --no-install ga verify <dir> --only env --details';
  if (!report) problems.push(`no env subset result for the current build and policy inputs: ${how}`);
  else if (suite.status !== 'PASS') problems.push(`the env subset ${suite.status}: ${suite.summary}. Fix the task or rules and ${how}`);
  if (!authored || authored.__error || authored.version !== 1 || agentPlanProblems(authored).length ||
      !meaningful(authored.limits) || !Array.isArray(manifest.env?.capabilities) ||
      !manifest.env.capabilities.some((capability) => capability?.id === authored.capability) ||
      ![undefined, 'family-holdout'].includes(authored.research)) {
    problems.push(`${ENVIRONMENT_PLAN}: record the selected capability, public task, shortcut, case families, terminal witness and limits`);
    return { required, problems, measured };
  }
  const picked = read(root, 'design/concept-pick.json')?.concept;
  const selected = read(root, 'design/concept-scores.json')?.concepts?.find((candidate) => candidate.id === picked)?.card?.agent;
  if (flow?.creationMode !== 'native' && flow?.version >= 7 && (selected?.capability !== authored.capability ||
      !caseFamilies(selected?.caseFamilies).every(({ id }) => authored.caseFamilies.some((row) => row.id === id)))) {
    problems.push(`${ENVIRONMENT_PLAN}: keep the capability and case family ids from the selected concept's agent task`);
  }
  if (authored.research && measured.benchmark.status !== 'family-holdout-evaluated') {
    problems.push('research family-holdout claim needs measured named held-out families and exact browser win and loss replays');
  }
  if (suite?.status !== 'PASS') return { required, problems, measured };
  const tasks = Array.isArray(suite.details.tasks) ? suite.details.tasks : [];
  const witnesses = authored.caseFamilies.map(({ id, case: description, sample, expected }) => {
    const result = tasks.find((task) => terminalSample(task) === terminalSample(sample))?.result;
    if (!Number.isSafeInteger(sample?.seed) || !Number.isSafeInteger(sample.difficulty) ||
        !checkedTerminal(expected) || !checkedTerminal(result) ||
        !['success', 'outcome', 'score'].every((key) => result[key] === expected[key])) return;
    return { id, case: description, sample, result };
  });
  if (witnesses.some((row) => !row) ||
      new Set(witnesses.filter(Boolean).map(({ sample }) => json([sample.scenario ?? null, sample.difficulty]))).size < 2) {
    problems.push(`${ENVIRONMENT_PLAN}: match each family to a measured terminal descriptor and expected outcome, with at least two scenario or difficulty settings`);
  }
  if (!measured.parity || !measured.privacy || !measured.windows.length || !measured.taskSupport || !measured.terminalTasks) {
    problems.push(`the passing env result lacks browser parity, privacy, task-support, terminal or difficulty evidence: ${how}`);
  }
  if (problems.length) return { required, problems, measured };
  measured.capability = authored.capability;
  const card = environmentCard(context, authored, measured, witnesses);
  const receipt = localFile(root, ENVIRONMENT_CARD);
  if (readCard && (!receipt || !lstatSync(receipt).isFile() || readFileSync(receipt, 'utf8') !== card)) {
    problems.push(`${ENVIRONMENT_CARD} must be generated from the current capability evidence: ${how}`);
  }
  return { required, problems, measured, card, digest: sha256(card) };
}

export function writeEnvironmentCard(root) {
  const { card, problems } = inspectEnvironment(root, { readCard: false });
  if (problems.length) return problems[0];
  const draft = mkdtempSync(path.join(root, '.ga-env-card-'));
  try {
    const file = path.join(draft, ENVIRONMENT_CARD);
    writeFileSync(file, card);
    renameSync(file, path.join(root, ENVIRONMENT_CARD));
  } finally { rmSync(draft, { recursive: true, force: true }); }
}

function currentReports(root, { manifest, plan, buildDigest, runtimeDigest }) {
  const dir = path.join(root, 'qa/subsets');
  const reports = existsSync(dir) ? readdirSync(dir).map((name) => read(root, `qa/subsets/${name}/verification.json`)).filter(Boolean) : [];
  return reports.filter((v) => v.version === 1 && v.scope === 'subset' && v.profile === 'default' &&
    v.game === manifest.id && v.gameVersion === manifest.version && v.buildDigest === buildDigest &&
    v.runtimeDigest === runtimeDigest && !v.infrastructureError && Number.isFinite(Date.parse(v.at)) &&
    !evidenceSetProblems(plan, v, buildDigest).length)
    .sort((a, b) => Date.parse(b.at) - Date.parse(a.at));
}

function currentExperience(root, context, suite, { signals, phase, since, guided }) {
  const file = path.join(root, PLAY_EXPERIENCE_REPORT);
  const receipt = lstatSync(file, { throwIfNoEntry: false })?.isFile() ? readFileSync(file) : undefined;
  let startedAt;
  try { startedAt = receipt && JSON.parse(receipt).startedAt; } catch { /* The suite reports the invalid receipt. */ }
  const device = kickoffChoice(root)?.primaryDevice ?? (guided ? gamePlatforms(context.manifest)[0] : undefined);
  const problems = experienceGate(suite, { ...context, receiptDigest: receipt && sha256(receipt),
    device, since, startedAt, signals, phase });
  if (guided && phase === 'greybox' && !problems.length) {
    problems.push(...handoffExperienceProblems(root, context.manifest, context.buildDigest, device));
  }
  return problems;
}

export function greyboxReviewProblems(root, flow, { checkpoint = false, measuredExperience, environment } = {}) {
  if (!flow) return [];
  let context;
  try { context = reportContext(root); } catch (error) { return [`Cannot identify the build: ${error.message}`]; }
  const { manifest } = context;
  environment ??= inspectEnvironment(root, { flow, context });
  if (environment.required && environment.problems.length) return environment.problems;
  const since = flow.mode === 'polish' ? flow.startedAt : undefined;
  const diagnostics = currentReports(root, context);
  const reports = since ? diagnostics.filter((report) => Date.parse(report.at) >= Date.parse(since)) : diagnostics;
  const full = read(root, 'qa/verification.json');
  // A warning stays relevant while the runtime stays the same. New approvals still need this round's proof.
  const signals = [...new Set([...reviewSignals(diagnostics), ...experienceSignals(
    full?.runtimeDigest === context.runtimeDigest && full.buildDigest === context.buildDigest &&
      !full.infrastructureError ? full.suites : {})])].sort();
  const guided = flow.version >= 4;
  if (checkpoint && !guided && !signals.length) return [];
  const latest = reports.find((v) => QUICK_CHECK.every((id) => validReportSuite(manifest, id, v.suites?.[id], root)));
  const how = `run npx --no-install ga verify <dir> --only ${QUICK_CHECK.join(',')} before the person plays`;
  if (!latest) return [`no quick check of the current build and runtime (${context.buildDigest}): ${how}`];
  const failing = QUICK_CHECK.filter((id) => statusOf(latest.suites[id]) === 'FAIL');
  const notRun = QUICK_CHECK.filter((id) => statusOf(latest.suites[id]) === 'NOT_RUN');
  const input = latest.suites.input;
  const live = input.details?.target || input.details?.desktop?.details?.target
    || Object.values(input.details?.profiles ?? {}).some(({ details }) => details?.target)
    || input.details?.witness?.records?.some(({ events }) => events?.length);
  const problems = [];
  if (failing.length) problems.push(`the quick check fails ${failing.map((id) => id + ' (' + latest.suites[id].summary + ')').join(', ')}: fix the game, then ${how}`);
  if (notRun.length) problems.push(`the quick check did not run ${notRun.map((id) => id + ' (' + latest.suites[id].summary + ')').join(', ')}, then ${how}`);
  if (latest.suites.launch.status !== 'PASS') {
    const launch = latest.suites.launch.details;
    const cause = launch.readinessError || launch.errors?.[0] || latest.suites.launch.summary;
    problems.push(`launch for ${context.buildDigest}: ${cause}${launch.url ? ' at ' + launch.url : ''}`);
  }
  if (input.status === 'PASS' && !live) problems.push(`the quick check lacks a live input result: ${how}`);
  if (guided && latest.suites.controls.status === 'PASS') {
    const profiles = Object.keys(inputProfiles(loadPackage(root)));
    const missing = profiles.filter((name) => latest.suites.controls.details.profiles?.[name]?.status !== 'PASS');
    if (missing.length) problems.push(`controls lacks measured results on ${missing.join(', ')}: ${how}`);
  }
  if (!problems.length && (guided || signals.length)) {
    const measured = reports.find((report) => report.suites?.experience);
    problems.push(...currentExperience(root, context, measuredExperience ?? measured?.suites.experience,
      { signals, phase: 'greybox', since, guided }));
  }
  return problems;
}

function reviewSignals(reports) {
  const suites = Object.fromEntries(['ux', 'art'].map((id) => [id, reports.find((report) => report.suites?.[id])?.suites[id]]));
  return experienceSignals(suites);
}

function handoverKnowledge(root, context, report) {
  const contract = read(root, 'requirements.json');
  const knowledge = read(root, 'design/knowledge.json');
  const current = report?.scope === 'full' && report.profile === 'default' && !report.infrastructureError &&
    report.buildDigest === context.buildDigest && report.runtimeDigest === context.runtimeDigest &&
    report.digest === verificationDigest(root);
  const suite = current ? report.suites?.groundTruth : undefined;
  const rules = suite?.details?.ruleEvidence;
  const cases = rules?.details?.identity?.buildDigest === context.buildDigest && rules.details.rows;
  const replays = rules?.status === 'PASS' && Array.isArray(cases) && cases.length && cases.every((row) => row.pass === true);
  const rulesClaimed = context.manifest.claims?.knowledge !== false;
  const review = rulesClaimed && read(root, SOURCE_REVIEW);
  const sources = review && inspectBuildSourceReview(root, contract, knowledge, review, context,
    { playable: context.manifest.entry.split('/')[0] });
  const summary = (Array.isArray(knowledge?.rules) ? knowledge.rules : []).flatMap((rule) => {
    if (!text(rule?.boundary)) return [];
    const source = Array.isArray(contract?.ruleSources) && contract.ruleSources.find((source) => source?.id === rule.sourceId);
    return [{ ruleId: rule.id, boundary: rule.boundary,
      ...(source?.scope === 'public' && { publisher: source.publisher, revision: source.version ?? source.date,
        section: rule.section, boundaryNote: rule.boundaryNote }) }];
  });
  const learning = measuredLearning(suite, context.buildDigest);
  return { sourceSupport: sources?.passages ? 'reviewed' : rulesClaimed ? 'pending' : 'not-applicable',
    sources: rulesClaimed ? sources?.passages ?? summary : [],
    ...(sources?.problem && { sourceProblem: sources.problem }),
    rules: { status: suite?.status ?? (rulesClaimed ? 'NOT_RUN' : 'NOT_APPLICABLE'), ...(replays && { cases: cases.length }),
      ...(suite?.details?.rules?.length > 0 && { policyComparison: true }) },
    learning: learning ? { status: 'measured', ...learning }
      : { status: text(contract?.learningClaim) ? 'pending' : 'not-claimed' } };
}

export function handoverReview(root, flow, report) {
  const context = reportContext(root);
  const since = flow?.mode === 'polish' ? flow.startedAt : undefined;
  const reportCurrent = report?.runtimeDigest === context.runtimeDigest && report.buildDigest === context.buildDigest;
  const current = currentReports(root, context);
  const signals = [...new Set([...reviewSignals(current), ...experienceSignals(reportCurrent ? report.suites : {})])].sort();
  const guided = flow?.version >= 4;
  const suite = reportCurrent ? report.suites?.experience : undefined;
  const problems = guided || signals.length
    ? currentExperience(root, context, suite, { signals, phase: 'handover', since, guided })
    : [];
  const environment = inspectEnvironment(root, { flow, context });
  const full = reportCurrent && report.scope === 'full' && report.profile === 'default' && !report.infrastructureError &&
    report.digest === verificationDigest(root) && report.suites;
  const mastery = full && measuredMastery(full.mastery);
  const measured = agentSupport(context.manifest) && full?.env
    ? { ...environmentScope(context.manifest, full.env), capability: environment.measured?.capability,
      ...(mastery && { mastery }),
      ...(environment.digest && !environment.problems.length && { card: ENVIRONMENT_CARD }) }
    : environment.measured;
  if (environment.required) problems.push(...environment.problems);
  const receipt = path.join(root, PLAY_EXPERIENCE_REPORT);
  const sceneCurrent = suite?.details?.receiptDigest && lstatSync(receipt, { throwIfNoEntry: false })?.isFile() &&
    suite.details.receiptDigest === sha256(readFileSync(receipt)) && suite.details.runtimeDigest === context.runtimeDigest &&
    suite.details.buildDigest === context.buildDigest;
  return { state: problems.length ? 'preview' : 'reviewed', problems, signals,
    buildDigest: context.buildDigest, runtimeDigest: context.runtimeDigest,
    knowledge: handoverKnowledge(root, context, report),
    ...(measured && { environment: measured }),
    ...(sceneCurrent && suite.details.sceneVerdicts && { scene: suite.details.sceneVerdicts, answers: suite.details.signals }) };
}

export function verifyProblems(root, flow, { includeClassroom = true } = {}) {
  const v = read(root, 'qa/verification.json');
  if (!v) return ['run ga verify <dir> (the full run, not --only)'];
  if (v.__error) return [`qa/verification.json is not JSON: ${v.__error}`];
  const problems = [];
  if (v.infrastructureError) problems.push(`the full run was interrupted (${v.buildDigest ?? 'unknown build'}): ${v.infrastructureError}. Run npx --no-install ga verify <dir> again.`);
  if (flow?.mode === 'polish' && !(Date.parse(v.at) >= Date.parse(flow.startedAt))) {
    problems.push(`run a full verification for polish round ${flow.round}`);
  }
  const manifest = read(root, 'ga.json');
  try {
    const buildDigest = playableIdentity(root, manifest).digest;
    if (v.buildDigest !== buildDigest || v.digest !== verificationDigest(root) ||
        (flow?.version >= 4 && v.runtimeDigest !== checkpointRuntimeDigest(manifest))) {
      problems.push('the report is for an older build or verification inputs: run ga verify again');
    }
    const plan = verificationPlan(manifest);
    if (v.version !== 1 || v.scope !== 'full' || v.profile !== 'default' || v.game !== manifest.id ||
        v.gameVersion !== manifest.version || !Number.isFinite(Date.parse(v.at))) {
      problems.push('the report must come from a full default-profile ga verify run of this game');
    }
    if (v.suites?.spec?.status === 'PENDING' && flow?.creationMode) {
      problems.push('Complete the outstanding independent requirements review before handover.');
    }
    const missing = plan.names.filter((id) => !validReportSuite(manifest, id, v.suites?.[id], root));
    if (missing.length) problems.push(`the full report is missing valid results for ${missing.join(', ')}: run ga verify again`);
    const audioRoute = path.join(root, AUDIO_ROUTE);
    if (!existsSync(audioRoute) && flow?.version >= 7) {
      problems.push('Author qa/audio-route.json for on-start, opt-in or quiet play and run full verification.');
    }
    if (existsSync(audioRoute)) {
      const audio = v.suites?.audio;
      const routeDigest = createHash('sha256').update(readFileSync(audioRoute)).digest('hex');
      if (audio?.status !== 'PASS' || audio.details?.buildDigest !== buildDigest || audio.details?.routeDigest !== routeDigest) {
        problems.push('the full report needs a passing audio result for the current route and playable build');
      }
    }
    problems.push(...evidenceSetProblems(plan, v, buildDigest));
    const status = verificationStatus(Object.fromEntries(Object.entries(v.suites ?? {}).filter(([, suite]) => suite && typeof suite === 'object')));
    if (v.status === 'FAIL' || v.status !== (status === 'NOT_APPLICABLE' ? 'PASS' : status)) {
      problems.push('the full verification report failed or has an inconsistent overall status');
    }
  } catch (error) { problems.push(`cannot identify the build: ${error.message}`); }
  const failing = Object.entries(v.suites ?? {}).filter(([id, suite]) => statusOf(suite) === 'FAIL' && id !== 'experience').map(([id]) => id);
  if (failing.length) problems.push(`failing checks: ${failing.join(', ')}; fix the game (never the check) and run ga verify again`);
  const notRun = Object.entries(v.suites ?? {}).filter(([id, suite]) => statusOf(suite) === 'NOT_RUN' && id !== 'experience' && !WAITS_FOR_OTHERS.has(id)).map(([id]) => id);
  if (notRun.length) problems.push(`checks that did not run: ${notRun.join(', ')}; read each summary for what is missing and run ga verify again`);
  if (includeClassroom && !problems.length) problems.push(...classroomProblems(root, flow));
  return problems;
}

function classroomCommand(mode, format = 'zip') {
  return `ga next <dir> ${mode === 'offline-file' ? `--classroom-export ${format}` : '--classroom-link <student-url>'}`;
}

function studentURL(link) {
  let url;
  try { url = new URL(link); } catch { /* Report the same repair for an incomplete URL. */ }
  const host = url?.hostname.replace(/\.$/u, '');
  if (!url || !['https:', 'http:'].includes(url.protocol) || url.username || url.password ||
      /(?:^|\.)localhost$|^127\.|^0\.0\.0\.0$|^\[(?:::1?\]|::ffff:(?:7f[\da-f]{2}:|0:0\]))/iu.test(host)) {
    throw new UsageError('use a student-facing HTTP(S) entry reachable from the target network');
  }
  return url;
}

function classroomIdentity(root, manifest, chosen) {
  return {
    buildDigest: playableIdentity(root, manifest).digest,
    runtimeSha256: sha256(json(manifest)),
    targetSha256: sha256(json(chosen.deliveryTarget)),
    routeSha256: sha256(readProjectJsonBytes(root, 'qa/offline-route.json', 'classroom trial route')),
  };
}

function testedLocales(tested, locales) {
  return Array.isArray(tested) && tested.every((row) => text(row?.device) && locales.includes(row.locale)) &&
    locales.length > 0 && locales.every((locale) => tested.some((row) => row.locale === locale));
}

function classroomDelivery(root, flow, { firstOnly = false } = {}) {
  const mode = classroomMode(root);
  if (!mode) return;
  const chosen = kickoffChoice(root);
  const proof = read(root, classroomFile(flow));
  const manifest = read(root, 'ga.json');
  const identity = classroomIdentity(root, manifest, chosen);
  if (proof?.version !== 1 || proof.mode !== mode || !Number.isFinite(Date.parse(proof.checkedAt)) ||
      Object.entries(identity).some(([key, value]) => proof[key] !== value)) {
    throw new UsageError('the classroom first move needs a trial from the current delivery entry');
  }
  if (firstOnly) return;
  const { locales } = localeConfig(root, manifest);
  const target = chosen.deliveryTarget;
  const chinese = flow?.lang === 'zh-CN';
  const unverified = chinese ? '实体设备、最低浏览器版本及学校实际网络仍需在目标环境确认。'
    : 'Physical devices, the minimum browser version and the school network still need a check in the target environment.';
  if (mode === 'classroom-link') {
    const link = studentURL(proof.link).href;
    if (!testedLocales(proof.tested, locales)) throw new UsageError('the student link needs a first move in every shipped language');
    return { mode, link, locales, tested: proof.tested, target, unverified, howTo: chinese
      ? ['在学校允许的网络上用浏览器打开链接。', '选择语言（如有选项）并开始游戏。']
      : ['Open the link in a browser on the allowed school network.', 'Choose a language if offered and start the game.'] };
  }
  const format = proof.format;
  if (!['zip', 'html'].includes(format) || !/^classroom-[\w-]+$/u.test(proof.candidate ?? '')) {
    throw new UsageError('the classroom file needs an export receipt from this round');
  }
  const artifact = `qa/sessions/${proof.candidate}/student.${format}`;
  const receiptFile = `${artifact}.receipt.json`;
  const receiptBytes = readProjectJsonBytes(root, receiptFile, 'classroom export receipt');
  const receipt = JSON.parse(receiptBytes);
  if (proof.receiptSha256 !== sha256(receiptBytes) || receipt.version !== 1 || receipt.format !== format ||
      receipt.game !== manifest.id || receipt.gameVersion !== manifest.version || receipt.buildDigest !== identity.buildDigest ||
      !/^[a-f0-9]{64}$/u.test(receipt.sha256) || !Number.isSafeInteger(receipt.bytes) || receipt.bytes <= 0 ||
      !testedLocales(receipt.tested, locales)) {
    throw new UsageError('the export receipt must match the current game, artifact and shipped languages');
  }
  const file = path.join(root, artifact);
  if (!lstatSync(file, { throwIfNoEntry: false })?.isFile()) throw new UsageError(`classroom file is missing: ${artifact}`);
  const bytes = readFileSync(file);
  if (bytes.length !== receipt.bytes || sha256(bytes) !== receipt.sha256) {
    throw new UsageError('the classroom file bytes do not match the export receipt');
  }
  const howTo = format === 'zip' ? (chinese ? ['将整个 ZIP 解压到一个文件夹。', '在浏览器中打开解压后的 index.html。']
    : ['Extract the entire ZIP to a folder.', 'Open the extracted index.html in the browser.'])
    : (chinese ? ['将 HTML 文件保存到设备。', '使用浏览器打开该文件并开始游戏。']
      : ['Save the HTML file on the device.', 'Open the file in a browser and start the game.']);
  return { mode, artifact, receiptFile, format, sha256: receipt.sha256, bytes: receipt.bytes,
    locales, tested: receipt.tested, target, howTo, unverified };
}

function classroomProblems(root, flow, options) {
  flow ??= read(root, FLOW_FILE);
  try { classroomDelivery(root, flow, options); return []; }
  catch (error) { return [classroomRepair(root, flow, error)]; }
}

function classroomRepair(root, flow, error) {
  const format = read(root, classroomFile(flow))?.format === 'html' ? 'html' : 'zip';
  return `${error.message}. Run ${classroomCommand(classroomMode(root), format)} again.`;
}

async function tryClassroomLink(pkg, chosen, link, identity) {
  await verifyDeliveryLink(pkg.root, { ...identity, link: link.href });
  const { offlineRouteFile } = await import('../../../gamehub/offline/export.mjs');
  const { offlineRoute } = await import('../../../gamehub/offline/verify.mjs');
  const route = offlineRouteFile(pkg.root);
  const browser = await openBrowser();
  const tested = [];
  try {
    const devices = chosen.deliveryTarget.devices;
    const viewports = {
      ...Object.fromEntries(devices.filter((device) => device !== 'tablet').map((device) => [device, platformViewport(pkg.manifest, device)])),
      ...(devices.includes('tablet') && tabletViewports(pkg.manifest)),
    };
    for (const [device, { width, height, dpr }] of Object.entries(viewports)) {
      for (const locale of pkg.languages.locales) {
        const plan = offlineRoute(route, locale);
        const url = new URL(link);
        if (locale !== pkg.languages.default || url.searchParams.has('lang')) url.searchParams.set('lang', locale);
        const hasTouch = device !== 'desktop';
        const { page, context, errors, readinessError } = await openGame(browser, pkg, link.origin, {
          entryURL: url.href, viewport: { width, height }, deviceScaleFactor: dpr, hasTouch,
          browserLocale: locale, injectAgent: false, start: false,
        });
        try {
          if (readinessError) throw new Error(readinessError);
          if (page.url() !== url.href) throw new Error('the classroom entry redirected');
          await page.waitForFunction((expected) => document.documentElement.lang.toLowerCase() === expected,
            canonicalLocale(locale).toLowerCase(), { timeout: BROWSER_READY_MS });
          // The touch route uses the same eligible controls as the offline exporter.
          const drive = async (events) => {
            const started = performance.now();
            for (const event of events) {
              if (!hasTouch || event.kind !== 'click') {
                await driveWitness(page, [{ ...event, atMs: Math.max(0, (event.atMs ?? 0) - (performance.now() - started)) }]);
                continue;
              }
              if (event.when) await page.waitForFunction(witnessMatches, { check: event.when }, { timeout: BROWSER_READY_MS });
              const remaining = (event.atMs ?? 0) - (performance.now() - started);
              if (remaining > 0) await delay(remaining);
              await page.locator(event.target).first().tap({ timeout: BROWSER_READY_MS,
                ...(event.x !== undefined && { position: { x: event.x, y: event.y } }) });
            }
          };
          await drive(plan.start ?? []);
          if (await page.locator(plan.result.target).first().isVisible()) throw new Error('the result was visible before the first move');
          const previous = await page.evaluate(witnessObservation, plan.firstState);
          await drive(plan.first);
          await page.waitForFunction(witnessMatches, { check: plan.firstState, previous, requireChange: true }, { timeout: BROWSER_READY_MS });
          if (errors.length) throw new Error(errors[0]);
          tested.push({ device: `${browser.browserType().name()} ${browser.version()} · ${device}${hasTouch ? ' emulation' : ' (mouse)'} · ${width}×${height}`, locale });
        } finally { await context.close(); }
      }
    }
  } finally { await browser.close(); }
  return tested;
}

/** Try the student entry and save the evidence for this round before hand-over. */
export async function tryClassroomEntry(dir, { format, link }) {
  const status = flowStatus(dir);
  const { root, current } = status;
  const mode = classroomMode(root);
  if (!['slice', 'verify', 'deliver'].includes(current.id) || status.delivery) {
    throw new UsageError('try the classroom entry during slice, verification or an unsent hand-over');
  }
  if ((mode === 'offline-file' && (link !== undefined || !['zip', 'html'].includes(format))) ||
      (mode === 'classroom-link' && (format !== undefined || !text(link))) || !mode) {
    throw new UsageError(mode ? `run ${classroomCommand(mode)}` : 'choose classroom delivery in the kickoff record');
  }
  const flow = read(root, FLOW_FILE);
  const chosen = kickoffChoice(root);
  const pkg = loadPackage(root);
  const missing = chosen.deliveryTarget.devices.filter((device) => !gamePlatforms(pkg.manifest).includes(device));
  if (missing.length) throw new UsageError(`ga.json platforms must include the classroom targets ${missing.join(', ')}`);
  const identity = classroomIdentity(root, pkg.manifest, chosen);
  const stage = mkdtempSync(path.join(root, 'qa/sessions/classroom-'));
  let saved = false;
  try {
    let result;
    if (mode === 'offline-file') {
      const { exportOffline } = await import('../../../gamehub/offline/export.mjs');
      const exported = await exportOffline({ root, manifest: pkg.manifest, format,
        out: path.join(stage, `student.${format}`), evidenceDir: stage, expectedDigest: identity.buildDigest });
      result = { format, candidate: path.basename(stage), receiptSha256: sha256(readFileSync(exported.receiptFile)) };
    } else {
      const url = studentURL(link);
      result = { link: url.href, tested: await tryClassroomLink(pkg, chosen, url, identity) };
      await verifyDeliveryLink(root, { ...identity, link: result.link });
    }
    if (mode === 'classroom-link' && !testedLocales(result.tested, pkg.languages.locales)) {
      throw new UsageError('the student link needs a first move in every shipped language');
    }
    const draft = path.join(stage, 'entry.json');
    writeFileSync(draft, json({ version: 1, mode, ...identity, ...result, checkedAt: new Date().toISOString() }));
    withFlowLock(root, () => {
      const currentIdentity = classroomIdentity(root, read(root, 'ga.json'), kickoffChoice(root));
      if (json(read(root, FLOW_FILE)) !== json(flow) || classroomMode(root) !== mode || json(currentIdentity) !== json(identity) ||
          existsSync(path.join(root, deliveryFile(flow.round)))) {
        throw new UsageError('the classroom build, target, round or delivery changed during the trial');
      }
      renameSync(draft, path.join(root, classroomFile(flow)));
      saved = mode === 'offline-file';
    });
  } catch (error) { throw new UsageError(error.message); }
  finally { if (!saved) rmSync(stage, { recursive: true, force: true }); }
  return { ...flowStatus(dir), classroomTrial: classroomDelivery(root, flow) };
}

function withFlowLock(root, action) {
  const lock = path.join(root, 'production/flow.json.lock');
  try { mkdirSync(lock); }
  catch (error) {
    if (error.code === 'EEXIST') throw new UsageError('another process is updating this round. Run ga next again.');
    throw error;
  }
  try { return action(); }
  finally { rmSync(lock, { recursive: true, force: true }); }
}

const ref = (file) => path.join(SKILLS, file);
const shotsStep = 'Run `npx --no-install ga shots <dir>` after each visible change. Use only the printed paths or the current qa/shots/path.json frame list; open the opening, mid-play and result images.';
const reviewSteps = [
  `Run \`npx --no-install ga verify <dir> --only ${QUICK_CHECK.join(',')}\` and fix every FAIL and NOT_RUN.`,
  'Replay the normal and boundary or misconception lines from the same starting state where possible. Record both public action sequences and the resulting visible state and outcome. Run `ga verify <dir> --only copy` and repair the locale key or copy path it identifies.',
  'Author qa/audio-route.json with trusted Start and sound enable where needed, a successful action, a costly move, both endings and Retry. Show each consequence in the scene, then run `ga verify <dir> --only audio` and check the same route muted. Follow ga-audio’s route guide for a deliberately quiet game.',
  'Add live success and failure traces to design/art-play.json and run `ga shots <dir> --art`. Give a separate reviewer a playable link and the current frames. Have them play both outcomes, score the same rubric and cite the object at contact and what made each result visible.',
  '  In design/slice-scores.json keep scores, evidence, shots, reviewer, buildDigest and runtimeDigest (from the shot index). Add "artReview": { "capture": "<printed art.json>", "object": { "shot": "<contact>", "what": "..." }, "success": { "shot": "<success>", "because": "..." }, "failure": { "shot": "<failure>", "because": "..." } }.',
  'Use `ga session blind <dir> --host manual` for an independent ticket. On the kickoff device, record the opening object, two reachable branches from the same state, both results and a physical Retry. Record which fork option the player chose without help and why in review.middle.unguided. Run the scene observations around the opening, fork and both results. For every printed UX or art signal, add review.signals with signal (the printed text), activity (objects or panels), and reason (what the reviewer saw). Import the session, then run `ga verify <dir> --only experience` before opening the owner checkpoint.',
  'Use design/animation.md and the ga-animation skill to add the representative motion rejection and any alternate accepted input to design/art-play.json. Reuse the success and failure traces.',
  'Then let the person play. Open `ga checkpoint <dir> greybox` and inspect the first input, motion and result evidence. Keep the preview running. Use the host’s private preview for another device. Ask them to play for two minutes or to the first result and tell you the cue they saw or heard.',
  'Record their exact words with `ga checkpoint <dir> greybox --revision <Revision> --verdict approve|revise --note "<their words>"`. Add --owner-play result|two-minutes when they played and --owner-device <device> for a separate device. Their exact delegation is recorded separately. On revise, attach --shot <image> for each owner screenshot and review it before reopening.',
];
const handoverSteps = [
  'Include the evidence summary below and copy the Not verified block as-is into the hand-over message.',
  'Ask once whether the direction is right and what should change first. Start another polish round with `npx --no-install ga start <dir> "<their reply, word for word>"` when they ask for changes.',
  'After sending, copy deliveryIdentity from `ga next <dir> --json` into a version 1 receipt with link, route and verifiedAt. Run `ga next <dir> --delivered qa/sessions/<receipt>.json`.',
];

const classroomSteps = {
  en: {
    slice: 'Use the delivery command shown below to try the student’s first move from the actual file or student link before the owner plays. Keep the frozen preview for their existing greybox approval.',
    verify: 'Verify against the current classroom trial. For files, check the ga export receipt for offline play through result and restart. Keep the full verification report and its disclosure.',
    deliver: ['Send the file or student link printed below, together with the languages, tested devices, two steps and any unknowns. Describe the game, assumed choices and art route.',
      ...handoverSteps.slice(0, 2),
      'After sending, copy deliveryIdentity from `ga next <dir> --json` into a version 1 receipt with route and verifiedAt. Use route offline-file or classroom-link. Run `ga next <dir> --delivered qa/sessions/<receipt>.json`.'],
  },
  'zh-CN': {
    slice: '先按下方命令，从学生实际收到的文件或链接试做第一步。仍用冻结的预览完成原有试玩确认。',
    verify: '核对本轮课堂试跑。离线文件按 ga export 回执核对首步、结算和重开，交付须保留完整验证报告及其中的缺口。',
    deliver: ['把下方文件或学生链接发给老师，并附上游戏语言、实测设备、两步说明和待确认项。说明玩法、代选项及美术来源。',
      '逐字附上报告末尾的验证缺口。只问一次方向是否合适，以及最想先改什么。需要修改时，用 `npx --no-install ga start <dir> "<回复原话>"` 开启新一轮。',
      '发送后，将 `ga next <dir> --json` 的 deliveryIdentity 写入第 1 版回执，加入 route（offline-file 或 classroom-link）和 verifiedAt，再运行 `ga next <dir> --delivered qa/sessions/<回执>.json`。'],
  },
};

export const STAGES = [
  {
    id: 'ask', title: 'Ask for every requirement at the start',
    check: kickoffProblems,
    steps: [
      'Check the host image tools as well as `ga art tier <dir>`. For another device, arrange a private host preview if available; checkpoint links on 127.0.0.1 are accessible on this machine only.',
      'Settle every requirement now, in ONE message in the person\'s language, and wait for the reply. Later steps only show work for the person to choose or approve; they never ask for new requirements.',
      'Each question offers two or three concrete options with one recommended, so a reply of letters is enough:',
      '  1. Identify the object or situation the player will work with, the judgement they should make in play, and whether the owner needs evidence for a learning claim. Recommend rule fidelity alone unless the request calls for an assessment;',
      '  2. who plays, on which devices, and how long one run lasts (the default outcome check requires a median of at least 20 winning moves). In the same device question offer three delivery choices: play myself, send a file to the class offline, or send a link reachable by students. Include the target devices, school network constraints and oldest browser/version in the recommendation or ask for corrections in the same reply;',
      '  3. the look: two or three directions from the topic\'s own world that the art tier can reach, or bring an image;',
      '  4. anything the game must have or must avoid, including any stated sound restrictions.',
      '  End by offering a reply with letters, or “you decide” (“你定”) to use the recommended choices.',
      'If they say to decide, or answer only part, use the recommended choices for the rest and list them in "assumed".',
      'In requirements.json, add the reply to the userWords text, write one requirement per answer and set "frozen": true. Each requirement:',
      '  { "id": "R1", "text": "<what the game must do>", "source": "user", "quote": "<the person\'s exact words, copied from userWords>", "check": { "kind": "play" } }',
      '  A default they left to you has "assumed": true instead of "quote". check.kind is play, visual or state (state needs "expect").',
      'Write design/kickoff.json:',
      '  { "question": "<message sent>", "answer": "<reply verbatim>",',
      '    "chosen": { "focus": "...", "audience": "...", "primaryDevice": "desktop|phone|tablet", "length": "...", "look": "...", "musts": [ ... ] }, "assumed": [ ... ] }',
      'Also save chosen.deliveryMode (self, offline-file or classroom-link) and chosen.deliveryTarget { devices: ["desktop", "phone", "tablet"] using just the requested devices, network, browserFloor }. Record unknown details as "unknown". Freeze these answers in requirements.json.',
      'Record the object in chosen.domainObject and the judgement goal in chosen.focus. Set chosen.learningEvidence to rules-only or assess-learning. Only for assess-learning, put the claimed improvement in requirements.json.learningClaim.',
      'For new projects save optionMap rows in reply order (domainObject, focus, learningEvidence, audience, primaryDevice, deliveryMode, length, look). Use field, label, value, rendered (the exact text shown) and recommended: true on one row per field.',
    ],
  },
  {
    id: 'concept', title: 'Design the experience',
    check: conceptProblems,
    steps: [
      `Read ${ref('ga-game-design/references/activity-first.md')}, ${ref('ga-game-design/references/hooks.md')} and ${ref('ga-game-design/references/mda.md')}.`,
      'Design for the focus, audience, length, look and musts in design/kickoff.json. Never turn the topic\'s procedure into buttons, and never mark the next move on screen.',
      'Find the real activity around the topic, list its frictions, and draft at least three different concepts backwards: the experience as a moment a player would retell, the dynamics that produce it, then the rules.',
      'Write the obvious design for the topic in a few lines and score it: it must fail with "real decisions" at 0.',
      'Have a separate reviewer (a fresh agent or session, or a person) score each concept with only the design text and mda.md, quoting the line behind every score. Revise the weakest dimension up to three rounds. At least two concepts must pass: the person chooses between them next.',
      'Write design/concept.md (the concepts and the vetoes) and design/concept-scores.json:',
      '  { "calibration": { "design": "...", "scores": [8 numbers] },',
      '    "concepts": [ { "id": "...", "title": "...", "card": { "role": "...", "decision": "...", "firstScreenshot": "...", "best10s": "..." },',
      '                    "scores": [8 numbers], "evidence": [8 distinct quotes of at least 12 characters or 8 Chinese reading units], "reviewer": "..." } ],',
      '    In each card include opening with device, object, cue and choice for the opening-to-first-choice plan.',
      '    For each passing concept record choiceRationale with options [{move, consequence}, {move, consequence}], payoff and why. Quote both moves, their visible consequences and the payoff from design/concept.md. Explain when each move is attractive.',
      `For each passing card include knowledge with its claim, findable source passage, normal and boundary or misconception cases, visible consequence, rule shape and why the pair fits this topic. Follow ${ref('ga-domain/SKILL.md')} for the passage and sourceReview formats. Ask a separate reviewer to read the source and judge whether it supports this bounded claim.`,
      '    "conceptDigest": "<SHA-256 of design/concept.md, printed here after the file is written>",',
      '    "recommended": "<id of the passing concept you recommend>" }',
      `Scores are 0, 1 or 2 in this order: ${RUBRIC.join(', ')}.`,
    ],
  },
  {
    id: 'pick', title: 'Let the person choose the concept',
    check: pickProblems,
    steps: [
      'Send the person ONE message with two or three passing concept cards (role, decision, first screen, best ten seconds, both rule examples and their visible consequence), with the recommendation marked. Wait for the reply. Keep private source text in the design record.',
      'End with: reply with a letter, or say "you decide" and I will build the recommended one.',
      'Write design/concept-pick.json with question, answer, concept, the chosen cardDigest and optionMap rows with label, concept, rendered text and cardDigest. Each digest is the SHA-256 of JSON.stringify({ id, title, card }, null, 2) followed by a newline.',
      'In the local audio brief, name the chosen hook’s signature sound event, the main action, the public pressure signal and the payoff. Record what the player sees when sound is off.',
      'Set "title" in ga.json to the chosen concept\'s English title; its Chinese title goes to ga init as --title-zh in the template step.',
    ],
  },
  {
    id: 'art', title: 'Write the art bible and choose the art route',
    check: artProblems,
    steps: [
      `Read ${ref('game-anything/references/generated-art.md')}.`,
      `Follow ${ref('ga-animation/SKILL.md')} to plan one real decision, a common mistake and the decisive ending in design/animation.md. Name each target, the visible before and after states, and its reduced-motion equivalent.`,
      'Run `ga art bible <dir>`, fill every field from the topic\'s own world and the chosen look, and run it again until it passes.',
      'Choose gen, local, open or code for fit. Code and procedural work can be the first choice.',
      'Write design/art-route.json with route and why. For open assets include the selected family and its search or family record.',
    ],
  },
  {
    id: 'template', title: 'Add the template that carries the concept',
    check: templateProblems,
    steps: [
      `Pick the genre template whose dynamics fit the chosen concept from the index in ${ref('../templates/README.md')}, or an engine starter when none does; never bend the concept to a template.`,
      'Use the chosen knowledge shape and example pair below to identify the template slot or the engine rule they fit. Keep the reviewed examples when authoring the new fill.',
      'For a template with a version 1 content materializer, write `design/subject.json` against the installed structure and choose a compatible pack. Install the browser reported by `ga doctor`.',
      'For classroom delivery, use the kickoff device, network and browser floor to choose the engine and assets. An offline file needs locally shippable runtime resources.',
      'Run `ga init <dir> --adopt --id <id in ga.json> --title "<title in ga.json>" --template <name> --pack <pack> --content design/subject.json`.',
      'For a template still using sample content, omit --content and select its supported look. If no template fits, use --engine <name> in place of the template, pack and content flags.',
      'For procedural 3D use --engine 3d and game/three. Optional original props use ga assets blender <dir> <recipe> --author <name>. For trusted Godot or Unity projects run ga build <dir> before the browser checks.',
      'Check whether the template exposes the main action, pressure signal and payoff at their public reveal. Add missing events in the playable slice.',
    ],
  },
  {
    id: 'style', title: 'Make the art and let the person approve the style',
    check: styleProblems,
    steps: [
      'Open design/art-plan.json (ga art plan <dir>). Match each asset to a real object or event. Produce and bind the first move first. Use the fallback for unavailable or unapproved tools. Compare the captured action with the chosen look, remake the weakest asset and replay before expanding.',
      'Check `ga art studio --json` for offline actors, props, effects and other assets. For a fitting scene or planned media, add the canvas or media slots described in generated-art.md and run `ga art assemble <dir>`. Inspect the selected frame and remaining issues. Keep the actual game controls visible and replay after changes.',
      'Make the art on the chosen route: gen or local — show the world and main action in the key art and render the title and interface separately; use `ga art prompt` / `ga art gen` / `ga art add`. Open — `ga art family <dir> <id> --only <groups>`. Code — use the bible’s palette and light.',
      `Follow ${ref('ga-audio/SKILL.md')} to audition the audio palette against the signature event and write the score plan for pressure and rest beats.`,
      `Follow ${ref('ga-art-direction/SKILL.md')} to capture the actual first move on desktop and each target layout with \`ga shots <dir> --art\`. Record the key-art anchor and decisive live bindings in the asset ledger. Set ga.json art.line to the route (a local model counts as gen).`,
      'On the still and first contact, point out the first term the player needs to understand and the world object it acts on. Show the visible feedback that gives the term its meaning.',
      'Show the person key art beside the in-engine opening and first contact. `ga checkpoint <dir> style --still <image>` prints the scoped review link, device reachability and a Revision. Ask whether this look fits.',
      'Record their words with the same key art and capture ID: `ga checkpoint <dir> style --still <image> --art-capture <printed art.json> --revision <Revision> --verdict approve|revise --note "<their words>"`. On revise, attach their screenshots with --shot.',
    ],
  },
  {
    id: 'slice', title: 'Build the first playable and let the person play it',
    check: sliceProblems,
    steps: [
      'Replace the inherited domain, rules, goals, copy, art and sample actions. Update ga.json, design/knowledge.json, design/levels.json, game/data, agents and the shipped locale tables. Follow the starter’s own rebuild instructions if it ships a rule compiler.',
      'Before owner play, point the deciding rules and their cases at the project’s registered sources. Check the citations and populate anim.cases.',
      shotsStep,
      'Use the printed moment images to see the largest swings. Capture a losing ending in the independent play session. `npx --no-install ga record <dir> --losing` can also record a loss.',
      `Check the page markers and levels plan in ${ref('../../../harness/core/schemas/game-api.md')}. Put [data-ga-preview] inside the action or point to it with aria-describedby. Put the visible [data-ga-delta] and data-ga-value inside the preview.`,
      'The slice must score at least 13/16 with no zero and real decisions at 2/2. Each other dimension can drop at most one point from the concept.',
      ...reviewSteps,
    ],
  },
  {
    id: 'verify', title: 'Verify the build',
    check: verifyProblems,
    steps: ['Have the independent domain reviewer record source support and boundaries for the current playable build in qa/source-review.json. If the evidence is incomplete, report what is pending.',
      'Run `npx --no-install ga verify <dir>`. Fix the game for every FAIL and run it again. Keep the Not verified block for hand-over.'],
  },
  {
    id: 'deliver', title: 'Hand over the playable build',
    check: (root, flow) => classroomProblems(root, flow),
    steps: [
      'Use `npx --no-install ga serve <dir> --json` and share the link for the person’s device. If access is this-device, say that separate-device preview is unavailable. Describe the game, assumptions and art route.',
      ...handoverSteps,
    ],
  },
];

const polishFile = (round) => `design/polish-${round}.json`;

function polishAskProblems(root, flow) {
  const req = read(root, 'requirements.json');
  const problems = lintRequirements(req);
  if (flow.polishScope === 'clarify') {
    const p = read(root, polishFile(flow.round));
    const requirement = Array.isArray(req?.requirements) && req.requirements.find((r) => r?.id === p?.requirementId);
    if (!text(p?.question) || !text(p.answer) || !text(p.chosen) || !requirement || requirement.source !== 'user' ||
        !req.userWords?.includes?.(p.answer) || (!requirement.assumed && requirement.quote !== p.answer)) {
      problems.push(`record the chosen change and exact reply in ${polishFile(flow.round)} and freeze the requirement`);
    }
  }
  return problems;
}

function polishStages(root, flow) {
  const file = polishFile(flow.round);
  const reply = read(root, file);
  const slice = STAGES.find(({ id }) => id === 'slice');
  const verify = STAGES.find(({ id }) => id === 'verify');
  const deliver = STAGES.find(({ id }) => id === 'deliver');
  const stages = (...ids) => ids.map((id) => STAGES.find((stage) => stage.id === id));
  const reviseConcept = flow.polishFrom === 'concept' && stages('concept', 'pick').map((stage) => {
    const file = stage.id === 'concept' ? 'design/concept-scores.json' : 'design/concept-pick.json';
    const roundNote = `For this revised mechanic, set "round": ${flow.round} in ${file} after review.`;
    return { ...stage, steps: [roundNote, ...stage.steps], check: (dir) => read(dir, file)?.round !== flow.round
      ? [roundNote] : stage.check(dir) };
  });
  return [
    {
      id: 'ask', title: 'Confirm the change for this round', check: polishAskProblems,
      steps: flow.polishScope === 'specified' ? ['Use the recorded change and fix any listed requirement contract errors.'] : [
        reply?.question ? `Use the one question already recorded in ${file}. Wait for their reply if it is still pending.`
          : `Inspect the current game and write one question in ${file} as { "question": "<message>" }. Send that message with two or three specific changes and one recommended option. “You decide” or “你定” means the recommended choice.`,
        `After they reply, add "answer" (their exact words), "chosen" (the selected change) and "requirementId" to ${file}. Append the answer verbatim to requirements.json userWords and record the change as a new user requirement. Use the reply as its quote, or "assumed": true for a delegated choice. Set "frozen": true.`,
      ],
    },
    ...(reviseConcept || []),
    ...(flow.polishFrom === 'style' ? stages('style') : []),
    {
      ...slice, title: 'Polish the build and let the person play it',
      steps: ['Make the frozen change to the existing game. Consult the previous build and the owner’s last verdict. Update any requirements the person explicitly changed, keeping their IDs and the history in userWords.',
        shotsStep, `Set "round": ${flow.round} when you write design/slice-scores.json.`, ...reviewSteps],
    },
    verify,
    {
      ...deliver,
      steps: ['Use `npx --no-install ga serve <dir> --json` and share the link for the person’s device. If access is this-device, say that separate-device preview is unavailable. Describe what changed and any choices you assumed.', ...handoverSteps],
    },
  ];
}

// Recognise common concrete requests at the CLI. The agent can supply --polish-scope when the wording is less direct.
function namesChange(request) {
  return /\b(?:add|remove|reduce|increase|replace|shorten|lengthen|enlarge|slow down|speed up|fix)\s+\S|\bmake\s+.+\b(?:larger|smaller|faster|slower|shorter|longer|brighter|darker|easier|harder)\b/i.test(request) ||
    /(?:放大|缩小|减少|降低|提高|增大|加快|减慢|缩短|延长|修复|去掉|移除|新增|添加|改成|改为|更换)(?=\S)|把.+(?:放大|缩小|调大|调小|调快|调慢)/u.test(request.replace(/\s+/g, ''));
}

function earliestPolishStage(request) {
  if (/\b(?:add|remove|replace|introduce|change)\s+(?:(?:a|an|the)\s+)?(?:new\s+)?(?:core\s+)?(?:mechanic|rule|player action)s?\b|(?:新增|添加|改写|替换|移除)(?:一个|一种|核心)?(?:机制|玩法|规则)/iu.test(request)) return 'concept';
  if (/\b(?:palette|art style|key art|visual style)\b|画风|配色|主视觉/iu.test(request)) return 'style';
  return 'slice';
}

function startPolish(root, request, lang, polishScope, polishFrom, creation) {
  const production = path.join(root, 'production');
  mkdirSync(production, { recursive: true });
  if (!lstatSync(production).isDirectory()) throw new UsageError('production must be a real directory');
  const lock = path.join(production, 'flow.json.lock');
  try { mkdirSync(lock); } catch (error) {
    if (error.code === 'EEXIST') throw new UsageError('another round is starting in this game');
    throw error;
  }
  try {
    const flow = read(root, FLOW_FILE);
    if (flow?.__error) throw new UsageError(`cannot read ${FLOW_FILE}: ${flow.__error}`);
    const previousDelivery = flow && read(root, deliveryFile(flow.round));
    const sent = deliveryRecordShape(previousDelivery) && Number.isFinite(Date.parse(previousDelivery.deliveredAt));
    if (flow && !sent && inspectFlow(root, flow, false).current.id !== 'deliver') {
      if (flow.mode === 'polish' && flow.request === request) return;
      throw new UsageError('this game has a round in progress. Run npx --no-install ga next <dir> to continue it.');
    }
    const round = (flow?.round ?? (flow ? 1 : 0)) + 1;
    const previous = read(root, 'requirements.json');
    if (previous?.__error || (previous !== undefined && !Array.isArray(previous?.requirements))) {
      throw new UsageError('requirements.json must contain a requirements array before starting a polish round');
    }
    const previousIds = previous?.requirements?.map(r => r.id) ?? [];
    const specified = polishScope === 'specified';
    const req = { version: 1, requirements: [], ...previous, frozen: specified,
      userWords: [previous?.userWords, `[polish round ${round}]\n${request}`].filter(text).join('\n\n') };
    if (specified) {
      const nextId = req.requirements.reduce((max, r) => Math.max(max, Number(/^R(\d+)$/.exec(r?.id)?.[1]) || 0), 0) + 1;
      req.requirements.push({ id: `R${nextId}`, text: request, source: 'user', quote: request, check: { kind: 'play' } });
    }
    const startedAt = new Date().toISOString();
    const next = { ...flow, creationMode: creation, version: flow?.version ?? 4, originalRequest: flow?.originalRequest ?? (flow?.mode !== 'polish' ? flow?.request : undefined),
      ...(creation === 'native' && { previousIds }), request, lang, created: flow?.created ?? startedAt, mode: 'polish', round, polishScope, polishFrom, startedAt };
    const reqPath = path.join(root, 'requirements.json');
    const reqDraft = path.join(lock, 'requirements.json');
    const flowDraft = path.join(lock, 'flow.json');
    const original = previous === undefined ? undefined : readFileSync(reqPath);
    writeFileSync(reqDraft, json(req));
    writeFileSync(flowDraft, json(next));
    renameSync(reqDraft, reqPath);
    try { renameSync(flowDraft, path.join(root, FLOW_FILE)); }
    catch (error) {
      if (original === undefined) rmSync(reqPath);
      else {
        writeFileSync(reqDraft, original);
        renameSync(reqDraft, reqPath);
      }
      throw error;
    }
  } finally {
    rmSync(lock, { recursive: true, force: true });
  }
}

/** Start a project from one request. */
export function newProject(dir, request, { lang = /[㐀-鿿]/.test(request) ? 'zh-CN' : 'en', again = false, mode, model, polishScope, polishFrom } = {}) {
  if (!dir || !text(request)) throw new UsageError('ga start <dir> "<the person\'s request, word for word>"');
  const root = path.resolve(dir);
  const prior = read(root, FLOW_FILE);
  const creation = creationMode({ mode, model, previous: prior ? prior.creationMode ?? 'guided' : undefined });
  if (existsSync(path.join(root, 'ga.json'))) {
    if (polishScope !== undefined && !['specified', 'clarify'].includes(polishScope)) {
      throw new UsageError('--polish-scope requires specified or clarify');
    }
    if (polishFrom !== undefined && !['concept', 'style', 'slice'].includes(polishFrom)) {
      throw new UsageError('--polish-from requires concept, style or slice');
    }
    const version = read(root, FLOW_FILE)?.version;
    const first = polishFrom ?? (version >= 4 ? earliestPolishStage(request) : 'slice');
    const scope = polishScope ?? (namesChange(request) || first !== 'slice' ? 'specified' : 'clarify');
    startPolish(root, request, lang, scope, first, creation);
    return root;
  }
  if (polishScope !== undefined || polishFrom !== undefined) throw new UsageError('polish options need an existing game with ga.json');
  if ([FLOW_FILE, 'requirements.json', 'ga.json'].some(file => lstatSync(path.join(root, file), { throwIfNoEntry: false }))) {
    throw new UsageError(`${dir} already holds a project: run ga next ${dir}`);
  }
  const twin = again ? null : findProjects(process.cwd()).map((p) => [p, read(p, FLOW_FILE)])
    .find(([, flow]) => sameTopic(flow?.mode === 'polish' ? flow.originalRequest : flow?.request, request));
  if (twin) {
    const [folder, flow] = twin;
    const where = path.relative(process.cwd(), folder) || '.';
    throw new UsageError(`a game on this topic was already started in ${where} ("${flow.originalRequest ?? flow.request}"): run ga next ${where} to continue it (add --again to ga start only when the person asked for a second game)`);
  }
  const id = path.basename(root).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '') || 'game';
  for (const sub of ['design', 'production']) mkdirSync(path.join(root, sub), { recursive: true });
  writeFileSync(path.join(root, 'ga.json'), json({ id, title: id, version: '0.1.0' }), { flag: 'wx' });
  writeFileSync(path.join(root, 'requirements.json'), json({ version: 1, frozen: false, userWords: request, requirements: [] }), { flag: 'wx' });
  writeFileSync(path.join(root, FLOW_FILE), json({ version: 7, creationMode: creation, request, lang, created: new Date().toISOString() }), { flag: 'wx' });
  return root;
}

export function isFlowProject(root) { return existsSync(path.join(root, FLOW_FILE)); }

/** Two requests ask for the same topic when every topic word of one appears in the other. */
export function sameTopic(a, b) {
  if (!text(a) || !text(b)) return false;
  if (a.trim() === b.trim()) return true;
  const share = (x, y) => { const m = topicMatch(x, y); return m.judged ? m.matched.length / m.terms.length : 0; };
  return Math.max(share(a, b), share(b, a)) === 1;
}

/** Flow projects in the folders above, the folder itself and three levels below it. */
export function findProjects(dir) {
  const found = new Set();
  for (let up = path.resolve(dir), i = 0; i < 4; i += 1) {
    if (isFlowProject(up)) found.add(up);
    const parent = path.dirname(up);
    if (parent === up) break;
    up = parent;
  }
  const walk = (folder, depth) => {
    let entries = [];
    try { entries = readdirSync(folder, { withFileTypes: true }); } catch { return; }
    for (const e of entries) {
      if (!e.isDirectory() || e.name.startsWith('.') || e.name === 'node_modules') continue;
      const sub = path.join(folder, e.name);
      if (isFlowProject(sub)) found.add(sub);
      else if (depth > 1) walk(sub, depth - 1);
    }
  };
  walk(path.resolve(dir), 3);
  return [...found];
}

/** The first stage whose files do not pass yet, with every stage's status. */
export function flowStatus(dir) {
  let root = path.resolve(dir);
  // Typing the project's own name from inside it still finds it.
  if (!isFlowProject(root) && isFlowProject(process.cwd()) && path.basename(process.cwd()) === path.basename(root)) root = process.cwd();
  if (!isFlowProject(root)) {
    const nearby = findProjects(process.cwd()).map((p) => path.relative(process.cwd(), p) || '.');
    throw new UsageError(`${dir} was not started with ga start${nearby.length ? `; projects here: ${nearby.join(', ')} (run ga next <one of them>)` : ': run ga start <dir> "<request>"'}`);
  }
  const flow = read(root, FLOW_FILE);
  if (!text(flow?.request)) throw new UsageError(`cannot read a request from ${FLOW_FILE}`);
  const status = inspectFlow(root, flow, true);
  status.creationMode = creationMode({ previous: flow.creationMode ?? 'guided' });
  status.timeline = recordStageBoundary(root, flow, status);
  return status;
}

function recordStageBoundary(root, flow, status) {
  const stage = status.delivery ? 'delivered' : status.current.id;
  const first = status.stages.find((item) => item.id === stage)?.problems[0];
  const reason = status.delivery ? 'delivery recorded' : first ?? 'waiting for the delivery receipt';
  const timelineOf = (current) => {
    if (Array.isArray(current.timeline)) return current.timeline;
    const entries = read(root, FLOW_TIMELINE);
    return Array.isArray(entries) ? entries : [];
  };
  const timeline = timelineOf(flow);
  const round = flow.round ?? 1;
  const isCurrent = (row) => row?.stage === stage && row.round === round && row.reason === reason;
  if (Array.isArray(flow.timeline) && isCurrent(timeline.at(-1))) return timeline;
  const lock = path.join(root, 'production/flow.json.lock');
  try { mkdirSync(lock); }
  catch (error) {
    if (error.code === 'EEXIST') return timeline;
    throw error;
  }
  try {
    const latest = read(root, FLOW_FILE);
    if (!latest || latest.request !== flow.request || latest.round !== flow.round) return timeline;
    const entries = timelineOf(latest);
    const now = Date.now();
    const last = entries.at(-1);
    const from = Date.parse((last?.round === round && last.at) || latest.startedAt || latest.created);
    const entry = { round, stage, reason, at: new Date(now).toISOString(),
      ...(Number.isFinite(from) && { elapsedMs: Math.max(0, now - from) }) };
    const next = isCurrent(last) ? entries : [...entries, entry];
    const flowFile = path.join(root, FLOW_FILE);
    // Keep the verification digest of legacy flow files with hand-edited formatting.
    if (Array.isArray(latest.timeline) || readFileSync(flowFile, 'utf8') === json(latest)) {
      const draft = path.join(lock, 'flow.json');
      writeFileSync(draft, json({ ...latest, timeline: next }));
      renameSync(draft, flowFile);
      return next;
    }
    if (next === entries) return next;
    const file = path.join(root, FLOW_TIMELINE);
    for (const dir of [path.join(root, 'qa'), path.dirname(file)]) {
      try { mkdirSync(dir); } catch (error) { if (error.code !== 'EEXIST') throw error; }
      if (!lstatSync(dir).isDirectory()) throw new UsageError('flow timing needs real qa/sessions directories');
    }
    const draft = path.join(lock, 'timeline.json');
    writeFileSync(draft, json(next));
    renameSync(draft, file);
    return next;
  } finally { rmSync(lock, { recursive: true, force: true }); }
}

function inspectFlow(root, flow, requireDisclosure) {
  const polish = flow.mode === 'polish';
  const plan = flow.creationMode === 'native'
    ? nativeStages(flow, Object.fromEntries(STAGES.map(stage => [stage.id, stage])))
    : polish ? polishStages(root, flow) : STAGES;
  const report = requireDisclosure && read(root, 'qa/verification.json');
  const recorded = requireDisclosure && read(root, deliveryFile(flow.round));
  const historical = deliveryRecordShape(recorded) && Number.isFinite(Date.parse(recorded.deliveredAt)) ? recorded : undefined;
  const priorRound = requireDisclosure && polish && read(root, deliveryFile(flow.round - 1));
  const priorDelivery = deliveryRecordShape(priorRound) && Number.isFinite(Date.parse(priorRound.deliveredAt)) ? priorRound : undefined;
  try {
    if (historical?.preview && historical.verificationDigest === verificationDigest(root) &&
        historical.preview.runtimeDigest === checkpointRuntimeDigest(read(root, 'ga.json')) &&
        (!historical.artifact || sha256(readFileSync(path.join(root, historical.artifact))) === historical.artifactSha256)) {
      return { root, request: flow.request, lang: flow.lang, current: { id: 'delivered' },
        stages: plan.map(({ id, title }) => ({ id, title, status: 'done', problems: [] })),
        delivery: historical, handover: historical.handover, notVerified: historical.notVerified,
        ...(polish && { mode: 'polish', round: flow.round }) };
    }
  } catch { /* A removed or changed revision is historical. */ }
  const stages = [];
  let current = null;
  let notVerified;
  let deliveryIdentity;
  let classroom;
  let handover;
  for (const stage of plan) {
    const problems = current ? null : stage.id === 'deliver' && classroom ? [] : stage.check(root, flow, { includeClassroom: false });
    if (!current && stage.id === 'verify' && !problems.length) {
      try { classroom = classroomDelivery(root, flow); }
      catch (error) { problems.push(classroomRepair(root, flow, error)); }
    }
    if (!current && stage.id === 'verify' && !problems.length && requireDisclosure) {
      if (report?.scope === 'full' && hasDisclosure(report)) {
        notVerified = report.notVerified;
        handover = handoverReview(root, flow, report);
        if (handover.state === 'reviewed') {
          deliveryIdentity = { buildDigest: report.buildDigest, disclosureDigest: disclosureDigest(report),
            ...(classroom?.artifact && { artifact: classroom.artifact, artifactSha256: classroom.sha256 }),
            ...(classroom?.link && { link: classroom.link }) };
        } else problems.push(...handover.problems);
      }
      else problems.push('the full report needs the Not verified block for hand-over. Run npx --no-install ga verify <dir> again.');
    }
    const done = !current && problems.length === 0 && stage.id !== 'deliver';
    stages.push({ id: stage.id, title: stage.title, status: done ? 'done' : current ? 'waiting' : 'current', problems: problems ?? [] });
    if (!done && !current) {
      current = stage;
      if (stage.id === 'slice') {
        const awaitingPlay = problems.some((problem) => problem.startsWith('the person has not reviewed') ||
          problem.includes('approval is for an older build') || problem.includes('request review for this revision') ||
          problem.includes('owner verdict must use the current independent ticket'));
        current = { ...stage, awaitingPlay, steps: awaitingPlay ? reviewSteps.slice(-2) :
          stage.steps.filter((step) => !step.startsWith('Then let the person play') && !step.startsWith('Record their exact words')) };
      } else if (stage.id === 'ask' && !polish && text(read(root, 'design/kickoff.json')?.question)) {
        current = { ...stage, waitingForKickoff: true, steps: [
          'Use the kickoff message already recorded. If the person has replied, finish the frozen requirements and record their exact reply. Otherwise wait for that reply.',
          ...stage.steps.slice(-7),
        ] };
      }
    }
  }
  if (!current) current = plan.at(-1);
  if (requireDisclosure && !handover && ['slice', 'verify'].includes(current.id)) {
    try {
      const context = reportContext(root);
      const reports = [report, ...currentReports(root, context)].filter((candidate) =>
        candidate?.buildDigest === context.buildDigest && candidate.runtimeDigest === context.runtimeDigest &&
        !candidate.infrastructureError);
      if (reports.some((candidate) => candidate.suites?.launch?.status === 'PASS')) {
        const receipt = read(root, PLAY_EXPERIENCE_REPORT);
        const match = receipt && reports.find((candidate) =>
          candidate.suites?.experience?.details?.sessionId === receipt.sessionId);
        const review = handoverReview(root, flow, match);
        const problems = stages.find((stage) => stage.id === current.id).problems;
        handover = { ...review, state: 'preview', problems: [...new Set([...problems, ...review.problems])] };
      }
    } catch { /* A missing or invalid build cannot be previewed. */ }
  }
  if (handover?.state === 'preview') handover.command = 'npx --no-install ga next <dir> --preview';
  const picked = current.id === 'template' && read(root, 'design/concept-pick.json')?.concept;
  const cardKnowledge = picked && read(root, 'design/concept-scores.json')?.concepts?.find((row) => row.id === picked)?.card?.knowledge;
  const manifest = read(root, 'ga.json');
  const adoption = ['template', 'style', 'slice'].includes(current.id) &&
    inheritedEnvironment(root, manifest, read(root, 'production/adoption.json'));
  const environment = requireDisclosure && manifest?.entry && !handover && inspectEnvironment(root, { flow });
  return { root, request: flow.request, lang: flow.lang, stages, current, notVerified, deliveryIdentity, agentSupport: agentSupport(manifest),
    ...(cardKnowledge && { knowledgeFit: { shape: cardKnowledge.shape, normal: cardKnowledge.normal,
      contrast: cardKnowledge.contrast, consequence: cardKnowledge.consequence, fit: cardKnowledge.fit } }),
    ...(handover && { handover }),
    ...(adoption && { inheritedEnvironment: adoption }),
    ...(environment?.measured && { environment: { ...environment.measured,
      ...(environment.digest && !environment.problems.length && { card: ENVIRONMENT_CARD }),
      ...(environment.required && environment.problems.length && { pending: environment.problems[0] }) } }),
    ...(classroomMode(root) && { classroomMode: classroomMode(root) }),
    ...(classroom && { classroom }),
    ...((historical || priorDelivery) && { historicalDelivery: historical ?? priorDelivery }),
    ...(polish && { mode: 'polish', round: flow.round }) };
}

/** Refuse to add a template to a flow project before its design, kickoff and art route pass. */
export function templateGate(root) {
  if (!isFlowProject(root)) return;
  const flow = read(root, FLOW_FILE);
  if (flow?.mode === 'polish') throw new UsageError('a polish round uses the existing game. Continue with npx --no-install ga next <dir>.');
  for (const [id, check] of [['ask', kickoffProblems], ['concept', conceptProblems], ['pick', pickProblems], ['art', artProblems]]) {
    const problems = check(root);
    if (problems.length) throw new UsageError(`the ${id} step is not done (${problems[0]}): run ga next ${path.relative(process.cwd(), root) || '.'}`);
  }
  return adoptionSelection(root, flow);
}

const deliveryFile = (round = 1) => `qa/sessions/flow-delivery-${round}.json`;
const disclosureDigest = (report) => `sha256:${createHash('sha256').update(report.notVerified).digest('hex')}`;

function deliveryRecordShape(receipt) {
  const digest = /^sha256:[a-f0-9]{64}$/u;
  if (receipt?.version !== 1 || !digest.test(receipt.buildDigest ?? '') || !digest.test(receipt.disclosureDigest ?? '') ||
      !text(receipt.route) || !Number.isFinite(Date.parse(receipt.verifiedAt))) return false;
  if (receipt.route === 'offline-file') return !receipt.link && /^qa\/sessions\/classroom-[\w-]+\/student\.(zip|html)$/u.test(receipt.artifact ?? '') &&
    /^[a-f0-9]{64}$/u.test(receipt.artifactSha256 ?? '');
  if (!text(receipt.link)) return false;
  try {
    const url = new URL(receipt.link);
    return ['http:', 'https:'].includes(url.protocol) && !url.username && !url.password;
  } catch { return false; }
}

const validDelivery = (receipt, report, classroom) => deliveryRecordShape(receipt) &&
  receipt.buildDigest === report.buildDigest && receipt.disclosureDigest === disclosureDigest(report) &&
  (classroom?.mode === 'offline-file' ? receipt.route === classroom.mode && receipt.artifact === classroom.artifact && receipt.artifactSha256 === classroom.sha256
    : classroom?.mode === 'classroom-link' ? receipt.route === classroom.mode && receipt.link === classroom.link
      : receipt.route !== 'offline-file');

export async function verifyDeliveryLink(root, receipt) {
  const manifest = read(root, 'ga.json');
  const fingerprints = new Map();
  const build = playableIdentity(root, manifest, fingerprints);
  if (build.digest !== receipt.buildDigest) throw new UsageError('delivery build changed before the link check');
  const entry = new URL(receipt.link);
  const relative = (file) => file.split('/').map(encodeURIComponent).join('/');
  const suffix = '/' + relative(manifest.entry);
  if (!entry.pathname.endsWith(suffix) || entry.searchParams.has('fast')) {
    throw new UsageError('delivery link must point to the normal playable entry');
  }
  const base = new URL(entry.pathname.slice(0, -suffix.length) + '/', entry.origin);
  const bytes = async (url) => {
    try {
      const response = await fetch(url, { redirect: 'error', signal: AbortSignal.timeout(BROWSER_READY_MS) });
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      return Buffer.from(await response.arrayBuffer());
    } catch (error) {
      throw new UsageError(`delivery link check failed at ${url.pathname}: ${error.cause?.message ?? error.message}`);
    }
  };
  const declaration = JSON.parse(await bytes(new URL('ga.json', base)));
  if (checkpointRuntimeDigest(declaration) !== checkpointRuntimeDigest(manifest)) {
    throw new UsageError('delivery link has a different runtime declaration');
  }
  for (const [file, digest] of fingerprints) {
    const payload = await bytes(file === manifest.entry ? entry : new URL(relative(file), base));
    if (createHash('sha256').update(payload).digest('hex') !== digest) {
      throw new UsageError(`delivery link serves different bytes for ${file}`);
    }
  }
  return { url: entry.href, scope: base.href, buildDigest: build.digest,
    runtimeDigest: checkpointRuntimeDigest(manifest), verifiedAt: new Date().toISOString() };
}

/** Record the already-sent file or link against the current full report. No owner answer is implied. */
export async function recordDelivery(dir, relative) {
  const status = flowStatus(dir);
  const { root, round, classroom } = status;
  if (status.delivery) {
    let duplicate;
    try { duplicate = JSON.parse(readProjectJsonBytes(root, relative, '--delivered')); }
    catch (error) { throw new UsageError(error.message); }
    const { delivery } = status;
    if (['link', 'artifact', 'route', 'buildDigest', 'disclosureDigest'].every((field) => delivery[field] === duplicate[field])) return status;
    throw new UsageError('this round already has a delivery receipt');
  }
  if (status.current.id !== 'deliver' || !status.notVerified) {
    const problem = status.stages.find((stage) => stage.id === status.current.id)?.problems[0];
    throw new UsageError(`finish current flow checks before recording delivery${problem ? `: ${problem}` : ''}`);
  }
  const report = read(root, 'qa/verification.json');
  let receipt;
  try { receipt = JSON.parse(readProjectJsonBytes(root, relative, '--delivered')); }
  catch (error) { throw new UsageError(error.message); }
  if (!validDelivery(receipt, report, classroom)) {
    const detail = classroom ? `the current ${classroom.mode} from ga next <dir> --json` : 'a verified HTTP(S) link';
    throw new UsageError(`delivery receipt needs version 1, ${detail}, route, verifiedAt, buildDigest ${report.buildDigest} and disclosureDigest ${disclosureDigest(report)}`);
  }
  const { version, buildDigest, disclosureDigest: disclosure, link, route, verifiedAt, artifact, artifactSha256 } = receipt;
  let preview;
  if (link) {
    preview = await verifyDeliveryLink(root, receipt);
    if (verificationDigest(root) !== report.digest) throw new UsageError('verification inputs changed during the delivery link check');
  }
  if (artifact) preview = { artifact, scope: artifact, buildDigest,
    runtimeDigest: checkpointRuntimeDigest(read(root, 'ga.json')), verifiedAt: new Date().toISOString() };
  const publish = () => {
    const flow = read(root, FLOW_FILE);
    if ((flow.round ?? 1) !== (round ?? 1) || (classroom && json(classroomDelivery(root, flow)) !== json(classroom)) ||
        verificationDigest(root) !== report.digest || json(read(root, 'qa/verification.json')) !== json(report)) {
      throw new UsageError('the handover changed during the delivery check: run ga next <dir> again');
    }
    const file = path.join(root, deliveryFile(round));
    for (const directory of [path.join(root, 'qa'), path.dirname(file)]) {
      if (!existsSync(directory)) mkdirSync(directory);
      if (!lstatSync(directory).isDirectory()) throw new UsageError('delivery receipt needs real qa/sessions directories');
    }
    const stage = mkdtempSync(path.join(path.dirname(file), '.flow-delivery-'));
    try {
      const pending = path.join(stage, 'receipt.json');
      writeFileSync(pending, json({ version, buildDigest, disclosureDigest: disclosure, link, route,
        ...(preview && { preview }),
        verificationDigest: report.digest, verificationReportSha256: sha256(readFileSync(path.join(root, 'qa/verification.json'))),
        notVerified: report.notVerified, handover: status.handover,
        ...(classroom && { classroom, ...(artifact && { artifact, artifactSha256 }) }),
        verifiedAt: currentHandoff(root) ? new Date().toISOString() : verifiedAt, deliveredAt: new Date().toISOString() }));
      try { linkSync(pending, file); } catch (error) {
        if (error.code === 'EEXIST') throw new UsageError('this round already has a delivery receipt');
        throw error;
      }
    } finally { rmSync(stage, { recursive: true, force: true }); }
  };
  withFlowLock(root, publish);
  return flowStatus(dir);
}

const chineseTitles = {
  ask: '一次确认所有需求', concept: '设计玩法方案', pick: '请玩家选择方案', art: '确定美术指南和素材来源',
  template: '导入适合玩法的模板', style: '制作美术并确认画风', slice: '制作首个可玩版本并试玩',
  verify: '验证当前版本', deliver: '交付可玩版本',
};
const chineseGuidance = {
  ask: [
    '检查宿主绘图工具和 `ga art tier <dir>`。如需用另一台设备试玩，先确认宿主能否提供私有预览。本机 127.0.0.1 链接只能在本机打开。',
    '只发一条需求消息。一次确认玩家操作或观察的对象、要做的判断、是否需要评估学习效果，以及玩家和设备、单局时长、画风、必需或禁用项及声音限制。在设备问题中一并给出自己试玩、给全班离线发文件、给学生发可访问链接三个选项，同时确认设备、校内外网络和最低浏览器版本。「你定」采用推荐。默认检查要求胜局操作次数的中位数至少为 20。',
    '把原话及选项含义写入 requirements.json，把问题和原回复写入 design/kickoff.json。冻结需求，并在 assumed 中记录代选项。',
    '记录 chosen.domainObject、focus 和 learningEvidence（rules-only 或 assess-learning）。只有明确要评估学习时才填写 requirements.json.learningClaim。记录 primaryDevice、deliveryMode 和 deliveryTarget（devices、network、browserFloor），未知时填 unknown。optionMap 的顺序为 domainObject、focus、learningEvidence、audience、primaryDevice、deliveryMode、length、look。逐项保存 field、label、value、展示原文 rendered 和唯一推荐 recommended。',
  ],
  concept: [
    '先查领域里的真实活动和摩擦。写至少三个不同的方案，并请独立评审对照一个只有照提示点按钮的反例。',
    '在 design/concept.md 和 design/concept-scores.json 写下方案、八项评分、评审者和当前 conceptDigest。引文逐项对应，各不相同，每条至少 8 个中文阅读单位或 12 个字符。至少两个方案通过。',
    '在每张卡的 opening 写明 device、object、cue、choice，交代主设备上的开场、首次可操作对象、提示和选择。',
    '每个通过的方案填写 choiceRationale。引用两条可选行动、各自可见的后果和最终回报，并说明为何玩家会分别选择这两条路线。',
    '每张入选卡在 knowledge 写明规则主张、可定位的来源段落、常规与边界或误解对照、游戏内可见后果、规则形状及两例为何适用于题目。按 ga-domain 记录 passage 和 sourceReview。请独立评审亲自读原文，判断原文是否支持该有边界的主张。',
  ],
  pick: ['只发一条消息，给两个或三个通过的方案，标记推荐。每张卡展示两条规则对照及可见后果，私有原文只留在设计记录。「你定」采用推荐。在 design/concept-pick.json 记录问题、回复原话、所选方案 ID 和 cardDigest。optionMap 逐张记录 label、concept、rendered 和 cardDigest。摘要取 JSON.stringify({ id, title, card }, null, 2) 加换行后的 SHA-256。',
    '在本地音频简报中写下所选玩法的代表性声音、核心动作、玩家能看见的压力信号和结果，并写明关闭声音后如何读懂这些信息。'],
  art: ['填写 `ga art bible <dir>`。根据作品选择代码、开放素材或图像模型，在 design/art-route.json 记录路线和理由。',
    '按 ga-animation 在 design/animation.md 记录一个真实决策、一个常见失误和决定胜负的收尾。逐项写明反馈落在哪个对象、操作前后各看见什么、减弱动态时用什么表达同一结果。'],
  template: ['按所选玩法找模板或引擎。模板支持第 1 版内容绑定时，按已安装的关卡结构编写 `design/subject.json`，选择兼容的素材包并安装 `ga doctor` 指出的浏览器。',
    '用下方的规则形状和对照例核对模板插槽或引擎规则，换题填充时保留已复核的两例。',
    '按课上实际设备、网络和最低浏览器版本选择引擎和素材。离线文件所需的运行资源要随文件交付。',
    '运行 `ga init <dir> --adopt --id <id> --title "<游戏名>" --template <模板> --pack <素材包> --content design/subject.json`。仍使用示例内容的模板可省略 --content；没有合适模板时用 --engine <引擎>。',
    '纯代码 3D 选 --engine 3d，复用 game/three。原创道具可用 ga assets blender <dir> <recipe> --author <name>。可信的 Godot 或 Unity 项目先用 ga build <dir> 导出再验收。',
    '核对模板是否在玩家看到核心动作、压力和结果时公开相应事件。缺失的事件在首个可玩版本中补上。'],
  style: [
    '打开 design/art-plan.json（ga art plan <dir>），按真实对象和事件校正清单，先制作并接入首次操作。工具不可用或未经付费授权时用备选方案。对照目标画风检查实机画面，重做最弱的一项并复玩。',
    '用 `ga art studio --json` 查找离线角色、物品、特效等素材。如果题材适合内置场景，或已选定图片、视频或音频，按 generated-art.md 在游戏入口标记对应元素，执行 `ga art assemble <dir>`。检查入选截图及剩余问题，复玩并确认操作目标清晰可见。',
    '按 ga-audio 试听音色方案，确认代表性事件的声音，并按结构文件的紧张与休息节拍写好配乐方案。',
    '按选定路线把美术放进游戏，标题和界面单独渲染。按 ga-art-direction 编写首次操作，在素材账本绑定主视觉、场景和关键对象。运行 `ga shots <dir> --art`，核对桌面及目标触屏布局的开场和操作结果。',
    '在静帧和首次接触处指出第一个要读懂的术语、它作用的场景对象，以及让玩家看懂术语的反馈。',
    '用 `ga checkpoint <dir> style --still <主视觉路径>` 并排展示主视觉与游戏画面，同时提供私有试玩链接。「你定」为通过。用同一张图、--art-capture、Revision、--verdict 和 --note 原话记录。需要修改时，用 --shot 附上反馈截图。',
  ],
  slice: [
    '替换模板的规则、台词和画面。核对规则出处，填写 anim.cases。',
    `运行 \`npx --no-install ga verify <dir> --only ${QUICK_CHECK.join(',')}\`，修正失败和未运行的检查。`,
    '尽可能从同一初始状态重放常规和边界或误解两路，记录公开操作序列、可见状态和结果。运行 `ga verify <dir> --only copy`，按报告中的文本路径或词条键修正。',
    '在 qa/audio-route.json 记录真实操作路线，覆盖开始和开启声音、成功动作、付出代价的操作、胜负与重试。每个结果要在画面可见。运行 `ga verify <dir> --only audio` 验证有声及静音。设计为全程无声的游戏按 ga-audio 的无声路线验证。',
    '请玩家在原试玩链接中听代表性事件的声音，并确认关掉声音也能看懂行动结果。',
    '运行 `ga shots <dir>`，再在 design/art-play.json 加入胜负操作并运行 `ga shots <dir> --art`。请独立评审体验两种结局，用同一批截图指出互动对象并解释胜负在画面上如何呈现。在 design/slice-scores.json 的 artReview 中记录 capture、object（shot、what）、success 和 failure（shot、because）。保留评分、截图路径及截图索引中的 buildDigest 和 runtimeDigest。',
    '用 `ga session blind <dir> --host manual` 建立独立评审单。在首选设备记录开场、同一状态下的两条分支、胜负和真实重试。说明玩家自主选择了哪条路线及原因。记录开场、分支和两种结局的场景反馈。每条 UX 或美术复核提示需在 review.signals 保存原文 signal、活动位置 activity（objects 或 panels）和观察 reason。导入后运行 `ga verify <dir> --only experience`。',
    '按 ga-animation 为 design/art-play.json 添加一次代表性失误及所需的正确操作，沿用现有胜负路线。在 design/animation.md 补齐反馈场景。',
    '首个版本至少 13/16，不能有零分，「真实决策」须为 2/2，其他各项比方案最多低一分。',
  ],
  verify: ['请独立领域评审在 qa/source-review.json 记录当前可玩版本的出处支持与范围。证据缺失时如实交代。', '运行 `npx --no-install ga verify <dir>`。修正失败或应运行却未运行的检查。保留报告末尾的验证缺口。'],
  deliver: ['运行 `npx --no-install ga serve <dir> --json`，交付对方设备能打开的链接。若 access 为 this-device，说明其他设备暂时无法预览。说明玩法、代选项及美术来源，附上证据摘要并逐字附上报告末尾的验证缺口。',
    '发送后，用 `ga next <dir> --json` 中的 deliveryIdentity 写第 1 版回执，加上 link、route 和 verifiedAt，再运行 `ga next <dir> --delivered qa/sessions/<回执>.json`。',
    '只问一次方向是否合适，以及最想先改什么。如果有修改意见，用 `npx --no-install ga start <dir> "<回复原话>"` 开启新一轮。'],
};

export function formatNext(status, typed) {
  const { stages, current, request } = status;
  // Commands name the folder as seen from where they will run, even when the person typed its name from inside it.
  const relative = status.root ? (path.relative(process.cwd(), status.root) || '.') : typed;
  const dir = /^[\w./-]+$/.test(relative) ? relative : `'${relative.replaceAll("'", "'\\''")}'`;
  const chinese = status.lang === 'zh-CN';
  const polish = status.mode === 'polish';
  const native = status.creationMode === 'native';
  const title = (stage) => !chinese ? stage.title : polish && stage.id === 'ask' ? '确认本轮修改' : stage.id === 'create' ? '自主创作可玩版本' : chineseTitles[stage.id];
  const lines = [native ? 'Native · modes/native/SKILL.md' : 'Guided · modes/guided/SKILL.md', ...(polish ? [chinese ? `第 ${status.round} 轮打磨` : `Polish round ${status.round}`] : []), `${chinese ? '需求' : 'Request'}: ${request}`, ''];
  stages.forEach((s, i) => lines.push(`${s.status === 'done' ? '✓' : s.status === 'current' ? '→' : '·'} ${i + 1}. ${title(s)}`));
  if (status.delivery) return [...lines, '', `${chinese ? '已交付' : 'Delivered'} ${status.delivery.link ?? path.join(status.root, status.delivery.artifact)}`,
    ...handoverLines(status.handover, chinese, dir)].join('\n');
  if (status.historicalDelivery) lines.push('', `${chinese ? '历史交付' : 'Previous delivery'} ${status.historicalDelivery.link ?? path.join(status.root, status.historicalDelivery.artifact)}`);
  lines.push('');
  const index = stages.findIndex((s) => s.id === current.id);
  lines.push(`${chinese ? '步骤' : 'Step'} ${index + 1}/${stages.length}: ${title(current)}`);
  const open = stages.find((s) => s.id === current.id).problems;
  if (open.length) {
    lines.push('', chinese ? '待完成' : 'Not done yet:', ...open.map((p) =>
      `  ✗ ${p.startsWith('the person asked for changes to the ') ? p : p.replaceAll('<dir>', dir)}`));
  }
  let steps = current.steps;
  if (chinese && (!native || current.id === 'deliver')) {
    steps = chineseGuidance[current.id];
    if (current.waitingForKickoff) steps = ['沿用 design/kickoff.json 中已记录的问题，等候原回复或据此冻结需求。'];
    if (current.awaitingPlay) steps = ['运行 `ga checkpoint <dir> greybox` 检查冻结链接上的首次操作、动态反馈和胜负画面。另一台设备用宿主私有预览。保持预览运行，请玩家玩两分钟或到第一次结算，并描述看到或听到的反馈。',
      '用 --revision、--verdict 和 --note 记录玩家原话。实际玩过则加 --owner-play result|two-minutes，在另一台设备上玩还需 --owner-device。「你定」单独记录为委托。要求修改时，用 --shot 附上反馈截图。'];
    if (polish && current.id === 'ask') steps = [`沿用 design/polish-${status.round}.json 中已记录的问题。如果尚未询问，只为本轮修改发一条带推荐的问题。记录原回复并冻结需求。`];
    if (polish && ['concept', 'pick'].includes(current.id)) steps = [
      `本轮评审完成后，在 ${current.id === 'concept' ? 'design/concept-scores.json' : 'design/concept-pick.json'} 写入 "round": ${status.round}。`,
      ...steps,
    ];
    if (polish && current.id === 'slice' && !current.awaitingPlay) steps = [
      '按已冻结的修改要求打磨现有游戏。',
      ...chineseGuidance.slice.slice(1), `在 design/slice-scores.json 中设置 "round": ${status.round}。`,
    ];
  }
  const classroom = classroomSteps[chinese ? 'zh-CN' : 'en'];
  if (status.classroomMode && current.id === 'slice' && !current.awaitingPlay) {
    steps = [...steps, classroom.slice, classroomCommand(status.classroomMode)];
  }
  if (status.classroomMode && current.id === 'verify') steps = [...steps, classroom.verify];
  if (status.classroomMode && current.id === 'deliver') steps = classroom.deliver;
  if (status.agentSupport && !current.awaitingPlay) {
    const agentSteps = {
      concept: chinese
        ? '沿用已确认的物件、判断目标和限制。在每张方案卡的 agent 中写明 capability、task、publicInputs、legalActions、shortcut、两类 caseFamilies（id、case）与 terminalWitness。'
        : 'Reuse the kickoff object, judgement and constraints. In each card.agent link the player decision to capability, task, publicInputs, legalActions, shortcut, two caseFamilies (id and case), and terminalWitness.',
      pick: chinese ? '在已有方案选择消息中为每张卡附上对应的训练任务。' : 'Include each card’s trainable task in the same concept message.',
      template: chinese ? '导入后核对打印出的插槽绑定、示例用例和工具，确定哪些用于新题目的任务。'
        : 'After adoption, review the printed slot bindings, sample cases and tools. Identify which ones the new task will use.',
      slice: chinese
        ? '试玩审批前，按 ga-environment 在 qa/environment.json 记录已选能力和约定的终局样本。运行 `ga verify <dir> --only env --details`，从当前报告生成 env-card.md。'
        : 'Before greybox approval, record the chosen capability and terminal samples in qa/environment.json as described in ga-environment. Run `ga verify <dir> --only env --details` to generate env-card.md from current results.',
    };
    if (agentSteps[current.id]) steps = [agentSteps[current.id], ...steps];
  }
  lines.push('', chinese ? '接下来' : 'Do:', ...steps.map((step) => `  ${step.replaceAll('<dir>', dir)}`));
  if (status.knowledgeFit) {
    const { shape, normal, contrast, consequence, fit } = status.knowledgeFit;
    const label = contrast.kind === 'boundary' ? (chinese ? '边界例' : 'Boundary case') : (chinese ? '误解例' : 'Misconception');
    lines.push('', `${chinese ? '规则形状' : 'Knowledge shape'} · ${shape}`,
      `${chinese ? '常规例' : 'Normal case'} · ${normal.situation} → ${normal.outcome}`,
      `${label} · ${contrast.situation} → ${contrast.outcome}`,
      `${chinese ? '可见后果' : 'Visible consequence'} · ${consequence}`, `${chinese ? '与题目的关系' : 'Fit to the topic'} · ${fit}`);
  }
  if (status.inheritedEnvironment) {
    const { bindingSource, slots, sampleCases, tools, scenarios, splits } = status.inheritedEnvironment;
    const listed = (items) => items.join(', ') || (chinese ? '无' : 'none');
    lines.push('', chinese ? '导入的环境材料' : 'Adopted environment materials',
      `${chinese ? '插槽绑定' : 'Slot bindings'} (${bindingSource}) · ${listed(slots.map(({ id, shape, operator, unit, claim }) =>
        [id, shape, operator, unit, claim].filter(Boolean).join(' / ')))}`,
      `${chinese ? '示例用例' : 'Sample cases'} · ${listed(sampleCases)}`,
      `${chinese ? '工具' : 'Tools'} · ${listed(tools)}`,
      `${chinese ? '场景与数据划分' : 'Scenarios and splits'} · ${listed(scenarios)} · ${listed(splits)}`);
  }
  if (current.id !== 'deliver' && status.classroomTrial) {
    const { artifact, receiptFile, link } = status.classroomTrial;
    lines.push('', `${chinese ? '已试跑' : 'Trial passed'} ${link ?? path.join(status.root, artifact)}`);
    if (receiptFile) lines.push(`${chinese ? '导出回执' : 'Export receipt'} ${path.join(status.root, receiptFile)}`);
  }
  if (current.id === 'deliver' && status.classroom) {
    const { artifact, receiptFile, link, locales, tested, target, howTo, unverified } = status.classroom;
    lines.push('', link ?? path.join(status.root, artifact));
    if (receiptFile) lines.push(`${chinese ? '导出回执' : 'Export receipt'} ${path.join(status.root, receiptFile)}`);
    lines.push(`${chinese ? '语言' : 'Languages'} ${locales.join(', ')}`,
      `${chinese ? '实测设备' : 'Tested devices'} ${tested.map(({ device, locale }) => `${device} (${locale})`).join(', ')}`,
      `${chinese ? '课堂目标' : 'Classroom target'} ${target.devices.join(', ')} · ${target.network} · ${target.browserFloor}`,
      ...howTo.map((step, index) => `${index + 1}. ${step}`), unverified);
  }
  if (current.id !== 'deliver') lines.push('', `${chinese ? '完成后运行' : 'Then run:'} npx --no-install ga next ${dir}`);
  lines.push(...handoverLines(status.handover, chinese, dir));
  if (status.environment) lines.push(...environmentLines(status.environment, chinese));
  if (status.notVerified) lines.push('', status.notVerified);
  return lines.join('\n');
}

function environmentLines(environment, chinese) {
  if (!environment || environment.status === 'NOT_APPLICABLE') return [];
  const { status, capability, summary, terminalTasks, parity, splits, difficulties, benchmark, pythonReset, card, pending, mastery } = environment;
  const lines = ['', [chinese ? '智能体环境' : 'Agent environment', status, capability].filter(Boolean).join(' · ')];
  if (status !== 'PASS') lines.push(summary ?? (chinese ? '当前版本的环境检查待运行。' : 'The current build is awaiting its environment check.'));
  if (terminalTasks > 0) lines.push(chinese
    ? `已取得 ${terminalTasks} 个终局验证结果，划分 ${splits.join(', ')}，难度 ${difficulties.join(', ')}，场景 ${environment.scenarios.join(', ')}。`
    : `${terminalTasks} terminal results measured on ${splits.join(', ')} at tiers ${difficulties.join(', ')} in ${environment.scenarios.join(', ')}.`);
  if (parity) lines.push(`${chinese ? '浏览器与无界面运行一致' : 'Browser/headless parity'} · ${parity.scope} · ${parity.steps}`);
  if (benchmark?.status === 'family-holdout-evaluated') lines.push(chinese
    ? `已检查 ${benchmark.heldoutFamilies} 个独立留出任务族的参考策略及开场记忆基线。`
    : `Reference and opening-only replay measured on ${benchmark.heldoutFamilies} held-out task families.`);
  if (mastery) {
    const scores = mastery.policies.map(({ policy, successRate }) => `${policy} ${(successRate * 100).toFixed(1)}%`).join(' → ');
    const interval = mastery.interval.map((value) => (value * 100).toFixed(1)).join(', ');
    lines.push(chinese ? `策略实测 · ${scores} · ${mastery.pairs} 个配对留出样本 · 95% 区间 [${interval}] 个百分点`
      : `Policy comparison · ${scores} · ${mastery.pairs} paired held-out tasks · 95% interval [${interval}] pp`);
  }
  if (card) lines.push(`${chinese ? '环境卡' : 'Environment card'} · ${card}`);
  if (status === 'PASS' && pending) lines.push(pending);
  if (pythonReset) lines.push(`${chinese ? 'Python 重置示例' : 'Python reset example'} · ${pythonReset}`,
    chinese ? '训练曲线、样本效率和迁移效果待验证。' : 'Training curves, sample efficiency and transfer remain unverified.');
  return lines;
}

function handoverLines(handover, chinese, dir) {
  if (!handover) return [];
  const labels = chinese ? { opening: '开场', middle: '中段', ending: '结局', a: '路线 A', b: '路线 B' }
    : { opening: 'Opening', middle: 'Middle', ending: 'Ending', a: 'Route A', b: 'Route B' };
  const lines = [''];
  if (handover.state === 'preview') {
    lines.push(chinese ? '预览，待复核' : 'Preview · review pending',
      handover.link ?? handover.command?.replaceAll('<dir>', dir),
      ...(handover.preview ? [handover.preview.reachability] : []),
      ...handover.problems.map((problem) => `  ${problem.replaceAll('<dir>', dir)}`));
  } else lines.push(chinese ? '已复核版本' : 'Reviewed build');
  if (handover.knowledge) {
    const { sourceSupport, sources, sourceProblem, rules, learning } = handover.knowledge;
    const support = {
      reviewed: chinese ? '出处支持已独立复核。' : 'Source support reviewed independently.',
      pending: chinese ? '出处支持待独立复核。' : 'Independent source support is pending.',
      'not-applicable': chinese ? '本项目关闭了规则保真检查。' : 'This project opts out of rule fidelity checks.',
    };
    lines.push(chinese ? '规则与学习证据' : 'Rule and learning evidence', support[sourceSupport]);
    if (sourceProblem) lines.push(`  ${sourceProblem}`);
    const [first] = sources;
    if (first) {
      const citation = first.publisher && [first.publisher, first.revision, first.section].filter(Boolean).join(' · ');
      lines.push(`  ${[first.ruleId, citation || (chinese ? '出处细节留在项目记录' : 'Source details are in the project record'),
        first.boundaryNote || first.boundary].filter(Boolean).join(' · ')}`);
      if (sources.length > 1) lines.push(chinese ? `  另有 ${sources.length - 1} 条规则见项目记录。` : `  See the project record for ${sources.length - 1} more rules.`);
    }
    const ruleDetails = [rules.cases && (chinese ? `${rules.cases} 个规则用例重放通过` : `${rules.cases} rule cases replayed as expected`),
      rules.policyComparison && (chinese ? '已比较正确策略与误解策略' : 'informed and misconception policies compared')].filter(Boolean);
    lines.push([chinese ? '规则实测' : 'Rule checks', rules.status, ...ruleDetails].join(' · '));
    if (learning.status === 'measured') lines.push(chinese
      ? `真人学习证据限于同一人 ${learning.attempts} 次试玩、${learning.ablationPairs} 组消融对照和首次迁移作答。`
      : `Human learning evidence covers one player’s ${learning.attempts} attempts, ${learning.ablationPairs} matched ablations and first transfer answer.`);
    else lines.push(learning.status === 'pending' ? (chinese ? '真人学习效果待验证。' : 'Human learning remains unverified.')
      : (chinese ? '本项目未提出真人学习效果主张。' : 'This project makes no human learning claim.'));
  }
  lines.push(...environmentLines(handover.environment, chinese));
  if (handover.scene) {
    lines.push(chinese ? '场景复核' : 'Scene review');
    for (const [key, verdict] of Object.entries(handover.scene)) {
      lines.push(`  ${labels[key]} · ${verdict.status} · ${verdict.reason}`);
      for (const [branch, result] of Object.entries(verdict.branches ?? {})) {
        lines.push(`    ${labels[branch]} · ${result.status} · ${result.reason}`);
      }
    }
  }
  for (const answer of handover.answers ?? []) {
    lines.push(`  ${answer.signal} · ${answer.activity} · ${answer.reason}`);
  }
  return lines.filter(Boolean);
}
