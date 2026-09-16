export type ProviderProtocol = "openai-compatible" | "anthropic-compatible" | "custom";

export interface CredentialReference {
  id: string;
  label: string;
  present: boolean;
  version: number;
  hint: string;
  updatedAt: string;
}

export interface ProviderHealth {
  status: "unknown" | "healthy" | "degraded" | "unavailable";
  checkedAt?: string;
  latencyMs?: number;
  error?: string;
}

export interface GatewayProvider {
  id: string;
  name: string;
  protocol: ProviderProtocol;
  baseUrl: string;
  credentialRef?: CredentialReference;
  timeoutMs: number;
  enabled: boolean;
  health: ProviderHealth;
  createdAt: string;
  updatedAt: string;
}

export interface ModelCapabilities {
  contextWindow: number;
  maxOutputTokens?: number;
  streaming: boolean;
  tools: boolean;
  vision: boolean;
  reasoning: boolean;
}

export interface ModelPricing {
  currency: "USD";
  inputPerMillion: number;
  outputPerMillion: number;
  cachedInputPerMillion?: number;
}

export interface GatewayModel {
  id: string;
  providerId: string;
  upstreamId: string;
  displayName: string;
  capabilities: ModelCapabilities;
  pricing: ModelPricing | null;
  enabled: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface GatewayRouteAlias {
  id: string;
  name: string;
  modelId: string;
  description: string;
  enabled: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface GatewayRegistry {
  providers: GatewayProvider[];
  models: GatewayModel[];
  routes: GatewayRouteAlias[];
}

export type ProviderInput = Omit<GatewayProvider, "credentialRef" | "health" | "createdAt" | "updatedAt"> & { credentialId?: string | null };
export type ModelInput = Omit<GatewayModel, "createdAt" | "updatedAt">;
export type RouteAliasInput = Omit<GatewayRouteAlias, "createdAt" | "updatedAt">;
