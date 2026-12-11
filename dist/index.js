import express from "express";
import { McpServer, createMcpHandler } from "@modelcontextprotocol/server";
import { toNodeHandler } from "@modelcontextprotocol/node";
import { mcpAuthMetadataRouter } from "@modelcontextprotocol/express";
import * as z from "zod/v4";
import { requireAuth } from "./middleware/auth.js";
import { registerAccountTools } from "./tools/account.tools.js";
import { registerTransactionTools } from "./tools/transaction.tools.js";
import { registerUser } from "./services/user.service.js";
import { registerCategoryTools } from "./tools/category.tools.js";
import { registerBudgetTools } from "./tools/budget.tools.js";
import { registerRecurringTransactionTools } from "./tools/recurring-transaction.tools.js";
import { registerSavingsGoalTools } from "./tools/savings-goal.tools.js";
const app = express();
const mcpServerUrl = new URL("https://money-management-mcp-production.up.railway.app/mcp");
const oauthMetadata = {
    issuer: "https://dev-kq65o5qfetcaqc7p.us.auth0.com/",
    authorization_endpoint: "https://dev-kq65o5qfetcaqc7p.us.auth0.com/authorize",
    token_endpoint: "https://dev-kq65o5qfetcaqc7p.us.auth0.com/oauth/token",
    jwks_uri: "https://dev-kq65o5qfetcaqc7p.us.auth0.com/.well-known/jwks.json",
    response_types_supported: ["code"],
    grant_types_supported: ["authorization_code", "refresh_token"],
    token_endpoint_auth_methods_supported: ["none"],
    code_challenge_methods_supported: ["S256"],
    client_id_metadata_document_supported: true,
};
app.use(mcpAuthMetadataRouter({
    oauthMetadata,
    resourceServerUrl: mcpServerUrl,
}));
app.use(express.json());
const handler = createMcpHandler(async (ctx) => {
    const server = new McpServer({
        name: "money-management-mcp",
        version: "1.0.0",
    });
    const auth0Sub = typeof ctx.authInfo?.extra?.userId === "string"
        ? ctx.authInfo.extra.userId
        : null;
    server.registerTool("server_status", {
        description: "Check the status of the Money Management MCP Server",
        inputSchema: z.object({}),
    }, async () => ({
        content: [
            {
                type: "text",
                text: "Money Management MCP Server is running successfully!",
            },
        ],
    }));
    server.registerTool("auth_identity", {
        description: "Check the authenticated identity",
        inputSchema: z.object({}),
    }, async () => ({
        content: [
            {
                type: "text",
                text: JSON.stringify({
                    userId: auth0Sub,
                    clientId: ctx.authInfo?.clientId ?? null,
                    scopes: ctx.authInfo?.scopes ?? [],
                }),
            },
        ],
    }));
    if (auth0Sub && !auth0Sub.endsWith("@clients")) {
        registerAccountTools(server, auth0Sub);
        registerTransactionTools(server, auth0Sub);
        registerCategoryTools(server, auth0Sub);
        registerBudgetTools(server, auth0Sub);
        registerRecurringTransactionTools(server, auth0Sub);
        registerSavingsGoalTools(server, auth0Sub);
        try {
            await registerUser(auth0Sub);
        }
        catch (error) {
            console.error("Failed to provision authenticated user:", error instanceof Error ? error.message : error);
        }
    }
    return server;
});
const nodeHandler = toNodeHandler(handler);
app.get("/", (_req, res) => {
    res.json({
        message: "Money Management MCP Server is running",
        status: "online",
    });
});
app.all("/mcp", requireAuth, (req, res) => {
    void nodeHandler(req, res, req.body);
});
const PORT = Number(process.env.PORT) || 5000;
const HOST = "0.0.0.0";
app.listen(PORT, HOST, () => {
    console.log(`MCP Server running on http://${HOST}:${PORT}`);
});
