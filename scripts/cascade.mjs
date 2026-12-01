// Cascade module: pure routing functions of the "cheap model first" cascade
// (item cascata-modelo-barato-primeiro; AC-1 refuteFirst, AC-2 refuteRoute, AC-3 fixRoute, R-1, R-2).
//   refuteFirst({lane, round})         -> 'sonnet' | 'opus'  who makes the first refutation attempt
//   refuteRoute({kind, answer, proof}) -> 'accept' | 'opus'  accept only on a strict answer confirmed by proof
//   fixRoute({kind, round, sonnet})    -> 'implementer' | 'implementer-deep' | 'done' | 'none'
//   runnerModel({lane, stage, launches}) -> 'sonnet' | 'opus'  model of the pipeline-stage runner
//   cascadeLine(cascade)               -> summary line or null
// Invalid input throws.

export function refuteFirst({ lane, round } = {}) {
  if (lane === 'retire' && round === null) return 'sonnet';
  if ((lane === 'feature' || lane === 'fix') && (round === 1 || round === 2)) return 'sonnet';
  if ((lane === 'feature' || lane === 'fix') && round === 3) return 'opus';
  if (lane === 'hotfix' && (round === 1 || round === 2 || round === 3)) return 'opus';
  throw new Error(`refuteFirst: invalid input lane=${String(lane)} round=${String(round)}`);
}

const FINDING_VOCAB = {
  answer: ['stands', 'refuted', 'real-not-reproduced', 'missing'],
  proof: ['red', 'wrong-reason', 'mutant-only', 'none'],
};
const REFUTE_VOCAB = {
  finding: FINDING_VOCAB,
  mutant: FINDING_VOCAB,
  witness: { answer: ['found', 'none', 'missing'], proof: ['confirmed', 'rejected', 'none'] },
};
// The only triples the Sonnet may settle alone (R-1).
const STRICT = new Set(['finding|stands|red', 'mutant|refuted|mutant-only', 'witness|found|confirmed']);

export function refuteRoute({ kind, answer, proof } = {}) {
  const vocab = Object.hasOwn(REFUTE_VOCAB, kind) ? REFUTE_VOCAB[kind] : null;
  if (!vocab) throw new Error(`refuteRoute: unknown kind ${String(kind)}`);
  if (!vocab.answer.includes(answer)) throw new Error(`refuteRoute: invalid answer ${String(answer)} for ${kind}`);
  if (!vocab.proof.includes(proof)) throw new Error(`refuteRoute: invalid proof ${String(proof)} for ${kind}`);
  return STRICT.has(`${kind}|${answer}|${proof}`) ? 'accept' : 'opus';
}

const SONNET_STATES = ['untried', 'passed', 'failed'];
const SONNET_KINDS = ['survivor', 'C'];
const DEEP_KINDS = ['A', 'B', 'G'];

export function fixRoute({ kind, round, sonnet } = {}) {
  if (![...SONNET_KINDS, ...DEEP_KINDS].includes(kind)) throw new Error(`fixRoute: kind ${String(kind)} is not fixable`);
  if (![1, 2, 3].includes(round)) throw new Error(`fixRoute: invalid round ${String(round)}`);
  if (!SONNET_STATES.includes(sonnet)) throw new Error(`fixRoute: invalid sonnet ${String(sonnet)}`);
  if (round === 3) return 'none'; // round 3 has no Sonnet and no fix, for any valid kind and sonnet (R-2)
  if (DEEP_KINDS.includes(kind) && sonnet !== 'untried') {
    throw new Error(`fixRoute: kind ${kind} is never tried by the Sonnet (got ${sonnet})`);
  }
  if (DEEP_KINDS.includes(kind)) return 'implementer-deep';
  if (sonnet === 'untried') return 'implementer';
  return sonnet === 'passed' ? 'done' : 'implementer-deep';
}

const RUNNER_STAGES = {
  feature: ['tests', 'implementation', 'docs'],
  fix: ['tests', 'implementation', 'docs'],
  retire: ['tests', 'docs'],
};

// Model of the pipeline-stage runner. `launches` = launches already counted in the stage
// before this one. Validation is always opus; a relaunch (launches >= 1) is opus (R-3).
export function runnerModel({ lane, stage, launches } = {}) {
  if (!Number.isInteger(launches) || launches < 0) throw new Error(`runnerModel: invalid launches ${String(launches)}`);
  const stages = Object.hasOwn(RUNNER_STAGES, lane) ? RUNNER_STAGES[lane] : null;
  if (!stages) throw new Error(`runnerModel: lane ${String(lane)} has no runner`);
  if (stage === 'validation') return 'opus';
  if (!stages.includes(stage)) throw new Error(`runnerModel: stage ${String(stage)} has no runner in lane ${lane}`);
  return launches === 0 ? 'sonnet' : 'opus';
}

const RUNNER_ORDER = ['tests', 'implementation', 'docs', 'validation'];
const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);

// Summary line of the cascade record: counts and names only, never ids. Null when nothing remains.
export function cascadeLine(cascade) {
  if (!isObj(cascade)) return null;
  const tally = (rec) => {
    const vals = isObj(rec) ? Object.values(rec) : [];
    return vals.length ? [vals.filter((v) => v === 'sonnet').length, vals.filter((v) => v === 'opus').length] : null;
  };
  const blocks = [];
  const refute = tally(cascade.refute);
  if (refute) blocks.push(`refutações ${refute[0]} no Sonnet, ${refute[1]} ao Opus`);
  const fix = tally(cascade.fix);
  if (fix) blocks.push(`correções ${fix[0]} no Sonnet, ${fix[1]} no implementer-deep`);
  const witness = tally(cascade.witness);
  if (witness) blocks.push(`testemunhas ${witness[0]} no Sonnet, ${witness[1]} ao Opus`);
  if (isObj(cascade.runner)) {
    const stages = RUNNER_ORDER.filter((st) => Array.isArray(cascade.runner[st]) && cascade.runner[st].length).map(
      (st) => `${st} ${cascade.runner[st].join('→')}`,
    );
    if (stages.length) blocks.push(`runner ${stages.join(', ')}`);
  }
  return blocks.length ? `Cascata: ${blocks.join(' · ')}` : null;
}
