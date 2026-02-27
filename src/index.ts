#!/usr/bin/env node

import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import {
  CallToolRequestSchema,
  ListToolsRequestSchema,
  Tool,
} from "@modelcontextprotocol/sdk/types.js";
import sql from "mssql";
import mysql from "mysql2/promise";
import pg from "pg";

// Database configuration from environment variables
const DB_TYPE = process.env.DB_TYPE || "mssql"; // mssql, mysql, or postgres
const DB_HOST = process.env.DB_HOST || "localhost";
const DB_PORT = parseInt(process.env.DB_PORT || "1433");
const DB_USER = process.env.DB_USER || "sa";
const DB_PASSWORD = process.env.DB_PASSWORD || "";
const DB_NAME = process.env.DB_NAME || "master";
const DB_ENCRYPT = process.env.DB_ENCRYPT === "true"; // For Azure SQL

// Connection pools
let mssqlPool: sql.ConnectionPool | null = null;
let mysqlPool: mysql.Pool | null = null;
let pgPool: pg.Pool | null = null;

/**
 * Validates that a query is a SELECT statement only
 */
function isSelectQuery(query: string): boolean {
  const trimmed = query.trim().toLowerCase();
  
  // Check if it starts with SELECT
  if (!trimmed.startsWith("select")) {
    return false;
  }
  
  // Check for dangerous keywords that might modify data
  const dangerousKeywords = [
    "insert", "update", "delete", "drop", "create", "alter",
    "truncate", "exec", "execute", "xp_", "sp_executesql"
  ];
  
  for (const keyword of dangerousKeywords) {
    if (trimmed.includes(keyword)) {
      return false;
    }
  }
  
  return true;
}

/**
 * Execute query based on database type
 */
async function executeQuery(query: string): Promise<any> {
  if (!isSelectQuery(query)) {
    throw new Error("Only SELECT queries are allowed for security reasons");
  }

  switch (DB_TYPE.toLowerCase()) {
    case "mssql":
      return await executeMSSQLQuery(query);
    case "mysql":
      return await executeMySQLQuery(query);
    case "postgres":
    case "postgresql":
      return await executePostgresQuery(query);
    default:
      throw new Error(`Unsupported database type: ${DB_TYPE}`);
  }
}

/**
 * Execute MSSQL query
 */
async function executeMSSQLQuery(query: string) {
  if (!mssqlPool) {
    const config: sql.config = {
      server: DB_HOST,
      port: DB_PORT,
      user: DB_USER,
      password: DB_PASSWORD,
      database: DB_NAME,
      options: {
        encrypt: DB_ENCRYPT,
        trustServerCertificate: !DB_ENCRYPT,
      },
    };
    mssqlPool = await sql.connect(config);
  }

  const result = await mssqlPool.request().query(query);
  return {
    rows: result.recordset,
    rowCount: result.recordset.length,
    columns: result.recordset.columns,
  };
}

/**
 * Execute MySQL query
 */
async function executeMySQLQuery(query: string) {
  if (!mysqlPool) {
    mysqlPool = mysql.createPool({
      host: DB_HOST,
      port: DB_PORT,
      user: DB_USER,
      password: DB_PASSWORD,
      database: DB_NAME,
      waitForConnections: true,
      connectionLimit: 10,
    });
  }

  const [rows, fields] = await mysqlPool.query(query);
  return {
    rows: rows,
    rowCount: Array.isArray(rows) ? rows.length : 0,
    columns: fields,
  };
}

/**
 * Execute PostgreSQL query
 */
async function executePostgresQuery(query: string) {
  if (!pgPool) {
    pgPool = new pg.Pool({
      host: DB_HOST,
      port: DB_PORT,
      user: DB_USER,
      password: DB_PASSWORD,
      database: DB_NAME,
    });
  }

  const result = await pgPool.query(query);
  return {
    rows: result.rows,
    rowCount: result.rowCount,
    columns: result.fields,
  };
}

/**
 * Get database schema information
 */
