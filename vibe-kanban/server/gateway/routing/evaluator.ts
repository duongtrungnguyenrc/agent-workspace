export type RoutingCandidate = {
  providerId?: string;
  modelId?: string;
  runtimeId?: string;
  enabled: boolean;
  healthy: boolean;
  active: number;
  capabilities?: Record<string, boolean | number>;
  estimatedCostUsd?: number;
  available?: boolean;
};

function key(value: RoutingCandidate) { return value.runtimeId ? `runtime:${value.runtimeId}` : `model:${value.modelId}`; }

export function evaluateRouting(input: { policy: any; candidates: RoutingCandidate[]; manual?: { modelId?: string; runtimeId?: string }; seed?: number }) {
  const targets = input.manual ? [input.manual] : input.policy.targets;
  const order = new Map(targets.map((target: any, index: number) => [target.runtimeId ? `runtime:${target.runtimeId}` : `model:${target.modelId}`, { ...target, index }]));
  const evaluated = input.candidates.filter((candidate) => order.has(key(candidate))).map((candidate) => {
    const target:any = order.get(key(candidate)); const reasons:string[]=[];
    if (!candidate.enabled) reasons.push("disabled");
    if (candidate.available === false) reasons.push("unavailable");
    if (!candidate.healthy) reasons.push("unhealthy");
    if (input.policy.maxConcurrency !== null && input.policy.maxConcurrency !== undefined && candidate.active >= input.policy.maxConcurrency) reasons.push("concurrency limit reached");
    if (input.policy.maxEstimatedCostUsd !== null && input.policy.maxEstimatedCostUsd !== undefined && Number(candidate.estimatedCostUsd || 0) > input.policy.maxEstimatedCostUsd) reasons.push("estimated cost exceeds policy budget");
    for (const [capability, required] of Object.entries(input.policy.requirements || {})) {
      const actual=candidate.capabilities?.[capability];
      if(typeof required==="number"&&Number(actual||0)<required)reasons.push(`${capability} below ${required}`);
      else if(typeof required==="boolean"&&required&&!actual)reasons.push(`missing ${capability}`);
    }
    return { ...candidate, weight: Number(target.weight || 1), position: target.index, eligible: reasons.length === 0, reason: reasons.join(", ") || "eligible" };
  });
  const eligible = evaluated.filter((candidate) => candidate.eligible);
  if (!eligible.length) throw new Error(`no eligible routing target: ${evaluated.map((candidate) => `${key(candidate)} ${candidate.reason}`).join("; ")}`);
  let selected = eligible.sort((a,b)=>a.position-b.position)[0];
  if (!input.manual && input.policy.strategy === "weighted") {
    const total=eligible.reduce((sum,item)=>sum+item.weight,0);let point=((input.seed??Math.random())%1)*total;
    selected=eligible[eligible.length-1];for(const item of eligible){point-=item.weight;if(point<0){selected=item;break;}}
  } else if (!input.manual && input.policy.strategy === "capability") {
    selected=eligible.sort((a,b)=>Number(b.capabilities?.contextWindow||0)-Number(a.capabilities?.contextWindow||0)||a.position-b.position)[0];
  }
  return { mode: input.manual ? "manual" : "automatic", policyId: input.manual ? undefined : input.policy.id, selected: { providerId:selected.providerId,modelId:selected.modelId,runtimeId:selected.runtimeId }, candidates:evaluated.map(({weight,position,...candidate})=>candidate), reason: input.manual ? "manual target pinned by user" : `${input.policy.strategy} policy selected ${key(selected)}` };
}
