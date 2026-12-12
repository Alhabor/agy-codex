import { cliCommandPrefix } from '../runtime/targets/package-bin.mjs';

export const RULE_PROFILES = Object.freeze(['eco', 'balanced', 'thorough']);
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

const ROUTING_TASKS = [
  ['Quick sanity check / trade-off Q&A', 'ask'],
  ['Plan or Diff adversarial review', 'send --readonly --restricted'],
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
} = {}) {
  profile = validateProfileName(profile);
  if (!Object.hasOwn(PERMISSION_GUIDANCE, permissions)) {
    throw new Error(`Invalid permissions "${permissions}". Choose restricted or unrestricted.`);
  }
  const details = PROFILE_DETAILS[profile];
  const cmd = cospanBin === null ? 'cospan' : cliCommandPrefix(cospanBin);
  return [
    `<!-- agy-codex-profile: ${profile} | permissions: ${permissions} | generated by agy-codex -->`,
    '',
    '# AGY → Codex collaboration',
    '',
    '## Division of Labor & Single-Translator UX',
    '',
    '- **AGY** owns requirements clarification, architecture and trade-offs, UI/UX and ' +
      'visual aesthetics, task specs, independent acceptance with `git diff` (or direct ' +
      'inspection of modified files in non-git workspaces) and tests, and all human-facing ' +
      'communication.',
    '- **Codex** owns non-aesthetic implementation (backend logic, CLI/tooling, parsers, ' +
      'refactors, and unit tests), read-only adversarial plan and diff audits, and debugging ' +
      'second opinions.',
    '- Never dump raw Codex output to the user. Summarize results concisely in the user’s ' +
      'language. Surface raw disagreement only for a P0 design conflict or after two failed ' +
      'rework rounds.',
    '',
    '## Proactive Auto-Trigger Policy',
    '',
    'Handle work directly in AGY by default to avoid approximately 35–45 seconds of cold ' +
      'start and context serialization. Invoke `cospan-codex` proactively when any of these ' +
      'signals applies.',
    '',
    '1. **High-Stakes Read-Only Gate.** Audit plans or diffs involving persistence or ' +
      'migrations, concurrency, locks, state machines, auth, security, permissions, payments, ' +
      'external APIs, or core shared modules. Use `send --readonly --restricted` with the ' +
      'profile’s audit tier.',
    '2. **Clean-Contract Non-Aesthetic Offload.** Delegate backend, CLI, parser, algorithm, ' +
      'refactor, or test work when file boundaries are crisp and a test, typecheck, or lint ' +
      'gate can verify it. Send a tight spec using the profile’s build tier and independently ' +
      'run `git diff` (or directly inspect modified files in non-git workspaces) and the checks.',
    '3. **Stuck-Loop Circuit Breaker.** After two failed attempts at the same bug, test, or ' +
      'runtime error, stop retrying. Use `send --readonly --restricted` with the exact repro ' +
      'command and both failed hypotheses.',
    '4. **Conflict-Free Parallel Fan-Out.** When two or more tasks have disjoint file ' +
      'ownership, dispatch independently using the platform’s wait recipe below.',
    '',
    '**Anti-triggers.** Handle trivial edits under about two minutes, renames, copy or ' +
      'docs, frontend layout/CSS/styling/animation/UX polish, and fuzzy or unaligned ' +
      'requirements directly. Stop automatic delegation after two rework or review rounds.',
    '',
    '## Explicit Model & Effort Routing',
    '',
    'Never rely on ambient `~/.codex/config.toml` defaults (which vary per machine and may ' +
      'default to slow or high-cost tiers). Always route every Codex invocation through ' +
      '`cospan` (`cospan-codex`) with explicit `--model` and `--effort` (avoid `inherit` ' +
      'unless the user explicitly asks for it).',
    '',
    CODEX_DISPATCH_RULE,
    '',
    renderQuotaPolicy(cmd),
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
    renderRoutingTable(details.routing),
    '',
    '## Mandatory Prompt Guardrails',
    '',
    `- **Sandbox & scope.** ${PERMISSION_GUIDANCE[permissions]} ` +
      'Always declare exact target files or directories.',
    '- **Frontend protection.** Forbid changes to existing frontend layout, CSS, or visual ' +
      'styling unless the user explicitly requests UI edits.',
    '- **Git hygiene.** Forbid `git commit`, `git push`, `git reset --hard`, and `git ' +
      'checkout --`.',
    '- **Evidence-backed critique.** Require a concrete `file:line` and trigger scenario, ' +
      'or a runnable reproduction test.',
    '- **Structured return.** Request a concise summary of changed files, verification ' +
      'commands with pass/fail outcomes, and caveats.',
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
    /^<!-- agy-codex-profile: (eco|balanced|thorough) \| permissions: (restricted|unrestricted) \| generated by agy-codex -->$/
  );
  return match ? { profile: match[1], permissions: match[2] } : null;
}