async function getDatabaseSchema(): Promise<any> {
  let query = "";
  
  switch (DB_TYPE.toLowerCase()) {
    case "mssql":
      query = `
        SELECT 
          TABLE_SCHEMA,
          TABLE_NAME,
          COLUMN_NAME,
          DATA_TYPE,
          IS_NULLABLE,
          CHARACTER_MAXIMUM_LENGTH
        FROM INFORMATION_SCHEMA.COLUMNS
        ORDER BY TABLE_SCHEMA, TABLE_NAME, ORDINAL_POSITION
      `;
      break;
    case "mysql":
      query = `
        SELECT 
          TABLE_SCHEMA,
          TABLE_NAME,
          COLUMN_NAME,
          DATA_TYPE,
          IS_NULLABLE,
          CHARACTER_MAXIMUM_LENGTH
        FROM INFORMATION_SCHEMA.COLUMNS
        WHERE TABLE_SCHEMA = '${DB_NAME}'
        ORDER BY TABLE_NAME, ORDINAL_POSITION
      `;
      break;
    case "postgres":
    case "postgresql":
      query = `
        SELECT 
          table_schema,
          table_name,
          column_name,
          data_type,
          is_nullable,
          character_maximum_length
        FROM information_schema.columns
        WHERE table_schema NOT IN ('pg_catalog', 'information_schema')
        ORDER BY table_schema, table_name, ordinal_position
      `;
      break;
    default:
      throw new Error(`Unsupported database type: ${DB_TYPE}`);
  }

  return await executeQuery(query);
}

/**
 * List all tables in the database
 */
async function listTables(): Promise<any> {
  let query = "";
  
  switch (DB_TYPE.toLowerCase()) {
    case "mssql":
      query = `
        SELECT 
          TABLE_SCHEMA,
          TABLE_NAME,
          TABLE_TYPE
        FROM INFORMATION_SCHEMA.TABLES
        WHERE TABLE_TYPE = 'BASE TABLE'
        ORDER BY TABLE_SCHEMA, TABLE_NAME
      `;
      break;
    case "mysql":
      query = `
        SELECT 
          TABLE_SCHEMA,
          TABLE_NAME,
          TABLE_TYPE
        FROM INFORMATION_SCHEMA.TABLES
        WHERE TABLE_SCHEMA = '${DB_NAME}' AND TABLE_TYPE = 'BASE TABLE'
        ORDER BY TABLE_NAME
      `;
      break;
    case "postgres":
    case "postgresql":
      query = `
        SELECT 
          table_schema,
          table_name,
          table_type
        FROM information_schema.tables
        WHERE table_schema NOT IN ('pg_catalog', 'information_schema')
          AND table_type = 'BASE TABLE'
        ORDER BY table_schema, table_name
      `;
      break;
    default:
      throw new Error(`Unsupported database type: ${DB_TYPE}`);
  }

  return await executeQuery(query);
}

/**
 * Get foreign key relationships between tables
 */
async function getTableRelationships(): Promise<any> {
  let query = "";
  
  switch (DB_TYPE.toLowerCase()) {
    case "mssql":
      query = `
        SELECT 
          fk.name AS constraint_name,
          OBJECT_SCHEMA_NAME(fk.parent_object_id) AS schema_name,
          OBJECT_NAME(fk.parent_object_id) AS table_name,
          COL_NAME(fkc.parent_object_id, fkc.parent_column_id) AS column_name,
          OBJECT_SCHEMA_NAME(fk.referenced_object_id) AS referenced_schema,
          OBJECT_NAME(fk.referenced_object_id) AS referenced_table,
          COL_NAME(fkc.referenced_object_id, fkc.referenced_column_id) AS referenced_column
        FROM sys.foreign_keys AS fk
        INNER JOIN sys.foreign_key_columns AS fkc 
          ON fk.object_id = fkc.constraint_object_id
        ORDER BY schema_name, table_name, constraint_name
      `;
      break;
    case "mysql":
      query = `
        SELECT 
          kcu.CONSTRAINT_NAME AS constraint_name,
          kcu.TABLE_SCHEMA AS schema_name,
          kcu.TABLE_NAME AS table_name,
          kcu.COLUMN_NAME AS column_name,
          kcu.REFERENCED_TABLE_SCHEMA AS referenced_schema,
          kcu.REFERENCED_TABLE_NAME AS referenced_table,
          kcu.REFERENCED_COLUMN_NAME AS referenced_column
        FROM INFORMATION_SCHEMA.KEY_COLUMN_USAGE AS kcu
        WHERE kcu.TABLE_SCHEMA = '${DB_NAME}'
          AND kcu.REFERENCED_TABLE_NAME IS NOT NULL
        ORDER BY kcu.TABLE_NAME, kcu.CONSTRAINT_NAME
      `;
      break;
    case "postgres":
    case "postgresql":
      query = `
        SELECT 
          tc.constraint_name,
          tc.table_schema AS schema_name,
          tc.table_name,
          kcu.column_name,
          ccu.table_schema AS referenced_schema,
          ccu.table_name AS referenced_table,
          ccu.column_name AS referenced_column
        FROM information_schema.table_constraints AS tc
        JOIN information_schema.key_column_usage AS kcu
          ON tc.constraint_name = kcu.constraint_name
          AND tc.table_schema = kcu.table_schema
        JOIN information_schema.constraint_column_usage AS ccu
          ON ccu.constraint_name = tc.constraint_name
          AND ccu.table_schema = tc.table_schema
        WHERE tc.constraint_type = 'FOREIGN KEY'
          AND tc.table_schema NOT IN ('pg_catalog', 'information_schema')
        ORDER BY tc.table_schema, tc.table_name, tc.constraint_name
      `;
      break;
    default:
      throw new Error(`Unsupported database type: ${DB_TYPE}`);
  }

  return await executeQuery(query);
}

