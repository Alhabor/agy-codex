import { cliCommandPrefix } from '../runtime/targets/package-bin.mjs';

export const RULE_PROFILES = Object.freeze(['auto', 'eco', 'balanced', 'thorough', 'astra']);
export const DEFAULT_PROFILE = 'auto';

export const CODEX_DISPATCH_RULE =
  '**Never invoke raw `codex exec` directly** or through shell scripts, helper wrappers, ' +
  'heredocs, or subprocess calls, even if earlier messages did so. This bypasses Cospan’s ' +
  'sandbox settings, startup gate, job tracking, and default `agy-codex stats` reporting. ' +
  'Route every headless Codex invocation through `cospan` ' +
  '(`send`, `continue`, `fork`, `ask`, or `flow`).';

export function renderQuotaPolicy(cmd, profile) {
  // Keep the installed command's shell quoting, including escaped PowerShell apostrophes.
  const script = /cospan\.mjs(?=["']$)/u;
  const cli = script.test(cmd) ? cmd.replace(script, 'agy-codex.mjs') : 'agy-codex';
  const lines = [
    `**Codex quota.** Run \`${cli} quota --json\` (read-only, zero model tokens) when asked ` +
      'about remaining usage, reset times or reset credits (重置卡), and before non-trivial ' +
      'batches, multi-job runs, or `flagship`/`astra` bursts at `max` or `ultra`. Check ' +
      '`source`, `advisory`, `pacing`, and `autopilot`. Offline snapshots may be stale and ' +
      'cannot show reset credits. AGY usage is cached locally for up to 10 minutes.',
    '',
    '- In `auto`, follow `autopilot.balance` for the AGY share of eligible work. Compare ' +
      'weekly local Codex (ChatGPT subscription) and AGY Gemini headroom, giving tight 5h ' +
      'limits priority. Never invoke or switch to AGY’s internal Claude (`3p`) quota without ' +
      'explicit user declaration; pass `--agy-group 3p` only when the user explicitly opts ' +
      'into using AGY Claude. In `single_side`, use Codex pacing alone.',
    '- Respect `codex_only` and `agy_only`. For `conserve_both`, pause fan-out and ask ' +
      'whether to wait for a reset or narrow the task. Codex effort follows `recommended`.',
    '- `surplus` / `abundant` (low burn pace, near reset, or a credit expiring within 48h): ' +
      'profile defaults or higher effort for hard tasks are fine while quota is available. ' +
      'Flag expiring credits.',
    ...(profile === 'auto'
      ? [
          '- In `single_side`, `balanced` means AGY leads routine implementation (~60% target: ' +
            'standard multi-file features, UI, scripts, tests, docs, normal refactors); reserve ' +
            'Codex `flagship` for Design-First architecture, high-stakes readonly audits, ' +
            '2-failure stuck loops, and high-ceiling creative/algorithm work.',
          '- In `single_side`, `conserve` means AGY absorbs ~80% of routine ' +
            'coding; limit Codex to high-stakes readonly audits, stuck loops, and explicit user ' +
            'requests. Avoid `max`/`ultra` unless confirmed.',
        ]
      : []),
    '- `tight` calls for `workhorse` (`sol`) with `low` or `medium` effort. Reserve Codex for ' +
      'high-stakes audits and stuck loops.',
    '- `exhausted` always takes priority. Pause Codex dispatch and report the reset time ' +
      'and whether reset credits are available. **Never automatically consume or redeem a ' +
      'reset credit.**',
    ...(profile === 'auto'
      ? [
          `- **Hands-off model & pacing notices.** Same-family minor updates auto-resolve via ` +
            '`models_cache.json` silently. Only when `autopilot.ask_user` (or a passive ' +
            '`[agy-codex]` stderr notice) surfaces a structural change (new model family or ' +
            'workhorse generation, retiring configured model, severe over-pace/exhaustion, or ' +
            'expiring reset credit), ask the user concisely once, apply on approval, and run ' +
            `\`${cli} quota --ack <id>\` so the user is never asked twice.`,
        ]
      : []),
  ];
  return lines.join('\n');
}

export function renderCodexDelegationTracks(cmd, waitFlag = '') {
  return [
    '**Engineering Track (default).** For routine tasks, AGY sets file scope, acceptance ' +
      'commands and visual polish. For complex work, compare designs before choosing the ' +
      'architecture.',
    '**Creative / High-Ceiling Exploration Track.** For 3D modeling, visual reconstruction, ' +
      'simulations or prototypes, start with `send --restricted --creative` ' +
      '(alias `--goal-only`, incompatible with `--raw`). After the user approves a design ' +
      'from a read-only review, branch to implement or render it with ' +
      `\`${cmd} fork --id <job-id> --writable --restricted --creative${waitFlag} ` +
      '--prompt "<user prompt>"`. ' +
      'Pass the user’s prompt verbatim (use `--prompt-file` for multiline input), ' +
      'including their intent, end goal and acceptance criteria. Add only original references ' +
      'and objective environment facts. Never prescribe architecture, file structure or steps. ' +
      'Let Astra render, compare against the originals with `view_image` and iterate ' +
      'until the result meets the criteria.',
    '**Both tracks.** AGY MUST attach each original file via `--image <path>` for reference ' +
      'images, photos, screenshots or mockups on `send`, `continue`, `fork` or `ask`. Never ' +
      'replace an image with text. Reattach the originals needed for each new turn.',
    '**Show the evidence.** AGY MUST open and inspect the actual renders, screenshots, ' +
      'charts, UI previews and design comparisons (e.g. with `read_file`). Show the user ' +
      'key renders and Astra’s core trade-offs directly. A text-only summary loses evidence.',
  ].join('\n\n');
}

function architecturePolicy(profile) {
  const isAuto = profile === 'auto';
  const model = profile === 'eco' ? 'Sol' : isAuto ? 'Astra (`flagship`)' : 'Astra';
  const modelArg = profile === 'eco' ? 'sol' : isAuto ? 'flagship' : 'astra';
  const auditCommand = `send --readonly --restricted --to codex --model ${modelArg}`;
  const fallback = profile ? '' : 'Use Sol instead under the `eco` profile. ';
  const review =
    '**Design first.** For complex architecture, concurrency, algorithms, 3D or physics ' +
    `simulations and deep refactors, first ask ${model} to inspect the codebase and propose ` +
    `designs with trade-offs (\`${auditCommand}\`). `;
  const depth = ['eco', 'balanced'].includes(profile)
    ? ''
    : 'AGY must leave the architecture open. Ask the reviewer to identify constraints, challenge ' +
      'assumptions and explain how to test each design before choosing one. ';
  const followUp = isAuto
    ? 'Once aligned with the user, route routine modules by `autopilot.balance` ' +
      'or continue complex/stateful work in that exact warm ' +
      'session with `continue --id <job-id> --writable --restricted` or `fork` competing designs. '
    : 'Once aligned with the user, implement in that exact warm session with ' +
      '`continue --id <job-id> --writable --restricted` or `fork` competing designs. ';
  return (
    review +
    fallback +
    depth +
    followUp +
    'Read-only access persists until explicitly changed with `--writable`.'
  );
}

export function renderCodexPolicy(cmd, profile) {
  return [
    architecturePolicy(profile),
    CODEX_DISPATCH_RULE,
    renderQuotaPolicy(cmd, profile),
    '**Headless time limits.** Budget 30–60m for routine `cospan send` jobs (default 60m, ' +
      'hard ceiling 120m). Cap automatic effort at `high` for audits/verification and `max` ' +
      'for complex builds. **Never auto-dispatch `--effort ultra`** (it spawns extra ' +
      'subagents without raising single-model reasoning quality; use `ultra` only when the ' +
      'user explicitly asks for it). **NEVER pass `--effort persistent` for routine jobs.** ' +
      'Only when the user explicitly ' +
      'requests long-running persistent exploration on a supported Codex model may AGY use ' +
      '`--effort persistent --timeout 4h` (default 4h, maximum 12h). Opt in explicitly on ' +
      'each `send`, `continue` or `fork`. Creative mode alone does not extend the timeout.',
    '**Sandbox grants.** Keep `--restricted`. For authorized writes outside the workspace, ' +
      'repeat `--add-dir <dir>` on a writable `send`. Start a new `send` to add directories ' +
      'later. For approved network access, use `--allow-network` on a writable `send`, ' +
      '`continue` or `fork`. Neither grant works with `--readonly`. Codex `ask` is always ' +
      'read-only and accepts `--image` but rejects both `--add-dir` and `--allow-network`.',
    '**Parallel alternatives.** For Best-of-N, use `cospan fork` for each design from ' +
      'one finished Codex review. Pass `--id <job-id> --writable --restricted --worktree` ' +
      'and a prompt per branch. Use `--wait` on Windows. Each child reuses warm context in ' +
      'a new thread. Cache reuse varies. Use its own job ID for follow-ups. On writable ' +
      '`send`, `continue` or `fork` in a Git repository, `--worktree` isolates edits in ' +
      'a Codex-managed Git worktree. Review each diff and run tests there.',
    '**Guardian.** If `approval_policy="never"` would block Blender, GPU tools or ' +
      'Playwright, use `--approve-for-me` only on an initial writable Codex `send`. ' +
      'Guardian automatically reviews requests within `workspace-write` and may deny them. ' +
      'It forces restricted mode and conflicts with `--unrestricted`. A `restart` replays ' +
      'the original options. A `continue` or `fork` cannot request Guardian.',
    '**Choose the host.** Stay in Antigravity + Cospan for cross-ecosystem or personal ' +
      'tools, parallel fan-out, adversarial cross-review and quota or stats tracking. ' +
      'Proactively recommend the native Codex App or `codex` TUI for a single visual, 3D ' +
      'or game project needing real-time mid-turn steering, native `computer_use` or GPU ' +
      'GUI interaction, or multi-hour `persistent` runs. Offer to gather context and assets ' +
      'in a Codex session and hand it over via `codex resume <id>`.',
    '**Interactive handoff.** Once a session ID appears, the user can click “Copy codex ' +
      'resume” in the sidebar even while the job runs. To avoid concurrent writes, wait ' +
      'for the job to finish or pause, or run `cospan cancel <job-id>` and wait for it to ' +
      'stop before running `codex resume <id>` in a terminal. Find the same `resume_command` ' +
      'in `cospan status <job-id> --json` or `observe`.',
    '**Long `ultra` reports.** For an audit or blueprint, ask for an executive summary and ' +
      'a P0/P1 table first. With `--readonly --restricted`, Codex cannot write workspace ' +
      'files. Have it return the full report after the summary. Cospan saves the reply in ' +
      '`~/.cospan/trajectories/.../jobs/<id>.result.md` (see `result_file` in `status <id>`). ' +
      'Capture long wait output outside the host context, or request concise structured ' +
      'findings if capture is unavailable. For a writable blueprint, tell Codex to save the ' +
      'full report in a specified scratch file and print only the summary. Limit stdout ' +
      'relayed to the host to <= 2 KB total, including ' +
      'the executive summary, P0/P1 table and full report path. Pass that path to downstream ' +
      'workers so they read the report directly from disk.',
  ].join('\n\n');
}

const audit = 'send --readonly --restricted';
const ROUTING_TASKS = [
  ['Quick sanity check / trade-off Q&A', 'ask'],
  ['Plan or Diff adversarial review', audit],
  ['Standard logic, scripts, or test build', 'send'],
  ['Complex concurrency, algorithms, or deep refactors', 'continue'],
];

function routing(tiers) {
  return ROUTING_TASKS.map(([task, command], index) => ({ task, command, ...tiers[index] }));
}

const quick = { model: 'sol', effort: 'low' };

export const PROFILE_DETAILS = {
  auto: {
    label: 'Autopilot',
    defaultEffort: 'medium',
    summary:
      'Balance Antigravity and Codex automatically from live quota pacing and ' +
      'auto-discovered models.',
    bestFor:
      'Hands-off day-to-day work that preserves flagship quality without draining Codex early.',
    routing: [
      {
        task: 'Quick sanity check / trade-off Q&A',
        command: 'ask',
        model: 'flagship',
        effort: 'low',
        alternative: (t) => `\`workhorse\`/\`${t('low', 'workhorse')}\` in \`conserve\`/\`tight\``,
      },
      {
        task: 'Scoped build (>=3 files or >=100 lines, when `offload_routine` is true)',
        command: 'send',
        model: 'flagship',
        effort: 'medium',
        alternative: (t) =>
          'Follow `autopilot.balance`; 1 pass + 1 targeted verify; ' +
          `\`workhorse\`/\`${t('low', 'workhorse')}\` in \`conserve\`/\`tight\``,
      },
      {
        task: 'High-stakes plan/diff adversarial audit',
        command: audit,
        model: 'flagship',
        effort: 'high',
        alternative: (t) =>
          `P0/P1 only, max 1 pre-merge audit; \`workhorse\`/\`${t('medium', 'workhorse')}\` ` +
          'in `tight`',
      },
      {
        task: 'Complex architecture, concurrency, algorithms, creative ceiling',
        command: 'continue',
        model: 'flagship',
        effort: 'high',
        alternative: (t) =>
          `up to \`${t('max', 'flagship')}\` only for hard tasks in \`surplus\`/\`balanced\``,
      },
      {
        task: 'Repo-wide empirical verification / chaos audits',
        command: audit,
        model: 'flagship',
        effort: 'high',
        alternative: (t) =>
          `keep at \`${t('high', 'flagship')}\`; use \`${t('ultra', 'flagship')}\` ` +
          'only on explicit user request',
      },
    ],
  },
  eco: {
    label: 'Eco',
    defaultEffort: 'medium',
    summary: 'Favor lower-effort Sol runs and escalate only when the task warrants it.',
    bestFor: 'Routine engineering and quota-sensitive work.',
    routing: routing([
      quick,
      {
        model: 'sol',
        effort: 'medium',
        alternative: '`sol`/`high` for critical security or data integrity',
      },
      { model: 'sol', effort: 'low', alternative: 'or `sol`/`medium`' },
      { model: 'sol', effort: 'high' },
    ]),
  },
  balanced: {
    label: 'Balanced',
    defaultEffort: 'medium',
    summary: 'Use medium effort for standard builds and high effort for deep work.',
    bestFor: 'Day-to-day engineering with occasional architecture and concurrency reviews.',
    routing: routing([
      quick,
      {
        model: 'sol',
        effort: 'high',
        alternative: '`astra`/`high` for critical architecture/concurrency',
      },
      { model: 'sol', effort: 'medium' },
      { model: 'sol', effort: 'high', alternative: 'or `astra`/`high`' },
    ]),
  },
  thorough: {
    label: 'Thorough',
    defaultEffort: 'high',
    summary: 'Use Astra for adversarial review and the most complex implementation.',
    bestFor: 'High-stakes projects with complex refactors or frequent review gates.',
    routing: [
      ['Quick factual check', 'ask', 'sol', 'low'],
      ['Routine autonomous development or unknown cause', 'send', 'astra', 'medium'],
      ['Mechanical checks, packaging or existing tests', 'send', 'sol', 'low'],
      ['Known fix or approved implementation plan', 'send', 'sol', 'medium'],
      ['Small low-risk change requiring judgment', 'send', 'astra', 'low'],
      ['High-stakes design or diff review', audit, 'astra', 'high'],
      ['Concurrency, data integrity or deep refactors', 'continue', 'astra', 'high'],
      ['Conflicting evidence after high, if supported', 'continue', 'astra', 'xhigh'],
      [
        'Critical blocker with a new hypothesis after xhigh, if supported',
        'continue',
        'astra',
        'max',
      ],
    ].map(([task, command, model, effort]) => ({ task, command, model, effort })),
  },
  astra: {
    label: 'Astra-first',
    defaultEffort: 'high',
    summary: 'Route every task to Astra and scale effort with complexity.',
    bestFor: 'Projects with ample quota for complex builds and empirical audits.',
    routing: [
      ['Quick sanity check / trade-off Q&A', 'ask', 'low'],
      ['Scoped logic, scripts, tests or interaction fixes', 'send', 'medium'],
      ['Multi-file implementation (default)', 'send', 'high'],
      ['Adversarial plan/diff review or empirical verification', audit, 'high'],
      ['High-stakes architecture, security or persistence review', audit, 'high'],
      ['Concurrency, state machines, algorithms or deep refactors', 'continue', 'max'],
      [
        'Repo-wide health, chaos/fuzz or parallel architecture blueprints (explicit request only)',
        audit,
        'ultra',
      ],
    ].map(([task, command, effort]) => ({ task, command, model: 'astra', effort })),
  },
};

export function validateProfileName(raw) {
  const profile = typeof raw === 'string' ? raw.trim().toLowerCase() : '';
  if (!RULE_PROFILES.includes(profile)) {
    throw new Error(`Invalid profile "${raw}". Choose ${RULE_PROFILES.join(', ')}.`);
  }
  return profile;
}

function renderRoutingTable(rows) {
  const headings = ['Task', 'Mode', 'Model and effort'];
  const modes = {
    send: '`send` (writable)',
    continue: 'After read-only review, `continue` or `fork`',
  };
  const cells = rows.map(({ task, command, model, effort, alternative }) => [
    task,
    modes[command] ?? `\`${command}\``,
    '`--model ' + model + ' --effort ' + effort + '`' + (alternative ? ` (${alternative})` : ''),
  ]);
  const widths = headings.map((heading, index) =>
    Math.max(heading.length, ...cells.map((row) => row[index].length))
  );
  return [headings, widths.map((width) => '-'.repeat(width)), ...cells]
    .map((row) => '| ' + row.map((cell, index) => cell.padEnd(widths[index])).join(' | ') + ' |')
    .join('\n');
}

const PERMISSION_GUIDANCE = {
  restricted: [
    'Keep the default `restricted` permissions (`read-only` for audits and reviews,',
    '`workspace-write` for builds). Always use `send --readonly --restricted` for audits.',
    'Pass `--restricted` on high-stakes builds and continuations to enforce the sandbox.',
    'Never pass `--unrestricted` unless explicitly approved.',
    'Under `restricted` mode, Codex typically has no outbound network access (unless enabled',
    'in Codex config)—run package installs or network fetches in AGY before dispatching',
    'offline coding or audit tasks.',
  ].join(' '),
  unrestricted: [
    'The install uses `unrestricted` permissions by default. Always use',
    '`send --readonly --restricted` for audits and reviews to enforce the sandbox.',
  ].join(' '),
};

function renderWaitPolicy(platform, cmd) {
  const asyncOptions = 'with `WaitMsBeforeAsync: 500` and `NotificationTimeoutSeconds: 300`.';
  if (platform === 'win32') {
    return [
      `- Use \`${cmd} send --to codex --wait ...\`, ` +
        `\`${cmd} continue --id <job-id> --wait ...\` or ` +
        `\`${cmd} fork --id <job-id> --wait ...\` ` +
        `in a single \`run_command\` per job ${asyncOptions}`,
      '- Never split dispatch and wait on Windows. Closing the first Job Object kills its ' +
        'detached workers.',
    ];
  }
  return [
    `- Dispatch via \`${cmd} send --to codex ...\`, \`${cmd} continue --id <job-id> ...\` ` +
      `or \`${cmd} fork --id <job-id> ...\`. ` +
      `Collect with \`${cmd} wait <job-id> --timeout 30m\` or batch ` +
      `\`${cmd} wait <id1> <id2> --timeout 30m\` using \`run_command\` ${asyncOptions}`,
    `- Exit code \`2\` means the job is still running. Run \`${cmd} wait\` again.`,
  ];
}

function renderProactiveTriggers(profile, tier) {
  if (profile === 'auto') {
    return [
      '1. **High-Stakes Read-Only Gate.** Audit plans or diffs involving persistence or ' +
        'migrations, concurrency, locks, state machines, auth, security, permissions, payments, ' +
        'external APIs, or core shared modules. Use `send --readonly --restricted` with ' +
        `\`flagship\`/\`${tier('high', 'flagship')}\` ` +
        `(or \`workhorse\`/\`${tier('medium', 'workhorse')}\` in \`tight\`). ` +
        'Skip Codex read-only audits for routine features, UI, scripts, tests, docs, or ' +
        'refactors; focus on P0/P1 only, cap at 1 pre-merge audit, and stop once P0/P1 = 0 ' +
        '(never auto-launch Round 3+ convergence waves for P2/P3 nits).',
      '2. **Adaptive Implementation Split (Local-First + Pacing-Driven).** Use ' +
        '`autopilot.balance` for routing and `autopilot.recommended` for model/effort. ' +
        'Keep small local work (<=2 files or < ~80 lines, single-file fixes, or edits whose ' +
        'context is already loaded in AGY) directly in AGY even in `codex_lean`. Offload ' +
        'substantial, self-contained non-visual modules (>=3 files or >=100 lines, or parallel ' +
        'worktrees) at ' +
        `\`flagship\`/\`${tier('medium', 'flagship')}\` (stepping down to \`workhorse\` in ` +
        '`conserve`/`tight`) only when `autopilot.offload_routine` is true. Never split simple ' +
        'work or invent busywork just to hit a balance ratio. Honor pauses first.',
      '3. **Stuck-Loop Circuit Breaker.** After two failed attempts at the same bug, test, or ' +
        'runtime error, stop retrying. Use `send --readonly --restricted` with the exact repro ' +
        'command and both failed hypotheses.',
      '4. **Conflict-Free Parallel Fan-Out.** When two or more tasks have disjoint file ' +
        'ownership and `autopilot.fanout` allows it, dispatch independently ' +
        'using the platform’s wait recipe below. Trim fan-out first in `conserve`.',
      '5. **Large-Repo Empirical Verification & Simulation Audits.** Dispatch full-repo ' +
        'link/reference audits, large query-plan verification, chaos/fuzz testing and other ' +
        'I/O- or compute-heavy checks in the background with `send --readonly --restricted`. ' +
        'Use in-memory scripts to keep raw data out of Gemini’s context. Use ' +
        `\`flagship\`/\`${tier('high', 'flagship')}\` for verification; never auto-use ` +
        `\`${tier('ultra', 'flagship')}\` unless explicitly requested by the user.`,
    ];
  }
  return [
    '1. **High-Stakes Read-Only Gate.** Audit plans or diffs involving persistence or ' +
      'migrations, concurrency, locks, state machines, auth, security, permissions, payments, ' +
      'external APIs, or core shared modules. Use `send --readonly --restricted` with the ' +
      'profile’s audit tier.',
    '2. **Verifiable implementation.** Delegate scoped backend, CLI, parser, frontend ' +
      'interaction, algorithm, refactor or test work with a clear verification command. ' +
      'When quota is `abundant`, proactively offload non-visual work estimated at ' +
      '**>1 file or 40+ lines** with a clear test or command. Use the profile’s build tier' +
      (profile === 'astra'
        ? ` (\`astra\`/\`${tier('medium')}\` for scoped work, ` +
          `\`astra\`/\`${tier('high')}\` by default).`
        : '.'),
    '3. **Stuck-Loop Circuit Breaker.** After two failed attempts at the same bug, test, or ' +
      'runtime error, stop retrying. Use `send --readonly --restricted` with the exact repro ' +
      'command and both failed hypotheses.',
    '4. **Conflict-Free Parallel Fan-Out.** When two or more tasks have disjoint file ' +
      'ownership, dispatch independently using the platform’s wait recipe below.',
    '5. **Large-Repo Empirical Verification & Simulation Audits.** Dispatch full-repo ' +
      'link/reference audits, large query-plan verification, chaos/fuzz testing and other ' +
      'I/O- or compute-heavy checks in the background with `send --readonly --restricted`. ' +
      'Use in-memory scripts to keep raw data out of Gemini’s context. ' +
      (profile === 'eco'
        ? 'Stay on the profile’s Sol audit tier.'
        : `Use \`astra\`/\`${tier('high')}\` for verification or ` +
          `\`astra\`/\`${tier('ultra')}\` for large audits only on explicit request, ` +
          'subject to availability and quota. Otherwise use the profile’s audit tier.'),
  ];
}

const ANTI_BUSYWORK_LINES = [
  '**Anti-busywork & token efficiency (AGY + Codex).**',
  '',
  '- **No AGY double-reading & lean briefs:** Pass concise briefs (< ~2 KB target: goal, ' +
    'invariants, target file paths, exact test command with interpreter path)—do not pre-read ' +
    'full source files into AGY just to paraphrase them into Codex’s prompt.',
  '- **No double-testing or throwaway checks:** When a single Codex worker already ran the ' +
    'exact acceptance command and reported pass, inspect `git diff --stat` and targeted diff ' +
    'lines without re-running identical tests or extra smoke/hash scripts. Run tests in AGY ' +
    'only when Codex was sandbox-blocked, failed to verify, or when integrating parallel ' +
    'workers.',
  '- **Bounded observation & warm-session hygiene:** Do not call `observe` early on healthy ' +
    'jobs, and check `quota --json` at most once per batch. Use `continue` only for 1–2 tight ' +
    'same-scope turns (e.g. review → implement); start a fresh `send` for new waves or when a ' +
    'parent session already ran ~20+ commands.',
  '- **One-pass delivery & verification budget:** Batch edits first and run targeted ' +
    'verification once at the end in a single writable Codex run instead of testing after ' +
    'every edit or chaining explore → write → re-check.',
];

const PARALLEL_GUIDANCE =
  'Prefer independent workers when parallel work saves elapsed time or preserves Gemini ' +
  'context for follow-up. Keep shared writes serialized. In auto, codex_only takes ' +
  'precedence over local-first preferences for eligible work. Respect quota pauses.';

const ROUTING_GUIDANCE =
  'Use explicit model and effort from the selected row. Risk overrides task size. ' +
  'Keep the same worker for known fixes. For access or environment failures, resolve the ' +
  'blocker instead of escalating effort. Use only supported levels. Preserve the two-failure ' +
  'diagnostic handoff for unresolved technical causes. Stop when acceptance checks pass.\n';

export function renderCollaborationRule({
  profile = DEFAULT_PROFILE,
  permissions = 'restricted',
  platform = 'posix',
  cospanBin = null,
  efforts,
} = {}) {
  profile = validateProfileName(profile);
  if (!Object.hasOwn(PERMISSION_GUIDANCE, permissions)) {
    throw new Error(`Invalid permissions "${permissions}". Choose restricted or unrestricted.`);
  }
  const details = PROFILE_DETAILS[profile];
  const tier = (level, model = 'flagship') => {
    if (profile === 'astra') return efforts?.[level] ?? level;
    if (profile !== 'auto' || !efforts) return level;
    const roleMap = efforts.flagship || efforts.workhorse ? efforts[model] : efforts;
    return roleMap?.[level] ?? level;
  };
  const rows = details.routing.map((row) => ({
    ...row,
    effort: tier(row.effort, row.model),
    alternative: typeof row.alternative === 'function' ? row.alternative(tier) : row.alternative,
  }));
  const cmd = cospanBin === null ? 'cospan' : cliCommandPrefix(cospanBin);
  const codexRoleLine =
    profile === 'auto'
      ? '- **Codex** handles high-leverage architecture reviews, adversarial audits, stuck-loop ' +
        'debugging and creative/3D/algorithm ceiling tasks when quota allows. ' +
        'AGY handles routine engineering implementation, UI/frontend, scripts, tests and ' +
        'refactors according to the current `autopilot.balance` split.'
      : '- **Codex** handles engineering implementation, reviews and debugging. Delegate ' +
        'frontend state-machine and interaction bug fixes, accessibility (a11y), cross-browser ' +
        'and platform compatibility (iOS Safari, WeChat WebView, BFCache), bundle and ' +
        'performance optimization, dead-CSS pruning, and Playwright/Node automated verification ' +
        'scripts.';
  return [
    `<!-- agy-codex-profile: ${profile} | permissions: ${permissions} | generated by agy-codex -->`,
    '',
    '# AGY → Codex collaboration',
    '',
    '## Division of Labor & Single-Translator UX',
    '',
    renderCodexDelegationTracks(cmd, platform === 'win32' ? ' --wait' : ''),
    '',
    '- **AGY** owns requirements and user communication. For engineering tasks, AGY also ' +
      'owns visual aesthetics, color palette, typography, layout/UX direction and visual ' +
      'and real-device acceptance. Perform independent acceptance with `git diff` (or direct ' +
      'inspection of modified files in non-git workspaces) and tests.',
    codexRoleLine,
    '- Explain findings concisely in the user’s language. Preserve material disagreements, ' +
      'evidence and uncertainty. Omit raw logs unless requested.',
    '',
    '## Proactive Auto-Trigger Policy',
    '',
    'Check quota and the anti-triggers below. Invoke `cospan-codex` proactively when any ' +
      'of these signals applies.',
    '',
    ROUTING_GUIDANCE,
    ...renderProactiveTriggers(profile, tier),
    '',
    PARALLEL_GUIDANCE,
    '',
    '**Anti-triggers.** Keep trivial edits under two minutes, renames, copy or docs, visual ' +
      'design polish, and unaligned requirements in AGY. Stop automatic delegation after ' +
      'two rework or review rounds.',
    '',
    ...ANTI_BUSYWORK_LINES,
    '',
    '## Explicit Model & Effort Routing',
    '',
    'Never rely on ambient `~/.codex/config.toml` defaults (which vary per machine and may ' +
      'default to slow or high-cost tiers). Always route headless Codex work through ' +
      '`cospan` (`cospan-codex`) with explicit `--model` and `--effort` (avoid `inherit` ' +
      'unless the user explicitly asks for it).',
    '',
    renderCodexPolicy(cmd, profile),
    '',
    'Codex’s local `models_cache.json` supplies new GPT versions, semantic capability roles ' +
      '(`flagship`, `workhorse`, `light`), and new reasoning levels for automatic routing ' +
      'without manual config edits. Honor explicit model pins.',
    '',
    'When the user says “Update agy-codex” or “帮我更新一下 agy-codex”, first run ' +
      '`agy-codex doctor`. If the shim is unavailable, run ' +
      '`node "<path>/bin/agy-codex.mjs" doctor` using the absolute CLI path. Follow the ' +
      'recommended commands for the installation. Git checkouts use `agy-codex upgrade` ' +
      'or `node "<path>/bin/agy-codex.mjs" upgrade`. For npm installs, use the package manager ' +
      'update and reinstall commands that doctor reports. Reload Antigravity after the update.',
    '',
    `**${details.label}.** ${details.summary} ${details.bestFor}`,
    '',
    renderRoutingTable(rows),
    '',
    'Codex speed is independent of effort. Only on explicit request pass --service-tier fast ' +
      'or --service-tier standard on each applicable turn (MCP: service_tier). Otherwise omit it.',
    '',
    '## Mandatory Prompt Guardrails',
    '',
    `- **Sandbox & scope.** ${PERMISSION_GUIDANCE[permissions]} ` +
      'For scoped implementations, declare exact target files or directories.',
    '- **Frontend protection.** Forbid unrequested visual, layout, palette, or styling drift ' +
      'unless the user explicitly asks for UI/design changes.',
    '- **Git hygiene.** Forbid `git commit`, `git push`, `git reset --hard`, and `git ' +
      'checkout --`.',
    '- **Evidence-backed critique.** For code reviews, require a concrete `file:line` and ' +
      'trigger scenario, or a runnable reproduction test.',
    '- **Structured return.** For engineering tasks, request a concise summary of changed ' +
      'files, verification commands with pass/fail outcomes, and caveats.',
    '',
    '## Zero-Polling Execution & Bounded Rework',
    '',
    ...renderWaitPolicy(platform, cmd),
    '- Never poll in a loop.',
    '- Independently inspect `git diff --stat` (or modified files in non-git workspaces); ' +
      'run acceptance checks in AGY when Codex could not run them or when integrating ' +
      'parallel workers.',
    '- Continue the exact job by ID. Never rely on `--last` ' +
      'under parallelism. Cap automatic rework at two rounds.',
    '',
  ].join('\n');
}

export function parseRuleHeader(text) {
  if (typeof text !== 'string') return null;
  const firstLine = text.split(/\r?\n/, 1)[0];
  const match = firstLine.match(
    /^<!-- agy-codex-profile: (\w+) \| permissions: (restricted|unrestricted) \| generated by agy-codex -->$/
  );
  return match && RULE_PROFILES.includes(match[1])
    ? { profile: match[1], permissions: match[2] }
    : null;
}
