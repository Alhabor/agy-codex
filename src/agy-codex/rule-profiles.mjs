import { cliCommandPrefix } from '../runtime/targets/package-bin.mjs';

export const RULE_PROFILES = Object.freeze(['eco', 'balanced', 'thorough', 'astra']);
export const DEFAULT_PROFILE = 'balanced';

export const CODEX_DISPATCH_RULE =
  '**Never invoke raw `codex exec` directly** or through shell scripts, helper wrappers, ' +
  'heredocs, or subprocess calls, even if earlier messages did so. This bypasses Cospan’s ' +
  'sandbox settings, startup gate, job tracking, and default `agy-codex stats` reporting. ' +
  'Route every headless Codex invocation through `cospan` (`send`, `ask`, or `flow`).';

export function renderQuotaPolicy(cmd) {
  // Keep the installed command's shell quoting, including escaped PowerShell apostrophes.
  const script = /cospan\.mjs(?=["']$)/u;
  const cli = script.test(cmd) ? cmd.replace(script, 'agy-codex.mjs') : 'agy-codex';
  return [
    `**Codex quota.** Run \`${cli} quota --json\` (read-only, zero model tokens) when asked ` +
      'about remaining usage, reset times or reset credits (重置卡), and before heavy ' +
      'multi-job runs or `astra` bursts at `max` or `ultra`. Check `source` and `advisory`. ' +
      'Offline snapshots may be stale and cannot show reset credits.',
    '',
    '- `abundant`, a reset soon or a credit expiring within 48h allows profile defaults ' +
      'or higher effort for hard tasks while quota is available. Flag expiring credits.',
    '- `tight` calls for `sol` with `low` or `medium` effort. Reserve Codex for high-stakes ' +
      'audits and stuck loops.',
    '- `exhausted` always takes priority. Pause Codex dispatch and report the reset time ' +
      'and whether reset credits are available. **Never automatically consume or redeem a ' +
      'reset credit.**',
  ].join('\n');
}

export const CODEX_DELEGATION_TRACKS = [
  '**Engineering Track (default).** AGY owns architecture, file scope, acceptance commands ' +
    'and visual polish. Give Codex a scoped implementation or review task.',
  '**Creative / High-Ceiling Exploration Track.** For 3D modeling, spatial or visual ' +
    'reconstruction, open-ended simulations and creative prototypes, use writable ' +
    '`send --restricted --creative` (alias `--goal-only`, incompatible with `--raw`). ' +
    'Give Astra ONLY the original references, end goal and acceptance criteria. Never ' +
    'prescribe architecture, file structure or a step-by-step plan. Let Astra render in ' +
    'the workspace, inspect its own renders against the originals with `view_image`, ' +
    'and iterate independently until the result meets the criteria.',
  '**Both tracks.** When the user supplies reference images, photos, screenshots or ' +
    'design mockups, AGY MUST attach each original file via `--image <path>` on `send`, ' +
    '`continue` or `ask`. Never substitute a text description. Attach only the images ' +
    'needed for this turn. `continue` does not reattach earlier files.',
].join('\n\n');

export function renderCodexPolicy(cmd) {
  return [
    CODEX_DISPATCH_RULE,
    renderQuotaPolicy(cmd),
    '**Headless time limits.** Budget 30–60m for routine `cospan send` jobs (default 60m, ' +
      'hard ceiling 120m). Cap effort at `max` for complex builds or `ultra` for large audits. ' +
      '**NEVER pass `--effort persistent` for routine jobs.** Only when the user explicitly ' +
      'requests long-running persistent exploration on a supported Codex model may AGY use ' +
      '`--effort persistent --timeout 4h` (default 4h, maximum 12h). Opt in explicitly on ' +
      'each `send` or `continue`. Creative mode alone does not extend the timeout.',
    '**Sandbox grants.** Keep `--restricted`. For authorized writes outside the workspace, ' +
      'repeat `--add-dir <dir>` on a writable `send`. Start a new `send` to add directories ' +
      'later. For approved network access, use `--allow-network` on a writable `send` or ' +
      '`continue`. Neither grant works with `--readonly`. Codex `ask` is always read-only ' +
      'and accepts `--image` but rejects both `--add-dir` and `--allow-network`.',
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
  ['Complex concurrency, algorithms, or deep refactors', 'send'],
];

function routing(tiers) {
  return ROUTING_TASKS.map(([task, command], index) => ({ task, command, ...tiers[index] }));
}

const quick = { model: 'sol', effort: 'low' };

export const PROFILE_DETAILS = {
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
    routing: routing([
      quick,
      { model: 'astra', effort: 'high' },
      { model: 'sol', effort: 'high' },
      { model: 'astra', effort: 'high' },
    ]),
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
      ['High-stakes architecture, security or persistence review', audit, 'max'],
      ['Concurrency, state machines, algorithms or deep refactors', 'send', 'max'],
      ['Repo-wide health, chaos/fuzz or parallel architecture blueprints', audit, 'ultra'],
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
  const cells = rows.map(({ task, command, model, effort, alternative }) => [
    task,
    command === 'send' ? '`send` (writable)' : `\`${command}\``,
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
      `- Use \`${cmd} send --to codex --wait ...\` or ` +
        `\`${cmd} continue --id <job-id> --wait ...\` ` +
        `in a single \`run_command\` per job ${asyncOptions}`,
      '- Never split dispatch and wait on Windows. Closing the first Job Object kills its ' +
        'detached workers.',
    ];
  }
  return [
    `- Dispatch via \`${cmd} send --to codex ...\` or \`${cmd} continue --id <job-id> ...\`. ` +
      `Collect with \`${cmd} wait <job-id> --timeout 30m\` or batch ` +
      `\`${cmd} wait <id1> <id2> --timeout 30m\` using \`run_command\` ${asyncOptions}`,
    `- Exit code \`2\` means the job is still running. Run \`${cmd} wait\` again.`,
  ];
}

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
  const tier = (level) => (profile === 'astra' ? (efforts?.[level] ?? level) : level);
  const rows = details.routing.map((row) => ({ ...row, effort: tier(row.effort) }));
  const cmd = cospanBin === null ? 'cospan' : cliCommandPrefix(cospanBin);
  return [
    `<!-- agy-codex-profile: ${profile} | permissions: ${permissions} | generated by agy-codex -->`,
    '',
    '# AGY → Codex collaboration',
    '',
    '## Division of Labor & Single-Translator UX',
    '',
    CODEX_DELEGATION_TRACKS,
    '',
    '- **AGY** owns requirements and user communication. For engineering tasks, AGY also ' +
      'owns visual aesthetics, color palette, typography, layout/UX direction and visual ' +
      'and real-device acceptance. Perform independent acceptance with `git diff` (or direct ' +
      'inspection of modified files in non-git workspaces) and tests.',
    '- **Codex** handles engineering implementation, reviews and debugging. Delegate frontend ' +
      'state-machine and interaction bug fixes, accessibility (a11y), cross-browser and ' +
      'platform compatibility (iOS Safari, WeChat WebView, BFCache), bundle and performance ' +
      'optimization, dead-CSS pruning, and Playwright/Node automated verification scripts.',
    '- Never dump raw Codex output to the user. Summarize results concisely in the user’s ' +
      'language. Surface raw disagreement only for a P0 design conflict or after two failed ' +
      'rework rounds.',
    '',
    '## Proactive Auto-Trigger Policy',
    '',
    'Check quota and the anti-triggers below. Invoke `cospan-codex` proactively when any ' +
      'of these signals applies.',
    '',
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
          `\`astra\`/\`${tier('ultra')}\` for large audits when ` +
          'available and quota allows. Otherwise use the profile’s audit tier.'),
    '',
    '**Anti-triggers.** Keep trivial edits under two minutes, renames, copy or docs, visual ' +
      'design polish, and unaligned requirements in AGY. Stop automatic delegation after ' +
      'two rework or review rounds.',
    '',
    '## Explicit Model & Effort Routing',
    '',
    'Never rely on ambient `~/.codex/config.toml` defaults (which vary per machine and may ' +
      'default to slow or high-cost tiers). Always route headless Codex work through ' +
      '`cospan` (`cospan-codex`) with explicit `--model` and `--effort` (avoid `inherit` ' +
      'unless the user explicitly asks for it).',
    '',
    renderCodexPolicy(cmd),
    '',
    'Codex’s local `models_cache.json` supplies new GPT versions for automatic routing ' +
      'and new reasoning levels without manual config edits. Honor explicit model pins.',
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
    '## Mandatory Prompt Guardrails',
    '',
    `- **Sandbox & scope.** ${PERMISSION_GUIDANCE[permissions]} ` +
      'For engineering tasks, declare exact target files or directories.',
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
    '- Independently inspect `git diff` (or directly inspect modified files in non-git ' +
      'workspaces) and run the acceptance checks yourself.',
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
