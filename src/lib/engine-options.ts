import type { DbEngine } from "@/lib/db/types";

/**
 * Presentation metadata for the connection form. Kept apart from the drivers so
 * the browser never imports a database client.
 */
export interface EngineOption {
  value: DbEngine;
  label: string;
  description: string;
  defaultPort: number;
  serverPlaceholder: string;
  /** System databases to list separately when picking a database. */
  systemDatabases: string[];
  supportsWindowsAuth: boolean;
  /** Whether the encrypt / trust-certificate options apply. */
  supportsTlsOptions: boolean;
  /** A full connection URI can be pasted instead of, or alongside, the fields. */
  supportsConnectionString?: boolean;
  /** The server may accept connections with no username and password. */
  credentialsOptional?: boolean;
  /** A CA certificate (PEM) can be supplied for TLS verification. */
  supportsCaCertificate?: boolean;
  /** Initial state of the encrypt option when the engine is picked. */
  defaultEncrypt?: boolean;
  /** Caveat shown under the engine once selected. */
  note?: string;
}

export const ENGINE_OPTIONS: EngineOption[] = [
  {
    value: "sqlserver",
    label: "SQL Server / Azure SQL",
    description: "Microsoft SQL Server, Azure SQL Database, Azure SQL Managed Instance",
    defaultPort: 1433,
    serverPlaceholder: "server.example.com or host\\INSTANCE",
    systemDatabases: ["master", "model", "msdb", "tempdb"],
    supportsWindowsAuth: true,
    supportsTlsOptions: true,
  },
  {
    value: "postgres",
    label: "PostgreSQL",
    description: "PostgreSQL, Amazon RDS for PostgreSQL, Azure Database for PostgreSQL",
    defaultPort: 5432,
    serverPlaceholder: "localhost",
    systemDatabases: ["postgres", "template0", "template1"],
    supportsWindowsAuth: false,
    supportsTlsOptions: true,
  },
  {
    value: "mysql",
    label: "MySQL",
    description: "MySQL, MariaDB, Amazon RDS for MySQL, Azure Database for MySQL",
    defaultPort: 3306,
    serverPlaceholder: "localhost",
    systemDatabases: ["information_schema", "mysql", "performance_schema", "sys"],
    supportsWindowsAuth: false,
    supportsTlsOptions: true,
  },
  {
    value: "mongodb",
    label: "MongoDB",
    description: "MongoDB Community and Enterprise, MongoDB Atlas, Azure DocumentDB (Cosmos DB for MongoDB vCore)",
    defaultPort: 27017,
    serverPlaceholder: "localhost",
    systemDatabases: ["admin", "local", "config"],
    supportsWindowsAuth: false,
    supportsTlsOptions: true,
    supportsConnectionString: true,
    credentialsOptional: true,
    supportsCaCertificate: true,
  },
  {
    value: "documentdb",
    label: "Amazon DocumentDB",
    description: "Amazon DocumentDB (with MongoDB compatibility)",
    defaultPort: 27017,
    serverPlaceholder: "my-cluster.cluster-xxxx.us-east-1.docdb.amazonaws.com",
    systemDatabases: ["admin", "local", "config"],
    supportsWindowsAuth: false,
    supportsTlsOptions: true,
    supportsConnectionString: true,
    credentialsOptional: true,
    supportsCaCertificate: true,
    defaultEncrypt: true,
    note:
      "For Azure DocumentDB, choose MongoDB instead. Amazon DocumentDB support follows AWS's documented differences from MongoDB and has not been " +
      "tested against a live cluster. Clusters are reachable only from inside their VPC; " +
      "paste the Amazon RDS CA bundle below to verify TLS.",
  },
];

export function engineDefaults(engine: DbEngine): EngineOption {
  return ENGINE_OPTIONS.find((o) => o.value === engine) ?? ENGINE_OPTIONS[0];
}
