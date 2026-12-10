import express from "express";
import { McpServer, createMcpHandler } from "@modelcontextprotocol/server";
import { toNodeHandler } from "@modelcontextprotocol/node";
import * as z from "zod/v4";
import { requireAuth } from "./middleware/auth.js";
import { registerAccountTools } from "./tools/account.tools.js";
const app = express();
app.use(express.json());
export const handler = createMcpHandler((ctx) => {
    const authInfo = ctx.authInfo;
    const userId = typeof authInfo?.extra?.userId === "string"
        ? authInfo.extra.userId
        : null;
    const server = new McpServer({
        name: "money-management-mcp",
        version: "1.0.0",
    });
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
                    userId,
                    clientId: authInfo?.clientId ?? null,
                    scopes: authInfo?.scopes ?? [],
                }),
            },
        ],
    }));
    if (userId && !userId.endsWith("@clients")) {
        registerAccountTools(server, userId);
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
