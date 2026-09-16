import { randomUUID } from "node:crypto";
import { streamProvider } from "./adapters.ts";

const retryable=(error:any)=>error?.name==="AbortError"||[408,409,429,500,502,503,504].includes(error?.status);

export function createProxyService(registry:any,routing:any,persistence:any,options:{fetcher?:typeof fetch}={}){
  const resolveTargets=(name:string,context:any)=>{const policy=routing.list().find((item:any)=>item.id===name&&item.enabled);if(!policy)return{decision:{mode:"manual",selected:{modelId:registry.resolve(name).model.id},candidates:[],reason:"manual model or alias pinned by user"},models:[registry.resolve(name).model.id]};const decision=routing.preview({policyId:name,...context,targetKind:"model"});const eligible=decision.candidates.filter((item:any)=>item.eligible&&item.modelId).map((item:any)=>item.modelId);return{decision,models:[decision.selected.modelId,...eligible.filter((id:string)=>id!==decision.selected.modelId)].filter(Boolean)};};
  const cost=(model:any,usage:any)=>{if(!model.pricing)return undefined;const cached=usage.cachedInputTokens||0;const uncached=Math.max(0,(usage.inputTokens||0)-cached);const cachedRate=model.pricing.cachedInputPerMillion??model.pricing.inputPerMillion??0;return(uncached*(model.pricing.inputPerMillion||0)+cached*cachedRate+(usage.outputTokens||0)*(model.pricing.outputPerMillion||0))/1_000_000;};
  return{
    models(){const value=registry.list();return[...value.models.filter((item:any)=>item.enabled).map((item:any)=>({id:item.id,object:"model",owned_by:item.providerId})),...value.routes.filter((item:any)=>item.enabled).map((item:any)=>({id:item.id,object:"model",owned_by:"vibe-kanban-route"})),...routing.list().filter((item:any)=>item.enabled).map((item:any)=>({id:item.id,object:"model",owned_by:"vibe-kanban-policy"}))];},
    async *execute(input:any,signal:AbortSignal){
      if(!String(input.model||"").trim())throw new Error("model is required");if(!Array.isArray(input.messages)||!input.messages.length)throw new Error("messages are required");
      const conversation=input.conversation_id?(persistence.repository.conversation(input.conversation_id)||persistence.createConversation({id:input.conversation_id,title:"Proxy conversation",ticketId:input.ticket_id})):persistence.createConversation({title:"Proxy conversation",ticketId:input.ticket_id});
      const run=persistence.startRun({conversationId:conversation.id,ticketId:input.ticket_id,kind:"proxy",idempotencyKey:input.idempotency_key});
      if(run.status!=="queued"){if(run.status!=="completed")throw Object.assign(new Error("idempotent request is already in progress"),{status:409,runId:run.id});for(const event of persistence.events(run.id))if(["output.delta","tool.activity"].includes(event.type))yield{runId:run.id,type:event.type,payload:event.payload};yield{runId:run.id,type:"run.completed",payload:{finishReason:"replay",usage:persistence.repository.usage(run.id)}};return;}
      persistence.transitionRun(run.id,"routing");let resolved:any;try{resolved=resolveTargets(input.model,input.routing_context||{});persistence.appendEvent(run.id,"route.selected",{...resolved.decision,policyId:resolved.decision.policyId});}catch(error){persistence.transitionRun(run.id,"failed");persistence.appendEvent(run.id,"run.error",{code:"route_not_found",message:error instanceof Error?error.message:String(error),retryable:false});throw Object.assign(error instanceof Error?error:new Error("route resolution failed"),{runId:run.id});}
      let emitted=false;let lastError:any;let usage:any={inputTokens:0,cachedInputTokens:0,outputTokens:0,final:false};
      for(const modelId of resolved.models){
        try{
          persistence.transitionRun(run.id,"connecting");
          const iterator=await registry.withProxyConfig(modelId,(config:any)=>streamProvider(config,input,signal,options.fetcher));
          for await(const event of iterator){if(!emitted){persistence.transitionRun(run.id,"streaming");emitted=true;}if(event.type==="usage.updated"){usage={...usage,...event.payload};const model=registry.resolve(modelId).model;usage.estimatedCostUsd=cost(model,usage);persistence.saveUsage(run.id,usage);}else if(event.type==="tool.activity")persistence.saveTool({...event.payload,runId:run.id});else persistence.appendEvent(run.id,event.type,event.payload);yield{runId:run.id,...event};}
          if(!emitted){persistence.transitionRun(run.id,"streaming");emitted=true;}
          if((usage.inputTokens||usage.outputTokens||usage.cachedInputTokens)&&!usage.final){usage.final=true;persistence.saveUsage(run.id,usage);}
          persistence.transitionRun(run.id,"completed");const completed={finishReason:"stop",usage:persistence.repository.usage(run.id)};persistence.appendEvent(run.id,"run.completed",completed);yield{runId:run.id,type:"run.completed",payload:completed};return;
        }catch(error){lastError=error;if(emitted||!retryable(error)||signal.aborted)break;persistence.appendEvent(run.id,"run.error",{code:"upstream_error",message:error instanceof Error?error.message:String(error),retryable:true,modelId});}
      }
      if(signal.aborted){persistence.cancelRun(run.id);throw Object.assign(new Error("request cancelled"),{code:"cancelled",runId:run.id});}
      persistence.transitionRun(run.id,"failed");persistence.appendEvent(run.id,"run.error",{code:"upstream_error",message:lastError instanceof Error?lastError.message:String(lastError),retryable:retryable(lastError)});throw Object.assign(lastError instanceof Error?lastError:new Error("upstream failed"),{runId:run.id});
    },
  };
}
