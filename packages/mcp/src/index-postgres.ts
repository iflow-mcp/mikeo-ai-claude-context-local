#!/usr/bin/env node

import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import {
    ListToolsRequestSchema,
    CallToolRequestSchema
} from "@modelcontextprotocol/sdk/types.js";
import { Context } from "@mikeo-ai/claude-context-local-core";
import { PostgresVectorDatabase } from "@mikeo-ai/claude-context-local-core";

import { createMcpConfig, logConfigurationSummary, ContextMcpConfig } from "./config-postgres.js";
import { createEmbeddingInstance, logEmbeddingProviderInfo } from "./embedding.js";
import { SnapshotManager } from "./snapshot.js";
import { SyncManager } from "./sync.js";
import { ToolHandlers } from "./handlers.js";

class ContextMcpServer {
    private server: Server;
    private context: Context | null;
    private snapshotManager: SnapshotManager;
    private syncManager: SyncManager | null;
    private toolHandlers: ToolHandlers | null;
    private config: ContextMcpConfig;
    private embedding: any;

    constructor(config: ContextMcpConfig) {
        this.config = config;
        this.context = null;
        this.syncManager = null;
        this.toolHandlers = null;
        this.snapshotManager = new SnapshotManager();

        this.server = new Server(
            {
                name: config.name,
                version: config.version
            },
            {
                capabilities: {
                    tools: {}
                }
            }
        );

        // Initialize embedding provider
        console.log(`[EMBEDDING] Initializing embedding provider: ${config.embeddingProvider}`);
        console.log(`[EMBEDDING] Using model: ${config.embeddingModel}`);

        this.embedding = createEmbeddingInstance(config);
        logEmbeddingProviderInfo(config, this.embedding);

        this.setupHandlers();
    }

    private initializeContext(): void {
        if (this.context) return;

        try {
            // Initialize PostgreSQL vector database
            const vectorDatabase = new PostgresVectorDatabase({
                host: this.config.postgresHost,
                port: this.config.postgresPort,
                database: this.config.postgresDatabase,
                user: this.config.postgresUser,
                password: this.config.postgresPassword
            });

            // Initialize context with PostgreSQL
            this.context = new Context({
                embedding: this.embedding,
                vectorDatabase
            });

            // Initialize managers
            this.syncManager = new SyncManager(this.context, this.snapshotManager);
            this.toolHandlers = new ToolHandlers(this.context, this.snapshotManager);

            console.log(`[MCP] PostgreSQL connection successful`);
        } catch (error: any) {
            const errorMessage = error.message || String(error);
            console.warn(`[MCP] PostgreSQL connection failed: ${errorMessage}`);
            throw new Error(`Database connection failed: ${errorMessage}`);
        }
    }

    private setupHandlers(): void {
        this.server.setRequestHandler(ListToolsRequestSchema, async () => ({
            tools: [
                {
                    name: "add_codebase",
                    description: "Add a codebase to the context for analysis",
                    inputSchema: {
                        type: "object",
                        properties: {
                            path: {
                                type: "string",
                                description: "Path to the codebase directory"
                            }
                        },
                        required: ["path"]
                    }
                },
                {
                    name: "search_codebase", 
                    description: "Search through indexed codebases",
                    inputSchema: {
                        type: "object",
                        properties: {
                            query: {
                                type: "string",
                                description: "Search query"
                            },
                            limit: {
                                type: "number",
                                description: "Maximum number of results"
                            }
                        },
                        required: ["query"]
                    }
                }
            ]
        }));

        this.server.setRequestHandler(CallToolRequestSchema, async (request) => {
            const { name, arguments: args } = request.params;

            // Initialize context on first tool call
            if (!this.context) {
                this.initializeContext();
            }

            if (!this.toolHandlers) {
                throw new Error("Tool handlers not initialized");
            }

            switch (name) {
                case "add_codebase":
                    return await this.toolHandlers.handleIndexCodebase({ ...args, force: false });
                case "search_codebase":
                    return await this.toolHandlers.handleSearchCode({ ...args, path: args?.path || '.' });
                default:
                    throw new Error(`Unknown tool: ${name}`);
            }
        });
    }

    async run(): Promise<void> {
        const transport = new StdioServerTransport();
        await this.server.connect(transport);
        console.log(`[MCP] PostgreSQL Context MCP Server running`);
    }
}

async function main(): Promise<void> {
    const config = createMcpConfig();
    logConfigurationSummary(config);
    
    const server = new ContextMcpServer(config);
    await server.run();
}

main().catch(console.error);