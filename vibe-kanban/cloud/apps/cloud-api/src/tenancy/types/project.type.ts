export type Project = {
  id: string;
  organizationId: string;
  name: string;
  slug: string;
  description: string;
  archived: boolean;
  createdAt: string;
  updatedAt: string;
};

export type ProjectRow = {
  id: string;
  organization_id: string;
  name: string;
  slug: string;
  description: string;
  archived: boolean;
  created_at: Date;
  updated_at: Date;
};