// Define the MCP tools
const tools: Tool[] = [
  {
    name: "execute_select_query",
    description: "Execute a SELECT query on the database. Only SELECT queries are allowed for security. Returns the query results with rows and column information.",
    inputSchema: {
      type: "object",
      properties: {
        query: {
          type: "string",
          description: "The SELECT SQL query to execute",
        },
      },
      required: ["query"],
    },
  },
  {
    name: "get_database_schema",
    description: "Get the complete database schema including all tables and columns with their data types",
    inputSchema: {
      type: "object",
      properties: {},
    },
  },
  {
    name: "list_tables",
    description: "List all tables in the database",
    inputSchema: {
      type: "object",
      properties: {},
    },
  },
  {
    name: "get_table_relationships",
    description: "Get foreign key relationships between tables. Shows which columns reference other tables, useful for understanding how to join tables and create complex queries.",
    inputSchema: {
      type: "object",
      properties: {},
    },
  },
];

// Create the MCP server
const server = new Server(
  {
    name: "sql-query-server",
    version: "1.0.0",
  },
  {
    capabilities: {
      tools: {},
    },
  }
);

// Handle tool listing
server.setRequestHandler(ListToolsRequestSchema, async () => {
  return { tools };
});

// Handle tool execution
server.setRequestHandler(CallToolRequestSchema, async (request) => {
  const { name, arguments: args } = request.params;

  try {
    switch (name) {
      case "execute_select_query": {
        if (!args || typeof args !== "object" || !("query" in args)) {
          throw new Error("Query parameter is required");
        }
        const query = String(args.query);
        const result = await executeQuery(query);
        
        return {
          content: [
            {
              type: "text",
              text: JSON.stringify(result, null, 2),
            },
          ],
        };
      }

      case "get_database_schema": {
        const schema = await getDatabaseSchema();
        
        return {
          content: [
            {
              type: "text",
              text: JSON.stringify(schema, null, 2),
            },
          ],
        };
      }

      case "list_tables": {
        const tables = await listTables();
        
        return {
          content: [
            {
              type: "text",
              text: JSON.stringify(tables, null, 2),
            },
          ],
        };
      }

      case "get_table_relationships": {
        const relationships = await getTableRelationships();
        
        return {
          content: [
            {
              type: "text",
              text: JSON.stringify(relationships, null, 2),
            },
          ],
        };
      }

      default:
        throw new Error(`Unknown tool: ${name}`);
    }
  } catch (error) {
    const errorMessage = error instanceof Error ? error.message : String(error);
    return {
      content: [
        {
          type: "text",
          text: `Error: ${errorMessage}`,
        },
      ],
      isError: true,
    };
  }
});

// Start the server
async function main() {
  console.error("Starting SQL Query MCP Server...");
  console.error(`Database Type: ${DB_TYPE}`);
  console.error(`Database Host: ${DB_HOST}:${DB_PORT}`);
  console.error(`Database Name: ${DB_NAME}`);
  
  const transport = new StdioServerTransport();
  await server.connect(transport);
  
  console.error("SQL Query MCP Server running");
}

// Handle shutdown gracefully
process.on("SIGINT", async () => {
  console.error("Shutting down...");
  if (mssqlPool) await mssqlPool.close();
  if (mysqlPool) await mysqlPool.end();
  if (pgPool) await pgPool.end();
  process.exit(0);
});

main().catch((error) => {
  console.error("Fatal error:", error);
  process.exit(1);
});
