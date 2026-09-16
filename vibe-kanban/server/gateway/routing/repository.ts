const parse=(value:string)=>JSON.parse(value||"{}");
const row=(value:any)=>value?{id:value.id,name:value.name,strategy:value.strategy,targets:parse(value.targets),requirements:parse(value.requirements),maxEstimatedCostUsd:value.max_estimated_cost_usd,maxConcurrency:value.max_concurrency,enabled:Boolean(value.enabled),createdAt:value.created_at,updatedAt:value.updated_at}:null;

export function createPolicyRepository(db:any){return{
  list(){return db.prepare("SELECT * FROM gateway_policies ORDER BY name COLLATE NOCASE").all().map(row);},
  get(id:string){return row(db.prepare("SELECT * FROM gateway_policies WHERE id=?").get(id));},
  save(value:any){const at=new Date().toISOString();db.prepare("INSERT INTO gateway_policies(id,name,strategy,targets,requirements,max_estimated_cost_usd,max_concurrency,enabled,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?) ON CONFLICT(id) DO UPDATE SET name=excluded.name,strategy=excluded.strategy,targets=excluded.targets,requirements=excluded.requirements,max_estimated_cost_usd=excluded.max_estimated_cost_usd,max_concurrency=excluded.max_concurrency,enabled=excluded.enabled,updated_at=excluded.updated_at").run(value.id,value.name,value.strategy,JSON.stringify(value.targets),JSON.stringify(value.requirements||{}),value.maxEstimatedCostUsd??null,value.maxConcurrency??null,value.enabled?1:0,at,at);return this.get(value.id);},
  remove(id:string){return Boolean(db.prepare("DELETE FROM gateway_policies WHERE id=?").run(id).changes);},
  decisions(policyId?:string){const clause=policyId?" WHERE json_extract(payload,'$.policyId')=?":"";return db.prepare(`SELECT run_id AS runId,sequence,payload,created_at AS createdAt FROM gateway_run_events${clause} ${clause?"AND":"WHERE"} type='route.selected' ORDER BY id DESC LIMIT 100`).all(...(policyId?[policyId]:[])).map((item:any)=>({...item,payload:parse(item.payload)}));},
};}
