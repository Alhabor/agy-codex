export const RULE_PROFILES = Object.freeze(['auto', 'eco', 'balanced', 'thorough', 'astra']);
export const DEFAULT_PROFILE = 'auto';

export const CODEX_DISPATCH_RULE =
  '**Never invoke raw `codex exec` directly** or through shell scripts, helper wrappers, ' +
  'heredocs, or subprocess calls, even if earlier messages did so. This bypasses Cospan’s ' +
  'sandbox settings, startup gate, job tracking, and default `agy-codex stats` reporting. ' +
  'Route every headless Codex invocation through `cospan` ' +
  '(`send`, `continue`, `fork`, `ask`, or `flow`).';

export const CODEX_SPEED_GUIDANCE =
  '**Codex speed override.** Only on explicit user request, set `--service-tier ' +
  'fast|standard|inherit` (MCP `service_tier`) for one `send`, `ask`, `continue`, `fork` or ' +
  '`restart`. Omit it or use `inherit` to keep native settings. Overrides never carry over ' +
  'to another turn or change the model or effort. `--service-tier standard` sends ' +
  '`service_tier="default"`. ' +
  'On older Codex CLIs that only accept `fast|flex`, omit the option or use `inherit`.';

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

const autoBuild = {
  command: 'send',
  model: 'flagship',
  effort: 'medium',
  alternative: (t) =>
    'Follow `autopilot.balance`. Use ' +
    `\`workhorse\`/\`${t('low', 'workhorse')}\` in \`conserve\`/\`tight\``,
};

export function autoBuildGuidance(tier) {
  const build = tier(autoBuild.effort, autoBuild.model);
  const high = tier('high', 'flagship');
  const guidance =
    `Fresh writable builds default to \`flagship\` with \`--effort ${build}\` even in ` +
    '`surplus`. Step down to `workhorse` in `conserve`/`tight`.';
  if (high === build) return guidance;
  return (
    guidance +
    ` Reserve \`--effort ${high}\` for high-stakes audits, design reviews, complex architecture, ` +
    'concurrency or deep refactors.'
  );
}

export const PROFILE_DETAILS = {
  auto: {
    label: 'Autopilot',
    defaultEffort: 'medium',
    summary: 'Route by complexity, judgment and risk, then balance routine work by quota.',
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
        task: 'Self-contained tricky logic or unknown-cause fix, even in one file',
        ...autoBuild,
      },
      {
        task: 'Substantial routine non-visual module or worktree if `autopilot.offload_routine`',
        ...autoBuild,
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
        task: 'Complex architecture, concurrency, algorithm design or creative ceiling',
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
        alternative: '`ultra` only on explicit user request when supported',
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
    defaultEffort: 'medium',
    summary: 'Use Astra for routine builds and reviews, and Sol for known fixes and checks.',
    bestFor: 'High-stakes projects with complex refactors or frequent review gates.',
    routing: [
      ['Quick factual check', 'ask', 'sol', 'low'],
      ['Routine autonomous development or unknown cause', 'send', 'astra', 'medium'],
      ['Mechanical checks, packaging or existing tests', 'send', 'sol', 'low'],
      ['Known fix or approved implementation plan', 'send', 'sol', 'medium'],
      ['Small low-risk change requiring judgment', 'send', 'astra', 'low'],
      ['High-stakes design or diff review', audit, 'astra', 'high'],
      ['Concurrency, data integrity or deep refactors', 'continue', 'astra', 'high'],
      ['Conflicting evidence after review, if supported', 'continue', 'astra', 'xhigh'],
      [
        'Critical blocker with a new hypothesis after escalation, if supported',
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

export const PERMISSION_GUIDANCE = {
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

export const ANTI_BUSYWORK_LINES = [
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

export const PARALLEL_GUIDANCE =
  'Prefer independent workers when parallel work saves elapsed time or preserves Gemini ' +
  'context for follow-up. Keep shared writes serialized. Respect quota pauses.';

export const ROUTING_GUIDANCE =
  'Use explicit model and effort from the selected row. Risk overrides task size. ' +
  'Keep the same worker for known fixes. For access or environment failures, resolve the ' +
  'blocker instead of escalating effort. Use only supported levels. Preserve the two-failure ' +
  'diagnostic handoff for unresolved technical causes. Stop when acceptance checks pass.\n';
