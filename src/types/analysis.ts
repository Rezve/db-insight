export type SampleSize = "small" | "medium" | "full";

export interface TopValue {
  value: string;
  count: number;
  percentage: number;
}

export interface ColumnStat {
  name: string;
  dataType: string;
  totalRows: number;
  nonNullCount: number;
  nullCount: number;
  distinctCount: number;
  // Numeric columns only
  minValue?: number;
  maxValue?: number;
  avgValue?: number;
  stddev?: number;
  // Top value frequencies
  topValues: TopValue[];
}

export interface DistributionResult {
  tableName: string;
  sampleSize: SampleSize;
  actualRowsScanned: number;
  columns: ColumnStat[];
}

export interface IndexColumn {
  name: string;
  isIncluded: boolean;
  keyOrdinal: number;
}

export interface IndexInfo {
  indexName: string;
  indexId: number;
  type: string;
  isUnique: boolean;
  isPrimaryKey: boolean;
  isDisabled: boolean;
  filterDefinition: string | null;
  columns: IndexColumn[];
  sizeGB?: number;
}

export interface IndexUsageStat {
  indexName: string;
  indexId: number;
  userSeeks: number;
  userScans: number;
  userLookups: number;
  userUpdates: number;
  lastUserSeek: string | null;
  lastUserScan: string | null;
  lastUserLookup: string | null;
  sizeGB: number | null;
}

export interface TableColumnDetail {
  ordinal: number;
  columnName: string;
  dataType: string;
  maxLength: number | null;
  numericPrecision: number | null;
  numericScale: number | null;
  isNullable: boolean;
  columnDefault: string | null;
  isIdentity: boolean;
  isPrimaryKey: boolean;
  fkSchema: string | null;
  fkTable: string | null;
  fkColumn: string | null;
  /**
   * Percentage (0-100) of sampled rows that contain this field. Only set by
   * engines whose schema is inferred from a sample (MongoDB).
   */
  frequency?: number | null;
}

export interface ExtendedColumnDetail {
  columnName: string;
  isComputed: boolean;
  computedDefinition: string | null;
  isPersisted: boolean | null;
  isSparse: boolean;
  identitySeed: number | null;
  identityIncrement: number | null;
  collationName: string | null;
  columnComment: string | null;
  defaultConstraintName: string | null;
  defaultDefinition: string | null;
}

export interface ForeignKeyDetail {
  constraintName: string;
  sourceColumn: string;
  targetSchema: string;
  targetTable: string;
  targetColumn: string;
  onDelete: string;
  onUpdate: string;
}

export interface PrimaryKeyDetail {
  constraintName: string;
  columns: string[];
}

export interface MissingIndex {
  improvementMeasure: number;
  avgTotalCost: number;
  avgUserImpact: number;
  userSeeks: number;
  userScans: number;
  equalityColumns: string | null;
  inequalityColumns: string | null;
  includedColumns: string | null;
  suggestedDDL: string;
}
