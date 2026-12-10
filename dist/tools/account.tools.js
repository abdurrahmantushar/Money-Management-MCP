import * as z from "zod/v4";
import { prisma } from "../database/prisma.js";
import { getAuthenticatedUser } from "../services/user.service.js";
export function registerAccountTools(server, auth0Sub) {
    server.registerTool("create_account", {
        description: "Create a financial account for the authenticated user.",
        inputSchema: z.object({
            name: z.string().min(1).max(100),
            type: z.enum(["CASH", "BANK", "MOBILE_BANKING", "OTHER"]),
            currency: z.string().length(3).default("BDT"),
            openingBalance: z.number().nonnegative().default(0),
        }),
    }, async ({ name, type, currency, openingBalance }) => {
        try {
            const user = await getAuthenticatedUser(auth0Sub);
            const account = await prisma.account.create({
                data: {
                    name,
                    type,
                    currency,
                    openingBalance: openingBalance.toFixed(2),
                    userId: user.id,
                },
            });
            return {
                content: [
                    {
                        type: "text",
                        text: JSON.stringify({
                            message: "Account created successfully",
                            account: {
                                id: account.id,
                                name: account.name,
                                type: account.type,
                                currency: account.currency,
                                openingBalance: account.openingBalance.toString(),
                            },
                        }),
                    },
                ],
            };
        }
        catch (error) {
            return {
                content: [
                    {
                        type: "text",
                        text: error instanceof Error
                            ? error.message
                            : "Failed to create account",
                    },
                ],
                isError: true,
            };
        }
    });
}
