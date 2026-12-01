// Fix token-cut-stage-session-slices-effort (AC-4, AC-5, AC-6): the pure part of
// `wf.mjs resume` and `wf.mjs resume --slices` — the next step of the main
// agent from the item's state, and the `state.stageAgents` bookkeeping.
// `state.stageAgents` = { stage, recipients: [<recipient>], launches }; only the
// record of the CURRENT stage counts (another stage's record is 0/0).

import { cli as gcli, cliShort as gcliShort } from "./plugin-root.mjs";
import { runnerModel } from "./cascade.mjs";

export const RECIPIENT_CAP = 2;
export const LAUNCH_CAP = 3;

// The record of `stage`: the stored one, or an empty one. `respawnAt` (docs) = the launch count
// at which the respawn runner was handed out; it holds only while the count has not moved.
export function recordOf(state, stage) {
  const r = state?.stageAgents;
  if (r && r.stage === stage) {
    const launches = Number(r.launches) || 0;
    const recipients = Array.isArray(r.recipients) ? [...r.recipients] : [];
    return {
      stage,
      recipients,
      launches,
      ...(r.respawnAt === launches && r.respawnStarted === recipients.length
        ? { respawnAt: launches, respawnStarted: recipients.length }
        : {}),
    };
  }
  return { stage, recipients: [], launches: 0 };
}

export function briefFor({ item, stage, root, doc }) {
  return [
    `You are the pipeline-stage agent for item '${item}', stage '${stage}'.`,
    `Root: ${root}`,
    `Doc: ${doc ?? "(none)"}`,
    `First command, before anything else: ${gcli("wf")} resume --slices`,
    "It prints the state and the rules of this stage; follow them and do the work of the stage.",
    "Report: at most 1500 characters, lines MODEL:, STAGE:, RESULT:, NEXT:, POINTERS: — ids and paths only; no log or test excerpts, no customer data, no secrets.",
  ].join("\n");
}

function spawn(base, rec, state) {
  const record = { stage: rec.stage, recipients: rec.recipients, launches: rec.launches + 1 };
  const model = runnerModel({ lane: state.type, stage: state.stage, launches: rec.launches });
  return { ...base, launches: record.launches, action: "spawn-stage", model, record };
}

// What the main agent does next. `approved` tells whether the user's spec
// approval matches the doc now (only read in specs). `record` in the result is
// the record to store: when a launch was counted, or when the docs respawn runner
// is first handed out at the current launch count (it counts no launch). A result
// with `record` hands out a runner the caller records (cascade AC-5); one without
// it hands out nothing new.
export function decide(state, { approved, emptyPlan = false }) {
  const stage = state.stage;
  const rec = recordOf(state, stage);
  const base = { recipients: rec.recipients.length, launches: rec.launches };
  if (state.type === "hotfix") return { ...base, action: "none" };
  // retire-lane-llm-speedup AC-12/AC-13: a retire has the plan alone; an empty plan whose subjects
  // were all read goes straight to docs.
  if (stage === "specs" && state.type === "retire") {
    if (emptyPlan) return { ...base, action: "move-to-docs" };
    return { ...base, action: approved ? "move-to-tests" : "ask-plan-approval" };
  }
  if (stage === "specs") return { ...base, action: approved ? "move-to-tests" : "ask-spec-approval" };
  if (stage === "done") return { ...base, action: "ask-merge" };
  const started = rec.recipients.length;
  const capped = started >= RECIPIENT_CAP || rec.launches >= LAUNCH_CAP;
  if (stage === "docs") {
    if (started === 0 && rec.launches === 0) return spawn(base, rec, state);
    if (capped) return { ...base, action: "publish-summary", respawn: false };
    const model = runnerModel({ lane: state.type, stage, launches: rec.launches });
    // The respawn is the runner of launch position `launches`: handed out once per count,
    // so a resume repeated before anything moves records nothing more.
    if (rec.respawnAt === rec.launches) return { ...base, action: "publish-summary", respawn: true, model };
    return { ...base, action: "publish-summary", respawn: true, model, record: { ...rec, respawnAt: rec.launches, respawnStarted: started } };
  }
  if (capped) {
    return {
      ...base,
      action: "bail",
      reason: `pipeline-stage launched ${rec.launches} time(s), started ${started} in ${stage} without advancing`,
    };
  }
  return spawn(base, rec, state);
}

// Record `who` (or `anon-<n>`) as a started agent of `stage`; the record of
// another stage is replaced. Returns { record, recipient }.
export function addRecipient(state, stage, who) {
  const rec = recordOf(state, stage);
  let recipient = who;
  if (!recipient) {
    let n = rec.recipients.length + 1;
    while (rec.recipients.includes(`anon-${n}`)) n++;
    recipient = `anon-${n}`;
  }
  if (!rec.recipients.includes(recipient)) rec.recipients.push(recipient);
  return { record: rec, recipient };
}
