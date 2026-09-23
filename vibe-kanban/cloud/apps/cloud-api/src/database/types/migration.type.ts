export type Migration = {
  name: string;
  sql: string;
};

export type AppliedMigration = {
  name: string;
  appliedAt: string;
};
