import path from 'node:path';
import { readFileSync } from 'node:fs';

const json = (value) => JSON.stringify(value, null, 2) + '\n';

const THEMES = {
  default: {
    id: 'clockwork-bench',
    pack: 'ink-and-paper',
    world: 'Brass-and-paper automaton workshop bench',
    en: {
      title: 'Clockwork Bench',
      subtitle: 'Wire real code to a living workshop bench and watch every value play out on stage.',
      goal: 'Run your code to wake the bench automaton, unlock new tools beat by beat, and survive extreme values.',
      run: 'Run code',
      expand: 'Expand tray',
      ready: 'Bench ready — edit a value and press Run.',
      extreme: 'Extreme value detected — springs popped off the dial!',
      passed: 'Beat verified by live telemetry.',
    },
    'zh-CN': {
      title: '发条工坊',
      subtitle: '编写真实代码驱动工坊舞台，让每个数值都在眼前活起来。',
      goal: '运行代码唤醒工坊机偶，按关卡逐步解锁工具，并应对极端数值反应。',
      run: '运行代码',
      expand: '展开代码区',
      ready: '工坊已就绪——修改数值后点击运行。',
      extreme: '检测到极端数值——发条指针弹飞了！',
      passed: '实时遥测验证通过。',
    },
  },
  'signal-lab': {
    id: 'signal-bench',
    pack: 'flat-vector',
    world: 'Modular oscilloscope and relay bench',
    en: {
      title: 'Signal Bench',
      subtitle: 'Patch real expressions into a live relay stage and observe every compiler signal.',
      goal: 'Drive the relay lamps with real code, unlock instruments progressively, and test out-of-bounds surges.',
      run: 'Run code',
      expand: 'Expand tray',
      ready: 'Relays idle — tune a value and press Run.',
      extreme: 'Out-of-bounds surge — fuses sparked safely!',
      passed: 'Telemetry verified on the live bench.',
    },
    'zh-CN': {
      title: '信号实验台',
      subtitle: '用真实表达式接入继电器舞台，观察每一次编译信号反馈。',
      goal: '编写代码点亮继电器，逐步解锁仪表，并测试越界峰值反应。',
      run: '运行代码',
      expand: '展开代码区',
      ready: '实验台待机——调整参数并运行。',
      extreme: '越界峰值触发——保险丝冒出火花！',
      passed: '实时遥测已通过。',
    },
  },
};

function workshopHtml(title, packId) {
  return `<!doctype html>
<html lang="en" data-pack="${packId}">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>${title}</title>
  <style>
    :root { --stage-min: 54%; --tray-w: 46%; }
    * { box-sizing: border-box; }
    body { margin: 0; font: 16px/1.5 system-ui, sans-serif; background: #f6efe2; color: #1f2428; }
    main { display: grid; grid-template-columns: minmax(var(--stage-min), 1fr) minmax(320px, var(--tray-w)); min-height: 100vh; }
    main.tray-expanded { --tray-w: 58%; }
    #stage { position: relative; padding: 20px; background: #efe4cf; border-right: 2px solid #2b2926; display: flex; flex-direction: column; gap: 12px; }
    #world { flex: 1; min-height: 360px; border: 2px solid #2b2926; border-radius: 10px; background: #fff9ee; display: grid; place-items: center; }
    #tray { padding: 20px; display: flex; flex-direction: column; gap: 12px; background: #fbf7ef; }
    textarea { flex: 1; min-height: 220px; font: 14px/1.5 ui-monospace, monospace; padding: 12px; border: 2px solid #2b2926; border-radius: 8px; }
    .controls { display: flex; gap: 8px; flex-wrap: wrap; }
    button { padding: 10px 16px; border: 2px solid #2b2926; border-radius: 8px; background: #d66838; color: #fff; font: inherit; cursor: pointer; }
    button.secondary { background: #fff9ee; color: #1f2428; }
    @media (max-width: 820px) { main { grid-template-columns: 1fr; } }
  </style>
</head>
<body>
  <main id="bench">
    <section id="stage" aria-label="Animated workshop stage">
      <h1 data-ga-copy="title"></h1>
      <p data-ga-copy="subtitle"></p>
      <div id="world" data-ga-world-object="workshop-stage" role="status"></div>
    </section>
    <section id="tray" aria-label="Expandable code tray">
      <textarea id="code" aria-label="Workshop code">speed = 42</textarea>
      <div class="controls">
        <button id="run" type="button" data-ga-action="run-code"></button>
        <button id="expand" type="button" class="secondary" data-ga-action="toggle-tray"></button>
      </div>
    </section>
  </main>
  <script type="module">
    const lang = new URLSearchParams(location.search).get('lang') === 'zh-CN' ? 'zh-CN' : 'en';
    const copy = await fetch('i18n/' + lang + '.json').then((r) => r.json());
    document.documentElement.lang = lang;
    document.querySelector('[data-ga-copy="title"]').textContent = copy.title;
    document.querySelector('[data-ga-copy="subtitle"]').textContent = copy.subtitle;
    const world = document.getElementById('world');
    const bench = document.getElementById('bench');
    const code = document.getElementById('code');
    const runBtn = document.getElementById('run');
    const expandBtn = document.getElementById('expand');
    runBtn.textContent = copy.run;
    expandBtn.textContent = copy.expand;
    let state = { beat: 0, runs: 0, value: 42, reaction: 'ready', trayExpanded: false };
    world.textContent = copy.ready;
    function applyValue() {
      const m = /-?\\d+/.exec(code.value);
      const val = m ? Number(m[0]) : 0;
      state = { ...state, runs: state.runs + 1, value: val, reaction: val > 100 || val < 0 ? 'extreme' : 'passed' };
      world.textContent = state.reaction === 'extreme' ? copy.extreme : copy.passed;
      return state;
    }
    runBtn.onclick = () => applyValue();
    expandBtn.onclick = () => {
      state.trayExpanded = !state.trayExpanded;
      bench.classList.toggle('tray-expanded', state.trayExpanded);
    };
    window.__GA__ = {
      version: 1,
      state: () => ({ ...state }),
      status: () => 'playing',
      legalActions: () => [{ id: 'run-code' }, { id: 'toggle-tray' }],
      step: ({ action }) => action === 'toggle-tray' ? (expandBtn.click(), state) : applyValue(),
    };
    window.__GA_READY__ = true;
  </script>
</body>
</html>
`;
}

