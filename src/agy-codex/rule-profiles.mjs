import { cliCommandPrefix } from '../runtime/targets/package-bin.mjs';
import {
  ANTI_BUSYWORK_LINES,
  CODEX_DISPATCH_RULE,
  CODEX_SPEED_GUIDANCE,
  DEFAULT_PROFILE,
  PARALLEL_GUIDANCE,
  PERMISSION_GUIDANCE,
  PROFILE_DETAILS,
  ROUTING_GUIDANCE,
  RULE_PROFILES,
} from './rule-content.mjs';

export { CODEX_DISPATCH_RULE, DEFAULT_PROFILE, PROFILE_DETAILS, RULE_PROFILES };

function balancePolicy(profile) {
  const optIn =
    'Never invoke or switch to AGY’s internal Claude (`3p`) quota without explicit user ' +
    'declaration. Pass `--agy-group 3p` only when the user explicitly opts into using AGY Claude.';
  if (profile && profile !== 'auto') return ['- ' + optIn];
  return [
    '- When the active profile uses `autopilot.balance`, compare weekly local Codex ' +
      '(ChatGPT subscription) and AGY Gemini headroom, giving tight 5h limits priority. ' +
      optIn,
    '- For `conserve_both`, pause fan-out and ask whether to wait for a reset or narrow the ' +
      'task. In `single_side`, use Codex pacing alone.',
  ];
}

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
    ...balancePolicy(profile),
    '- `surplus` / `abundant` (low burn pace, near reset, or a credit expiring within 48h): ' +
      'profile defaults or higher effort for hard tasks are fine while quota is available. ' +
      'Flag expiring credits.',
    ...(profile === 'auto'
      ? [
          '- Respect `agy_only`. In `single_side`, AGY leads routine work in `balanced` ' +
            '(~60% target) and `conserve` (~80%). Keep high-judgment work eligible for Codex ' +
            'and follow `autopilot.recommended` for model and effort.',
        ]
      : []),
    '- `tight` calls for `workhorse` (`sol`) with `low` or `medium` effort. Prioritize ' +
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
    ? 'Once aligned with the user, apply the implementation split to routine modules ' +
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
      'the original Guardian setting. A `continue` or `fork` cannot request Guardian.',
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
        'Focus on P0/P1 only, cap at 1 pre-merge audit, and stop once P0/P1 = 0. ' +
        'Skip read-only audits for routine features, UI, scripts, tests, docs and refactors.',
      '2. **Adaptive Implementation Split.** Honor quota pauses first. Route by complexity, ' +
        'judgment and risk. Keep straightforward mechanical or known-pattern edits in AGY, ' +
        'even across many files (renames, boilerplate, copy or config sweeps). Delegate ' +
        'self-contained logic that needs judgment, even in one or two files, including ' +
        'algorithms, parsers, state machines, subtle few-line changes and bugs with an unknown ' +
        'root cause. For routine work, delegate substantial self-contained non-visual modules ' +
        'or parallel worktrees only when `autopilot.offload_routine` is true. Follow ' +
        '`autopilot.balance` and `autopilot.recommended.build`. Use ' +
        `\`flagship\`/\`${tier('medium', 'flagship')}\`, stepping down to \`workhorse\` in ` +
        '`conserve`/`tight`. Never split simple work or invent busywork to hit a balance ratio.',
      '3. **Stuck-Loop Circuit Breaker.** After two failed attempts at the same bug, test, or ' +
        'runtime error, stop retrying. Use `send --readonly --restricted` with the exact repro ' +
        'command and both failed hypotheses.',
      '4. **Conflict-Free Parallel Fan-Out.** When two or more eligible tasks have disjoint file ' +
        'ownership and `autopilot.fanout` allows it, dispatch independently ' +
        'using the platform’s wait recipe below. Trim fan-out first in `conserve`.',
      '5. **Large-Repo Empirical Verification & Simulation Audits.** Dispatch full-repo ' +
        'link/reference audits, large query-plan verification, chaos/fuzz testing and other ' +
        'I/O- or compute-heavy checks in the background with `send --readonly --restricted`. ' +
        'Use in-memory scripts to keep raw data out of Gemini’s context. Use ' +
        `\`flagship\`/\`${tier('high', 'flagship')}\` for verification. Never auto-use \`ultra\`.`,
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
        : `Use \`astra\`/\`${tier('high')}\` for verification. ` +
          (tier('ultra') === 'ultra'
            ? 'Use `astra`/`ultra` for large audits only on explicit request when available.'
            : 'Stay within the supported effort levels.')),
  ];
}

// A flat Astra plan must never change the Sol rows in a mixed-model profile.
export function resolveRuleEffort(profile, efforts, model, level) {
  const astra = model === 'astra' && (profile === 'astra' || profile === 'thorough');
  if (profile !== 'auto' && !astra) return level;
  return efforts?.[model]?.[level] ?? efforts?.[level] ?? level;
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
  const tier = (level, model = 'astra') => resolveRuleEffort(profile, efforts, model, level);
  const rows = details.routing.map((row) => ({
    ...row,
    effort: tier(row.effort, row.model),
    alternative: typeof row.alternative === 'function' ? row.alternative(tier) : row.alternative,
  }));
  const cmd = cospanBin === null ? 'cospan' : cliCommandPrefix(cospanBin);
  const codexRoleLine =
    profile === 'auto'
      ? '- **Codex** handles tricky logic, root-cause debugging, high-stakes reviews and ' +
        'complex design or creative work when quota allows. AGY leads routine implementation ' +
        'and keeps mechanical changes local by default.'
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
    PARALLEL_GUIDANCE +
      (profile === 'auto'
        ? ' In auto, codex_only takes precedence over local-first preferences for eligible work.'
        : ''),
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
    CODEX_SPEED_GUIDANCE,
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