export function codeWorkshopFiles(family, name, root, options = {}, styleFiles, dependencies) {
  const preset = THEMES[name] ?? THEMES.default;
  const packId = options.pack ?? options.style ?? preset.pack;
  const packFile = path.join(dependencies.repo, 'modes/guided/style-packs', packId, 'pack.json');
  const pack = JSON.parse(readFileSync(packFile, 'utf8'));
  const en = { ...preset.en, ...(options.title ? { title: options.title } : {}) };
  const zh = { ...preset['zh-CN'], ...(options.titleZh || options.title ? { title: options.titleZh || options.title } : {}) };
  const manifest = {
    id: options.id ?? preset.id,
    title: en.title,
    subtitle: en.subtitle,
    version: '0.1.0',
    engine: 'plain',
    mode: 'deep-skill',
    template: family,
    genre: { en: 'Code workshop', 'zh-CN': '代码工坊' },
    domain: preset.world,
    knowledgeGoal: en.goal,
    minutes: 12,
    entry: 'game/index.html',
    viewport: { width: 1280, height: 800 },
    platforms: ['desktop'],
    claims: { knowledge: true, agents: false },
    pedagogy: {
      progressiveUnlock: true,
      witnessCommand: 'node --test',
      maxNewConceptsPerBeat: 2,
    },
    notext: { textDriven: true, endings: 'single' },
    look: {
      dimension: '2d',
      style: pack.style,
      stylisation: pack.description.en,
      palette: Object.values(pack.tokens.palette),
      camera: 'Split illustrated workshop stage (>=54% viewport) with expandable code tray (46%-58%)',
      conceit: preset.world,
    },
    art: { line: 'code' },
    i18n: { default: 'en', locales: ['en', 'zh-CN'], dir: 'game/i18n' },
  };
  const knowledge = {
    version: 1,
    rules: [
      {
        id: 'K1',
        kind: 'skill',
        statement: 'Real compiler and runtime telemetry drives visible animations on the workshop stage.',
        misconception: 'Treating code output as plain console text disconnected from the world.',
        source: 'Code workshop deep-skill template contract.',
        accuracy: 'exact',
        dependsOn: [],
      },
      {
        id: 'K2',
        kind: 'skill',
        statement: 'Out-of-bounds and extreme input values trigger safe, legible physical comedy reactions on stage.',
        misconception: 'Silently clamping or crashing on surprising beginner inputs.',
        source: 'Code workshop deep-skill template contract.',
        accuracy: 'exact',
        dependsOn: ['K1'],
      },
    ],
  };
  const levels = {
    version: 1,
    sessionMinutes: 12,
    beats: [
      {
        id: 'wake-bench',
        kind: 'teach',
        intendedDifficulty: 1,
        newConcepts: ['Variables drive live stage state'],
        rules: ['K1'],
        goal: 'Change one value and watch the workshop stage respond immediately.',
      },
      {
        id: 'extreme-values',
        kind: 'practise',
        intendedDifficulty: 2,
        newConcepts: ['Boundary handling and extreme-value feedback'],
        rules: ['K1', 'K2'],
        goal: 'Try extreme or negative inputs to observe safe comedy reactions before tuning back into range.',
      },
      {
        id: 'unlock-rig',
        kind: 'climax',
        intendedDifficulty: 3,
        newConcepts: ['Composing unlocked workshop toys'],
        rules: ['K1', 'K2'],
        goal: 'Combine the unlocked workshop tools and pass the real compiler/test witness.',
      },
    ],
  };
  const requirements = {
    version: 1,
    frozen: true,
    requirements: [
      {
        id: 'R1',
        source: 'template',
        text: 'Running code updates the animated workshop stage with live telemetry.',
        check: { kind: 'state', seed: 1, script: ['run-code'], expect: 's.runs === 1' },
      },
      {
        id: 'R2',
        source: 'template',
        text: 'The illustrated stage keeps at least 54% of the desktop viewport while the code tray expands cleanly between 46% and 58%.',
        check: { kind: 'visual' },
      },
      {
        id: 'R3',
        source: 'template',
        text: 'Extreme or out-of-bounds inputs trigger a readable comedy reaction in the world.',
        check: { kind: 'play' },
      },
    ],
  };
  return {
    'ga.json': json(manifest),
    'requirements.json': json(requirements),
    'design/knowledge.json': json(knowledge),
    'design/levels.json': json(levels),
    'game/index.html': workshopHtml(en.title, pack.id),
    'game/assets/manifest.json': json({ version: 1, assets: [] }),
    'game/i18n/en.json': json(en),
    'game/i18n/zh-CN.json': json(zh),
  };
}
